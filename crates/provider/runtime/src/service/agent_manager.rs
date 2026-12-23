//! Provider session registration and recovery for the independent server.

pub(crate) mod attention;
pub(crate) mod auto_archive;
mod child_controls;
mod child_permissions;
mod confinement;
mod controls;
mod delivery;
mod execution;
mod generated_titles;
mod host_instructions;
mod ledger;
mod mcp;
pub(crate) mod native_sessions;
pub(crate) mod observed;
pub(crate) mod ownership;
mod pagination;
pub(crate) mod preset_selection;
pub(crate) mod quota_resume;
mod realtime;
mod recovery;
mod resume;
mod side_flow;
mod side_recovery;
mod streaming;
mod suggestions;
mod titles;
mod turn_changes;
mod usage;

use std::collections::BTreeMap;
use std::sync::Arc;

use domain::agent_runtime::registry::AgentRuntimeRegistry;
use domain::agent_runtime::{
    AgentRuntimeStatus, PersistedAgentRuntimeRecord, StoredAgentConfig, StoredAgentRuntimeInfo,
};
use domain::session::protocol::SessionEventKind;
use model::session::SessionEvents;
use serde_json::json;

use crate::ports::mcp_scope::McpSubject;
use crate::ports::usage_ledger::{NoopUsageLedger, UsageLedger};
use crate::service::bot_execution::TimelineCursor;
use crate::storage::usage_ledger::SqliteUsageLedger;
use crate::support::time::now_timestamp;
use provider_core::ports::agent_session::{
    AgentClient, AgentResumePurpose, AgentSession, AgentSessionError, AgentSessionSpec,
    AgentTurnEvent,
};
use provider_core::ports::native_history::CwdLookup;
use provider_core::protocol::agent_config::ConfigPatch;

enum Registration<'a> {
    Create,
    Read,
    Recovery,
    Restore(&'a crate::protocol::resume::Overrides),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TimelinePurpose {
    Read,
    Input,
}

#[derive(Debug)]
enum HistoryState {
    Loaded,
    /// Only display readers await this lock. A verified tail can still have older pages.
    Paging(Arc<tokio::sync::Mutex<bool>>),
}

/// Application failure while managing a live Agent session.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum AgentManagerError {
    /// An Agent ID or provider identity was invalid.
    #[error("invalid Agent session request")]
    InvalidRequest,
    /// The Agent or its durable state does not exist.
    #[error("Agent not found: {0}")]
    NotFound(String),
    /// A live or durable Agent already has this ID.
    #[error("Agent already exists: {0}")]
    AlreadyExists(String),
    /// No registered, available provider can operate this Agent.
    #[error("provider unavailable: {0}")]
    ProviderUnavailable(String),
    /// The durable Agent has no native session identity to resume.
    #[error("Agent has no resumable provider session: {0}")]
    MissingPersistence(String),
    /// The provider adapter failed or returned inconsistent facts.
    #[error("provider session failed")]
    Session,
    /// History could not be replayed; contains only adapter-owned, payload-free context.
    #[error("{0}")]
    History(String),
    /// The provider rejected the requested session operation or configuration.
    #[error("provider rejected the Agent session operation or configuration")]
    SessionRejected,
    /// Durable Agent state could not be read or written.
    #[error("Agent runtime registry failed")]
    Registry,
    /// A turn is already active or the Agent is archived.
    #[error("Agent is busy or read-only")]
    Busy,
    /// A preset lookup is pending; no native input has been submitted.
    #[error("model preset is still being refreshed")]
    PresetPending,
    /// A native restart invalidated slash-command ownership before input was written.
    #[error("command catalog changed before admission")]
    CommandCatalogChanged,
    /// The provider cannot confine its native process inside a sandboxed Workspace.
    #[error(
        "provider {0} cannot run in a sandboxed or read-only workspace: it does not support OS write confinement"
    )]
    ConfinementUnsupported(String),
}

/// Metadata added when a new provider session is registered.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct AgentRegistration {
    /// Workspace placement, if any.
    pub(crate) workspace_id: Option<String>,
    /// Initial user-visible title.
    pub(crate) title: Option<String>,
    /// Public and delegation labels.
    pub(crate) labels: BTreeMap<String, String>,
    /// Whether this is an internal runtime Agent.
    pub(crate) internal: bool,
    /// Durable owner of an internal Agent; set before registration is published.
    pub(crate) owner: Option<serde_json::Value>,
    /// Explicit preset and the independent settings it temporarily replaces.
    pub(crate) model_preset: Option<domain::agent_runtime::ModelPresetState>,
}

#[derive(Debug)]
struct LiveAgent {
    /// What this session's launch layered over the Agent's durable configuration.
    overlay: mcp::LaunchOverlay,
    usage_cache: usage::UsageCache,
    session: Box<dyn AgentSession>,
    _permit: tokio::sync::OwnedSemaphorePermit,
    record: PersistedAgentRuntimeRecord,
    registered: bool,
    baseline: Option<turn_changes::Observation>,
    turn: Option<String>,
    last_message: Option<String>,
    last_message_observer: Option<tokio::sync::watch::Sender<Option<String>>>,
    latest_turn: Option<String>,
    pending: Option<AgentTurnEvent>,
    pending_runtime: Option<StoredAgentRuntimeInfo>,
    pending_input_at: Option<String>,
    /// What started the current turn; decides whether its end may notify.
    origin: attention::TurnOrigin,
    /// What happens to a prompt the provider predicts for the turn that ended last.
    predictions: suggestions::Predictions,
    failure_diagnostic: Option<provider_core::ports::diagnostics::Diagnostic>,
    failure_entry: Option<provider_core::protocol::timeline::NativeItem>,
    quota_failure: Option<quota_resume::Failure>,
    exclusive: bool,
    interruption_requested: bool,
    child_controls: BTreeMap<String, Option<provider_core::ports::controls::ChildControlOutcome>>,
    child_permissions: child_permissions::Pending,
    /// Active steered inputs awaiting canonical timeline confirmation on the current turn.
    pending_steers: Vec<crate::storage::timeline::inbox::QueuedInputSummary>,
    /// Usage ledger calls of this session's turns.
    calls: ledger::Calls,
}

impl LiveAgent {
    fn new(
        session: Box<dyn AgentSession>,
        permit: tokio::sync::OwnedSemaphorePermit,
        record: PersistedAgentRuntimeRecord,
        registered: bool,
        calls: ledger::Calls,
    ) -> Self {
        Self {
            overlay: mcp::LaunchOverlay::default(),
            usage_cache: usage::UsageCache::default(),
            session,
            _permit: permit,
            record,
            registered,
            baseline: None,
            turn: None,
            last_message: None,
            last_message_observer: None,
            latest_turn: None,
            pending: None,
            pending_runtime: None,
            pending_input_at: None,
            origin: attention::TurnOrigin::default(),
            predictions: suggestions::Predictions::default(),
            failure_diagnostic: None,
            failure_entry: None,
            quota_failure: None,
            exclusive: false,
            interruption_requested: false,
            child_controls: BTreeMap::new(),
            child_permissions: child_permissions::Pending::default(),
            pending_steers: Vec::new(),
            calls,
        }
    }

    /// Forget the turn that just settled. Its prediction arrives after the terminal event,
    /// when the origin is gone, so `predictions` already says what happens to it.
    fn end_turn(&mut self, predictions: suggestions::Predictions) {
        ledger::finish_turn(self);
        self.turn = None;
        self.origin = attention::TurnOrigin::default();
        self.predictions = predictions;
        self.pending = None;
        self.exclusive = false;
        self.interruption_requested = false;
        self.pending_steers.clear();
    }
}

/// Owns live provider sessions and their durable Paseo-compatible snapshots.
///
/// Callers serialize mutations to one manager. The registry and provider operations are fallible;
/// a failed registration attempts to close the unregistered session before returning an error.
#[derive(Debug)]
pub struct AgentManager {
    mcp: Option<super::agent_mcp::AgentMcp>,
    registry: Arc<dyn AgentRuntimeRegistry>,
    clients: BTreeMap<String, Arc<dyn AgentClient>>,
    live: BTreeMap<String, LiveAgent>,
    preset_refreshes: BTreeMap<String, preset_selection::Refresh>,
    preset_ready: BTreeMap<String, (u64, u64)>,
    /// Failed session starts of queued input, counted across lanes.
    start_retries: delivery::retry::StartRetries,
    events: SessionEvents,
    timeline: Option<crate::storage::timeline::Timeline>,
    side_store: Option<crate::storage::side::SideStore>,
    side_runners: BTreeMap<String, Box<dyn provider_core::ports::side_questions::SideQuestions>>,
    side_dirty: std::collections::BTreeSet<String>,
    side_specs: BTreeMap<String, (AgentSessionSpec, [u8; 32])>,
    side_budget: Arc<tokio::sync::Semaphore>,
    side_permits: BTreeMap<String, tokio::sync::OwnedSemaphorePermit>,
    side_activity: BTreeMap<String, std::time::Instant>,
    launch_environments: Arc<
        std::sync::Mutex<BTreeMap<String, provider_core::ports::environment::AgentEnvironment>>,
    >,
    catalog: super::provider_catalog::Catalog,
    creations: model::creation::Creations,
    history_states: Arc<std::sync::Mutex<BTreeMap<String, HistoryState>>>,
    session_budget: Arc<tokio::sync::Semaphore>,
    history_budget: Arc<tokio::sync::Semaphore>,
    owner: Option<ownership::Owner>,
    generated_titles: generated_titles::Titles,
    turn_changes: Option<Arc<dyn model::workspace::git::TurnChangeObserver>>,
    workspace_names: Option<Arc<dyn model::workspace::lifecycle::WorkspaceNaming>>,
    workspaces: Option<Arc<dyn model::workspace::registry::WorkspaceRegistry>>,
    auto_archives: auto_archive::AutoArchives,
    usage_cache: usage::UsageCache,
    /// Host usage ledger that every live session records its provider calls in.
    usage_ledger: Arc<dyn UsageLedger>,
    /// Unified preset editor; installed by the daemon so Ait and native stores share one path.
    presets: Option<super::presets::PresetService>,
    /// Daemon configuration that can turn background `finished` notifications off.
    daemon_config: Option<Arc<dyn model::storage::daemon_config::DaemonConfigStore>>,
    /// Daemon data directory hidden from sandboxed Agent processes, when the host named one.
    data_directory: Option<std::path::PathBuf>,
}

/// Visible Bot assistant messages and an optional refreshed cursor after epoch replacement.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct BotMessages {
    pub(crate) messages: Vec<(String, String)>,
    pub(crate) cursor: Option<TimelineCursor>,
    /// True when the snapshot comes from a replaced epoch and must replace prior streamed messages.
    pub(crate) replaced: bool,
}

fn is_host_entry(entry: &provider_core::protocol::timeline::NativeItem) -> bool {
    entry.item["type"] == "plugin" || entry.key.starts_with("host:")
}

impl AgentManager {
    pub(crate) fn validate_provider(&self, provider: &str) -> Result<(), AgentManagerError> {
        if self.clients.contains_key(provider) {
            Ok(())
        } else {
            Err(AgentManagerError::ProviderUnavailable(provider.to_owned()))
        }
    }

    /// Compose the manager with a durable Agent runtime registry.
    #[must_use]
    pub fn new(registry: Box<dyn AgentRuntimeRegistry>) -> Self {
        Self {
            mcp: None,
            registry: registry.into(),
            clients: BTreeMap::new(),
            live: BTreeMap::new(),
            preset_refreshes: BTreeMap::new(),
            preset_ready: BTreeMap::new(),
            start_retries: delivery::retry::StartRetries::default(),
            events: SessionEvents::default(),
            timeline: None,
            side_store: None,
            side_runners: BTreeMap::new(),
            side_dirty: std::collections::BTreeSet::new(),
            side_specs: BTreeMap::new(),
            side_budget: Arc::new(tokio::sync::Semaphore::new(8)),
            side_permits: BTreeMap::new(),
            side_activity: BTreeMap::new(),
            launch_environments: Arc::default(),
            catalog: super::provider_catalog::Catalog::default(),
            creations: model::creation::Creations::default(),
            history_states: Arc::default(),
            session_budget: Arc::new(tokio::sync::Semaphore::new(32)),
            history_budget: Arc::new(tokio::sync::Semaphore::new(8)),
            owner: None,
            generated_titles: generated_titles::Titles::default(),
            turn_changes: None,
            workspace_names: None,
            workspaces: None,
            auto_archives: auto_archive::AutoArchives::default(),
            usage_cache: usage::UsageCache::for_host(),
            usage_ledger: Arc::new(NoopUsageLedger),
            presets: None,
            daemon_config: None,
            data_directory: None,
        }
    }

    /// Hide the daemon data directory from sandboxed Agent processes, except user content.
    #[must_use]
    pub fn with_data_directory(mut self, data_directory: std::path::PathBuf) -> Self {
        self.data_directory = Some(data_directory);
        self
    }

    /// Daemon data directory installed with [`Self::with_data_directory`], if any.
    pub(super) fn data_directory(&self) -> Option<&std::path::Path> {
        self.data_directory.as_deref()
    }

    /// Install the daemon configuration that decides whether background turns notify.
    #[must_use]
    pub fn with_daemon_config(
        mut self,
        config: Arc<dyn model::storage::daemon_config::DaemonConfigStore>,
    ) -> Self {
        self.daemon_config = Some(config);
        self
    }

    /// The daemon configuration installed with [`Self::with_daemon_config`], if any.
    pub(crate) fn daemon_config(
        &self,
    ) -> Option<&dyn model::storage::daemon_config::DaemonConfigStore> {
        self.daemon_config.as_deref()
    }

    /// Install the host's private MCP connection policy before spawning execution lanes.
    #[must_use]
    pub fn with_agent_mcp(mut self, mcp: super::agent_mcp::AgentMcp) -> Self {
        self.mcp = Some(mcp);
        self
    }

    /// Install the unified preset editor, which routes each provider to its owning store.
    #[must_use]
    pub fn with_presets(mut self, presets: super::presets::PresetService) -> Self {
        self.presets = Some(presets);
        self
    }

    /// Install the same creation receipt service used by Workspace metadata.
    #[must_use]
    pub fn with_creations(mut self, creations: model::creation::Creations) -> Self {
        self.creations = creations;
        self
    }

    /// Return the shared creation coordinator shared with this manager.
    #[must_use]
    pub(crate) fn creations(&self) -> model::creation::Creations {
        self.creations.clone()
    }

    /// Record every provider call of this manager's Agents in the host `ledger` instead of
    /// discarding them.
    ///
    /// Install it before creating or resuming sessions; live sessions keep the previous ledger.
    #[must_use]
    pub fn with_usage_ledger(mut self, ledger: Arc<SqliteUsageLedger>) -> Self {
        self.usage_ledger = ledger;
        self
    }

    /// [`Self::with_usage_ledger`] with any ledger, such as a test double.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn with_ledger(mut self, ledger: Arc<dyn UsageLedger>) -> Self {
        self.usage_ledger = ledger;
        self
    }

    /// Install durable display history before admitting requests or creating native sessions.
    #[must_use]
    pub fn with_timeline(mut self, timeline: crate::storage::timeline::Timeline) -> Self {
        self.timeline = Some(timeline);
        self
    }

    /// Keep discovered Provider catalog entries in the file at `path`, so the catalog answers
    /// with the models known before a restart while discovery runs. Install before requests.
    #[must_use]
    pub fn with_catalog_cache(mut self, path: std::path::PathBuf) -> Self {
        self.catalog = super::provider_catalog::Catalog::persistent(path);
        self
    }

    /// Install the durable BTW side-question store (task09).
    #[must_use]
    pub fn with_side_store(mut self, store: crate::storage::side::SideStore) -> Self {
        self.side_store = Some(store);
        self
    }

    /// Install shared auxiliary generation; foreground sessions retain their own lifecycle.
    #[must_use]
    pub fn with_summary_generation(
        mut self,
        generator: Arc<dyn model::summary::SummaryGenerator>,
    ) -> Self {
        self.generated_titles.generator = Some(generator);
        self
    }

    /// Share workspace naming for workspaces created before their first Agent prompt arrives.
    #[must_use]
    pub fn with_workspace_names(
        mut self,
        names: Arc<dyn model::workspace::lifecycle::WorkspaceNaming>,
    ) -> Self {
        self.workspace_names = Some(names);
        self
    }

    /// Read Workspace placement so launches in a sandboxed Workspace receive write confinement.
    #[must_use]
    pub fn with_workspaces(
        mut self,
        workspaces: Arc<dyn model::workspace::registry::WorkspaceRegistry>,
    ) -> Self {
        self.workspaces = Some(workspaces);
        self
    }

    /// Return the installed display projection, independent of live session ownership.
    #[must_use]
    pub(crate) fn timeline(&self) -> Option<crate::storage::timeline::Timeline> {
        self.timeline.clone()
    }

    /// Read the visible assistant messages produced after a Bot turn's cursor.
    ///
    /// When native history reconciliation replaces the timeline epoch, resolves the native turn
    /// identity recorded for `after.client_message_id` and returns an updated cursor for the new
    /// epoch once that turn's rows appear.
    ///
    /// # Errors
    /// Returns missing timeline, storage, or `BotConflict` when the turn's ownership in the new
    /// epoch cannot be confirmed.
    pub(crate) fn bot_messages(
        &self,
        agent_id: &str,
        after: &TimelineCursor,
    ) -> Result<BotMessages, model::ErrorCode> {
        let timeline = self.timeline.as_ref().ok_or(model::ErrorCode::AgentIo)?;
        let (epoch, rows) = timeline.since(agent_id, after.seq)?;
        if epoch == after.epoch {
            return Ok(BotMessages {
                messages: crate::timeline_projection::assistant_messages(&rows, after.seq),
                cursor: None,
                replaced: false,
            });
        }
        let Some(client_message_id) = after.client_message_id.as_deref() else {
            return Err(model::ErrorCode::BotConflict);
        };
        let Some(native_turn_id) = timeline.input_turn_id(agent_id, client_message_id)? else {
            return Err(model::ErrorCode::BotConflict);
        };
        let (turn_epoch, turn_rows) = timeline.turn_rows(agent_id, &native_turn_id)?;
        let native_rows: Vec<_> = turn_rows
            .into_iter()
            .filter(|row| !is_host_entry(&row.entry))
            .collect();
        if native_rows.is_empty() {
            if self.active_turn(agent_id) == Some(native_turn_id.as_str()) {
                return Ok(BotMessages {
                    messages: Vec::new(),
                    cursor: None,
                    replaced: true,
                });
            }
            return Err(model::ErrorCode::BotConflict);
        }
        let updated = TimelineCursor {
            epoch: turn_epoch,
            seq: native_rows[0].seq.saturating_sub(1),
            client_message_id: after.client_message_id.clone(),
        };
        Ok(BotMessages {
            messages: crate::timeline_projection::assistant_messages(&native_rows, 0),
            cursor: Some(updated),
            replaced: true,
        })
    }

    /// Discover models and capabilities through the registered native adapters.
    /// # Errors
    /// Returns invalid requests, unavailable adapter or safe discovery/cache errors.
    #[cfg(any(test, feature = "test-support"))]
    pub(crate) async fn providers(
        &mut self,
        method: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, model::ErrorCode> {
        self.catalog
            .execute(&self.clients, &self.events, method, params)
            .await
    }

    /// Load native history without claiming a writer, once per Agent in this process.
    /// # Errors
    /// Returns unavailable history, missing Agent, or durable projection failures.
    pub(crate) async fn load_timeline(&mut self, agent_id: &str) -> Result<(), model::ErrorCode> {
        self.replay_timeline(agent_id, TimelinePurpose::Read)
            .await
            .map_err(|error| map_timeline(&error))
    }

    /// Prepare input on `agent_id`. Independent display readers never delay its native writer.
    /// # Errors
    /// Returns identity, pending replacement or required replay failures.
    pub(crate) async fn prepare_input_timeline(
        &mut self,
        agent_id: &str,
    ) -> Result<(), model::ErrorCode> {
        self.replay_timeline(agent_id, TimelinePurpose::Input)
            .await
            .map_err(|error| map_timeline(&error))
    }

    async fn replay_timeline(
        &mut self,
        agent_id: &str,
        purpose: TimelinePurpose,
    ) -> Result<(), AgentManagerError> {
        if self.history_loaded(agent_id) {
            return Ok(());
        }
        let timeline = self
            .timeline
            .as_ref()
            .ok_or_else(|| AgentManagerError::ProviderUnavailable("timeline".to_owned()))?;
        let record = self
            .registry
            .get(agent_id)
            .map_err(map_registry)?
            .ok_or_else(|| AgentManagerError::NotFound(agent_id.to_owned()))?;
        if record.observation.is_some() {
            return self
                .load_observed(agent_id)
                .await
                .map_err(|_| AgentManagerError::Session);
        }
        let generation = timeline
            .generation(agent_id)
            .map_err(|_| AgentManagerError::Registry)?;
        let handle = record
            .persistence
            .as_ref()
            .ok_or_else(|| AgentManagerError::MissingPersistence(agent_id.to_owned()))?;
        if controls::replacement_pending(&record) {
            let history = self
                .inspect_native(handle, &record.cwd)
                .await
                .map_err(|_| AgentManagerError::Session)?;
            self.verify_history(&record, &generation)?;
            self.finish_replacement(agent_id, &history)
                .map_err(|_| AgentManagerError::Registry)?;
            self.mark_history_loaded(agent_id);
            return Ok(());
        }
        let client = self
            .clients
            .get(&record.provider)
            .ok_or_else(|| AgentManagerError::ProviderUnavailable(record.provider.clone()))?;
        if !client.supports_history_replay() {
            self.mark_history_loaded(agent_id);
            return Ok(());
        }
        if purpose == TimelinePurpose::Input && client.supports_history_pages() {
            return timeline
                .reserve_history(agent_id)
                .map_err(|_| AgentManagerError::Registry);
        }
        let _history = self
            .history_budget
            .acquire()
            .await
            .map_err(|_| AgentManagerError::Session)?;
        let entries = execution::native(
            &record.provider,
            "history",
            client.history(handle, &record.cwd),
        )
        .await
        .map_err(map_session)?;
        self.verify_history(&record, &generation)?;
        timeline
            .reconcile(agent_id, &record.provider, &entries)
            .map_err(|_| AgentManagerError::Registry)?;
        if titles::missing(&record) {
            self.fill_missing_title(agent_id, titles::from_entries(&entries))
                .map_err(|_| AgentManagerError::Registry)?;
        }
        self.mark_history_loaded(agent_id);
        Ok(())
    }

    /// Return the shared connection event service used for committed attention notifications.
    #[must_use]
    pub(crate) fn events(&self) -> SessionEvents {
        self.events.clone()
    }

    /// Register one provider client. A provider identity can only be registered once.
    ///
    /// # Errors
    /// Returns `InvalidRequest` for an empty identity and `AlreadyExists` for a duplicate.
    pub(crate) fn register_client(
        &mut self,
        client: Box<dyn AgentClient>,
    ) -> Result<(), AgentManagerError> {
        let provider = client.provider().to_owned();
        if provider.trim().is_empty() || provider.chars().any(char::is_control) {
            return Err(AgentManagerError::InvalidRequest);
        }
        if self.clients.contains_key(&provider) {
            return Err(AgentManagerError::AlreadyExists(provider));
        }
        self.clients.insert(provider, client.into());
        Ok(())
    }

    /// Bot-session capabilities of the `provider` adapter.
    ///
    /// # Errors
    /// Returns `ProviderUnavailable` when no adapter is registered for `provider`.
    pub(crate) fn bot_session_support(
        &self,
        provider: &str,
    ) -> Result<provider_core::ports::bot_session::BotSessionSupport, AgentManagerError> {
        self.clients
            .get(provider)
            .map(|client| client.bot_session_support())
            .ok_or_else(|| AgentManagerError::ProviderUnavailable(provider.to_owned()))
    }

    /// Whether the session of `agent_id` takes pictures inline, resuming it first when it is
    /// not live: only a live session knows its model.
    ///
    /// A session that cannot be resumed answers `false`. The input that follows is then
    /// delivered without pictures and reports the failed start itself.
    pub(crate) async fn accepts_images(&mut self, agent_id: &str) -> bool {
        if !self.live.contains_key(agent_id) && self.resume(agent_id).await.is_err() {
            return false;
        }
        self.live
            .get(agent_id)
            .is_some_and(|agent| agent.session.accepts_images())
    }

    /// Working-directory spelling the `provider` adapter's native session lookup expects;
    /// `Canonical` when no adapter is registered for `provider`.
    pub(crate) fn cwd_lookup(&self, provider: &str) -> CwdLookup {
        self.clients
            .get(provider)
            .map(|client| client.cwd_lookup())
            .unwrap_or_default()
    }

    /// Return the live session's latest registered snapshot, if this process owns it.
    #[must_use]
    pub(crate) fn live_snapshot(&self, agent_id: &str) -> Option<&PersistedAgentRuntimeRecord> {
        self.live
            .get(agent_id)
            .filter(|agent| agent.registered)
            .map(|agent| &agent.record)
    }

    /// Return the currently accepted native turn identity, when one is active.
    #[must_use]
    pub(crate) fn active_turn(&self, agent_id: &str) -> Option<&str> {
        self.live
            .get(agent_id)
            .and_then(|agent| agent.turn.as_deref())
    }

    /// Whether an acknowledged interruption still awaits the active turn's terminal event.
    pub(crate) fn interruption_pending(&self, agent_id: &str) -> bool {
        self.live
            .get(agent_id)
            .is_some_and(|agent| agent.turn.is_some() && agent.interruption_requested)
    }

    /// Return the most recently accepted native turn, including after it finishes.
    /// Used to fence connection-owned cancellation and completion reads against later turns.
    #[must_use]
    pub(crate) fn latest_turn(&self, agent_id: &str) -> Option<&str> {
        self.live
            .get(agent_id)
            .and_then(|agent| agent.latest_turn.as_deref())
    }

    /// Return the final assistant text from this process's latest completed turn.
    #[must_use]
    pub(crate) fn last_message(&self, agent_id: &str) -> Option<&str> {
        self.live
            .get(agent_id)
            .and_then(|agent| agent.last_message.as_deref())
    }

    /// Retain this live turn's final text for an in-flight wait, even after native close.
    pub(crate) fn observe_last_message(
        &mut self,
        agent_id: &str,
    ) -> Option<tokio::sync::watch::Receiver<Option<String>>> {
        let agent = self.live.get_mut(agent_id)?;
        let sender = agent
            .last_message_observer
            .get_or_insert_with(|| tokio::sync::watch::channel(agent.last_message.clone()).0);
        Some(sender.subscribe())
    }

    /// Persist a validated patch for subsequent turns without altering an accepted turn.
    ///
    /// # Errors
    /// Returns validation, unavailable-provider, archived-Agent, or registry errors. All supplied
    /// fields commit together; failed writes leave the running session and durable config intact.
    pub(crate) async fn configure(
        &self,
        agent_id: &str,
        patch: &ConfigPatch,
    ) -> Result<(), AgentManagerError> {
        let record = self
            .registry
            .get(agent_id)
            .map_err(map_registry)?
            .ok_or_else(|| AgentManagerError::NotFound(agent_id.to_owned()))?;
        if record.observation.is_some() || record.archived_at.is_some() {
            return Err(AgentManagerError::Busy);
        }
        if matches!(
            patch.mode_id,
            provider_core::protocol::agent_config::NullableSetting::Clear
        ) {
            return Err(AgentManagerError::InvalidRequest);
        }
        if record.config_revision == u64::MAX {
            return Err(AgentManagerError::Busy);
        }
        let default_level = record
            .config
            .as_ref()
            .and_then(|config| patch.with_default_level(config));
        let patch = match self.validate_patch(&record, patch).await {
            // The thinking level was chosen for the previous model. When the new model does not
            // offer it, the model's own default level replaces it instead of refusing the model.
            Err(AgentManagerError::InvalidRequest) if default_level.is_some() => {
                let patch = default_level.as_ref().unwrap_or(patch);
                self.validate_patch(&record, patch).await?;
                patch
            }
            validated => {
                validated?;
                patch
            }
        };
        let now = now_timestamp();
        let applied = std::sync::atomic::AtomicBool::new(false);
        self.registry
            .update(agent_id, &|current| {
                let mut next = current.clone();
                if current.created_at != record.created_at
                    || current.config_revision != record.config_revision
                {
                    return current.clone();
                }
                applied.store(true, std::sync::atomic::Ordering::Relaxed);
                let (config, preset) = preset_selection::manual(
                    current
                        .config
                        .as_ref()
                        .unwrap_or(&StoredAgentConfig::default()),
                    current.model_preset.as_ref(),
                    patch,
                );
                next.config = Some(config);
                next.model_preset = preset;
                next.config_revision += 1;
                next.last_mode_id = next
                    .config
                    .as_ref()
                    .and_then(|config| config.mode_id.clone());
                next.updated_at.clone_from(&now);
                next
            })
            .map_err(map_registry)?
            .ok_or_else(|| AgentManagerError::NotFound(agent_id.to_owned()))?;
        if !applied.load(std::sync::atomic::Ordering::Relaxed) {
            return Err(AgentManagerError::Busy);
        }
        Ok(())
    }

    /// Check that `record`'s provider, and its live session if any, accept `patch`.
    ///
    /// # Errors
    /// Returns `InvalidRequest` for a refused configuration and `ProviderUnavailable` without
    /// an adapter for the provider.
    async fn validate_patch(
        &self,
        record: &PersistedAgentRuntimeRecord,
        patch: &ConfigPatch,
    ) -> Result<(), AgentManagerError> {
        let (mut effective, _) = preset_selection::manual(
            record
                .config
                .as_ref()
                .unwrap_or(&StoredAgentConfig::default()),
            record.model_preset.as_ref(),
            patch,
        );
        if let Some(agent) = self.live.get(&record.id) {
            agent.overlay.apply(&mut effective);
            agent
                .session
                .validate_config_update(&effective)
                .map_err(|_| AgentManagerError::InvalidRequest)?;
        }
        self.clients
            .get(&record.provider)
            .ok_or_else(|| AgentManagerError::ProviderUnavailable(record.provider.clone()))?
            .validate_selection(&AgentSessionSpec {
                provider: record.provider.clone(),
                cwd: record.cwd.clone(),
                config: effective,
                confinement: None,
                prompt_suggestions: false,
                workspace_id: None,
            })
            .await
            .map_err(|_| AgentManagerError::InvalidRequest)
    }

    /// Create a native session and persist its initial Agent snapshot.
    ///
    /// # Errors
    /// Rejects invalid or duplicate IDs, unavailable providers, session failures, and storage
    /// failures. If registration fails after creation, the new session is closed.
    #[cfg(any(test, feature = "test-support"))]
    pub(crate) async fn create(
        &mut self,
        agent_id: &str,
        spec: &AgentSessionSpec,
        registration: AgentRegistration,
    ) -> Result<PersistedAgentRuntimeRecord, AgentManagerError> {
        self.create_with_environment(
            agent_id,
            spec,
            registration,
            &provider_core::ports::environment::AgentEnvironment::default(),
        )
        .await
    }

    /// Create a native session with private per-process environment overrides.
    ///
    /// Environment values remain in memory for native and auxiliary launches; never in the registry.
    /// # Errors
    /// Returns identity, admission, native launch or registration failures with cleanup.
    pub(crate) async fn create_with_environment(
        &mut self,
        agent_id: &str,
        spec: &AgentSessionSpec,
        registration: AgentRegistration,
        environment: &provider_core::ports::environment::AgentEnvironment,
    ) -> Result<PersistedAgentRuntimeRecord, AgentManagerError> {
        validate_identity(agent_id, spec)?;
        if self.live.len() >= 32 {
            return Err(AgentManagerError::Busy);
        }
        if self.live.contains_key(agent_id)
            || self.registry.get(agent_id).map_err(map_registry)?.is_some()
        {
            return Err(AgentManagerError::AlreadyExists(agent_id.to_owned()));
        }
        let permit = self.reserve_session()?;
        let client = self.available_client(&spec.provider).await?;
        let (launch, overlay) = self.prepare_launch(
            &McpSubject {
                agent_id,
                internal: registration.internal,
                owner: registration.owner.as_ref(),
                labels: &registration.labels,
            },
            spec,
            AgentResumePurpose::Interactive,
        )?;
        let launch = self.confine(launch, registration.workspace_id.as_deref())?;
        let session = execution::native(
            &spec.provider,
            "create",
            client.create_session_with_environment(&launch, environment),
        )
        .await
        .map_err(map_session);
        let session = match session {
            Ok(session) => session,
            Err(error) => return self.retain_overlay(agent_id, Err(error), overlay),
        };
        let now = now_timestamp();
        let record = PersistedAgentRuntimeRecord {
            config_revision: u64::from(registration.model_preset.is_some()),
            model_preset: registration.model_preset,
            id: agent_id.to_owned(),
            provider: spec.provider.clone(),
            cwd: spec.cwd.clone(),
            workspace_id: registration.workspace_id,
            created_at: now.clone(),
            updated_at: now,
            last_activity_at: None,
            last_user_message_at: None,
            title: registration.title,
            title_origin: None,
            labels: registration.labels,
            last_status: AgentRuntimeStatus::Idle,
            last_mode_id: spec.config.mode_id.clone(),
            config: Some(spec.config.clone()),
            runtime_info: None,
            features: Vec::new(),
            persistence: None,
            last_error: None,
            requires_attention: false,
            attention_reason: None,
            attention_timestamp: None,
            muted_attention: None,
            shared_attention: None,
            internal: registration.internal,
            archived_at: None,
            owner: registration.owner,
            observation: None,
        };
        let opened = self
            .register_session(agent_id, session, record, Registration::Create, permit)
            .await;
        let record = self.retain_overlay(agent_id, opened, overlay)?;
        self.launch_environments
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(agent_id.to_owned(), environment.clone());
        self.mark_history_loaded(agent_id);
        Ok(record)
    }

    /// Resume a persisted provider session, using history-only mode for archived Agents.
    ///
    /// Restoring a session does not change its durable activity and update timestamps. A record
    /// without a provider handle cannot be resumed and is left untouched.
    ///
    /// # Errors
    /// Returns missing-state, unavailable-provider, provider, or registry failures.
    pub(crate) async fn resume(
        &mut self,
        agent_id: &str,
    ) -> Result<PersistedAgentRuntimeRecord, AgentManagerError> {
        self.resume_with_recovery(agent_id, false).await
    }

    async fn resume_with_recovery(
        &mut self,
        agent_id: &str,
        recovering: bool,
    ) -> Result<PersistedAgentRuntimeRecord, AgentManagerError> {
        self.require_managed(agent_id)?;
        if let Some(agent) = self.live.get(agent_id) {
            return if agent.registered {
                self.registry
                    .get(agent_id)
                    .map_err(map_registry)?
                    .ok_or_else(|| AgentManagerError::NotFound(agent_id.to_owned()))
            } else {
                Err(AgentManagerError::Session)
            };
        }
        if self.live.len() >= 32 {
            return Err(AgentManagerError::Busy);
        }
        let permit = self.reserve_session()?;
        let mut record = self
            .registry
            .get(agent_id)
            .map_err(map_registry)?
            .ok_or_else(|| AgentManagerError::NotFound(agent_id.to_owned()))?;
        if controls::replacement_pending(&record) {
            self.replay_timeline(agent_id, TimelinePurpose::Read)
                .await?;
            record = self
                .registry
                .get(agent_id)
                .map_err(map_registry)?
                .ok_or_else(|| AgentManagerError::NotFound(agent_id.to_owned()))?;
        }
        let handle = record
            .persistence
            .as_ref()
            .ok_or_else(|| AgentManagerError::MissingPersistence(agent_id.to_owned()))?;
        if handle.provider != record.provider {
            return Err(AgentManagerError::InvalidRequest);
        }
        let spec = AgentSessionSpec {
            provider: record.provider.clone(),
            cwd: record.cwd.clone(),
            config: record.config.clone().unwrap_or_default(),
            confinement: None,
            prompt_suggestions: false,
            workspace_id: None,
        };
        validate_identity(agent_id, &spec)?;
        let purpose = if record.archived_at.is_some() {
            AgentResumePurpose::History
        } else {
            AgentResumePurpose::Interactive
        };
        let client = self.available_client(&record.provider).await?;
        let (launch, overlay) = self.prepare_launch(&mcp_subject(&record), &spec, purpose)?;
        let launch = self.confine(launch, record.workspace_id.as_deref())?;
        let session = execution::native(
            &spec.provider,
            "resume",
            client.resume_session(handle, &launch, purpose),
        )
        .await
        .map_err(map_session);
        let registration = if recovering {
            Registration::Recovery
        } else {
            Registration::Read
        };
        let opened = match session {
            Ok(session) => {
                self.register_session(agent_id, session, record, registration, permit)
                    .await
            }
            Err(error) => Err(error),
        };
        self.retain_overlay(agent_id, opened, overlay)
    }

    /// Close one live session while retaining its provider history and durable Agent record.
    ///
    /// A native close failure retains manager ownership so a later attempt can retry. Missing
    /// live sessions are idempotent. An invalid native handle, or one whose record vanished, is
    /// logged and does not prevent the native session from closing; a registry failure keeps
    /// the session live so the changed handle is not lost and close can be retried.
    ///
    /// # Errors
    /// Returns provider or registry failure.
    pub(crate) async fn close(&mut self, agent_id: &str) -> Result<(), AgentManagerError> {
        let side_result = self.close_side_runner(agent_id).await;
        let Some(agent) = self.live.get_mut(agent_id) else {
            return side_result;
        };
        // An unrecordable handle must not keep the native process open forever.
        if agent.registered {
            match streaming::persist_handle(self.registry.as_ref(), agent_id, agent) {
                Err(error @ (AgentManagerError::Session | AgentManagerError::NotFound(_))) => {
                    tracing::warn!(provider = %agent.record.provider, agent_id = %agent_id,
                        error_kind = %error,
                        "Native provider handle could not be recorded before close");
                }
                result => result?,
            }
        }
        agent.session.close().await.map_err(map_session)?;
        child_permissions::Context::new(
            self.registry.as_ref(),
            self.timeline.as_ref(),
            &self.events,
        )
        .expire(agent)?;
        if agent.registered {
            controls::publish_children(
                self.registry.as_ref(),
                self.timeline.as_ref(),
                &self.events,
                agent,
            )?;
        }
        if !agent.registered {
            self.drop_live(agent_id);
            return side_result;
        }
        // Metadata and attention may have changed through other narrow ports. Never replace
        // their latest record with the manager's creation-time snapshot or resurrect a deletion.
        let durable_permissions = agent.session.persistence().is_some_and(|handle| {
            self.clients
                .get(&agent.record.provider)
                .is_some_and(|client| !client.persisted_permissions(&handle).is_empty())
        });
        self.registry
            .update(agent_id, &|current| {
                let mut next = current.clone();
                next.last_status = AgentRuntimeStatus::Closed;
                if next.attention_reason
                    == Some(domain::agent_runtime::AgentAttentionReason::Permission)
                    && !durable_permissions
                {
                    next.shared_attention = None;
                    next.requires_attention = false;
                    next.attention_reason = None;
                    next.attention_timestamp = None;
                }
                next
            })
            .map_err(map_registry)?;
        self.drop_live(agent_id);
        side_result
    }

    /// Start one native text turn. Busy Agents reject additional work explicitly.
    ///
    /// # Errors
    /// Returns resume, provider, storage, or busy/read-only failures.
    #[cfg(any(test, feature = "test-support"))]
    pub(crate) async fn send(
        &mut self,
        agent_id: &str,
        text: &str,
    ) -> Result<(), AgentManagerError> {
        self.send_input(
            agent_id,
            &provider_core::protocol::prompt::AgentPrompt::text(text),
        )
        .await
    }

    fn lock_ready_preset(
        &mut self,
        agent_id: &str,
    ) -> Result<Option<tokio::sync::OwnedRwLockReadGuard<()>>, AgentManagerError> {
        if !self
            .ensure_preset_ready(agent_id)
            .map_err(|_| AgentManagerError::Session)?
        {
            return Err(AgentManagerError::PresetPending);
        }
        let selected = self
            .registry
            .get(agent_id)
            .map_err(map_registry)?
            .and_then(|record| record.model_preset.and_then(|state| state.selected))
            .is_some();
        let preset_fence = if selected {
            Some(
                self.presets
                    .as_ref()
                    .ok_or(AgentManagerError::Session)?
                    .fence()
                    .try_read_owned()
                    .map_err(|_| AgentManagerError::PresetPending)?,
            )
        } else {
            None
        };
        // A writer may have completed between the refresh and acquiring this guard.
        if !self
            .ensure_preset_ready(agent_id)
            .map_err(|_| AgentManagerError::Session)?
        {
            return Err(AgentManagerError::PresetPending);
        }
        Ok(preset_fence)
    }

    /// Submit one complete rich prompt while retaining exclusive native-turn admission.
    /// # Errors
    /// Returns invalid input, busy ownership, native admission or persistence failures.
    pub(crate) async fn send_input(
        &mut self,
        agent_id: &str,
        prompt: &provider_core::protocol::prompt::AgentPrompt,
    ) -> Result<(), AgentManagerError> {
        prompt
            .validate()
            .map_err(|_| AgentManagerError::InvalidRequest)?;
        let preset_fence = self.lock_ready_preset(agent_id)?;
        self.preset_ready.remove(agent_id);
        if self.timeline.is_some() {
            self.replay_timeline(agent_id, TimelinePurpose::Input)
                .await?;
        }
        let mut record = self.resume(agent_id).await?;
        if record.archived_at.is_some() || self.active_turn(agent_id).is_some() {
            return Err(AgentManagerError::Busy);
        }
        if let Some(model::share::MessageAuthor::Guest(author)) = prompt.author.as_deref()
            && !self.guest_input_allowed(&record, author)
        {
            return Err(AgentManagerError::SessionRejected);
        }
        let before_admission = Box::new(record.clone());
        let admission_record = Box::new(begin_input_status(
            self.registry.as_ref(),
            agent_id,
            prompt,
        )?);
        let agent = self
            .live
            .get_mut(agent_id)
            .ok_or(AgentManagerError::Session)?;
        let previous_message = agent.last_message.take();
        let previous_observer = agent.last_message_observer.take();
        let mut effective = record.config.take().unwrap_or_default();
        agent.overlay.apply(&mut effective);
        let baseline = turn_changes::begin(self.turn_changes.as_ref(), &record.cwd).await;
        let admission = agent.session.start_input(prompt, &effective).await;
        drop(preset_fence);
        if matches!(admission, Err(AgentSessionError::CommandCatalogChanged)) {
            agent.last_message = previous_message;
            agent.last_message_observer = previous_observer;
            restore_command_admission(
                self.registry.as_ref(),
                agent_id,
                &before_admission,
                &admission_record,
            )?;
            return Err(AgentManagerError::CommandCatalogChanged);
        }
        if let Some(names) = &self.workspace_names {
            name_workspace(
                names.as_ref(),
                self.timeline.as_ref(),
                &record,
                &prompt.text,
            );
        }
        if let Ok(turn) = admission {
            if let (Some(timeline), Some(client_id)) =
                (&self.timeline, prompt.client_message_id.as_deref())
            {
                let _ = timeline.record_input_turn(agent_id, client_id, &turn);
            }
            agent.baseline = baseline;
            let runtime = agent.session.runtime_info().await;
            agent
                .calls
                .begin_input(turn.clone(), &record, runtime.as_ref().ok(), &effective);
            agent.latest_turn = Some(turn.clone());
            agent.turn = Some(turn);
            agent.origin = attention::TurnOrigin::of(&prompt.text);
            match runtime {
                Ok(info) => agent.pending_runtime = Some(info),
                Err(_) => agent.pending = Some(AgentTurnEvent::Failed),
            }
            Ok(())
        } else {
            // Rejected or busy admission can follow applied controls or extension changes.
            // Capture facts before settlement closes the writer and bypasses queued events.
            if matches!(
                admission,
                Err(AgentSessionError::Rejected | AgentSessionError::Busy)
            ) && let Ok(info) = agent.session.runtime_info().await
            {
                agent.pending_runtime = Some(info);
            }
            let token_usage = agent.session.reports_token_usage();
            let runtime = agent.pending_runtime.as_ref();
            agent
                .calls
                .reject(&record, runtime, &effective, token_usage);
            agent.pending = Some(AgentTurnEvent::Failed);
            self.poll().await?;
            Err(AgentManagerError::Session)
        }
    }

    /// Request interruption; completion is acknowledged only by the provider's terminal event.
    ///
    /// # Errors
    /// Returns native interruption failures. An idle Agent is an idempotent success.
    pub(crate) async fn cancel(&mut self, agent_id: &str) -> Result<(), AgentManagerError> {
        self.cancel_with_options(agent_id, false).await
    }

    /// Request interruption, optionally keeping queued next-turn inputs to run afterwards.
    ///
    /// # Errors
    /// Returns native interruption failures. An idle Agent is an idempotent success.
    pub(crate) async fn cancel_with_options(
        &mut self,
        agent_id: &str,
        keep_queue: bool,
    ) -> Result<(), AgentManagerError> {
        self.require_managed(agent_id)?;
        self.discard_preset_refresh(agent_id);
        let mut removed = 0;
        if !keep_queue && let Some(timeline) = &self.timeline {
            removed = timeline
                .cancel_inputs(agent_id)
                .map_err(|_| AgentManagerError::Registry)?;
        }
        let queued = self
            .timeline
            .as_ref()
            .map(|timeline| timeline.has_queued_input(agent_id))
            .transpose()
            .map_err(|_| AgentManagerError::Registry)?
            .unwrap_or(false);
        if self.active_turn(agent_id).is_none() && !queued {
            self.registry
                .update(agent_id, &|current| {
                    let mut next = current.clone();
                    if next.last_status == AgentRuntimeStatus::Running {
                        next.last_status = AgentRuntimeStatus::Idle;
                    }
                    next
                })
                .map_err(map_registry)?;
        }
        if removed > 0 {
            self.publish_queue_updated(agent_id);
        }
        let Some(agent) = self.live.get_mut(agent_id) else {
            return Ok(());
        };
        if let Some(turn) = &agent.turn {
            agent.session.cancel_turn(turn).await.map_err(map_session)?;
            agent.interruption_requested = true;
        }
        agent.session.cancel_pending().await.map_err(map_session)?;
        Ok(())
    }

    /// Build the current host-owned input queue projection for a managed Agent.
    /// # Errors
    /// Returns storage errors while reading queued input summaries.
    pub(crate) fn input_queue(
        &self,
        agent_id: &str,
    ) -> Result<crate::storage::timeline::inbox::InputQueueSnapshot, crate::rpc::ErrorCode> {
        let mut next_turn = self
            .timeline
            .as_ref()
            .map(|timeline| timeline.queued_summaries(agent_id, recovery::RESTART_INPUT_PREFIX))
            .transpose()?
            .unwrap_or_default();
        if let Some(head) = next_turn.first_mut() {
            head.start_retry = self.start_retries.state(agent_id, &head.message_id);
        }
        let next_step = self
            .live
            .get(agent_id)
            .map_or_default(|live| live.pending_steers.clone());
        Ok(crate::storage::timeline::inbox::InputQueueSnapshot {
            next_turn,
            next_step,
        })
    }

    /// Publish the latest committed input queue snapshot to stream observers.
    pub(crate) fn publish_queue_updated(&self, agent_id: &str) {
        let Some(timeline) = &self.timeline else {
            return;
        };
        let Ok(queue) = self.input_queue(agent_id) else {
            return;
        };
        let provider = self
            .live
            .get(agent_id)
            .map(|agent| agent.record.provider.clone())
            .or_else(|| {
                self.registry
                    .get(agent_id)
                    .ok()
                    .flatten()
                    .map(|record| record.provider)
            });
        let Some(provider) = provider else {
            return;
        };
        timeline.events().publish(
            agent_id,
            "agent_stream",
            &serde_json::json!({
                "agentId": agent_id,
                "event": {"type": "queue_updated", "provider": provider, "queue": queue},
                "timestamp": now_timestamp(),
            }),
        );
    }

    /// Persist queued native terminal events before exposing completion to clients.
    ///
    /// A failed write retains its event for retry. Native failures close the process before
    /// publishing an error, so unsupported interactions cannot keep executing invisibly.
    ///
    /// # Errors
    /// Returns the first storage or close failure; later calls retry pending work.
    pub(crate) async fn poll(&mut self) -> Result<(), AgentManagerError> {
        self.poll_side_runners().await?;
        let ids = self.live.keys().cloned().collect::<Vec<_>>();
        for id in ids {
            let Some(agent) = self.live.get_mut(&id) else {
                continue;
            };
            if !agent.registered {
                continue;
            }
            persist_runtime(self.registry.as_ref(), &id, agent)?;
            streaming::drain(
                self.registry.as_ref(),
                self.timeline.as_ref(),
                &self.events,
                &id,
                agent,
            )
            .await?;
            let Some(event) = &agent.pending else {
                continue;
            };
            let failed = matches!(event, AgentTurnEvent::Failed);
            let cancelled = matches!(event, AgentTurnEvent::Cancelled);
            let permission = !agent.session.pending_permissions().is_empty();
            let session_permission = !child_permissions::session_permissions(agent).is_empty();
            let queued = self
                .timeline
                .as_ref()
                .map(|timeline| timeline.has_queued_input(&id))
                .transpose()
                .map_err(|_| AgentManagerError::Registry)?
                .unwrap_or(false);
            let now = now_timestamp();
            let ended = !(permission || cancelled || queued);
            let origin = agent.origin;
            let status = TerminalStatus {
                next_status: if queued {
                    AgentRuntimeStatus::Running
                } else if failed {
                    AgentRuntimeStatus::Error
                } else {
                    AgentRuntimeStatus::Idle
                },
                failed,
                ended,
                session_permission,
                now: &now,
            };
            let committed = commit_terminal_status(
                self.registry.as_ref(),
                self.daemon_config.as_deref(),
                &id,
                agent,
                &status,
            )?;
            if let AgentTurnEvent::Completed(message) = event {
                agent.last_message.clone_from(message);
            }
            streaming::publish_terminal(
                self.timeline.as_ref(),
                &id,
                agent,
                event,
                committed.as_ref(),
            );
            let completed = committed.as_ref().filter(|_| ended && !failed);
            let config = self.daemon_config.as_deref();
            let had_steers = !agent.pending_steers.is_empty();
            agent.end_turn(suggestions::after_turn(config, origin, completed));
            if had_steers {
                self.publish_queue_updated(&id);
            }
            if let Some(record) = committed.as_ref().filter(|record| !record.internal) {
                if ended && record.archived_at.is_none() {
                    publish_terminal_attention(&self.events, record, &now, failed);
                }
                // Cancelled for newer input is not a stop: the queued input starts the next turn.
                if cancelled && !queued && !permission {
                    self.events.publish_agent_stopped(&record.id, &now);
                }
                if failed {
                    publish_failure_activity(&self.events, &id, &now, record);
                }
            }
            if failed {
                self.drop_live(&id);
            }
            self.auto_archives.completed(&id);
        }
        self.archive_finished().await
    }

    /// Close writers whose durable records were archived or removed by metadata operations.
    ///
    /// # Errors
    /// Returns registry or native-close errors; ownership remains available for retry.
    pub(crate) async fn reconcile(&mut self) -> Result<(), AgentManagerError> {
        let mut close = Vec::new();
        for (id, live) in &self.live {
            let current = self.registry.get_shared(id).map_err(map_registry)?;
            if current.is_none()
                || (live.record.archived_at.is_none()
                    && current
                        .as_ref()
                        .is_some_and(|record| record.archived_at.is_some()))
            {
                close.push(id.clone());
            }
        }
        for id in self
            .side_runners
            .keys()
            .filter(|id| !self.live.contains_key(*id))
        {
            if self
                .registry
                .get_shared(id)
                .map_err(map_registry)?
                .is_none_or(|record| record.archived_at.is_some())
            {
                close.push(id.clone());
            }
        }
        for id in close {
            self.close(&id).await?;
        }
        Ok(())
    }

    /// Close every live session. Failed closes retain ownership for retry.
    ///
    /// # Errors
    /// Returns the first provider or registry failure after attempting every close.
    pub(crate) async fn close_all(&mut self) -> Result<(), AgentManagerError> {
        self.generated_titles.close().await;
        let ids = self
            .live
            .keys()
            .chain(self.side_runners.keys())
            .cloned()
            .collect::<std::collections::BTreeSet<_>>();
        let mut first_error = None;
        for id in ids {
            if let Err(error) = self.close(&id).await {
                first_error.get_or_insert(error);
            }
        }
        first_error.map_or(Ok(()), Err)
    }

    async fn available_client(
        &self,
        provider: &str,
    ) -> Result<&dyn AgentClient, AgentManagerError> {
        let client = self
            .clients
            .get(provider)
            .ok_or_else(|| AgentManagerError::ProviderUnavailable(provider.to_owned()))?;
        if !client.is_available().await.map_err(map_session)? {
            return Err(AgentManagerError::ProviderUnavailable(provider.to_owned()));
        }
        Ok(client.as_ref())
    }

    async fn register_session(
        &mut self,
        agent_id: &str,
        mut session: Box<dyn AgentSession>,
        mut record: PersistedAgentRuntimeRecord,
        registration: Registration<'_>,
        permit: tokio::sync::OwnedSemaphorePermit,
    ) -> Result<PersistedAgentRuntimeRecord, AgentManagerError> {
        let inspected = session.runtime_info().await;
        let mut runtime_info = match inspected {
            Ok(info) if valid_runtime_info(&info, session.provider(), &record.provider) => info,
            Ok(_) | Err(_) => {
                return Err(self.reject_session(agent_id, session, record, permit).await);
            }
        };
        streaming::preserve_host_facts(&mut runtime_info, record.runtime_info.as_ref());
        let persistence = session.persistence().or(record.persistence.clone());
        if persistence.as_ref().is_some_and(|handle| {
            handle.provider != record.provider
                || runtime_info
                    .session_id
                    .as_ref()
                    .is_some_and(|session_id| session_id != &handle.session_id)
        }) {
            return Err(self.reject_session(agent_id, session, record, permit).await);
        }
        record.last_mode_id.clone_from(&runtime_info.mode_id);
        record.runtime_info = Some(runtime_info);
        record.persistence = persistence;
        record.last_status = if matches!(registration, Registration::Recovery) {
            AgentRuntimeStatus::Running
        } else {
            AgentRuntimeStatus::Idle
        };
        record.last_error = None;
        if self.owner.as_ref().is_some_and(|owner| {
            owner
                .bind(&record)
                .and_then(|()| owner.admitting(agent_id))
                .is_err()
        }) {
            return Err(self.reject_session(agent_id, session, record, permit).await);
        }
        let stored = if matches!(registration, Registration::Create) {
            self.registry.upsert(&record).map(|()| Some(record.clone()))
        } else {
            self.registry.update(agent_id, &|current| {
                let mut next = current.clone();
                if let Registration::Restore(overrides) = &registration {
                    overrides.apply(&mut next);
                    next.updated_at = now_timestamp();
                }
                next.runtime_info.clone_from(&record.runtime_info);
                next.last_mode_id.clone_from(&record.last_mode_id);
                next.persistence.clone_from(&record.persistence);
                next.last_status = record.last_status;
                next.last_error = None;
                next
            })
        };
        if let Ok(Some(current)) = stored {
            record = current;
        } else {
            let close_result = session.close().await;
            if close_result.is_err() {
                let calls = self.calls(&record.provider);
                self.live.insert(
                    agent_id.to_owned(),
                    LiveAgent::new(session, permit, record, false, calls),
                );
                return Err(AgentManagerError::Session);
            }
            return Err(AgentManagerError::Registry);
        }
        let calls = self.calls(&record.provider);
        self.live.insert(
            agent_id.to_owned(),
            LiveAgent::new(session, permit, record.clone(), true, calls),
        );
        Ok(record)
    }

    /// Ledger and account usage hooks for the calls of a session of `provider`.
    fn calls(&self, provider: &str) -> ledger::Calls {
        ledger::Calls::new(
            self.usage_ledger.clone(),
            self.usage_cache.activity(provider),
        )
    }

    async fn reject_session(
        &mut self,
        agent_id: &str,
        mut session: Box<dyn AgentSession>,
        record: PersistedAgentRuntimeRecord,
        permit: tokio::sync::OwnedSemaphorePermit,
    ) -> AgentManagerError {
        if session.close().await.is_err() {
            let calls = self.calls(&record.provider);
            self.live.insert(
                agent_id.to_owned(),
                LiveAgent::new(session, permit, record, false, calls),
            );
        }
        AgentManagerError::Session
    }
}

/// Schedule a generated name for the Workspace of `record` from its first user text.
///
/// The context is the first user text in `timeline`, else `prompt`. Internal Agents and Agents
/// outside a Workspace leave names unchanged.
fn name_workspace(
    names: &dyn model::workspace::lifecycle::WorkspaceNaming,
    timeline: Option<&crate::storage::timeline::Timeline>,
    record: &PersistedAgentRuntimeRecord,
    prompt: &str,
) {
    let Some(workspace) = record.workspace_id.clone().filter(|_| !record.internal) else {
        return;
    };
    let context = timeline
        .and_then(|timeline| timeline.first_user_text(&record.id).ok().flatten())
        .unwrap_or_else(|| prompt.to_owned());
    let config = record.config.as_ref();
    names.schedule(
        workspace,
        context,
        Some(domain::summary::SummarySelection {
            provider: record.provider.clone(),
            model: config.and_then(|config| config.model.clone()),
            thinking_option_id: config.and_then(|config| config.thinking_option_id.clone()),
        }),
    );
}

/// Agent facts for MCP credential decisions, read from a durable record.
fn mcp_subject(record: &PersistedAgentRuntimeRecord) -> McpSubject<'_> {
    McpSubject {
        agent_id: &record.id,
        internal: record.internal,
        owner: record.owner.as_ref(),
        labels: &record.labels,
    }
}

fn valid_runtime_info(
    info: &StoredAgentRuntimeInfo,
    session_provider: &str,
    expected: &str,
) -> bool {
    info.provider == expected && session_provider == expected
}

fn validate_identity(agent_id: &str, spec: &AgentSessionSpec) -> Result<(), AgentManagerError> {
    let fields = [agent_id, spec.provider.as_str(), spec.cwd.as_str()];
    if agent_id.len() > 128
        || fields.iter().any(|value| {
            value.is_empty() || value.len() > 4096 || value.chars().any(char::is_control)
        })
    {
        return Err(AgentManagerError::InvalidRequest);
    }
    Ok(())
}

fn publish_failure_activity(
    events: &SessionEvents,
    agent_id: &str,
    timestamp: &str,
    record: &PersistedAgentRuntimeRecord,
) {
    events.publish(
        SessionEventKind::ActivityLog,
        &json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "timestamp": timestamp,
            "type": "error",
            "content": record.last_error.as_deref().unwrap_or("Provider execution failed"),
            "metadata": {"agentId": agent_id},
        }),
    );
}

/// Publish the attention of `record`'s turn that ended at `timestamp`, marked `muted` when the
/// committed record says it must not raise a notification.
fn publish_terminal_attention(
    events: &SessionEvents,
    record: &PersistedAgentRuntimeRecord,
    timestamp: &str,
    failed: bool,
) {
    let mut payload = json!({
        "agentId": record.id,
        "reason": if failed { "error" } else { "finished" },
        "timestamp": timestamp,
    });
    if record.mutes_attention() {
        payload["muted"] = json!(true);
    }
    events.publish(SessionEventKind::AgentAttention, &payload);
}

fn begin_input_status(
    registry: &dyn AgentRuntimeRegistry,
    agent_id: &str,
    prompt: &provider_core::protocol::prompt::AgentPrompt,
) -> Result<PersistedAgentRuntimeRecord, AgentManagerError> {
    let now = now_timestamp();
    let restarting = prompt
        .client_message_id
        .as_deref()
        .is_some_and(|message| message.starts_with(recovery::RESTART_INPUT_PREFIX));
    registry
        .update(agent_id, &|current| {
            let mut next = current.clone();
            next.last_status = AgentRuntimeStatus::Running;
            next.updated_at.clone_from(&now);
            if !restarting {
                next.last_user_message_at = Some(now.clone());
            }
            next.last_activity_at = Some(now.clone());
            next.last_error = None;
            next.shared_attention = None;
            next.requires_attention = false;
            next.attention_reason = None;
            next.attention_timestamp = None;
            quota_resume::clear(&mut next);
            suggestions::clear(&mut next);
            if titles::missing(current) {
                next.title = titles::from_prompt(&prompt.text);
                next.title_origin = next
                    .title
                    .as_ref()
                    .map(|_| domain::agent_runtime::TitleOrigin::Prompt);
            }
            next
        })
        .map_err(map_registry)?
        .ok_or_else(|| AgentManagerError::NotFound(agent_id.to_owned()))
}

fn restore_command_admission(
    registry: &dyn AgentRuntimeRegistry,
    agent_id: &str,
    before: &PersistedAgentRuntimeRecord,
    admission: &PersistedAgentRuntimeRecord,
) -> Result<(), AgentManagerError> {
    registry
        .update(agent_id, &|current| {
            let mut next = current.clone();
            if current.last_status == admission.last_status
                && current.updated_at == admission.updated_at
                && current.last_user_message_at == admission.last_user_message_at
                && current.last_activity_at == admission.last_activity_at
                && current.last_error == admission.last_error
                && current.requires_attention == admission.requires_attention
                && current.attention_reason == admission.attention_reason
                && current.attention_timestamp == admission.attention_timestamp
            {
                next.last_status = before.last_status;
                next.updated_at.clone_from(&before.updated_at);
                next.last_user_message_at
                    .clone_from(&before.last_user_message_at);
                next.last_activity_at.clone_from(&before.last_activity_at);
                next.last_error.clone_from(&before.last_error);
                next.shared_attention.clone_from(&before.shared_attention);
                next.requires_attention = before.requires_attention;
                next.attention_reason = before.attention_reason;
                next.attention_timestamp
                    .clone_from(&before.attention_timestamp);
                // No turn ran, so the suggestion the admission cleared still follows the last one.
                if let Some(text) = suggestions::kept(before) {
                    suggestions::keep(&mut next, text);
                }
                if current.title == admission.title
                    && current.title_origin == admission.title_origin
                {
                    next.title.clone_from(&before.title);
                    next.title_origin = before.title_origin;
                }
            }
            next
        })
        .map_err(map_registry)?;
    Ok(())
}

struct TerminalStatus<'a> {
    next_status: AgentRuntimeStatus,
    failed: bool,
    ended: bool,
    session_permission: bool,
    now: &'a str,
}

fn commit_terminal_status(
    registry: &dyn AgentRuntimeRegistry,
    daemon_config: Option<&dyn model::storage::daemon_config::DaemonConfigStore>,
    id: &str,
    agent: &LiveAgent,
    status: &TerminalStatus<'_>,
) -> Result<Option<PersistedAgentRuntimeRecord>, AgentManagerError> {
    let origin = agent.origin;
    let quiet = status.ended && !status.failed && attention::disabled(daemon_config);
    registry
        .update(id, &|current| {
            let mut next = current.clone();
            next.last_status = status.next_status;
            next.last_error = status
                .failed
                .then(|| streaming::failure_message(agent).into_owned());
            quota_resume::settle(&mut next, agent, status.ended);
            status.now.clone_into(&mut next.updated_at);
            next.last_activity_at = Some(status.now.to_owned());
            next.shared_attention = None;
            next.requires_attention = status.session_permission || status.ended;
            next.attention_reason =
                next.requires_attention
                    .then_some(if status.session_permission {
                        domain::agent_runtime::AgentAttentionReason::Permission
                    } else if status.failed {
                        domain::agent_runtime::AgentAttentionReason::Error
                    } else {
                        domain::agent_runtime::AgentAttentionReason::Finished
                    });
            next.attention_timestamp = next.requires_attention.then(|| status.now.to_owned());
            // Decided from the committed labels, which outlive the live snapshot.
            next.muted_attention =
                (quiet && attention::background(origin, current)).then(|| status.now.to_owned());
            next
        })
        .map_err(map_registry)
}

const fn map_registry(
    _: domain::agent_runtime::registry::AgentRuntimeRegistryError,
) -> AgentManagerError {
    AgentManagerError::Registry
}

const fn map_timeline(error: &AgentManagerError) -> model::ErrorCode {
    use model::ErrorCode;
    match error {
        AgentManagerError::NotFound(_) => ErrorCode::AgentNotFound,
        AgentManagerError::ProviderUnavailable(_) | AgentManagerError::MissingPersistence(_) => {
            ErrorCode::UnsupportedCapability
        }
        _ => ErrorCode::AgentIo,
    }
}

fn map_session(error: AgentSessionError) -> AgentManagerError {
    match error {
        AgentSessionError::Busy => AgentManagerError::Busy,
        AgentSessionError::Rejected => AgentManagerError::SessionRejected,
        AgentSessionError::CommandCatalogChanged => AgentManagerError::CommandCatalogChanged,
        AgentSessionError::Unavailable | AgentSessionError::Failed => AgentManagerError::Session,
        AgentSessionError::History(error) => AgentManagerError::History(error.to_string()),
    }
}

#[cfg(test)]
mod tests;

fn persist_runtime(
    registry: &dyn AgentRuntimeRegistry,
    id: &str,
    agent: &mut LiveAgent,
) -> Result<(), AgentManagerError> {
    if let Some(info) = &agent.pending_runtime {
        registry
            .update(id, &|current| {
                let mut next = current.clone();
                let mut info = info.clone();
                streaming::preserve_host_facts(&mut info, current.runtime_info.as_ref());
                next.runtime_info = Some(info);
                next
            })
            .map_err(map_registry)?;
        agent.pending_runtime = None;
    }
    Ok(())
}
