//! Provider worker request decoding and response projections.

mod bot;
mod controls;
mod native_sessions;
mod placement;
pub(crate) mod preset_selection;
mod resume;
mod scheduling;
mod side_questions;
mod voice;
/// Initial Agent validation and placement for the composite Workspace creation operation.
pub mod workspace_creation;
mod worktrees;

#[cfg(test)]
mod tests;

use domain::agent_runtime::registry::AgentRuntimeRegistry;
use domain::agent_runtime::{PersistedAgentRuntimeRecord, labels};
use domain::creation::protocol::Phase;
use model::workspace::registry::{ProjectRegistry, WorkspaceRegistry};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::protocol::agent_execution::{
    ActiveTurnBehavior, CancelRequest, CreateRequest, QueueUpdateRequest, ResumeRequest,
    SESSION_CONFIG_FIELDS, SendRequest,
};
use crate::protocol::agent_lifecycle::AgentIdRequest;
use crate::rpc::ErrorCode;
use crate::service::agent_execution::operation::Operation;
use crate::service::agent_execution::waiters::Delivery;
use crate::service::agent_manager::ownership::RUNTIME_OVERLAY_FIELDS;
use crate::service::agent_manager::{AgentManager, AgentManagerError, AgentRegistration};
use crate::service::agent_runtime::{AgentRuntimeDirectory, PARENT_AGENT_ID_LABEL};
use crate::service::presets::Request as Preset;
use crate::service::provider_catalog::Query;
use crate::support::rpc::decode;
use provider_core::ports::agent_session::AgentSessionSpec;

pub(crate) struct ExecutionState {
    pub(crate) manager: AgentManager,
    pub(crate) preset_lookups: Vec<preset_selection::Pending>,
    pub(crate) pending_voices: Vec<crate::service::agent_execution::voice::Pending>,
    pub(crate) pending_creations: Vec<crate::service::agent_execution::voice::PendingCreation>,
    pub(crate) pending_preparations:
        Vec<crate::service::agent_execution::voice::PendingPreparation>,
    pub(crate) child_controls: std::collections::BTreeMap<(String, String), DeferredChildControl>,
    pub(crate) message_observers:
        std::collections::BTreeMap<String, tokio::sync::watch::Receiver<Option<String>>>,
    /// What the last complete publication was based on; `None` forces the next one.
    pub(crate) observed: Option<scheduling::Observed>,
    pub(crate) owners: crate::service::agent_manager::ownership::Owners,
    pub(crate) directory: AgentRuntimeDirectory,
    pub(crate) registry: std::sync::Arc<dyn AgentRuntimeRegistry>,
    pub(crate) workspaces: std::sync::Arc<dyn WorkspaceRegistry>,
    pub(crate) projects: std::sync::Arc<dyn ProjectRegistry>,
    pub(crate) import_directory:
        Option<std::sync::Arc<dyn model::workspace::lifecycle::WorkspaceDirectory>>,
    pub(crate) workspace_automation:
        Option<std::sync::Arc<dyn model::workspace::lifecycle::WorkspaceSetup>>,
}

pub(crate) type Reply = tokio::sync::oneshot::Sender<Result<Value, ErrorCode>>;

pub(crate) struct DeferredChildControl {
    parent_agent_id: String,
    child_agent_id: String,
    started: std::time::Instant,
    reply: Reply,
}

impl ExecutionState {
    /// Admit a child operation and retain the response while the parent lane keeps polling.
    pub(crate) fn defer_child_control(&mut self, method: Operation, params: Value, reply: Reply) {
        let dispatched = match self.start_child_control(method, params) {
            Ok(dispatched) => dispatched,
            Err(error) => {
                let _ = reply.send(Err(error));
                return;
            }
        };
        let key = (dispatched.parent_agent_id.clone(), dispatched.receipt.token);
        if self.child_controls.contains_key(&key) {
            let _ = reply.send(Err(ErrorCode::AgentIo));
            return;
        }
        self.child_controls.insert(
            key,
            DeferredChildControl {
                parent_agent_id: dispatched.parent_agent_id,
                child_agent_id: dispatched.child_agent_id,
                started: std::time::Instant::now(),
                reply,
            },
        );
    }

    /// Settle native outcomes, or fail uncertain after the owner closes or the bound expires.
    pub(crate) fn settle_child_controls(&mut self) {
        for (parent, token, outcome) in self.manager.take_completed_child_controls() {
            if let Some(parked) = self.child_controls.remove(&(parent, token)) {
                let result = controls::child_control_receipt(
                    &parked.parent_agent_id,
                    &parked.child_agent_id,
                    &outcome,
                );
                let _ = parked.reply.send(result);
            }
        }
        let expired = self
            .child_controls
            .iter()
            .filter(|(_, pending)| {
                self.manager
                    .live_snapshot(&pending.parent_agent_id)
                    .is_none()
                    || pending.started.elapsed() >= std::time::Duration::from_secs(120)
            })
            .map(|(token, _)| token.clone())
            .collect::<Vec<_>>();
        for key in expired {
            if let Some(pending) = self.child_controls.remove(&key) {
                self.manager
                    .forget_child_control(&pending.parent_agent_id, &key.1);
                let _ = pending.reply.send(Err(ErrorCode::AgentIo));
            }
        }
    }
}

impl ExecutionState {
    /// Refuse to drive an observed Agent: only reads, metadata updates and archive reach one.
    fn guard_observed_request(&self, method: Operation, params: &Value) -> Result<(), ErrorCode> {
        if matches!(method, Operation::Commands | Operation::CommandsV2)
            && params.get("draftConfig").is_some()
        {
            return Ok(());
        }
        if let Some(id) = params["agentId"].as_str()
            && !matches!(
                method,
                Operation::Create
                    | Operation::Get
                    | Operation::Statistics
                    | Operation::Update
                    | Operation::Archive
                    | Operation::ClearAttention
                    | Operation::Timeline
                    | Operation::SearchTimeline
                    | Operation::Prompts
            )
        {
            let id = self.resolve(id)?;
            if self
                .registry
                .get(&id)
                .map_err(|_| ErrorCode::AgentIo)?
                .is_some_and(|record| record.observation.is_some())
            {
                return Err(ErrorCode::UnsupportedCapability);
            }
        }
        Ok(())
    }

    pub(crate) async fn execute(
        &mut self,
        method: Operation,
        params: Value,
    ) -> Result<Value, ErrorCode> {
        self.guard_observed_request(method, &params)?;
        match method {
            Operation::ChildGuide | Operation::ChildStop => Err(ErrorCode::AgentIo),
            Operation::UnifiedSubagents => self.unified_subagents(params).await,
            Operation::Bot => Box::pin(self.bot(params)).await,
            Operation::WorkspaceCreate => Box::pin(self.create_workspace_agent(params)).await,
            Operation::RetireWorkspaces => self.retire_workspaces(params).await,
            Operation::PrepareDirectory => self.prepare_agent_directory(params),
            Operation::ResolveIdentities => self.resolve_identities(&params),
            Operation::List if params.get("sync").is_some_and(|sync| !sync.is_null()) => {
                self.synchronized_agents(params)
            }
            Operation::VoiceSend => self.voice_send(params).await,
            Operation::VoiceStatus | Operation::VoiceCancel => {
                self.voice_turn(method, params).await
            }
            Operation::Rewind => self.rewind(params).await,
            Operation::Commands | Operation::CommandsV2 => self.commands(method, params).await,
            Operation::Permission => self.permission(params).await,
            Operation::Subagents | Operation::ChildTimeline => self.subagents(method, params).await,
            Operation::Connection => self.model_connections(params).await,
            Operation::Diagnostic => self.diagnostic(params).await,
            Operation::McpServers => self.mcp_servers(params).await,
            Operation::PresetDescribe => self.presets(Preset::Describe, &params).await,
            Operation::PresetList => self.presets(Preset::List, &params).await,
            Operation::PresetSave => self.presets(Preset::Save, &params).await,
            Operation::PresetDelete => self.presets(Preset::Delete, &params).await,
            Operation::Usage => self.usage(params).await,
            Operation::UsageGet => self.usage_get(params).await,
            Operation::Statistics => self.statistics(&params),
            Operation::UsageLedger => self.usage_ledger(params).await,
            Operation::RecentSessions => self.recent_sessions(params).await,
            Operation::SessionPreview => self.session_preview(params).await,
            Operation::Import => self.import(params).await,
            Operation::Refresh => self.refresh(params).await,
            Operation::ForkContext => self.fork_context(params).await,
            Operation::SideAsk
            | Operation::SideCancel
            | Operation::SideHistory
            | Operation::SideTransfer => self.side_operation(method, params).await,
            Operation::Create => Box::pin(self.create(params)).await,
            Operation::Available => self.read_providers(Query::Available, params).await,
            Operation::KnownAvailable => self.read_providers(Query::KnownAvailable, params).await,
            Operation::Models => self.read_providers(Query::Models, params).await,
            Operation::Modes => self.read_providers(Query::Modes, params).await,
            Operation::Features => self.read_providers(Query::Features, params).await,
            Operation::Snapshot => self.read_providers(Query::Snapshot, params).await,
            Operation::RefreshSnapshot => self.read_providers(Query::RefreshSnapshot, params).await,
            Operation::Timeline => self.timeline_get(params).await,
            Operation::SearchTimeline => self.timeline_search(params).await,
            Operation::Prompts => self.timeline_prompts(params).await,
            Operation::AppendTimeline => self.timeline_append(params).await,
            Operation::Resume => self.resume(params).await,
            Operation::Send => self.send(params).await,
            Operation::QueueUpdate => self.queue_update(params).await,
            Operation::ModelPresetContext => self.model_preset_context(&params).await,
            Operation::Model => self.configure("modelId", &params).await,
            Operation::Thinking => self.configure("thinkingOptionId", &params).await,
            Operation::Configure => self.configure("config", &params).await,
            Operation::Mode => self.configure("modeId", &params).await,
            Operation::Feature => self.configure("value", &params).await,
            Operation::Cancel => self.cancel(params).await,
            Operation::Wait => {
                let request: AgentIdRequest = decode(params)?;
                let id = self.resolve(&request.agent_id)?;
                self.wait_result(&id)
            }
            Operation::Realtime | Operation::Wake | Operation::ModelPreset => {
                Err(ErrorCode::MethodNotFound)
            }
            Operation::Get
            | Operation::List
            | Operation::History
            | Operation::Update
            | Operation::Archive
            | Operation::Delete
            | Operation::Detach
            | Operation::ClearAttention
            | Operation::CloseItems => {
                let deleting = self.record_to_delete(method, &params);
                let result =
                    super::agent_runtime::execute(&mut self.directory, method.as_str(), params);
                if let (Some(record), Ok(_)) = (deleting, &result) {
                    let at = crate::support::time::now_timestamp();
                    self.manager.events().publish_agent_deleted(record, &at);
                }
                // Archive may cascade and can partially succeed. Reconcile even on RPC failure.
                self.manager
                    .reconcile()
                    .await
                    .map_err(|error| map_manager(&error))?;
                let mut value = result?;
                self.decorate(&mut value)?;
                Ok(value)
            }
        }
    }

    /// The record a delete request is about to remove, read while it still exists: the delete
    /// leaves nothing to tell the Agent's waiters from.
    fn record_to_delete(
        &self,
        method: Operation,
        params: &Value,
    ) -> Option<std::sync::Arc<PersistedAgentRuntimeRecord>> {
        if method != Operation::Delete {
            return None;
        }
        self.registry
            .get_shared(params["agentId"].as_str()?)
            .ok()
            .flatten()
    }

    async fn cancel(&mut self, params: Value) -> Result<Value, ErrorCode> {
        only(&params, &["agentId", "keepQueue"])?;
        let request: CancelRequest = decode(params)?;
        let id = self.resolve(&request.agent_id)?;
        self.manager
            .cancel_with_options(&id, request.keep_queue)
            .await
            .map_err(|error| map_manager(&error))?;
        Ok(json!({"agentId":id,"agent":self.snapshot(&id)?,"error":null}))
    }

    async fn queue_update(&mut self, params: Value) -> Result<Value, ErrorCode> {
        only(&params, &["agentId", "messageId", "action", "text"])?;
        let request: QueueUpdateRequest = decode(params)?;
        let id = self.resolve(&request.agent_id)?;
        self.active_workspace(&id)?;
        let outcome = self.manager.update_queue(&id, request).await?;
        let mut response = json!({
            "agentId": id,
            "accepted": outcome.accepted,
            "error": outcome.error,
            "queue": outcome.queue,
        });
        if let Some(code) = outcome.code {
            response["code"] = json!(code);
        }
        Ok(response)
    }

    fn resolve_identities(&self, params: &Value) -> Result<Value, ErrorCode> {
        only(params, &["agentIds"])?;
        let ids: Vec<String> = decode(params["agentIds"].clone())?;
        if ids.len() > 32 {
            return Err(ErrorCode::InvalidMessage);
        }
        let ids = ids
            .iter()
            .map(|id| self.resolve_for(Operation::Timeline, id))
            .collect::<Result<std::collections::BTreeSet<_>, _>>()?;
        Ok(json!(ids))
    }

    async fn retire_workspaces(&mut self, params: Value) -> Result<Value, ErrorCode> {
        let workspaces: Vec<String> = decode(params)?;
        let archived = self
            .manager
            .archive_workspace_agents(&workspaces)
            .map_err(|error| map_manager(&error))?;
        self.manager
            .reconcile()
            .await
            .map_err(|error| map_manager(&error))?;
        Ok(json!(archived))
    }

    fn prepare_agent_directory(&self, params: Value) -> Result<Value, ErrorCode> {
        let mut listing = super::agent_runtime::listing::prepare(&self.directory, decode(params)?)?;
        for entry in &mut listing.entries {
            self.decorate(entry)?;
        }
        let projected: std::collections::BTreeMap<_, _> = listing
            .entries
            .iter()
            .filter_map(|entry| entry["agent"]["id"].as_str().map(|id| (id, entry)))
            .collect();
        if let Some(entries) = listing.response["entries"].as_array_mut() {
            for entry in entries {
                if let Some(projected) = entry["agent"]["id"]
                    .as_str()
                    .and_then(|id| projected.get(id))
                {
                    *entry = (*projected).clone();
                }
            }
        }
        listing.finish(&self.directory)
    }

    fn synchronized_agents(&self, params: Value) -> Result<Value, ErrorCode> {
        let request: crate::protocol::agent_lifecycle::AgentListRequest = decode(params)?;
        if request.subscribe.is_some() {
            return Err(ErrorCode::UnsupportedCapability);
        }
        let cursor = request.sync.clone().unwrap_or_default();
        let include_observed = request.include_observed;
        let mut value = super::agent_runtime::sync_snapshot(&self.directory, request)?;
        self.decorate(&mut value)?;
        super::agent_runtime::synchronize(&self.directory, value, &cursor, include_observed)
    }

    /// Whether an opted-in page can use committed history without owning native hydration.
    /// Returns request, identity or storage errors; unfinished native replacement stays strict.
    pub(crate) fn can_read_cached_timeline(
        &self,
        method: Operation,
        params: &Value,
    ) -> Result<bool, ErrorCode> {
        if method != Operation::Timeline || params["allowCached"] != true {
            return Ok(false);
        }
        let request: crate::protocol::timeline::FetchRequest = decode(params.clone())?;
        Ok(self.manager.can_read_cached_timeline(&request.agent_id)?)
    }

    async fn timeline_scope(
        &mut self,
        id: &str,
        method: Operation,
        params: &Value,
    ) -> Result<String, ErrorCode> {
        let record = self.record(id)?;
        let scope = record.observation.as_ref().map_or_else(
            || id.to_owned(),
            crate::service::agent_manager::observed::scope,
        );
        if record.observation.is_some() {
            if method == Operation::AppendTimeline {
                return Err(ErrorCode::UnsupportedCapability);
            }
            if !self.manager.history_loaded(id) && !self.can_read_cached_timeline(method, params)? {
                self.manager.load_observed(id).await?;
            }
        }
        // A queued warm read may run after rewind invalidates the shared hydration marker.
        // Readers still use the committed projection; only the owner may start native hydration.
        if self.manager.owns_runtime(id)
            && !(matches!(
                method,
                Operation::Timeline | Operation::Prompts | Operation::AppendTimeline
            ) && self.manager.pages_history(&record))
        {
            self.manager.load_timeline(id).await?;
        }
        Ok(scope)
    }

    /// Resolve the requested Agent, prepare its committed timeline scope and return the store.
    async fn timeline_target(
        &mut self,
        method: Operation,
        params: &Value,
    ) -> Result<(String, String, crate::storage::timeline::Timeline), ErrorCode> {
        let identifier = params["agentId"]
            .as_str()
            .ok_or(ErrorCode::InvalidMessage)?;
        let id = self.resolve_for(method, identifier)?;
        let scope = self.timeline_scope(&id, method, params).await?;
        let timeline = self
            .manager
            .timeline()
            .ok_or(ErrorCode::UnsupportedCapability)?;
        Ok((id, scope, timeline))
    }

    async fn timeline_get(&mut self, params: Value) -> Result<Value, ErrorCode> {
        let (id, scope, timeline) = self.timeline_target(Operation::Timeline, &params).await?;
        let mut request: crate::protocol::timeline::FetchRequest = decode(params)?;
        request.agent_id.clone_from(&id);
        let verified = self.manager.prepare_page(&request).await?;
        let history_needs_refresh = request
            .allow_cached
            .filter(|allowed| *allowed)
            .map(|_| !verified);
        super::timeline::fetch_stored(
            &request,
            &timeline,
            &scope,
            &self.snapshot(&id)?,
            history_needs_refresh,
        )
        .map_err(Into::into)
    }

    async fn timeline_search(&mut self, params: Value) -> Result<Value, ErrorCode> {
        let (id, scope, timeline) = self
            .timeline_target(Operation::SearchTimeline, &params)
            .await?;
        let mut request: crate::protocol::timeline::SearchRequest = decode(params)?;
        request.agent_id = id;
        let (epoch, rows) = timeline.read(&scope)?;
        super::timeline::search(&request, &epoch, &rows).map_err(Into::into)
    }

    async fn timeline_prompts(&mut self, params: Value) -> Result<Value, ErrorCode> {
        let (id, scope, timeline) = self.timeline_target(Operation::Prompts, &params).await?;
        only(&params, &["agentId"])?;
        // The web outline asks automatically on open. It must never force a native replay.
        let (epoch, rows) = timeline.prompt_rows(&scope)?;
        super::timeline::prompts(&id, &epoch, &rows).map_err(Into::into)
    }

    async fn timeline_append(&mut self, params: Value) -> Result<Value, ErrorCode> {
        let plugin = params
            .get("plugin")
            .and_then(Value::as_str)
            .map(str::to_owned);
        let params = params["request"].clone();
        let (id, _, timeline) = self
            .timeline_target(Operation::AppendTimeline, &params)
            .await?;
        let plugin = plugin.ok_or(ErrorCode::UnsupportedCapability)?;
        let request: crate::protocol::timeline::AppendRequest = decode(params)?;
        if request.item.r#type != "plugin"
            || request.item.version == 0
            || !model::valid_id(&request.item.id)
            || !model::valid_id(&request.item.kind)
            || serde_json::to_vec(&request.item.data)
                .map_err(|_| ErrorCode::InvalidMessage)?
                .len()
                > 65536
        {
            return Err(ErrorCode::InvalidMessage);
        }
        let key = format!("plugin:{plugin}:{}", request.item.id);
        let mut item = serde_json::to_value(request.item).map_err(|_| ErrorCode::InvalidMessage)?;
        item["pluginId"] = json!(plugin);
        let entry = provider_core::protocol::timeline::NativeItem {
            key,
            turn_id: None,
            timestamp: chrono::Utc::now().to_rfc3339(),
            item,
        };
        let provider = self.record(&id)?.provider;
        let (epoch, positions) = timeline.append(&id, &provider, &[entry])?;
        Ok(json!({"epoch":epoch,"seq":positions.first()}))
    }

    async fn create(&mut self, params: Value) -> Result<Value, ErrorCode> {
        let (mut request, prompt, intent) = parse_creation(params)?;
        self.manager
            .validate_provider(&request.config.provider)
            .map_err(|error| map_manager(&error))?;
        if let Some(id) = &request.agent_id {
            Uuid::parse_str(id).map_err(|_| ErrorCode::InvalidMessage)?;
            if self
                .registry
                .get(id)
                .map_err(|_| ErrorCode::AgentIo)?
                .is_some_and(|record| record.internal)
            {
                return Err(ErrorCode::AgentNotFound);
            }
        }
        let key = request
            .idempotency_key
            .take()
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let creations = self.manager.creations();
        let mut admission =
            creations.begin(domain::creation::protocol::Kind::Agent, &key, intent)?;
        if !admission.execute {
            if prompt.is_none() {
                admission.snapshot = self.resume_saved_creation(&request, admission.snapshot)?;
            }
            if admission.snapshot.phase == Phase::Completed
                && let Some(id) = &admission.snapshot.agent_id
                && !self
                    .directory
                    .contains_identity(id)
                    .map_err(|_| ErrorCode::AgentIo)?
            {
                return Err(ErrorCode::AgentNotFound);
            }
            let mut replayed = json!({"agentId":admission.snapshot.agent_id,"agent":admission.snapshot.agent,"error":admission.snapshot.error,"creation":admission.snapshot});
            // A replay reports the caller's registration as it is now, which is `false` once
            // the daemon has delivered the notice and released it.
            if request.notify_caller.is_some() {
                replayed["notifies"] = json!(match (
                    &admission.snapshot.agent_id,
                    &request.caller_agent_id
                ) {
                    (Some(id), Some(caller)) => self.is_waiting(id, caller)?,
                    _ => false,
                });
            }
            return Ok(replayed);
        }
        if let Some(id) = &admission.snapshot.agent_id
            && self
                .directory
                .contains_identity(id)
                .map_err(|_| ErrorCode::AgentIo)?
        {
            creations.advance(
                &admission.snapshot,
                Phase::Failed,
                None,
                Some("Agent ID is already in use".into()),
            )?;
            return Err(ErrorCode::IdempotencyConflict);
        }
        if request.model_preset.is_some() && worktrees::intent(&request)?.is_some() {
            let source = placement::directory(&request.config.cwd)?;
            let id = admission
                .snapshot
                .agent_id
                .clone()
                .ok_or(ErrorCode::InvalidMessage)?;
            return self
                .begin_creation_preparation(
                    id,
                    request,
                    prompt,
                    admission.snapshot,
                    (String::new(), false, source),
                )
                .await;
        }
        let (workspace_id, created_worktree) = match self.creation_placement(&mut request).await {
            Ok(placement) => placement,
            Err(error) => {
                creations.advance(
                    &admission.snapshot,
                    Phase::Failed,
                    None,
                    Some(error.to_string()),
                )?;
                return Err(error);
            }
        };
        Box::pin(self.register_creation(
            request,
            prompt,
            &admission.snapshot,
            (workspace_id, created_worktree, None),
        ))
        .await
    }

    /// The replayed creation `snapshot` of `request`, which carries no initial prompt, completed
    /// with the saved Agent when a restart interrupted the creation after the Agent was saved.
    ///
    /// The saved Agent is the whole result only of a plain creation: one that sets up no
    /// worktree, applies no model preset and arms no auto-archive, and whose Agent passes the
    /// checks an attempt makes after the save (see [`Self::saved_whole`]). Any other snapshot
    /// is returned unchanged and stays uncertain, also when no Agent was saved under the
    /// reserved identity.
    ///
    /// # Errors
    ///
    /// Returns `AgentIo` when the Agent cannot be read, `InvalidMessage` for a contradictory
    /// worktree request, and receipt storage failures.
    fn resume_saved_creation(
        &self,
        request: &CreateRequest,
        snapshot: domain::creation::protocol::Snapshot,
    ) -> Result<domain::creation::protocol::Snapshot, ErrorCode> {
        // The coordinator tells an interrupted creation from one that failed with a recorded
        // error; both replay as an unknown outcome.
        let uncertain = snapshot.outcome_unknown;
        let Some(id) = snapshot.agent_id.as_deref().filter(|_| uncertain) else {
            return Ok(snapshot);
        };
        let plain = request.model_preset.is_none()
            && !request.auto_archive
            && worktrees::intent(request)?.is_none();
        let saved = plain
            && self
                .registry
                .get(id)
                .map_err(|_| ErrorCode::AgentIo)?
                .is_some_and(|record| self.saved_whole(&record));
        if !saved {
            return Ok(snapshot);
        }
        let agent = self.snapshot(id)?;
        Ok(self
            .manager
            .creations()
            .complete_interrupted(&snapshot, &agent)?)
    }

    /// Whether `record`, saved by an interrupted creation, is an Agent that creation would
    /// have reported: not internal, not archived (an attempt archives the Agent it rejects),
    /// placed in a Workspace that still exists unarchived, and under a parent, if it names
    /// one, that still exists unarchived. Keep in step with the checks that
    /// [`Self::register_prepared_creation`] makes after it saves the Agent.
    fn saved_whole(&self, record: &PersistedAgentRuntimeRecord) -> bool {
        if record.internal || record.archived_at.is_some() {
            return false;
        }
        let placed = record
            .workspace_id
            .as_deref()
            .is_some_and(|workspace| self.workspace(Some(workspace), &record.cwd).is_ok());
        let parented = record.labels.get(PARENT_AGENT_ID_LABEL).is_none_or(|parent| {
            matches!(self.registry.get(parent), Ok(Some(parent)) if parent.archived_at.is_none())
        });
        placed && parented
    }

    async fn register_creation(
        &mut self,
        request: CreateRequest,
        prompt: Option<provider_core::protocol::prompt::AgentPrompt>,
        admission: &domain::creation::protocol::Snapshot,
        placement: (String, bool, Option<String>),
    ) -> Result<Value, ErrorCode> {
        let (workspace_id, created_worktree, preset_scope_cwd) = placement;
        self.manager.place_workspace(&workspace_id)?;
        let id = match admission.agent_id.clone() {
            Some(id) => {
                Uuid::parse_str(&id).map_err(|_| ErrorCode::InvalidMessage)?;
                id
            }
            None => Uuid::new_v4().to_string(),
        };
        if request.model_preset.is_some() {
            let source = preset_scope_cwd.unwrap_or_else(|| request.config.cwd.clone());
            return self
                .begin_creation_preparation(
                    id,
                    request,
                    prompt,
                    admission.clone(),
                    (workspace_id, created_worktree, source),
                )
                .await;
        }
        Box::pin(self.register_prepared_creation(
            id,
            request,
            prompt,
            admission,
            (workspace_id, created_worktree),
            None,
        ))
        .await
    }

    async fn begin_creation_preparation(
        &mut self,
        id: String,
        mut request: CreateRequest,
        prompt: Option<provider_core::protocol::prompt::AgentPrompt>,
        admission: domain::creation::protocol::Snapshot,
        placement: (String, bool, String),
    ) -> Result<Value, ErrorCode> {
        let (workspace_id, created_worktree, cwd) = placement;
        if self.pending_preparations.len() >= 4 {
            return self
                .creation_preparation_failed(
                    &id,
                    &workspace_id,
                    created_worktree,
                    &admission,
                    ErrorCode::CatalogBusy,
                )
                .await;
        }
        let selection = request
            .model_preset
            .take()
            .ok_or(ErrorCode::InvalidMessage)?;
        let manager = self.manager.fork(None);
        let session = request.config.clone();
        let (mut sender, receiver) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let work = tokio::time::timeout(
                std::time::Duration::from_secs(60),
                manager.prepare_creation_preset(&session, &cwd, &selection),
            );
            let result = tokio::select! {
                () = sender.closed() => return,
                result = work => result.unwrap_or(Err(model::ErrorCode::CatalogBusy)),
            };
            let _ = sender.send(result);
        });
        self.pending_preparations.push(
            crate::service::agent_execution::voice::PendingPreparation::new(
                id.clone(),
                request,
                prompt,
                admission,
                workspace_id,
                created_worktree,
                receiver,
            ),
        );
        Ok(json!({"_aitPendingPreparation":id}))
    }

    pub(crate) async fn place_prepared_creation(
        &mut self,
        request: &mut CreateRequest,
    ) -> Result<(String, bool), ErrorCode> {
        self.creation_placement(request).await
    }

    pub(crate) async fn creation_preparation_failed(
        &mut self,
        id: &str,
        workspace_id: &str,
        created_worktree: bool,
        admission: &domain::creation::protocol::Snapshot,
        error: ErrorCode,
    ) -> Result<Value, ErrorCode> {
        let cleanup_failed = created_worktree
            && self
                .cleanup_created_worktree(id, workspace_id)
                .await
                .is_err();
        let message = if cleanup_failed {
            format!("{error}; worktree cleanup failed for Workspace {workspace_id}")
        } else {
            error.to_string()
        };
        self.manager
            .creations()
            .advance(admission, Phase::Failed, None, Some(message))?;
        Err(error)
    }

    pub(crate) async fn register_prepared_creation(
        &mut self,
        id: String,
        request: CreateRequest,
        prompt: Option<provider_core::protocol::prompt::AgentPrompt>,
        admission: &domain::creation::protocol::Snapshot,
        placement: (String, bool),
        model_preset: Option<domain::agent_runtime::ModelPresetState>,
    ) -> Result<Value, ErrorCode> {
        let (workspace_id, created_worktree) = placement;
        let creations = self.manager.creations();
        let has_preset = model_preset.is_some();
        let notifies = request.notify_caller;
        self.manager.place_workspace(&workspace_id)?;
        let created = self
            .manager
            .create_with_environment(
                &id,
                &AgentSessionSpec {
                    provider: request.config.provider,
                    cwd: request.config.cwd,
                    config: request.config.stored,
                    confinement: None,
                    prompt_suggestions: false,
                    workspace_id: None,
                },
                AgentRegistration {
                    workspace_id: Some(workspace_id.clone()),
                    title: request.config.title.map(|title| title.trim().to_owned()),
                    labels: request.labels,
                    internal: false,
                    owner: None,
                    model_preset,
                },
                &request.env,
            )
            .await;
        let created = created.and_then(|record| {
            self.workspace(Some(&workspace_id), &record.cwd)
                .map_err(|_| AgentManagerError::InvalidRequest)?;
            if let Some(parent) = record.labels.get(PARENT_AGENT_ID_LABEL)
                && self
                    .registry
                    .get(parent)
                    .map_err(|_| AgentManagerError::Registry)?
                    .is_none_or(|parent| parent.archived_at.is_some())
            {
                return Err(AgentManagerError::InvalidRequest);
            }
            Ok(record)
        });
        if let Err(error) = created {
            if self.manager.live_snapshot(&id).is_some() {
                self.directory
                    .archive(&id, &chrono::Utc::now().to_rfc3339())
                    .map_err(|_| ErrorCode::RegistryIo)?;
                self.manager
                    .reconcile()
                    .await
                    .map_err(|error| map_manager(&error))?;
            }
            let cleanup_failed = created_worktree
                && self
                    .cleanup_created_worktree(&id, &workspace_id)
                    .await
                    .is_err();
            let message = if cleanup_failed {
                format!("{error}; worktree cleanup failed for Workspace {workspace_id}")
            } else {
                error.to_string()
            };
            creations.advance(admission, Phase::Failed, None, Some(message))?;
            return Err(map_manager(&error));
        }
        if created_worktree {
            self.start_worktree_setup(&workspace_id).await;
        }
        if request.auto_archive {
            self.arm_auto_archive(&id, &workspace_id, created_worktree)?;
        }
        // The first input can enter the entire turn pipeline. Keep it off the creation stack.
        let result =
            Box::pin(self.finish_creation_checked(&id, admission, prompt, has_preset)).await;
        match notifies {
            Some(notifies) => result.map(|value| self.creation_notifies(value, notifies)),
            None => result,
        }
    }

    /// Add `notifies` to a creation result, or to the pending creation that answers later.
    fn creation_notifies(&mut self, mut value: Value, notifies: bool) -> Value {
        if let Some(id) = value["_aitPendingCreation"].as_str() {
            if let Some(pending) = self
                .pending_creations
                .iter_mut()
                .find(|pending| pending.id == id)
            {
                pending.notifies = Some(notifies);
            }
        } else {
            value["notifies"] = json!(notifies);
        }
        value
    }

    pub(crate) async fn finish_creation_checked(
        &mut self,
        id: &str,
        admission: &domain::creation::protocol::Snapshot,
        prompt: Option<provider_core::protocol::prompt::AgentPrompt>,
        has_preset: bool,
    ) -> Result<Value, ErrorCode> {
        let result = self
            .finish_creation(id, admission, prompt, has_preset)
            .await;
        let creations = self.manager.creations();
        if let Err(error) = &result
            && let Ok(Some(snapshot)) =
                creations.snapshot(admission.kind, &admission.idempotency_key)
            && !snapshot.phase.is_terminal()
        {
            creations.advance(&snapshot, Phase::Failed, None, Some(error.to_string()))?;
        }
        result
    }

    async fn send_initial_input(
        &mut self,
        id: &str,
        mut prompt: provider_core::protocol::prompt::AgentPrompt,
    ) -> Result<(), ErrorCode> {
        use crate::storage::timeline::inbox::Receipt;

        let Some(timeline) = self.manager.timeline().filter(|_| prompt.author.is_some()) else {
            return self
                .manager
                .send_input(id, &prompt)
                .await
                .map_err(|error| map_manager(&error));
        };
        prompt.ensure_receipt_id(|| id.to_owned());
        let message = prompt
            .client_message_id
            .as_deref()
            .expect("initial input has an ID");
        if timeline.claim_immediate(id, message, &prompt, "creation")? != Receipt::New {
            return Err(ErrorCode::IdempotencyConflict);
        }
        let result = self.manager.send_input(id, &prompt).await;
        let state = if result.is_ok() {
            Receipt::Accepted
        } else {
            Receipt::Uncertain
        };
        timeline.finish_input(id, message, state)?;
        result.map_err(|error| map_manager(&error))
    }

    async fn finish_creation(
        &mut self,
        id: &str,
        admission: &domain::creation::protocol::Snapshot,
        prompt: Option<provider_core::protocol::prompt::AgentPrompt>,
        has_preset: bool,
    ) -> Result<Value, ErrorCode> {
        let creations = self.manager.creations();
        let initial_command = prompt
            .as_ref()
            .is_some_and(|prompt| prompt.text.trim_start().starts_with('/'));
        if !has_preset && !initial_command {
            let result = json!({"agent":self.snapshot(id)?});
            let mut progress =
                creations.advance(admission, Phase::AgentReady, Some(result), None)?;
            if let Some(prompt) = prompt {
                if let Err(error) = self.send_initial_input(id, prompt).await {
                    creations.advance(&progress, Phase::Failed, None, Some(error.to_string()))?;
                    return Err(error);
                }
                progress = creations.advance(&progress, Phase::PromptStarted, None, None)?;
            }
            let snapshot = self.snapshot(id)?;
            let progress = creations.advance(
                &progress,
                Phase::Completed,
                Some(json!({"agent":snapshot})),
                None,
            )?;
            return Ok(
                json!({"status":"agent_created","agentId":id,"agent":snapshot,"error":null,"creation":progress}),
            );
        }
        // Presets and initial commands need the live configuration/catalog before admission.
        // Reserve before releasing the lane so later input cannot overtake the initial command.
        let progress = creations.advance(
            admission,
            Phase::AgentReady,
            Some(json!({"agent":self.snapshot(id)?})),
            None,
        )?;
        let mut prompt = prompt;
        if let Some(prompt) = &mut prompt {
            prompt.ensure_receipt_id(|| id.to_owned());
            let message = prompt
                .client_message_id
                .as_deref()
                .expect("initial input has an ID");
            let timeline = self.manager.timeline().ok_or(ErrorCode::AgentIo)?;
            match timeline.reserve_creation_input(id, message, prompt)? {
                crate::storage::timeline::inbox::Receipt::New => {}
                _ => return Err(ErrorCode::IdempotencyConflict),
            }
        }
        if let Some(prompt) = prompt {
            let message = prompt.client_message_id.expect("initial input has an ID");
            self.pending_creations.push(
                crate::service::agent_execution::voice::PendingCreation::new(
                    id.to_owned(),
                    message,
                    progress,
                ),
            );
            return Ok(json!({"_aitPendingCreation":id}));
        }
        let snapshot = self.snapshot(id)?;
        let progress = creations.advance(
            &progress,
            Phase::Completed,
            Some(json!({"agent":snapshot})),
            None,
        )?;
        Ok(
            json!({"status":"agent_created","agentId":id,"agent":snapshot,"error":null,"creation":progress}),
        )
    }

    async fn send(&mut self, params: Value) -> Result<Value, ErrorCode> {
        only(
            &params,
            &[
                "agentId",
                "text",
                "activeTurnBehavior",
                "quotaFailureId",
                "author",
                "messageId",
                "images",
                "attachments",
                "outputSchema",
                "waiterAgentId",
            ],
        )?;
        let mut request: SendRequest = decode(params)?;
        let id = self.resolve(&request.agent_id)?;
        self.active_workspace(&id)?;
        let behavior = match request.quota_failure_id.as_deref() {
            Some(failure) => ActiveTurnBehavior::ResumeQuota(
                Uuid::parse_str(failure).map_err(|_| ErrorCode::InvalidMessage)?,
            ),
            None => request.active_turn_behavior.unwrap_or_default(),
        };
        let waiter = request.waiter_agent_id.take();
        // Register before admission, so the turn this input starts can never end unobserved.
        // A registration that an earlier call made survives this input's rejection.
        let registration = waiter
            .as_deref()
            .map(|waiter| self.register_waiter(&id, waiter))
            .transpose()?;
        let mut prompt = request.into_prompt();
        if prompt.author.is_some() {
            prompt.ensure_receipt_id(|| Uuid::new_v4().to_string());
        }
        let result = self.manager.deliver(&id, &prompt, behavior).await;
        let accepted = result.is_ok();
        // Machine-readable for the daemon's notice delivery, which retries a busy waiter
        // without counting the attempt; other behaviours keep the accepted-false result.
        let busy = matches!(behavior, ActiveTurnBehavior::Idle)
            && result == Err(model::ErrorCode::CatalogBusy);
        let mut response = match result {
            Ok(outcome) => {
                let mut payload = json!({
                    "agentId": id,
                    "accepted": true,
                    "error": null,
                    "placement": outcome.placement,
                });
                if !outcome.message_id.is_empty() {
                    payload["messageId"] = json!(outcome.message_id);
                }
                payload
            }
            Err(error) => {
                json!({"agentId":id,"accepted":false,"error":error.message()})
            }
        };
        if let (Some(waiter), Some(registration)) = (&waiter, registration) {
            let delivery = if !accepted {
                Delivery::Refused
            } else if self.manager.active_turn(&id).is_some()
                || self.manager.has_pending_input(&id)?
            {
                Delivery::Turn
            } else {
                Delivery::Settled
            };
            response["notifies"] =
                json!(self.confirm_waiter(&id, waiter, registration, delivery)?);
        }
        if busy {
            return Err(ErrorCode::CatalogBusy);
        }
        Ok(response)
    }

    pub(crate) fn workspace(&self, selected: Option<&str>, cwd: &str) -> Result<String, ErrorCode> {
        let canonical = std::fs::canonicalize(cwd).map_err(|_| ErrorCode::InvalidMessage)?;
        let workspace = if let Some(id) = selected {
            self.workspaces.get(id).map_err(|_| ErrorCode::RegistryIo)?
        } else {
            self.workspaces
                .list()
                .map_err(|_| ErrorCode::RegistryIo)?
                .into_iter()
                .filter(|workspace| {
                    !workspace.is_archived()
                        && std::fs::canonicalize(&workspace.cwd).ok().as_ref() == Some(&canonical)
                })
                .min_by(|left, right| {
                    left.created_at
                        .cmp(&right.created_at)
                        .then(left.workspace_id.cmp(&right.workspace_id))
                })
        }
        .ok_or(ErrorCode::InvalidMessage)?;
        let project = self
            .projects
            .get(&workspace.project_id)
            .map_err(|_| ErrorCode::RegistryIo)?
            .ok_or(ErrorCode::InvalidMessage)?;
        if workspace
            .archived_at
            .as_ref()
            .is_some_and(|value| !value.is_empty())
            || project
                .archived_at
                .as_ref()
                .is_some_and(|value| !value.is_empty())
            || (selected.is_none()
                && std::fs::canonicalize(&workspace.cwd).ok().as_ref() != Some(&canonical))
        {
            return Err(ErrorCode::InvalidMessage);
        }
        Ok(workspace.workspace_id)
    }

    pub(crate) fn resolve(&self, identifier: &str) -> Result<String, ErrorCode> {
        self.directory
            .get(identifier)
            .map(|resolved| resolved.agent.id)
            .map_err(|error| map_resolve_error(&error))
    }

    /// Resolve the target of `method`, admitting a Bot's hidden Agent only for inspection.
    pub(crate) fn resolve_for(
        &self,
        method: Operation,
        identifier: &str,
    ) -> Result<String, ErrorCode> {
        if method.inspects_agent() {
            self.directory
                .get_readable(identifier)
                .map(|resolved| resolved.agent.id)
                .map_err(|error| map_resolve_error(&error))
        } else {
            self.resolve(identifier)
        }
    }

    /// Resolve the Agent named by the string `field` of `params`.
    /// # Errors
    /// Returns `InvalidMessage` when the field is missing or not a string, or a resolution error.
    fn resolve_field(&self, params: &Value, field: &str) -> Result<String, ErrorCode> {
        self.resolve(params[field].as_str().ok_or(ErrorCode::InvalidMessage)?)
    }

    /// Read the durable record of the resolved Agent `id`.
    /// # Errors
    /// Returns `AgentIo` when the registry cannot be read and `AgentNotFound` when it has no record.
    fn record(&self, id: &str) -> Result<PersistedAgentRuntimeRecord, ErrorCode> {
        self.registry
            .get(id)
            .map_err(|_| ErrorCode::AgentIo)?
            .ok_or(ErrorCode::AgentNotFound)
    }

    /// Require the resolved Agent `id` to be placed in an active Workspace and Project.
    /// # Errors
    /// Returns record read failures or `InvalidMessage` for an archived or missing placement.
    fn active_workspace(&self, id: &str) -> Result<(), ErrorCode> {
        let record = self.record(id)?;
        self.workspace(record.workspace_id.as_deref(), &record.cwd)?;
        Ok(())
    }

    pub(crate) fn snapshot(&self, id: &str) -> Result<Value, ErrorCode> {
        let record = self
            .registry
            .get_shared(id)
            .map_err(|_| ErrorCode::AgentIo)?
            .ok_or(ErrorCode::AgentNotFound)?;
        self.project(&record)
    }

    fn project(&self, record: &PersistedAgentRuntimeRecord) -> Result<Value, ErrorCode> {
        let mut snapshot = serde_json::to_value(super::agent_runtime::snapshot(record))
            .map_err(|_| ErrorCode::AgentIo)?;
        snapshot["lastError"] = json!(record.last_error);
        if self.manager.live_snapshot(&record.id).is_some() {
            snapshot["providerUnavailable"] = json!(false);
            snapshot["persistence"] = json!(record.persistence);
            // Explicitly retire the client's previous turn when the native writer is idle.
            snapshot["activeTurn"] = Value::Null;
            if let Some(turn) = self.manager.active_turn(&record.id) {
                snapshot["activeTurn"] =
                    json!({"turnId":turn,"startedAt":record.last_user_message_at});
            }
        }
        self.manager.control_snapshot(record, &mut snapshot);
        if record.observation.is_none() {
            snapshot["inputQueue"] = json!(self.manager.input_queue(&record.id)?);
        }
        if let Some(source) = &record.observation
            && self.manager.live_snapshot(&source.root_agent_id).is_none()
            && self.manager.child_permission_readable(record)
        {
            snapshot["pendingPermissions"] = json!(self.owners.child_permissions(record));
        }
        if record.observation.is_none() && self.manager.owns_runtime(&record.id) {
            self.owners.publish_controls(record, &snapshot);
        } else if record.observation.is_none() {
            self.owners.restore_controls(record, &mut snapshot);
        }
        if record.observation.is_none()
            && !self.manager.owns_runtime(&record.id)
            && let Some(committed) = self.owners.snapshot(&record.id)
        {
            for field in RUNTIME_OVERLAY_FIELDS {
                if let Some(value) = committed.get(field) {
                    snapshot[field] = value.clone();
                }
            }
        }
        self.manager
            .side_control_snapshot(&record.id, &mut snapshot);
        Ok(snapshot)
    }

    fn decorate(&self, value: &mut Value) -> Result<(), ErrorCode> {
        // Only replace snapshots at known response positions; arbitrary provider JSON is opaque.
        if let Some(snapshot) = value.get_mut("agent").filter(|value| value.is_object())
            && let Some(id) = snapshot.get("id").and_then(Value::as_str)
        {
            *snapshot = self.snapshot(id)?;
        }
        if let Some(entries) = value.get_mut("entries").and_then(Value::as_array_mut) {
            for entry in entries {
                self.decorate(entry)?;
            }
        }
        if let Some(agents) = value.get_mut("agents").and_then(Value::as_array_mut) {
            for agent in agents {
                if let Some(id) = agent.get("id").and_then(Value::as_str) {
                    *agent = self.snapshot(id)?;
                }
            }
        }
        Ok(())
    }
}

const fn map_resolve_error(error: &crate::service::agent_runtime::AgentRuntimeError) -> ErrorCode {
    use crate::service::agent_runtime::AgentRuntimeError;
    match error {
        AgentRuntimeError::NotFound(_) => ErrorCode::AgentNotFound,
        AgentRuntimeError::Ambiguous(_) | AgentRuntimeError::InvalidRequest => {
            ErrorCode::InvalidMessage
        }
        AgentRuntimeError::AgentRegistry => ErrorCode::AgentIo,
        AgentRuntimeError::WorkspaceRegistry => ErrorCode::RegistryIo,
    }
}

pub(crate) fn only(params: &Value, allowed: &[&str]) -> Result<(), ErrorCode> {
    let object = params.as_object().ok_or(ErrorCode::InvalidMessage)?;
    if object.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err(ErrorCode::UnsupportedCapability);
    }
    Ok(())
}

const fn map_manager(error: &AgentManagerError) -> ErrorCode {
    match error {
        AgentManagerError::NotFound(_) => ErrorCode::AgentNotFound,
        AgentManagerError::CommandCatalogChanged => ErrorCode::CatalogBusy,
        AgentManagerError::ProviderUnavailable(_)
        | AgentManagerError::MissingPersistence(_)
        | AgentManagerError::ConfinementUnsupported(_)
        | AgentManagerError::Busy
        | AgentManagerError::PresetPending => ErrorCode::UnsupportedCapability,
        AgentManagerError::InvalidRequest
        | AgentManagerError::AlreadyExists(_)
        | AgentManagerError::SessionRejected => ErrorCode::InvalidMessage,
        AgentManagerError::Session
        | AgentManagerError::History(_)
        | AgentManagerError::Registry => ErrorCode::AgentIo,
        AgentManagerError::SignInRequired => ErrorCode::ProviderSignInRequired,
    }
}

/// Decode and validate a creation request, returning its initial input and secret-free intent.
/// # Errors
/// Rejects unknown fields, invalid placement, initial input, title or labels.
fn parse_creation(
    params: Value,
) -> Result<
    (
        CreateRequest,
        Option<provider_core::protocol::prompt::AgentPrompt>,
        Value,
    ),
    ErrorCode,
> {
    only(
        &params,
        &[
            "agentId",
            "config",
            "modelPreset",
            "workspaceId",
            "callerAgentId",
            "notifyCaller",
            "autoArchive",
            "env",
            "worktree",
            "git",
            "worktreeName",
            "labels",
            "idempotencyKey",
            "subscribe",
            "initialPrompt",
            "images",
            "attachments",
            "author",
            "clientMessageId",
            "outputSchema",
        ],
    )?;
    only(&params["config"], SESSION_CONFIG_FIELDS)?;
    let mut intent = params.clone();
    if let Some(object) = intent.as_object_mut() {
        object.remove("idempotencyKey");
        object.remove("subscribe");
        if let Some(environment) = object.get_mut("env") {
            use sha2::Digest;
            // Creation receipts must bind retries without retaining environment secrets.
            *environment = json!({"sha256":format!("{:x}", sha2::Sha256::digest(environment.to_string().as_bytes()))});
        }
    }
    let mut request: CreateRequest = decode(params)?;
    labels::normalize_rpc_input(&mut request.labels);
    worktrees::intent(&request)?;
    // Worktree setup still reads the initial text; the remaining input moves into the prompt.
    let prompt = (request.initial_prompt.is_some()
        || !request.images.is_empty()
        || !request.attachments.is_empty())
    .then(|| provider_core::protocol::prompt::AgentPrompt {
        author: request.author.take(),
        text: request.initial_prompt.clone().unwrap_or_default(),
        images: std::mem::take(&mut request.images),
        attachments: std::mem::take(&mut request.attachments),
        client_message_id: request.client_message_id.take(),
        host_generated_id: false,
        output_schema: request.output_schema.take(),
    });
    if let Some(prompt) = &prompt {
        prompt.validate().map_err(|_| ErrorCode::InvalidMessage)?;
    }
    if prompt.is_none() && request.notify_caller.is_some() {
        // Without initial input no turn starts, so there is nothing to wait for.
        request.notify_caller = Some(false);
    }
    if request
        .config
        .title
        .as_ref()
        .is_some_and(|title| title.trim().is_empty() || title.trim().encode_utf16().count() > 200)
        || request.labels.len() > 100
        || request
            .labels
            .iter()
            .any(|(key, value)| key.len() > 256 || value.len() > 4096)
    {
        return Err(ErrorCode::InvalidMessage);
    }
    Ok((request, prompt, intent))
}
