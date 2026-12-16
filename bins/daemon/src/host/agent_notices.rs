//! Notices that wake a waiting agent when a target agent ends a turn or needs approval.
//!
//! Committed attention (`finished`, `error`, `permission`), stopped turns and the deletion of a
//! target are offered to every waiter registered on it under its waiters label; a scan every
//! second offers archived targets, and the start-up and lag rescans requeue the current state of
//! settled targets. Waiters whose notices are due are delivered to in [`deliver`], which holds a
//! notice back while its target has not really finished for that waiter: it still waits on
//! another Agent, or on the waiter itself around a cycle (see [`cycle`]). Nothing here is
//! persisted: the registrations live in the target's labels, so the notice of a deleted target
//! does not survive a restart.

mod cycle;
mod deliver;
mod inbox;
mod text;

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use domain::agent_runtime::registry::AgentRuntimeRegistry;
use domain::agent_runtime::{AgentAttentionReason, PersistedAgentRuntimeRecord, labels};
use domain::session::protocol::SessionEventKind;
use model::agent_wait::{Observed, WaitObserver};
use model::session::{AgentDeleted, AgentStopped, SessionEvents};
use model::storage::daemon_config::DaemonConfigStore;
use provider::rpc::ErrorCode;
use provider::service::agent_execution::AgentExecution;
use serde_json::Value;
use tokio::sync::broadcast::{self, error::RecvError};

use crate::host::follow::idle;
use deliver::Execution;
use inbox::{Inbox, Kind, Notice};

/// Interval of the archived-target scan and of the delivery retry.
const SCAN: Duration = Duration::from_secs(1);
/// Daemon configuration field that turns waiter notifications off; absent means on.
const SETTING: &str = "agentWaitNotifications";
/// Most parent links followed from a native subagent to the managed Agent that holds it.
const MAX_DEPTH: usize = 16;

/// Start turning the status changes of waited-for Agents into notices for their waiters.
///
/// # Arguments
///
/// * `events` - Session events carrying committed attention and stopped turns
/// * `agents` - The Agent registry, read for targets, waiters and their labels
/// * `execution` - Delivers the notices and removes registrations
/// * `config` - Daemon configuration; no notice is produced while it turns them off
///
/// # Returns
///
/// The port through which Agent reads report what a waiter has already seen.
///
/// # Panics
///
/// Panics when called outside a Tokio runtime.
pub(super) fn spawn(
    events: &SessionEvents,
    agents: Arc<dyn AgentRuntimeRegistry>,
    execution: AgentExecution,
    config: Arc<dyn DaemonConfigStore>,
) -> Arc<dyn WaitObserver> {
    start(events, agents, Arc::new(execution), config)
}

/// [`spawn`] over any [`Execution`].
fn start(
    events: &SessionEvents,
    agents: Arc<dyn AgentRuntimeRegistry>,
    execution: Arc<dyn Execution>,
    config: Arc<dyn DaemonConfigStore>,
) -> Arc<dyn WaitObserver> {
    let attention = events.subscribe_committed_attention();
    let stopped = events.subscribe_agent_stopped();
    let deleted = events.subscribe_agent_deleted();
    let notices = Arc::new(Notices {
        state: Mutex::default(),
        agents,
        execution,
        config,
    });
    tokio::spawn(run(notices.clone(), attention, stopped, deleted));
    Arc::new(Observer {
        notices,
        runtime: tokio::runtime::Handle::current(),
    })
}

/// In-memory state of the notices.
#[derive(Debug, Default)]
struct State {
    inbox: Inbox,
    /// Waiters whose last admitted notice turn has not ended yet.
    notice_turns: HashSet<String>,
    /// Waiters whose deliveries failed since the last admitted one; each is warned about once.
    failing: HashSet<String>,
    /// Archived targets, with their archive time, that a scan already offered.
    archived: HashSet<(String, String)>,
    /// The last record of each deleted target whose notice still waits to be delivered.
    deleted: HashMap<String, Arc<PersistedAgentRuntimeRecord>>,
}

/// The notice component shared by its event loop and its [`WaitObserver`].
#[derive(Debug)]
struct Notices {
    state: Mutex<State>,
    agents: Arc<dyn AgentRuntimeRegistry>,
    execution: Arc<dyn Execution>,
    config: Arc<dyn DaemonConfigStore>,
}

/// What a scan of the registry looks at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Scan {
    /// Archived targets and waiters that are archived or gone.
    Archived,
    /// Also the current state of every settled or approval-waiting target, as at start-up.
    Full,
}

/// Rescan, then offer every committed event and deliver due notices until the events close.
async fn run(
    notices: Arc<Notices>,
    mut attention: broadcast::Receiver<(SessionEventKind, Value)>,
    mut stopped: broadcast::Receiver<AgentStopped>,
    mut deleted: broadcast::Receiver<AgentDeleted>,
) {
    notices.scan(Scan::Full).await;
    let mut ticks = tokio::time::interval(SCAN);
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            event = attention.recv() => match event {
                Ok((SessionEventKind::AgentAttention, payload)) => {
                    notices.attention(&payload).await;
                }
                Ok(_) => continue,
                Err(RecvError::Lagged(count)) => {
                    tracing::warn!(count, "agent notice attention feed lagged; rescanning Agents");
                    notices.scan(Scan::Full).await;
                }
                Err(RecvError::Closed) => break,
            },
            event = stopped.recv() => match event {
                Ok(event) => notices.stopped(&event).await,
                Err(RecvError::Lagged(count)) => {
                    tracing::warn!(count, "agent notice stop feed lagged; rescanning Agents");
                    notices.scan(Scan::Full).await;
                }
                Err(RecvError::Closed) => break,
            },
            event = deleted.recv() => match event {
                Ok(event) => notices.deleted(&event).await,
                // A deleted target left no record to rescan: its waiters are not told.
                Err(RecvError::Lagged(count)) => {
                    tracing::warn!(count, "agent notice delete feed lagged; deletes went untold");
                }
                Err(RecvError::Closed) => break,
            },
            _ = ticks.tick() => notices.scan(Scan::Archived).await,
        }
        notices.deliver_due().await;
    }
}

/// The current instant on the Tokio clock, which tests pause.
fn now() -> Instant {
    tokio::time::Instant::now().into_std()
}

impl Notices {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The current record of Agent `id`.
    ///
    /// # Errors
    ///
    /// Returns `AgentIo` when the registry cannot be read.
    async fn record(
        &self,
        id: &str,
    ) -> Result<Option<Arc<PersistedAgentRuntimeRecord>>, ErrorCode> {
        let registry = self.agents.clone();
        let id = id.to_owned();
        tokio::task::spawn_blocking(move || registry.get_shared(&id))
            .await
            .map_err(|_| ErrorCode::AgentIo)?
            .map_err(|_| ErrorCode::AgentIo)
    }

    /// Offer one committed attention event of a target and end the turn of its Agent.
    async fn attention(&self, payload: &Value) {
        let kind = match payload["reason"].as_str() {
            Some("finished") => Kind::Finished,
            Some("error") => Kind::Error,
            Some("permission") => Kind::Permission,
            _ => return,
        };
        let (Some(id), Some(at)) = (payload["agentId"].as_str(), payload["timestamp"].as_str())
        else {
            return;
        };
        if kind != Kind::Permission {
            self.turn_ended(id, kind == Kind::Error);
        }
        match self.record(id).await {
            Ok(Some(record)) => self.enqueue(&record, kind, at).await,
            Ok(None) => {}
            Err(_) => tracing::warn!(agent = id, "cannot read the Agent of an attention event"),
        }
    }

    /// Offer one stopped turn of a target and end the turn of its Agent.
    async fn stopped(&self, event: &AgentStopped) {
        self.turn_ended(&event.agent_id, false);
        match self.record(&event.agent_id).await {
            Ok(Some(record)) => self.enqueue(&record, Kind::Stopped, &event.at).await,
            Ok(None) => {}
            Err(_) => tracing::warn!(agent = event.agent_id, "cannot read a stopped Agent"),
        }
    }

    /// Offer the deletion of a target to the waiters its last record names, keeping that record
    /// for the notice text until the notice is delivered or dropped.
    async fn deleted(&self, event: &AgentDeleted) {
        let record = &event.record;
        if labels::waiters(&record.labels).is_empty() {
            return;
        }
        self.lock()
            .deleted
            .insert(record.id.clone(), record.clone());
        self.enqueue(record, Kind::Deleted, &event.at).await;
    }

    /// Note that a turn of Agent `id` ended, telling whether it was a notice turn.
    fn turn_ended(&self, id: &str, failed: bool) {
        let mut state = self.lock();
        let notice_turn = state.notice_turns.remove(id);
        state.inbox.turn_ended(id, failed, notice_turn);
    }

    /// Offer a `kind` notice of time `at` about `record` to each of its waiters.
    ///
    /// Records of schedule runs are skipped; of a native subagent only an approval request
    /// notifies, the waiters of the nearest managed Agent above it. Keep in step with
    /// `never_notifies` in the provider runtime's `agent_execution/waiters.rs`, which refuses to
    /// register waiters on the same records.
    async fn enqueue(&self, record: &Arc<PersistedAgentRuntimeRecord>, kind: Kind, at: &str) {
        if self.turned_off() || record.labels.contains_key(labels::SCHEDULE_RUN) {
            return;
        }
        let owner = if record.observation.is_some() {
            if kind != Kind::Permission {
                return;
            }
            match self.managed_owner(record).await {
                Some(owner) if !owner.labels.contains_key(labels::SCHEDULE_RUN) => owner,
                _ => return,
            }
        } else {
            record.clone()
        };
        let waiters = labels::waiters(&owner.labels);
        if waiters.is_empty() {
            return;
        }
        let notice = Notice {
            target: record.id.clone(),
            kind,
            at: at.to_owned(),
        };
        let now = now();
        let mut state = self.lock();
        for waiter in &waiters {
            for dropped in state.inbox.offer(waiter, notice.clone(), now) {
                tracing::warn!(
                    waiter,
                    target = dropped.target,
                    "too many pending agent notices; dropped the oldest"
                );
            }
        }
    }

    /// The nearest managed Agent above native subagent `record`, following parent labels.
    async fn managed_owner(
        &self,
        record: &PersistedAgentRuntimeRecord,
    ) -> Option<Arc<PersistedAgentRuntimeRecord>> {
        let mut parent = record.labels.get(labels::PARENT_AGENT_ID)?.clone();
        for _ in 0..MAX_DEPTH {
            let current = self.record(&parent).await.ok()??;
            if current.observation.is_none() {
                return Some(current);
            }
            parent.clone_from(current.labels.get(labels::PARENT_AGENT_ID)?);
        }
        None
    }

    /// Whether the configuration turns waiter notifications off.
    fn turned_off(&self) -> bool {
        self.config
            .get()
            .is_ok_and(|config| config[SETTING] == false)
    }

    /// Scan the registry: forget waiters that are archived or gone and release their
    /// registrations, offer archived targets once, and with [`Scan::Full`] forget which turns
    /// were notice turns and requeue the current state of settled and approval-waiting targets.
    async fn scan(&self, scope: Scan) {
        let registry = self.agents.clone();
        let Ok(Ok(records)) = tokio::task::spawn_blocking(move || registry.snapshot()).await else {
            tracing::warn!("cannot read Agents to scan their waiters");
            return;
        };
        let live: HashMap<&str, bool> = records
            .iter()
            .map(|record| (record.id.as_str(), record.archived_at.is_none()))
            .collect();
        let is_live = |id: &str| live.get(id).copied().unwrap_or(false);
        let mut releases = Vec::new();
        let mut offers = Vec::new();
        {
            let mut state = self.lock();
            if scope == Scan::Full {
                // A notice turn whose end was in the lost events would judge a later turn.
                state.notice_turns.clear();
            }
            let gone: Vec<String> = state
                .inbox
                .waiters()
                .filter(|waiter| !is_live(waiter))
                .map(str::to_owned)
                .collect();
            for waiter in &gone {
                state.inbox.forget(waiter);
                state.notice_turns.remove(waiter);
                state.failing.remove(waiter);
            }
            let mut archived = HashSet::new();
            for record in records.iter() {
                let waiters = labels::waiters(&record.labels);
                releases.extend(
                    waiters
                        .iter()
                        .filter(|waiter| !is_live(waiter))
                        .map(|waiter| (record.id.clone(), waiter.clone())),
                );
                let Some((kind, at)) = scanned(record, scope) else {
                    continue;
                };
                if kind == Kind::Archived {
                    if waiters.is_empty() {
                        continue;
                    }
                    let key = (record.id.clone(), at.to_owned());
                    let fresh = !state.archived.contains(&key);
                    archived.insert(key);
                    if !fresh {
                        continue;
                    }
                } else if waiters.is_empty()
                    && !(kind == Kind::Permission && record.observation.is_some())
                {
                    continue;
                }
                offers.push((record.clone(), kind, at.to_owned()));
            }
            state.archived = archived;
            let State { inbox, deleted, .. } = &mut *state;
            deleted.retain(|target, _| inbox.tells(target, Kind::Deleted));
        }
        for (target, waiter) in releases {
            self.release(&target, &waiter).await;
        }
        for (record, kind, at) in offers {
            self.enqueue(&record, kind, &at).await;
        }
    }

    /// Remove `waiter` from the waiters of `target`, logging a failure.
    async fn release(&self, target: &str, waiter: &str) {
        if let Err(error) = self.execution.release_waiter(target, waiter).await {
            tracing::warn!(?error, target, waiter, "cannot remove an Agent waiter");
        }
    }

    /// Remove `waiter`, which read `target` settled, from the waiters of `target` unless the
    /// target is in a turn again or has input that waits to run, logging a failure. The read
    /// may report after `waiter` prompted `target` and registered for the turn that follows.
    async fn release_settled(&self, target: &str, waiter: &str) {
        if let Err(error) = self.execution.release_settled_waiter(target, waiter).await {
            tracing::warn!(?error, target, waiter, "cannot remove an Agent waiter");
        }
    }
}

/// The notice a scan offers about `record`: its archiving, and with [`Scan::Full`] the approval
/// it waits for or the end of its last turn. `None` for a running target.
fn scanned(record: &PersistedAgentRuntimeRecord, scope: Scan) -> Option<(Kind, &str)> {
    if let Some(at) = record.archived_at.as_deref().filter(|at| !at.is_empty()) {
        return Some((Kind::Archived, at));
    }
    if scope == Scan::Archived {
        return None;
    }
    let attention = record
        .attention_timestamp
        .as_deref()
        .filter(|at| !at.is_empty());
    let settled = idle(record.last_status);
    match (record.attention_reason, attention) {
        (Some(AgentAttentionReason::Permission), Some(at)) => Some((Kind::Permission, at)),
        _ if !settled => None,
        (Some(AgentAttentionReason::Finished), Some(at)) => Some((Kind::Finished, at)),
        (Some(AgentAttentionReason::Error), Some(at)) => Some((Kind::Error, at)),
        _ => Some((
            Kind::Stopped,
            record
                .last_activity_at
                .as_deref()
                .unwrap_or(&record.updated_at),
        )),
    }
}

/// The [`WaitObserver`] the Agent reads report to.
#[derive(Debug)]
struct Observer {
    notices: Arc<Notices>,
    runtime: tokio::runtime::Handle,
}

impl WaitObserver for Observer {
    fn observed(&self, waiter: &str, target: &str, seen: Observed) {
        match seen {
            Observed::Terminal => {
                self.notices.lock().inbox.observed_terminal(waiter, target);
                let notices = self.notices.clone();
                let (target, waiter) = (target.to_owned(), waiter.to_owned());
                self.runtime
                    .spawn(async move { notices.release_settled(&target, &waiter).await });
            }
            Observed::Permission { at } => {
                self.notices
                    .lock()
                    .inbox
                    .observed_permission(waiter, target, &at);
            }
        }
    }
}

#[cfg(test)]
mod tests;
