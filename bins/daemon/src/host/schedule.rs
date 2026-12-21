//! Host coordination between schedules, independent Agent execution and workspace ownership.
use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};

use anyhow::Context;
use bot::mcp::Scopes;
use domain::agent_runtime::labels as agent_labels;
use domain::bot::permissions::Holder;
use domain::bot::{BOT_CONVERSATION_LABEL, BOT_SCOPE_LABEL};
use domain::input_envelope;
use domain::schedule::{Run, RunStatus, Schedule, Target};
use domain::workspace::lifecycle::WorkspaceCreation;
use domain::workspace::records::PersistedWorkspaceRecord;
use metadata::directory::service::directory::Directory;
use metadata::worktrees::service::worktrees::{CreateAction, CreateWorktree, Worktrees};
use model::storage::schedule::Store;
use persistence::storage::schedule::FileStore;
use provider::service::agent_execution::AgentExecution;
use schedule::ports::{Outcome, Progress, Runner};
use schedule::service::Schedules;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use super::notifications::{Notifier, schedule_notification};

/// Upper bound for one completion wait; pending requests are re-checked after each wait.
const FINISH_WAIT_MS: u64 = 1_000;
/// Pause between completion waits while a question of the scheduled turn is unanswered.
const QUESTION_POLL: Duration = Duration::from_millis(FINISH_WAIT_MS);
/// Longest wait for a kept Agent's turn to end after an occurrence failed, before the Agent is
/// marked ended anyway (ADR-271 section 13).
const SETTLE_LIMIT: Duration = Duration::from_secs(20);
/// [`SETTLE_LIMIT`] while the daemon shuts down, inside its 15-second shutdown deadline.
const SHUTDOWN_SETTLE_LIMIT: Duration = Duration::from_secs(5);
/// Failure of an occurrence whose Bot no longer grants its schedule; the task stays active.
const REVOKED: &str = "Workspace Bot permissions no longer allow this schedule";

/// Agent RPCs a scheduled occurrence performs, served by the host's Agent execution.
#[async_trait::async_trait]
trait AgentRpc: Send + Sync + std::fmt::Debug {
    /// Check a quota failure against the shared Agent registry.
    fn awaits_quota_resume(
        &self,
        id: &str,
        failure: &str,
    ) -> Result<bool, provider::rpc::ErrorCode>;

    /// Record the failed run on the affected Agent without starting another turn.
    async fn record_scheduled_approval_failure(
        &self,
        id: &str,
        run_id: &str,
        turn_id: Option<&str>,
    ) -> Result<(), provider::rpc::ErrorCode>;

    /// Execute Agent RPC `method` with `params`.
    async fn execute(&self, method: &str, params: Value)
    -> Result<Value, provider::rpc::ErrorCode>;
}

#[async_trait::async_trait]
impl AgentRpc for AgentExecution {
    fn awaits_quota_resume(
        &self,
        id: &str,
        failure: &str,
    ) -> Result<bool, provider::rpc::ErrorCode> {
        Self::awaits_quota_resume(self, id, failure)
    }

    async fn record_scheduled_approval_failure(
        &self,
        id: &str,
        run_id: &str,
        turn_id: Option<&str>,
    ) -> Result<(), provider::rpc::ErrorCode> {
        Self::record_scheduled_approval_failure(self, id, run_id, turn_id).await
    }

    async fn execute(
        &self,
        method: &str,
        params: Value,
    ) -> Result<Value, provider::rpc::ErrorCode> {
        Self::execute(self, method, params).await
    }
}

#[derive(Debug)]
struct AgentRunner {
    execution: Arc<dyn AgentRpc>,
    directory: Directory,
    worktrees: Arc<Mutex<Worktrees>>,
    /// Current Bot grants, re-read before every occurrence of a Bot-scoped task.
    scopes: Arc<Scopes>,
    /// Receives one notification per settled occurrence; absent without a runtime.
    notifier: Option<Notifier>,
}
struct Occurrence<'a> {
    run_id: &'a str,
    progress: &'a Progress,
    cancel: &'a CancellationToken,
}

/// Start the schedule worker, running occurrences through `execution` in `directory`'s
/// Workspaces; Bot-scoped tasks are re-checked against `scopes` before every occurrence, and
/// every settled occurrence is offered to `notifier`.
/// # Errors
/// Returns data-directory, interrupted-run recovery or worker start failures.
pub(super) fn compose(
    data: &Path,
    execution: AgentExecution,
    directory: Directory,
    worktrees: Arc<Mutex<Worktrees>>,
    (scopes, notifier): (Arc<Scopes>, Option<Notifier>),
) -> anyhow::Result<Schedules> {
    let data = data
        .canonicalize()
        .context("resolve schedule data directory")?;
    let store = FileStore::new(data.join("schedules/schedules.json"));
    // Recover owned workspaces before marking interrupted occurrences settled.
    recover_interrupted(&store.load()?, &execution, &directory)?;
    Schedules::spawn(
        Box::new(store),
        Arc::new(AgentRunner {
            execution: Arc::new(execution),
            directory,
            worktrees,
            scopes,
            notifier,
        }),
    )
    .context("start schedule worker")
}
/// Clean up resources owned by occurrences that were running when the daemon stopped, and
/// mark the Agents such occurrences keep as ended (see [`mark_run_ended`]).
///
/// Cleanup is best effort: an Agent or Workspace that is already gone counts as recovered, and
/// other failures are logged so a stale run record can never prevent the daemon from starting.
/// # Errors
/// Returns an error only when the recovery runtime cannot be created.
fn recover_interrupted(
    schedules: &[Schedule],
    execution: &dyn AgentRpc,
    directory: &Directory,
) -> anyhow::Result<()> {
    let interrupted = schedules
        .iter()
        .filter_map(|schedule| match &schedule.target {
            Target::NewAgent { config } => Some((schedule, config)),
            Target::Agent { .. } => None,
        })
        .flat_map(|(schedule, config)| {
            schedule
                .runs
                .iter()
                .filter(|run| run.status == RunStatus::Running)
                .map(move |run| {
                    let kept = kept_agent(config, run.agent_id.as_deref());
                    let workspace = run
                        .workspace_id
                        .as_deref()
                        .filter(|_| kept.is_none() && schedule.workspace_id.is_none());
                    (run.agent_id.as_deref(), kept, workspace)
                })
        })
        .collect::<Vec<_>>();
    if interrupted.is_empty() {
        return Ok(());
    }
    // No live provider process exists during composition; archive through its owner.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .context("start scheduled run recovery")?;
    let now = chrono::Utc::now();
    let archived_at = now.to_rfc3339();
    for (agent, kept, workspace) in interrupted {
        match (kept, agent) {
            (Some(id), _) => runtime.block_on(mark_run_ended(execution, id, now)),
            (None, Some(id)) => runtime.block_on(archive_agent(execution, id)),
            (None, None) => {}
        }
        if let Some(id) = workspace
            && let Err(error) = directory.archive_workspace(id, &archived_at)
        {
            tracing::warn!(?error, "scheduled workspace recovery failed");
        }
    }
    Ok(())
}

/// Archive a scheduled Agent; an Agent that no longer exists needs no cleanup.
async fn archive_agent(execution: &dyn AgentRpc, id: &str) {
    match execution
        .execute("agent.archive.request", json!({"agentId":id}))
        .await
    {
        Ok(_) | Err(provider::rpc::ErrorCode::AgentNotFound) => {}
        Err(error) => {
            tracing::warn!(error_code = ?error, agent_id = id, "scheduled agent archive failed");
        }
    }
}
/// The Agent `agent_id` a new-Agent occurrence with `config` keeps after it ends
/// (`archiveOnFinish: false`); `None` when the occurrence archives it or created none.
fn kept_agent<'a>(config: &Value, agent_id: Option<&'a str>) -> Option<&'a str> {
    agent_id.filter(|_| config["archiveOnFinish"] == false)
}

/// Mark kept Agent `id` with the time `ended_at` its schedule run ended, so attention it raises
/// in later turns notifies the Bot again (ADR-271 section 13). A failure is logged; the Agent's
/// attention then stays suppressed, as for the run, rather than duplicating the run result.
/// An Agent that no longer exists refuses the update and needs no marker.
async fn mark_run_ended(
    execution: &dyn AgentRpc,
    id: &str,
    ended_at: chrono::DateTime<chrono::Utc>,
) {
    let ended = ended_at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let labels = json!({ agent_labels::SCHEDULE_RUN_ENDED: ended });
    match execution
        .execute(
            "agent.update.request",
            json!({"agentId":id,"labels":labels}),
        )
        .await
    {
        Ok(updated) if updated["accepted"] == false => {
            tracing::debug!(agent_id = id, "kept scheduled agent refused its end marker");
        }
        Ok(_) => {}
        Err(error) => {
            tracing::warn!(error_code = ?error, agent_id = id, "kept scheduled agent not marked");
        }
    }
}

/// Wait at most `limit` until Agent `id` no longer runs a turn, so the end of a turn the
/// occurrence cancelled, which some adapters report only after the cancellation returned, is
/// recorded with its attention before the Agent is marked ended. Returns whether the Agent
/// settled; `false` when the limit expired or a wait failed, which is logged.
async fn settle(execution: &dyn AgentRpc, id: &str, limit: Duration) -> bool {
    let deadline = tokio::time::Instant::now() + limit;
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            tracing::warn!(
                agent_id = id,
                "kept scheduled agent still runs; marking it ended"
            );
            return false;
        }
        let timeout = u64::try_from(remaining.as_millis()).map_or(FINISH_WAIT_MS, |remaining| {
            remaining.clamp(1, FINISH_WAIT_MS)
        });
        let waited = execution
            .execute(
                "agent.finish.wait.request",
                json!({"agentId":id,"timeoutMs":timeout}),
            )
            .await;
        match waited.as_ref().map(|waited| waited["status"].as_str()) {
            // A timed-out wait already blocked for its whole interval.
            Ok(Some("timeout")) => {}
            Ok(Some("running")) => tokio::time::sleep(Duration::from_millis(25)).await,
            Ok(_) => return true,
            Err(error) => {
                tracing::warn!(
                    error_code = ?error,
                    agent_id = id,
                    "kept scheduled agent wait failed"
                );
                return false;
            }
        }
    }
}

#[async_trait::async_trait]
impl Runner for AgentRunner {
    fn awaits_quota_resume(
        &self,
        agent_id: &str,
        failure: &str,
    ) -> Result<bool, domain::storage::schedule::Error> {
        self.execution
            .awaits_quota_resume(agent_id, failure)
            .map_err(|_| domain::storage::schedule::Error::Storage)
    }

    async fn resolve(
        &self,
        workspace_id: String,
        mut target: Target,
    ) -> Result<Target, domain::storage::schedule::Error> {
        use domain::storage::schedule::Error;
        let workspace = self
            .workspace(&workspace_id)
            .await
            .map_err(|_| Error::Invalid)?;
        match &mut target {
            Target::Agent { agent_id } => {
                let value = self
                    .execution
                    .execute("agent.get.request", json!({"agentId":agent_id}))
                    .await
                    .map_err(|_| Error::Invalid)?;
                if !available_agent(&value)
                    || value["agent"]["workspaceId"].as_str() != Some(&workspace_id)
                {
                    return Err(Error::Invalid);
                }
            }
            Target::NewAgent { config } => {
                if config["isolation"] == "worktree" {
                    return Err(Error::Invalid);
                }
                let object = config.as_object_mut().ok_or(Error::Invalid)?;
                object.insert("cwd".into(), json!(workspace.cwd));
                object.remove("isolation");
            }
        }
        Ok(target)
    }
    async fn run(
        &self,
        schedule: Schedule,
        run_id: String,
        progress: Progress,
        cancel: CancellationToken,
    ) -> Outcome {
        let mut outcome = Outcome::default();
        let occurrence = Occurrence {
            run_id: &run_id,
            progress: &progress,
            cancel: &cancel,
        };
        let result = self.perform(&schedule, &occurrence, &mut outcome).await;
        if let Err(error) = result {
            outcome.error = Some(error.to_owned());
        }
        let Target::NewAgent { config } = &schedule.target else {
            return outcome;
        };
        if let Some(id) = kept_agent(config, outcome.agent_id.as_deref()) {
            // A succeeded run saw its turn end; a failed one may have cancelled a turn whose end
            // is still on its way, so wait for it before marking.
            if outcome.error.is_some() {
                let limit = if cancel.is_cancelled() {
                    SHUTDOWN_SETTLE_LIMIT
                } else {
                    SETTLE_LIMIT
                };
                settle(self.execution.as_ref(), id, limit).await;
            }
            mark_run_ended(self.execution.as_ref(), id, chrono::Utc::now()).await;
        } else {
            if let Some(id) = &outcome.agent_id {
                archive_agent(self.execution.as_ref(), id).await;
            }
            if schedule.workspace_id.is_none()
                && let Some(id) = outcome.workspace_id.clone()
            {
                let directory = self.directory.clone();
                let archived = tokio::task::spawn_blocking(move || {
                    directory.archive_workspace(&id, &chrono::Utc::now().to_rfc3339())
                })
                .await;
                if !matches!(archived, Ok(Ok(_))) {
                    outcome
                        .error
                        .get_or_insert_with(|| "Scheduled workspace cleanup failed".into());
                }
            }
        }
        outcome
    }
    fn settled(&self, schedule: &Schedule, run: &Run) {
        if let Some(notifier) = &self.notifier
            && let Some(notification) = schedule_notification(schedule, run)
        {
            notifier.offer(notification);
        }
    }
}
impl AgentRunner {
    async fn workspace(&self, id: &str) -> Result<PersistedWorkspaceRecord, &'static str> {
        let directory = self.directory.clone();
        let id = id.to_owned();
        tokio::task::spawn_blocking(move || {
            let workspace = directory
                .list_workspaces()
                .map_err(|_| "Cannot load scheduled workspace")?
                .into_iter()
                .find(|workspace| workspace.workspace_id == id && !workspace.is_archived())
                .ok_or("Scheduled workspace is missing or archived")?;
            if !Path::new(&workspace.cwd).is_dir() {
                return Err("Scheduled workspace directory no longer exists");
            }
            Ok(workspace)
        })
        .await
        .map_err(|_| "Cannot load scheduled workspace")?
    }
    /// Re-check Bot-scoped `schedule` against its root's current grant before it acts.
    ///
    /// Returns the mode a new Agent must run in: the stored mode, or the cap's default when the
    /// task stores none. Tasks outside a Bot scope and heartbeats return `None`.
    /// # Errors
    /// Returns `REVOKED` when the grant no longer includes schedules or the task's mode.
    fn authorize(&self, schedule: &Schedule) -> Result<Option<String>, &'static str> {
        let Some(root) = &schedule.bot_scope else {
            return Ok(None);
        };
        let permissions = self.scopes.grant(root).permissions;
        if !permissions.allows("schedule_create", Holder::Subtree) {
            return Err(REVOKED);
        }
        match &schedule.target {
            Target::Agent { .. } => Ok(None),
            Target::NewAgent { config } => permissions
                .schedule_mode(config)
                .map(Some)
                .map_err(|_| REVOKED),
        }
    }
    async fn create_agent(
        &self,
        schedule: &Schedule,
        mut config: Value,
        occurrence: &Occurrence<'_>,
        outcome: &mut Outcome,
    ) -> Result<(), &'static str> {
        let workspace = if let Some(id) = &schedule.workspace_id {
            match self.workspace(id).await {
                Ok(workspace) => workspace,
                Err(error) => {
                    outcome.target_gone = true;
                    return Err(error);
                }
            }
        } else {
            // Version-one tasks retain their original dedicated-Workspace execution until explicitly bound.
            let cwd = config["cwd"]
                .as_str()
                .ok_or("Invalid scheduled directory")?
                .to_owned();
            if !Path::new(&cwd).is_dir() {
                outcome.target_gone = true;
                return Err("Scheduled directory no longer exists");
            }
            let worktree = config["isolation"] == "worktree";
            let (directory, worktrees) = (self.directory.clone(), self.worktrees.clone());
            let prompt = schedule.prompt.clone();
            tokio::task::spawn_blocking(move || {
                let now = chrono::Utc::now().to_rfc3339();
                if worktree {
                    worktrees
                        .lock()
                        .map_err(|_| "Workspace lock failed")?
                        .create(
                            &CreateWorktree {
                                linked_work: None,
                                workspace_id: None,
                                title: None,
                                branch_name: None,
                                base_branch: None,
                                cwd,
                                project_id: None,
                                worktree_slug: None,
                                ref_name: None,
                                action: CreateAction::BranchOff,
                                checkout_source: None,
                                first_agent_prompt: Some(prompt),
                                expects_initial_agent: true,
                                sandbox: None,
                            },
                            &now,
                        )
                        .map(|result| result.workspace)
                        .map_err(|_| "Scheduled worktree creation failed")
                } else {
                    directory
                        .create_workspace(WorkspaceCreation {
                            path: &cwd,
                            title: Some(prompt),
                            project_id: None,
                            workspace_id: None,
                            expects_initial_agent: true,
                            timestamp: &now,
                            sandbox: None,
                        })
                        .map_err(|_| "Scheduled workspace creation failed")
                }
            })
            .await
            .map_err(|_| "Scheduled workspace creation failed")??
        };
        outcome.workspace_id = Some(workspace.workspace_id.clone());
        occurrence
            .progress
            .record(None, outcome.workspace_id.clone())
            .await
            .map_err(|_| "Cannot persist scheduled workspace")?;
        if occurrence.cancel.is_cancelled() {
            return Err("Scheduled run canceled");
        }
        let object = config
            .as_object_mut()
            .ok_or("Invalid agent configuration")?;
        object.remove("archiveOnFinish");
        object.remove("isolation");
        config["cwd"] = json!(workspace.cwd);
        let mut labels = json!({agent_labels::SCHEDULE_ID:schedule.id,
            agent_labels::SCHEDULE_RUN:occurrence.run_id});
        // Bot-scoped Agents receive derived credentials instead of the host token.
        if let Some(root) = &schedule.bot_scope {
            labels[BOT_SCOPE_LABEL] = json!(root);
        }
        // Notifications about the Agent's own permission requests reach the creating conversation.
        if let Some(conversation) = schedule.bot_conversation {
            labels[BOT_CONVERSATION_LABEL] = json!(conversation);
        }
        let created=self.execution.execute("agent.create.request",json!({"config":config,"workspaceId":workspace.workspace_id,"idempotencyKey":occurrence.run_id,"labels":labels})).await.map_err(|_|"Scheduled agent creation failed")?;
        outcome.agent_id = created["agentId"].as_str().map(str::to_owned);
        if outcome.agent_id.is_none() {
            return Err("Scheduled agent creation failed");
        }
        occurrence
            .progress
            .record(outcome.agent_id.clone(), outcome.workspace_id.clone())
            .await
            .map_err(|_| "Cannot persist scheduled agent")?;
        Ok(())
    }
    async fn perform(
        &self,
        schedule: &Schedule,
        occurrence: &Occurrence<'_>,
        outcome: &mut Outcome,
    ) -> Result<(), &'static str> {
        let Occurrence {
            run_id,
            progress,
            cancel,
        } = occurrence;
        if cancel.is_cancelled() {
            return Err("Scheduled run canceled");
        }
        let mode = self.authorize(schedule)?;
        let text = match &schedule.target {
            Target::Agent { agent_id } => {
                if let Some(id) = &schedule.workspace_id {
                    match self.workspace(id).await {
                        Ok(_) => outcome.workspace_id = Some(id.clone()),
                        Err(error) => {
                            outcome.target_gone = true;
                            return Err(error);
                        }
                    }
                }
                let value = self
                    .execution
                    .execute("agent.get.request", json!({"agentId":agent_id}))
                    .await;
                let value = match value {
                    Ok(value) => value,
                    Err(provider::rpc::ErrorCode::AgentNotFound) => {
                        outcome.target_gone = true;
                        return Err("Scheduled agent no longer exists");
                    }
                    Err(_) => return Err("Cannot load scheduled agent"),
                };
                if !available_agent(&value) {
                    outcome.target_gone = true;
                    return Err("Scheduled agent is missing, archived, or read-only");
                }
                if schedule
                    .workspace_id
                    .as_deref()
                    .is_some_and(|id| value["agent"]["workspaceId"].as_str() != Some(id))
                {
                    outcome.target_gone = true;
                    return Err("Scheduled agent no longer belongs to this workspace");
                }
                outcome.agent_id = Some(agent_id.clone());
                progress
                    .record(outcome.agent_id.clone(), outcome.workspace_id.clone())
                    .await
                    .map_err(|_| "Cannot persist scheduled agent")?;
                input_envelope::schedule(
                    &schedule.id,
                    run_id,
                    schedule.name.as_deref(),
                    &schedule.prompt,
                )
            }
            Target::NewAgent { config } => {
                let mut config = config.clone();
                if let Some(mode) = mode {
                    config["modeId"] = json!(mode);
                }
                self.create_agent(schedule, config, occurrence, outcome)
                    .await?;
                // A new Agent's prompt stays bare so a slash command in it still runs.
                schedule.prompt.clone()
            }
        };
        let id = outcome
            .agent_id
            .as_deref()
            .ok_or("Scheduled agent missing")?
            .to_owned();
        let mut request = json!({"agentId":id,"text":text});
        if let Some(failure) = &schedule.quota_failure_id {
            request["quotaFailureId"] = json!(failure);
            request["messageId"] = json!(occurrence.run_id);
            request["activeTurnBehavior"] = json!("idle");
        }
        self.send_and_wait(&id, request, occurrence, outcome).await
    }

    async fn send_and_wait(
        &self,
        id: &str,
        request: Value,
        occurrence: &Occurrence<'_>,
        outcome: &mut Outcome,
    ) -> Result<(), &'static str> {
        if occurrence.cancel.is_cancelled() {
            return Err("Scheduled run canceled");
        }
        let sent = self
            .execution
            .execute("agent.message.send.request", request)
            .await
            .map_err(|_| "Scheduled agent send failed")?;
        if sent["accepted"] != true {
            return Err("Scheduled agent is busy or rejected the prompt");
        }
        outcome.output = finish_turn(
            self.execution.as_ref(),
            id,
            occurrence.run_id,
            occurrence.cancel,
        )
        .await?;
        Ok(())
    }
}

/// What the requests an Agent holds open mean for the scheduled occurrence that started its turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pending {
    /// Nothing waits for a reply.
    None,
    /// Only questions the Agent asked, which the user answers on the Agent.
    Question,
    /// At least one request to approve, which nobody attends a scheduled run to grant.
    Approval,
}

impl Pending {
    /// Classify the requests listed in Agent `snapshot`, under either name of the list.
    fn of(snapshot: &Value) -> Self {
        let mut requests = ["pendingPermissions", "pendingPermissionRequests"]
            .into_iter()
            .filter_map(|list| snapshot[list].as_array())
            .flatten()
            .peekable();
        if requests.peek().is_none() {
            Self::None
        } else if requests.all(|request| request["kind"] == "question") {
            Self::Question
        } else {
            Self::Approval
        }
    }
}

/// Wait until the turn that `run_id` started on Agent `id` ends.
///
/// A question the Agent asks stays open, and the wait goes on, until the user answers it on the
/// Agent: cancelling the turn would withdraw the question before anyone could see it.
///
/// # Returns
///
/// The Agent's final message, when it wrote one.
///
/// # Errors
///
/// Returns the failure to record on the run: `cancel` fired, a wait failed, the Agent waits for
/// an approval (its turn is then cancelled), or the turn failed.
async fn finish_turn(
    execution: &dyn AgentRpc,
    id: &str,
    run_id: &str,
    cancel: &CancellationToken,
) -> Result<Option<String>, &'static str> {
    loop {
        let waited = tokio::select! {
            biased;
            () = cancel.cancelled() => {
                let _ = execution.execute("agent.cancel.request", json!({"agentId":id})).await;
                return Err("Scheduled run canceled");
            }
            result = execution.execute(
                "agent.finish.wait.request",
                json!({"agentId":id,"timeoutMs":FINISH_WAIT_MS}),
            ) => result.map_err(|_| "Scheduled agent wait failed")?,
        };
        match Pending::of(&waited["final"]) {
            Pending::None => {}
            // The turn resumes when the user answers; a wait on such an Agent returns at once.
            Pending::Question => {
                tokio::time::sleep(QUESTION_POLL).await;
                continue;
            }
            Pending::Approval => {
                let _ = execution
                    .execute("agent.cancel.request", json!({"agentId":id}))
                    .await;
                let turn_id = waited["final"]["activeTurn"]["turnId"].as_str();
                if let Err(error) = execution
                    .record_scheduled_approval_failure(id, run_id, turn_id)
                    .await
                {
                    tracing::warn!(
                        ?error,
                        agent_id = id,
                        run_id,
                        "schedule approval notice failed"
                    );
                }
                return Err("Scheduled agent is waiting for permission");
            }
        }
        match waited["status"].as_str() {
            // A timed-out wait already blocked for the full interval; only re-check requests.
            Some("timeout") => {}
            Some("running") => tokio::time::sleep(Duration::from_millis(25)).await,
            Some("idle") => return Ok(waited["lastMessage"].as_str().map(str::to_owned)),
            _ => return Err("Scheduled agent execution failed"),
        }
    }
}

fn available_agent(value: &Value) -> bool {
    value["agent"].is_object()
        && value["agent"]["archivedAt"].is_null()
        && value["agent"]["management"] != "observed"
        && value["agent"]["capabilities"]["supportsMessageSend"] != false
}

#[cfg(test)]
mod tests;
