//! Provider-owned Agent sessions used by the independent server.
//!
//! These contracts mirror the create/resume, runtime inspection, persistence and close portion
//! of Paseo's `AgentClient` and `AgentSession`. A concrete provider adapter owns native execution.

use std::borrow::Cow;
use std::fmt::Debug;
use std::time::Duration;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig, StoredAgentRuntimeInfo};

use crate::ports::bot_session::{BotSessionSupport, InstructionDelivery};
use crate::ports::native_history::CwdLookup;

/// Explanation shown when the provider's own login is missing or unusable.
pub const SIGN_IN_REQUIRED: &str =
    "the provider is signed out on this host; sign in with its CLI there, then retry";

/// Provider failure safe to expose at the application boundary.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum AgentSessionError {
    /// The provider cannot currently start or resume a session.
    #[error("provider is unavailable")]
    Unavailable,
    /// The provider failed an operation or returned inconsistent facts.
    #[error("provider session operation failed")]
    Failed,
    /// The provider rejected a request while the transport remains usable.
    #[error("provider rejected the session operation")]
    Rejected,
    /// The native session changed before a command was written; ownership must be rechecked.
    #[error("provider command catalog changed before admission")]
    CommandCatalogChanged,
    /// The native session is already owned by another interactive writer.
    #[error("provider session is in use")]
    Busy,
    /// The provider's own login is missing or unusable, so no session can start.
    #[error("{SIGN_IN_REQUIRED}")]
    SignInRequired,
    /// A native history read failed with payload-free page and budget context.
    #[error(transparent)]
    History(super::native_history::HistoryError),
}

/// Session-scoped routing for a slash command whose native ownership may vary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandRoute {
    /// Execute the host-managed command beside the active turn.
    OutOfBand,
    /// Deliver the command as ordinary provider input.
    Foreground,
    /// The native catalog is being obtained; a queued input may safely wait.
    Pending,
    /// Ownership is unknown, so admission must not interrupt a running turn.
    Unavailable,
}

/// Provider-independent inputs required to construct or resume a native session.
#[derive(Debug, Clone, PartialEq)]
pub struct AgentSessionSpec {
    /// Provider identity.
    pub provider: String,
    /// Native session working directory.
    pub cwd: String,
    /// Persistable provider configuration.
    pub config: StoredAgentConfig,
    /// OS write confinement for the native process tree; never persisted with the Agent.
    pub confinement: Option<domain::workspace::sandbox::WriteConfinement>,
    /// Whether the host shows the next user prompt that the provider predicts after a turn.
    /// An adapter asks its provider for predictions only when this is set, because each one
    /// is a further model request; never persisted with the Agent.
    pub prompt_suggestions: bool,
    /// Workspace that owns the Agent, exported to its native processes as `AIT_WORKSPACE_ID`
    /// so the Agent can address its own Workspace; never persisted with the Agent.
    pub workspace_id: Option<String>,
}

/// Whether a resumed native session may accept a new foreground turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentResumePurpose {
    /// Resume an active Agent for interaction.
    Interactive,
    /// Read the history of an archived Agent without claiming an interactive writer.
    History,
}

/// Native foreground-turn progress or result. This is not a host Run or Message tree.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub enum AgentTurnEvent {
    /// A native autonomous foreground turn started, for example while pursuing a Codex goal.
    Started(String),
    /// The native command catalog changed or became unavailable.
    CommandsChanged,
    /// Native child progress or lifecycle, independent of the foreground turn's completion.
    Subagent(super::controls::SubagentEvent),
    /// Final result of a previously queued parent-owned child control.
    ChildControl {
        /// Adapter receipt token returned by the initial control call.
        token: String,
        /// Native outcome, distinct from the child's eventual lifecycle status.
        outcome: super::controls::ChildControlOutcome,
    },
    /// One incremental display event with a retry-stable observation identity.
    Progress {
        /// Unique identity for this observation, distinct from the native item identity.
        observation: String,
        /// Text delta or tool snapshot, keyed by the eventual completed native item.
        entry: crate::protocol::timeline::NativeItem,
    },
    /// A live native approval; the request payload is never written to display history.
    PermissionRequested(serde_json::Value),
    /// The native provider withdrew or resolved a previously published permission request.
    PermissionResolved(String),
    /// One immutable normalized display item produced by the provider adapter.
    Timeline(crate::protocol::timeline::NativeItem),
    /// Complete authoritative native transcript, reconciled atomically before turn settlement.
    History(Vec<crate::protocol::timeline::NativeItem>),
    /// The native provider discarded output it had already streamed, such as a reply it retries.
    /// Each string is the `key` of a previously emitted item; unknown keys are ignored.
    Retracted(Vec<String>),
    /// Complete current usage snapshot; consumers replace rather than sum repeated observations.
    Usage(crate::protocol::usage::AgentUsage),
    /// One additive model request for the usage ledger; consumers sum distinct segments.
    RequestUsage(super::usage_ledger::RequestUsage),
    /// Native initialization resolved the session's actual model or runtime settings.
    RuntimeInfo(StoredAgentRuntimeInfo),
    /// The provider predicted the user's next prompt for the turn that just ended. It is
    /// reported outside a foreground turn and is never part of display history.
    PromptSuggestion(String),
    /// The native provider drained its turn successfully.
    Completed(Option<String>),
    /// The native provider acknowledged interruption.
    Cancelled,
    /// The native provider failed, exited, or requested unsupported interaction.
    Failed,
}

/// Live provider session. Closing releases resources without deleting native history.
/// Shared account inspection must produce sendable futures, so sessions are also `Sync`.
#[async_trait::async_trait]
pub trait AgentSession: Debug + Send + Sync {
    /// Whether this writer can control verified descendants beyond its direct native children.
    ///
    /// The host still validates the complete observed ancestry and dispatches through this
    /// managed root. Adapters must reject targets they cannot control in `begin_child_guide`
    /// and `begin_child_stop`; this declaration never grants a descendant its own writer.
    fn supports_descendant_controls(&self) -> bool {
        false
    }

    /// Queue guidance for a verified native child through this parent's managed writer.
    ///
    /// The returned token correlates the later [`AgentTurnEvent::ChildControl`]; this method
    /// does not wait for a native reply and delivery is never automatically retried.
    ///
    /// # Errors
    /// Returns unavailable when unsupported, rejected for invalid inputs, or busy on saturation.
    fn begin_child_guide(
        &mut self,
        _child_id: &str,
        _message: &str,
    ) -> Result<super::controls::ChildControlReceipt, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Queue stop for a verified native child through this parent's managed writer.
    ///
    /// The returned token correlates the later [`AgentTurnEvent::ChildControl`]. Acceptance
    /// does not assert the child has already terminated.
    ///
    /// # Errors
    /// Returns unavailable when unsupported, rejected for invalid inputs, or busy on saturation.
    fn begin_child_stop(
        &mut self,
        _child_id: &str,
    ) -> Result<super::controls::ChildControlReceipt, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Attach a connection-owned native audio stream. Unsupported adapters reject it.
    async fn start_realtime(
        &mut self,
        _endpoint: model::realtime::Endpoint,
    ) -> Result<(), AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Whether native audio requires low-latency polling even without a text turn.
    fn realtime_active(&self) -> bool {
        false
    }

    /// Perform the native requests due before observing events, such as draining bounded
    /// microphone input, native cancellation, or asking for the prediction of the next prompt.
    async fn service_realtime(&mut self) -> Result<(), AgentSessionError> {
        Ok(())
    }

    /// Resolve the session's account before deciding whether a quota read can reuse history.
    /// # Errors
    /// Returns native authentication inspection failures, without exposing credentials.
    async fn prepare_account_usage(
        &self,
    ) -> Result<super::account_usage::PreparedUsage<'_>, AgentSessionError> {
        let report = self.account_usage();

        Ok(super::account_usage::PreparedUsage {
            identity: None,
            report,
        })
    }
    /// Return session-scoped controls when native composition owns the available choices.
    /// `config` includes pending user selections; `None` retains client-level controls.
    fn control_settings(&self, _config: &StoredAgentConfig) -> Option<serde_json::Value> {
        None
    }

    /// Validate a proposed configuration against this session's native constraints.
    /// `config` is the proposed configuration; success permits further catalog validation.
    /// # Errors
    /// Returns rejection before persisting a change that cannot apply to this session.
    fn validate_config_update(&self, _config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        Ok(())
    }

    /// Return safe classified failure facts before the failed native connection is closed.
    fn failure_diagnostic(&self) -> Option<super::diagnostics::Diagnostic> {
        None
    }
    /// Return the native plan window rejected during this turn, if the provider identifies it.
    fn rejected_window(&self) -> Option<super::diagnostics::SubscriptionLimit> {
        None
    }

    /// Whether account usage `window` applies to this conversation. By default only the
    /// provider's summary window counts, excluding unrelated model and product pools.
    fn is_plan_window(&self, window: &serde_json::Value) -> bool {
        window["summary"] == true
    }

    /// Read plan quota using this session's actual native launch environment.
    ///
    /// Returns safe native account facts, never authentication material.
    /// # Errors
    /// Returns unavailable when the adapter has no session-scoped accounting support.
    async fn account_usage(&self) -> Result<serde_json::Value, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Whether this session publishes `AgentTurnEvent::RequestUsage` for its turns.
    /// Without it, the ledger records the session's calls with missing token usage.
    fn reports_token_usage(&self) -> bool {
        false
    }

    /// Return the most recent failure's user-visible explanation, if available.
    ///
    /// Adapters must exclude credentials and private diagnostics, and keep the message at most
    /// 4096 bytes. The explanation remains available after closing a failed session.
    fn failure_message(&self) -> Option<Cow<'_, str>> {
        None
    }

    /// Native foreground work was accepted but its start notification has not arrived yet.
    fn pending_foreground(&self) -> bool {
        false
    }

    /// Decide command routing from this session's native catalog, when supported.
    /// `None` preserves the adapter's existing provider-wide routing.
    fn command_route(&self, _text: &str) -> Option<CommandRoute> {
        None
    }

    /// The complete native command catalog for this session, when it is known.
    fn command_catalog(&self) -> Option<Vec<serde_json::Value>> {
        None
    }

    /// Withdraw accepted autonomous work that has not announced a foreground turn yet.
    /// # Errors
    /// Returns native transport failures; an uncertain cancellation is never reported successful.
    async fn cancel_pending(&mut self) -> Result<(), AgentSessionError> {
        Ok(())
    }

    /// Translate an owned slash command into the same durable configuration patch as the UI.
    /// The runtime validates and persists this patch through its normal configuration path.
    /// Return `Rejected` for malformed arguments and `None` for commands with native effects.
    ///
    /// # Errors
    ///
    /// Returns a rejection for malformed owned commands or an adapter error if their
    /// current configuration cannot be resolved. No mutation occurs in this method.
    fn command_config_patch(
        &self,
        _prompt: &crate::protocol::prompt::AgentPrompt,
        _config: &StoredAgentConfig,
    ) -> Result<Option<crate::protocol::agent_config::ConfigPatch>, AgentSessionError> {
        Ok(None)
    }

    /// Execute a provider command that does not interrupt or replace the active input turn.
    /// # Errors
    /// Returns rejected before mutation for unsupported commands, or uncertain transport failure.
    async fn out_of_band(
        &mut self,
        _prompt: &crate::protocol::prompt::AgentPrompt,
    ) -> Result<(), AgentSessionError> {
        Err(AgentSessionError::Rejected)
    }
    /// Current verified native descendants observed by this live session.
    fn subagents(&self) -> Vec<super::controls::NativeSubagent> {
        Vec::new()
    }
    /// Adopt terminal descendant outcomes verified from provider-owned durable state, so a later
    /// stop of this session cannot replace them.
    fn settle_subagents(&self, _children: &[super::controls::NativeSubagent]) {}
    /// Prepare a session-scoped question answer that requires durable user-input admission.
    /// This has no side effects; call `respond_permission` only after admission succeeds.
    /// # Errors
    /// Returns rejected for stale or invalid answers.
    fn prepare_permission_response(
        &self,
        _id: &str,
        _response: &serde_json::Value,
    ) -> Result<Option<crate::protocol::prompt::AgentPrompt>, AgentSessionError> {
        Ok(None)
    }

    /// Configuration explicitly authorized by an approval, applied before its follow-up input.
    /// # Errors
    /// Returns rejected for stale or invalid approval responses.
    fn permission_config_patch(
        &self,
        _id: &str,
        _response: &serde_json::Value,
    ) -> Result<Option<crate::protocol::agent_config::ConfigPatch>, AgentSessionError> {
        Ok(None)
    }

    /// Inspect pending approvals for reconnecting clients; IDs expire with this native session.
    fn pending_permissions(&self) -> Vec<serde_json::Value> {
        Vec::new()
    }

    /// Identify who requested one currently pending approval by its native request ID.
    /// `Child` contains a verified native descendant ID, never a host Agent ID.
    /// Return `Unknown` when a suspected descendant has not been verified; the host
    /// must not display that request as a session approval or answer it.
    fn permission_requester(&self, _request_id: &str) -> super::controls::PermissionRequester {
        super::controls::PermissionRequester::Session
    }

    /// Answer one pending approval without extending its authority to later calls.
    /// # Errors
    /// Returns rejected for stale/invalid answers, or a native transport failure.
    async fn respond_permission(
        &mut self,
        _id: &str,
        _response: &serde_json::Value,
    ) -> Result<(), AgentSessionError> {
        Err(AgentSessionError::Rejected)
    }
    /// Return the provider that owns this session.
    fn provider(&self) -> &str;

    /// Inspect current provider facts after creation or resume.
    ///
    /// # Errors
    /// Returns a provider error when the native runtime cannot be inspected.
    async fn runtime_info(&mut self) -> Result<StoredAgentRuntimeInfo, AgentSessionError>;

    /// Describe the native identity required to resume this session, if available.
    fn persistence(&self) -> Option<AgentPersistenceHandle>;

    /// Start one text-only foreground turn and return its native identity.
    ///
    /// # Errors
    /// Returns an error for a busy, history-only, or unsupported session.
    async fn start_turn(
        &mut self,
        _text: &str,
        _config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Whether this session's current model takes pictures inline in a prompt.
    ///
    /// A caller that can name a picture another way, such as the Bot with a file path, asks
    /// before sending so it need not rely on [`Self::start_input`] rejecting the whole input.
    /// The default is `false`, matching the text-only [`Self::start_input`] default.
    fn accepts_images(&self) -> bool {
        false
    }

    /// Submit one validated rich input, preserving attachment order and output constraints.
    /// # Errors
    /// Legacy implementations reject non-text input instead of silently dropping it.
    async fn start_input(
        &mut self,
        prompt: &crate::protocol::prompt::AgentPrompt,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        prompt.validate()?;
        if !prompt.is_plain_text() {
            return Err(AgentSessionError::Rejected);
        }
        self.start_turn(&prompt.text, config).await
    }

    /// Append text to exactly `turn_id`; success means admission at the adapter's native boundary.
    /// Codex acknowledges its RPC; Claude accepts input on its live SDK stream and echoes it later.
    /// # Errors
    /// Returns rejected for unsupported or definitively refused input. Other errors leave
    /// admission uncertain and must never trigger an automatic resubmission.
    async fn steer_turn(&mut self, _turn_id: &str, _text: &str) -> Result<(), AgentSessionError> {
        Err(AgentSessionError::Rejected)
    }

    /// Steer with complete rich input; unsupported providers must reject without partial admission.
    /// # Errors
    /// Returns definitive rejection or uncertain provider/transport failure.
    async fn steer_input(
        &mut self,
        turn_id: &str,
        prompt: &crate::protocol::prompt::AgentPrompt,
    ) -> Result<(), AgentSessionError> {
        prompt.validate()?;
        if !prompt.is_plain_text() {
            return Err(AgentSessionError::Rejected);
        }
        self.steer_turn(turn_id, &prompt.text).await
    }

    /// Interrupt the identified native turn without deleting session history.
    ///
    /// # Errors
    /// Returns an error when the provider cannot acknowledge interruption.
    async fn cancel_turn(&mut self, _turn_id: &str) -> Result<(), AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Read a queued progress or terminal event without waiting for new provider output.
    ///
    /// # Errors
    /// Returns an error if the provider connection has failed.
    fn poll_turn(&mut self) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        Ok(None)
    }

    /// Release any idle native process or transport without closing this session or deleting
    /// durable history, when the session can transparently reconnect on later input.
    ///
    /// Called by the runtime once no foreground turn, queued input, or host-tracked pending
    /// interaction remains. Adapters that still own active background work (such as detached
    /// daemons or running native subagents) or cannot resume their native session must retain
    /// their transport and return `Ok(())`.
    ///
    /// # Errors
    /// Returns a provider error if releasing the idle transport left runtime ownership uncertain.
    async fn release_idle(&mut self) -> Result<(), AgentSessionError> {
        Ok(())
    }

    /// Release the live native runtime without deleting its durable history.
    ///
    /// # Errors
    /// Returns a provider error if runtime ownership remains uncertain.
    async fn close(&mut self) -> Result<(), AgentSessionError>;
}

/// Factory and availability boundary for one independent provider adapter.
#[async_trait::async_trait]
pub trait AgentClient: Debug + Send + Sync {
    /// Manage host-owned model connections. Requests may contain write-only credentials.
    /// Return only public connection descriptors. Never forward the request to a session.
    ///
    /// # Errors
    /// Returns unavailable for unsupported adapters, rejected for invalid settings,
    /// or failed when the store or connection test fails.
    async fn model_connections(
        &self,
        _request: serde_json::Value,
    ) -> Result<Vec<serde_json::Value>, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Construct an isolated BTW runner without creating or resuming a main writer.
    ///
    /// `spec` supplies the selected model, sandbox policy and auxiliary directory.
    /// # Errors
    /// Returns unavailable when runtime isolation cannot be verified without inference.
    async fn create_side_questions(
        &self,
        _spec: &super::side_questions::SideRunnerSpec,
    ) -> Result<Box<dyn super::side_questions::SideQuestions>, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Whether this adapter accepts a session-private HTTP MCP connection.
    fn supports_agent_mcp(&self) -> bool {
        false
    }

    /// Whether a resumed session can exclude every inherited MCP server.
    ///
    /// Shared Agent input requires this guarantee even when the adapter accepts a private MCP.
    fn supports_mcp_isolation(&self) -> bool {
        false
    }

    /// Whether this adapter launches its native process under `AgentSessionSpec::confinement`.
    ///
    /// Adapters that ignore the field must keep the default so sandboxed launches fail closed.
    fn supports_write_confinement(&self) -> bool {
        false
    }

    /// Whether a `tool_policy` pre-approval only adds to what the session may run without
    /// asking and leaves every other tool of the same MCP server available, so the runtime may
    /// pre-approve a Bot ticket worker's own report tool (ADR-274).
    ///
    /// Adapters whose pre-approval is an exclusive allowlist, or that refuse a tool policy, keep
    /// the default.
    fn additive_tool_preapproval(&self) -> bool {
        false
    }

    /// How a Bot's own hidden Agent is configured on this adapter.
    ///
    /// The default delivers instructions as a turn prefix, uses the provider's default mode
    /// and preapproves nothing, so approval-gated `ait` tools are denied automatically.
    fn bot_session_support(&self) -> BotSessionSupport {
        BotSessionSupport {
            instructions: InstructionDelivery::TurnPrefix,
            read_only_mode: None,
            tool_preapproval: false,
            ait_tools: self.supports_agent_mcp(),
        }
    }

    /// Working-directory spelling this adapter's native session lookup expects.
    fn cwd_lookup(&self) -> CwdLookup {
        CwdLookup::Canonical
    }

    /// Return the total catalog budget, including queueing and availability checks.
    fn discovery_timeout(&self) -> Duration {
        Duration::from_secs(30)
    }

    /// Whether this adapter implements native session listing and import inspection.
    fn supports_session_import(&self) -> bool {
        false
    }

    /// Whether this adapter can page through native session history read-only,
    /// without creating, restoring or activating a native writer.
    fn supports_session_preview(&self) -> bool {
        false
    }

    /// Whether this adapter natively predicts a follow-up prompt after a turn.
    fn supports_prompt_suggestions(&self) -> bool {
        false
    }

    /// Whether this adapter accepts a launch command from the Host's provider settings.
    fn supports_launch_command(&self) -> bool {
        false
    }

    /// Whether a session of this adapter receives `StoredAgentConfig::system_prompt` as model
    /// instructions, so the runtime may append the Host's own instructions to it.
    ///
    /// Adapters that refuse a system prompt keep the default.
    fn supports_system_prompt(&self) -> bool {
        false
    }

    /// Whether this adapter can resume directly and independently page its display history.
    fn supports_history_pages(&self) -> bool {
        false
    }

    /// Whether native history can be replayed as a complete authoritative transcript.
    /// Adapters without replay retain the server's already persisted display timeline.
    fn supports_history_replay(&self) -> bool {
        true
    }

    /// Whether a turn interrupted by an unexpected host restart resumes on its own: the runtime
    /// queues a continuation input on the saved native session instead of only reporting the
    /// interruption (ADR-177).
    ///
    /// Only adapters whose resumed session reliably continues from saved history return `true`.
    fn continues_interrupted_turns(&self) -> bool {
        false
    }

    /// Whether a live session's own descendant observations are complete, so the runtime may
    /// skip native subagent discovery while that session reports any children.
    fn live_subagents_are_complete(&self) -> bool {
        false
    }

    /// Mode recorded for a session adopted from native history whose configuration names none.
    fn imported_session_mode(&self) -> &'static str {
        "read-only"
    }

    /// Display name, description and default mode added to this adapter's catalog entry.
    ///
    /// The default adds nothing beyond the discovered models and modes.
    fn catalog_presentation(&self) -> Option<super::catalog::CatalogPresentation> {
        None
    }

    /// Native program and log locations for local incident evidence.
    ///
    /// The default contributes no harness section to incident reports.
    fn harness_evidence(&self) -> Option<super::harness_evidence::HarnessEvidenceSource> {
        None
    }

    /// Create a session with ephemeral environment overrides for its native child process.
    ///
    /// Default adapters accept an empty environment and reject unsupported nonempty values.
    /// # Errors
    /// Returns validation or provider errors without persisting environment values.
    async fn create_session_with_environment(
        &self,
        spec: &AgentSessionSpec,
        environment: &super::environment::AgentEnvironment,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        if !environment.is_empty() {
            return Err(AgentSessionError::Rejected);
        }
        self.create_session(spec).await
    }

    /// Whether this adapter implements an isolated auxiliary generation channel.
    fn supports_summary_generation(&self) -> bool {
        false
    }

    /// Select this adapter's auxiliary model from its discovered model catalog.
    ///
    /// Returns `None` when no suitable small model is available. Explicit user model
    /// overrides are resolved separately and do not inherit the foreground model.
    fn summary_model(
        &self,
        _models: &[serde_json::Value],
    ) -> Option<domain::summary::SummarySelection> {
        None
    }

    /// Run an isolated, tool-disabled structured request without registering a foreground Agent.
    /// Any temporary native history is cleaned up by the adapter.
    /// `spec` selects cwd/model/reasoning; `prompt` is source-only wording and `schema` its output.
    /// # Errors
    /// Returns unavailable for unsupported providers, or safe protocol/timeout failures.
    async fn generate_summary(
        &self,
        _spec: &AgentSessionSpec,
        _prompt: &str,
        _schema: &serde_json::Value,
    ) -> Result<String, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Whether this text names a provider command that bypasses foreground input scheduling.
    fn handles_out_of_band(&self, _text: &str) -> bool {
        false
    }

    /// Whether every successful command catalog retains all native name claimants.
    fn commands_include_ownership(&self) -> bool {
        false
    }

    /// Invalidate adapter-cached discovery data for `cwd` before a fresh snapshot read.
    /// Default no-op; adapters with a discovery cache (e.g. the OMP role catalog) override it.
    fn refresh_discovery_cache(&self, _cwd: &str) {}

    /// Store that owns this provider's presets without performing discovery I/O.
    fn preset_backend(&self) -> super::preset::PresetBackend {
        super::preset::PresetBackend::Ait
    }

    /// Report this provider's preset store and the operations it supports.
    ///
    /// Ait-managed presets are served by the caller, so adapters answer only for a native store.
    /// The default reports no native store, which leaves the unified editor on the Ait backend.
    async fn preset_descriptor(&self, _cwd: &str) -> super::preset::PresetDescriptor {
        super::preset::PresetDescriptor::managed(super::preset::PresetBackend::Ait)
    }

    /// List this provider's **native** presets, when the harness owns them.
    ///
    /// Adapters without a native store return an empty list; the caller then reads its own.
    /// # Errors
    /// Returns a client-readable reason when the native store cannot be read.
    async fn native_presets(
        &self,
        _cwd: &str,
    ) -> Result<Vec<super::preset::PresetEntry>, super::preset::PresetError> {
        Ok(Vec::new())
    }

    /// Create or replace one native preset.
    ///
    /// # Errors
    /// Returns a client-readable reason; nothing is written on rejection.
    async fn save_native_preset(
        &self,
        _cwd: &str,
        _preset: &super::preset::Preset,
    ) -> Result<(), super::preset::PresetError> {
        Err(super::preset::PresetError::Unavailable(
            "This provider has no native preset store".to_owned(),
        ))
    }

    /// Remove one native preset.
    ///
    /// # Errors
    /// Returns a client-readable reason; nothing is written on rejection.
    async fn delete_native_preset(
        &self,
        _cwd: &str,
        _name: &str,
    ) -> Result<(), super::preset::PresetError> {
        Err(super::preset::PresetError::Unavailable(
            "This provider has no native preset store".to_owned(),
        ))
    }

    /// Restore durable session-scoped questions without opening a native writer.
    /// Native tool approvals are deliberately excluded because their transport has expired.
    fn persisted_permissions(&self, _handle: &AgentPersistenceHandle) -> Vec<serde_json::Value> {
        Vec::new()
    }
    /// Describe selectable modes/features and implemented native control flags without I/O.
    fn settings(&self, _config: &StoredAgentConfig) -> serde_json::Value {
        serde_json::json!({"availableModes":[],"features":[],"capabilities":{}})
    }

    /// Report host desktop-driver availability for adapters that accept the Ait desktop control.
    fn computer_use_available(&self) -> Option<bool> {
        None
    }

    /// Inspect the proposed configuration's features without registering a durable Agent.
    ///
    /// `spec` supplies a normalized directory and draft settings. Adapters may perform bounded
    /// capability discovery, but must not submit user input or retain a native writer.
    /// # Errors
    /// Returns provider unavailability or a malformed capability response.
    async fn draft_features(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<Vec<serde_json::Value>, AgentSessionError> {
        if !self.is_available().await? {
            return Err(AgentSessionError::Unavailable);
        }
        serde_json::from_value(self.settings(&spec.config)["features"].take())
            .map_err(|_| AgentSessionError::Failed)
    }
    /// Validate dynamic selections before committing configuration.
    /// # Errors
    /// Returns unsupported settings or unavailable native discovery.
    async fn validate_selection(&self, spec: &AgentSessionSpec) -> Result<(), AgentSessionError> {
        self.validate_config(&spec.config)
    }

    /// Return whether `config` preserves the native session binding in `handle`.
    /// Check the saved state without I/O or opening a writer. Most providers can apply
    /// any otherwise valid selection when the session reopens.
    fn accepts_saved_config(
        &self,
        _handle: &AgentPersistenceHandle,
        _config: &StoredAgentConfig,
    ) -> bool {
        true
    }

    /// Inspect launch and authentication availability without exposing credentials.
    /// Unavailable catalog snapshots may display this guidance; keep it within 4096 bytes.
    /// # Errors
    /// Returns unsupported diagnostics or an inspection failure.
    async fn diagnostic(&self) -> Result<String, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// List the MCP servers a session in a validated working directory would load from the
    /// native configuration, as `{name, url, type, product}` objects (`url` is null for stdio
    /// servers, `type` is the transport, `product` is the server's own name once it answered).
    /// Claude lists them as a session that keeps some of them (`toolPolicy.mcp.keep`) loads them:
    /// without claude.ai connectors.
    /// # Errors
    /// Returns unavailable native support or an inspection failure.
    async fn mcp_servers(
        &self,
        _spec: &AgentSessionSpec,
    ) -> Result<Vec<serde_json::Value>, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Read native account quota facts, not local estimates of token consumption.
    /// # Errors
    /// Returns unsupported accounting or a native query failure.
    async fn usage(&self) -> Result<serde_json::Value, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Close and reap shared quota resources after the host has drained its usage tasks.
    /// # Errors
    /// Returns a native resource cleanup failure.
    async fn close_usage(&self) -> Result<(), AgentSessionError> {
        Ok(())
    }

    /// Cheap local credential generation for host quota cache lookup, without network/process I/O.
    /// `None` keeps native identity inspection mandatory; implementations must change this key
    /// whenever login or launch authority changes and must never expose its source material.
    async fn usage_cache_key(&self) -> Option<super::account_usage::UsageIdentity> {
        None
    }

    /// Cheap account identity for a quota query in the validated `cwd` launch context.
    /// Directory-dependent credentials must participate in this key. Unknown identity disables
    /// reuse; the host never substitutes its default login for a directory-scoped query.
    async fn usage_cache_key_in(&self, _cwd: &str) -> Option<super::account_usage::UsageIdentity> {
        None
    }

    /// Prepare native quota facts using the account a session in validated `cwd` would use.
    ///
    /// # Errors
    /// Returns unavailable when the adapter cannot bind quota inspection to this directory,
    /// or a native identity inspection failure. It must not execute a model turn.
    async fn prepare_usage_in(
        &self,
        _cwd: &str,
    ) -> Result<super::account_usage::PreparedUsage<'_>, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Resolve the host's account before deciding whether its quota read can reuse history.
    /// # Errors
    /// Returns native authentication inspection failures, without exposing credentials.
    async fn prepare_usage(
        &self,
    ) -> Result<super::account_usage::PreparedUsage<'_>, AgentSessionError> {
        let report = self.usage();

        Ok(super::account_usage::PreparedUsage {
            identity: None,
            report,
        })
    }

    /// List commands and skills available in a validated working directory.
    /// # Errors
    /// Returns malformed discovery or unavailable native support.
    async fn commands(
        &self,
        _spec: &AgentSessionSpec,
    ) -> Result<Vec<serde_json::Value>, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Discover native child-parent links without registering host Agents.
    /// # Errors
    /// Returns unavailable or incomplete native discovery.
    async fn subagents(
        &self,
        _cwd: &str,
    ) -> Result<Vec<super::controls::NativeSubagent>, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Reconcile already verified child links with provider-owned durable lifecycle facts.
    /// # Errors
    /// Returns a provider read failure; callers may retain the previous observations.
    async fn reconcile_subagents(
        &self,
        children: Vec<super::controls::NativeSubagent>,
    ) -> Result<Vec<super::controls::NativeSubagent>, AgentSessionError> {
        Ok(children)
    }

    /// Derive a new native history before the selected user message, preserving the old thread.
    /// # Errors
    /// Returns an invalid target, active history, or native fork/rollback failure.
    async fn rewind(
        &self,
        _handle: &AgentPersistenceHandle,
        _spec: &AgentSessionSpec,
        _message_id: &str,
    ) -> Result<super::native_history::SessionHistory, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Restore native tracked-file checkpoints at a verified user message, without rewriting history.
    /// # Errors
    /// Returns unsupported capability, an invalid checkpoint, or a native restore failure.
    async fn rewind_files(
        &self,
        _handle: &AgentPersistenceHandle,
        _spec: &AgentSessionSpec,
        _message_id: &str,
    ) -> Result<(), AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }
    /// Return the provider identity served by this client.
    fn provider(&self) -> &str;

    /// Validate persisted next-turn configuration without launching or mutating a session.
    ///
    /// # Errors
    /// Returns an error for unsupported settings. Validation does not verify model availability.
    fn validate_config(&self, _config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Check whether the provider can launch sessions now.
    ///
    /// # Errors
    /// Returns a provider error if availability cannot be determined.
    async fn is_available(&self) -> Result<bool, AgentSessionError>;

    /// Discover native models and the modes/features supported by this adapter in `cwd`.
    /// # Errors
    /// Returns unavailable or safe native discovery failures.
    async fn discover(
        &self,
        _cwd: &str,
    ) -> Result<crate::protocol::provider::Details, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Explain why [`Self::discover`] just failed, for example an unsupported native release.
    /// The host shows this guidance to its clients, so it must hold no credentials or native
    /// output; keep it within 4096 bytes. `None` leaves the host's generic message.
    async fn discovery_failure(&self) -> Option<String> {
        None
    }

    /// Read the newest display window of `handle` in `cwd`, or continue with its private
    /// `older` cursor. The read must not resume a writer or submit input.
    /// # Errors
    /// Returns unavailable, stale cursor, malformed history or transport errors.
    async fn history_page(
        &self,
        _handle: &AgentPersistenceHandle,
        _cwd: &str,
        _older: Option<&str>,
    ) -> Result<super::native_history::HistoryPage, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Read existing native history without resuming or claiming an interactive writer.
    /// # Errors
    /// Returns unavailable, missing-history or malformed-provider errors.
    async fn history(
        &self,
        _handle: &AgentPersistenceHandle,
        _cwd: &str,
    ) -> Result<Vec<crate::protocol::timeline::NativeItem>, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Discover existing sessions without resuming a writer or submitting input.
    /// # Errors
    /// Returns unsupported discovery, malformed native responses or transport failures.
    async fn list_sessions(
        &self,
        _options: &super::native_history::ListOptions,
    ) -> Result<Vec<super::native_history::SessionDescriptor>, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Inspect one complete native history and configuration without claiming a writer.
    /// # Errors
    /// Returns unavailable history, mismatched identity, partial history or transport failures.
    async fn inspect_session(
        &self,
        _handle: &AgentPersistenceHandle,
        _cwd: &str,
    ) -> Result<super::native_history::SessionHistory, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Read one bounded page of native history without claiming a writer or submitting input.
    /// The adapter validates the native identity and binds any continuation to the same cut.
    /// # Errors
    /// Returns unavailable preview, mismatched identity, stale cursors or native read failures.
    async fn preview_session(
        &self,
        _request: &super::native_history::PreviewRequest,
    ) -> Result<super::native_history::SessionPreview, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    /// Create a new native session using `spec`.
    ///
    /// # Errors
    /// Returns a provider error when construction fails.
    async fn create_session(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError>;

    /// Resume the native session identified by `handle` for `purpose`.
    ///
    /// # Errors
    /// Returns a provider error when resume fails or the handle is no longer valid.
    async fn resume_session(
        &self,
        handle: &AgentPersistenceHandle,
        spec: &AgentSessionSpec,
        purpose: AgentResumePurpose,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError>;
}

#[cfg(test)]
mod tests;
