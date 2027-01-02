use std::borrow::Cow;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use domain::agent_runtime::registry::{AgentRuntimeRegistry, AgentRuntimeRegistryError};
use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig};
use model::ErrorCode;
use serde_json::Value;

use super::*;
use provider_core::ports::agent_session::AgentSessionSpec;

mod attention;
mod auto_archive;
mod bot_permissions;
mod child_controls;
mod child_permissions;
mod delivery;
mod environment;
mod generated_titles;
mod host_instructions;
mod idle_delivery;
mod idle_release;
mod ledger;
mod mcp;
mod observed;
mod paseo;
mod preset_selection;
mod presets;
mod queue;
mod queued_delivery;
mod recovery;
mod resume;
mod side_questions;
mod start_retry;
mod stopped;
mod suggestions;
mod titles;
mod turn_changes;
mod usage;
mod workspace_identity;

#[test]
fn provider_rejections_remain_distinct_from_provider_failures() {
    assert_eq!(
        map_session(AgentSessionError::Rejected),
        AgentManagerError::SessionRejected
    );
    assert_eq!(
        map_session(AgentSessionError::Unavailable),
        AgentManagerError::Session
    );
    assert_eq!(
        map_session(AgentSessionError::Failed),
        AgentManagerError::Session
    );
}

#[test]
fn a_selection_check_reports_a_missing_login_apart_from_a_refused_selection() {
    for (error, expected) in [
        (
            AgentSessionError::SignInRequired,
            AgentManagerError::SignInRequired,
        ),
        (
            AgentSessionError::Rejected,
            AgentManagerError::InvalidRequest,
        ),
        (AgentSessionError::Failed, AgentManagerError::InvalidRequest),
    ] {
        assert_eq!(map_selection(error), expected);
    }
}

#[derive(Debug, Default)]
struct RegistryState {
    records: BTreeMap<String, PersistedAgentRuntimeRecord>,
    fail_upsert: bool,
    fail_update: bool,
}

#[derive(Debug, Clone, Default)]
pub(super) struct MemoryRegistry(Arc<Mutex<RegistryState>>);

impl AgentRuntimeRegistry for MemoryRegistry {
    fn initialize(&self) -> Result<(), AgentRuntimeRegistryError> {
        Ok(())
    }

    fn list(&self) -> Result<Vec<PersistedAgentRuntimeRecord>, AgentRuntimeRegistryError> {
        Ok(self
            .0
            .lock()
            .expect("registry")
            .records
            .values()
            .cloned()
            .collect())
    }

    fn get(
        &self,
        id: &str,
    ) -> Result<Option<PersistedAgentRuntimeRecord>, AgentRuntimeRegistryError> {
        Ok(self.0.lock().expect("registry").records.get(id).cloned())
    }

    fn upsert(
        &self,
        record: &PersistedAgentRuntimeRecord,
    ) -> Result<(), AgentRuntimeRegistryError> {
        let mut state = self.0.lock().expect("registry");
        if state.fail_upsert {
            return Err(AgentRuntimeRegistryError::Io);
        }
        state.records.insert(record.id.clone(), record.clone());
        Ok(())
    }

    fn update(
        &self,
        id: &str,
        update: &dyn Fn(&PersistedAgentRuntimeRecord) -> PersistedAgentRuntimeRecord,
    ) -> Result<Option<PersistedAgentRuntimeRecord>, AgentRuntimeRegistryError> {
        let mut state = self.0.lock().expect("registry");
        let Some(current) = state.records.get(id) else {
            return Ok(None);
        };
        if state.fail_update {
            return Err(AgentRuntimeRegistryError::Io);
        }
        let next = update(current);
        state.records.insert(id.to_owned(), next.clone());
        Ok(Some(next))
    }

    fn remove(&self, id: &str) -> Result<bool, AgentRuntimeRegistryError> {
        Ok(self
            .0
            .lock()
            .expect("registry")
            .records
            .remove(id)
            .is_some())
    }
}

#[derive(Debug)]
enum CancellationStall {
    Pending,
    Turn,
}

#[derive(Debug, PartialEq, Eq)]
enum CommandOwnership {
    Unsupported,
    Supported,
}

#[derive(Debug, PartialEq, Eq)]
enum ChildControlSupport {
    Unsupported,
    Supported,
    Descendants,
}

#[derive(Debug)]
enum RichSteer {
    Reject,
    Accept,
}

#[derive(Debug)]
struct FakeState {
    mcp_support: mcp::Support,
    system_prompt: SystemPrompt,
    create_specs: Vec<AgentSessionSpec>,
    start_configs: Vec<StoredAgentConfig>,
    validate_configs: Vec<StoredAgentConfig>,
    /// A model and a thinking level it does not offer, refused when selected together.
    unsupported_level: Option<(&'static str, &'static str)>,
    available: bool,
    fail_info: bool,
    runtime_info: Option<StoredAgentRuntimeInfo>,
    control_settings: Option<Value>,
    fail_close: bool,
    handle_session_id: String,
    create_calls: usize,
    create_error: Option<AgentSessionError>,
    resume_purposes: Vec<AgentResumePurpose>,
    resume_specs: Vec<AgentSessionSpec>,
    resume_error: Option<AgentSessionError>,
    close_calls: usize,
    release_idle_calls: usize,
    release_idle_result: Result<(), AgentSessionError>,
    session_hold: SessionHold,
    subagents: Vec<provider_core::ports::controls::NativeSubagent>,
    inspected_history: Option<provider_core::ports::native_history::SessionHistory>,
    inspect_calls: usize,
    events: std::collections::VecDeque<AgentTurnEvent>,
    start_result: Result<(), AgentSessionError>,
    start_calls: usize,
    cancellation_stall: Option<CancellationStall>,
    cancel_turn_calls: usize,
    steer_result: Result<(), AgentSessionError>,
    steer_calls: Vec<(String, String)>,
    rich_steer: RichSteer,
    poll_error: Option<AgentSessionError>,
    failure_message: Option<&'static str>,
    failure_diagnostic: Option<provider_core::ports::diagnostics::Diagnostic>,
    commands_error: AgentSessionError,
    command_ownership: CommandOwnership,
    command_route: Option<provider_core::ports::agent_session::CommandRoute>,
    out_of_band_calls: usize,
    out_of_band_result: Result<(), AgentSessionError>,
    permission_responses: Vec<(String, Value)>,
    pending_permissions: Vec<Value>,
    permission_requesters: BTreeMap<String, provider_core::ports::controls::PermissionRequester>,
    permission_result: Result<(), AgentSessionError>,
    during_resume: Option<MemoryRegistry>,
    interrupted_turns: InterruptedTurns,
    child_control_requests: Vec<(String, Option<String>)>,
    child_control_supported: ChildControlSupport,
}

/// What the fake adapter declares for turns interrupted by a host restart.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InterruptedTurns {
    Continue,
    Report,
}

/// What the fake adapter does with a session's system prompt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SystemPrompt {
    Delivered,
    Refused,
}

/// Active host-checked condition that keeps the fake session from releasing idle transport.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum SessionHold {
    #[default]
    None,
    PendingForeground,
    RealtimeActive,
}

impl Default for FakeState {
    fn default() -> Self {
        Self {
            mcp_support: mcp::Support::Unsupported,
            system_prompt: SystemPrompt::Refused,
            create_specs: Vec::new(),
            start_configs: Vec::new(),
            validate_configs: Vec::new(),
            unsupported_level: None,
            available: true,
            fail_info: false,
            runtime_info: None,
            control_settings: None,
            fail_close: false,
            handle_session_id: "native-1".to_owned(),
            create_calls: 0,
            create_error: None,
            resume_purposes: Vec::new(),
            resume_specs: Vec::new(),
            resume_error: None,
            close_calls: 0,
            release_idle_calls: 0,
            release_idle_result: Ok(()),
            session_hold: SessionHold::None,
            subagents: Vec::new(),
            inspected_history: None,
            inspect_calls: 0,
            events: std::collections::VecDeque::new(),
            start_result: Ok(()),
            start_calls: 0,
            cancellation_stall: None,
            cancel_turn_calls: 0,
            steer_result: Err(AgentSessionError::Rejected),
            steer_calls: Vec::new(),
            rich_steer: RichSteer::Reject,
            poll_error: None,
            failure_message: None,
            failure_diagnostic: None,
            commands_error: AgentSessionError::Unavailable,
            command_ownership: CommandOwnership::Unsupported,
            command_route: None,
            out_of_band_calls: 0,
            out_of_band_result: Ok(()),
            permission_responses: Vec::new(),
            pending_permissions: Vec::new(),
            permission_requesters: BTreeMap::new(),
            permission_result: Ok(()),
            during_resume: None,
            interrupted_turns: InterruptedTurns::Continue,
            child_control_requests: Vec::new(),
            child_control_supported: ChildControlSupport::Unsupported,
        }
    }
}

#[derive(Debug, Clone, Default)]
struct FakeClient(Arc<Mutex<FakeState>>);

#[derive(Debug)]
struct FakeSession(Arc<Mutex<FakeState>>);

#[async_trait::async_trait]
impl AgentClient for FakeClient {
    async fn inspect_session(
        &self,
        _handle: &AgentPersistenceHandle,
        _cwd: &str,
    ) -> Result<provider_core::ports::native_history::SessionHistory, AgentSessionError> {
        let mut state = self.0.lock().expect("state");
        state.inspect_calls += 1;
        state
            .inspected_history
            .clone()
            .ok_or(AgentSessionError::Unavailable)
    }

    fn commands_include_ownership(&self) -> bool {
        self.0.lock().unwrap().command_ownership == CommandOwnership::Supported
    }
    fn supports_mcp_isolation(&self) -> bool {
        matches!(
            self.0.lock().unwrap().mcp_support,
            mcp::Support::IsolatedHttp
        )
    }
    fn supports_agent_mcp(&self) -> bool {
        matches!(
            self.0.lock().unwrap().mcp_support,
            mcp::Support::Http | mcp::Support::AdditiveHttp | mcp::Support::IsolatedHttp
        )
    }

    fn additive_tool_preapproval(&self) -> bool {
        matches!(
            self.0.lock().unwrap().mcp_support,
            mcp::Support::AdditiveHttp
        )
    }

    fn supports_system_prompt(&self) -> bool {
        self.0.lock().unwrap().system_prompt == SystemPrompt::Delivered
    }

    async fn commands(&self, _spec: &AgentSessionSpec) -> Result<Vec<Value>, AgentSessionError> {
        Err(self.0.lock().unwrap().commands_error)
    }
    fn provider(&self) -> &'static str {
        "codex"
    }

    fn continues_interrupted_turns(&self) -> bool {
        self.0.lock().unwrap().interrupted_turns == InterruptedTurns::Continue
    }

    fn validate_config(&self, config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        let selected = (
            config.model.as_deref(),
            config.thinking_option_id.as_deref(),
        );
        match self.0.lock().expect("state").unsupported_level {
            Some((model, level)) if selected == (Some(model), Some(level)) => {
                Err(AgentSessionError::Rejected)
            }
            _ => Ok(()),
        }
    }

    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        Ok(self.0.lock().expect("state").available)
    }

    async fn create_session(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        {
            let mut state = self.0.lock().expect("state");
            state.create_calls += 1;
            state.create_specs.push(spec.clone());
            if let Some(error) = state.create_error {
                return Err(error);
            }
        }
        Ok(Box::new(FakeSession(self.0.clone())) as Box<dyn AgentSession>)
    }

    async fn resume_session(
        &self,
        _handle: &AgentPersistenceHandle,
        spec: &AgentSessionSpec,
        purpose: AgentResumePurpose,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        self.0.lock().expect("state").resume_purposes.push(purpose);
        self.0
            .lock()
            .expect("state")
            .resume_specs
            .push(spec.clone());
        if let Some(registry) = &self.0.lock().expect("state").during_resume {
            registry
                .update("agent-1", &|current| {
                    let mut next = current.clone();
                    next.title = Some("Changed during resume".to_owned());
                    next.requires_attention = true;
                    next
                })
                .unwrap();
        }
        if let Some(error) = self.0.lock().expect("state").resume_error {
            return Err(error);
        }
        Ok(Box::new(FakeSession(self.0.clone())) as Box<dyn AgentSession>)
    }
}

#[tokio::test]
async fn unsupported_commands_are_distinct_from_rejected_requests_and_provider_failures() {
    let (manager, _, client) = make_manager();
    for (native, expected) in [
        (
            AgentSessionError::Unavailable,
            ErrorCode::UnsupportedCapability,
        ),
        (AgentSessionError::Rejected, ErrorCode::InvalidMessage),
        (AgentSessionError::Failed, ErrorCode::AgentIo),
    ] {
        client.0.lock().unwrap().commands_error = native;
        assert_eq!(manager.commands(&spec()).await, Err(expected));
    }
}

#[async_trait::async_trait]
impl AgentSession for FakeSession {
    fn control_settings(&self, _config: &StoredAgentConfig) -> Option<Value> {
        self.0.lock().expect("state").control_settings.clone()
    }

    fn supports_descendant_controls(&self) -> bool {
        self.0.lock().expect("state").child_control_supported == ChildControlSupport::Descendants
    }

    fn subagents(&self) -> Vec<provider_core::ports::controls::NativeSubagent> {
        self.0.lock().expect("state").subagents.clone()
    }

    fn command_route(
        &self,
        _text: &str,
    ) -> Option<provider_core::ports::agent_session::CommandRoute> {
        self.0.lock().unwrap().command_route
    }

    fn command_config_patch(
        &self,
        prompt: &provider_core::protocol::prompt::AgentPrompt,
        config: &StoredAgentConfig,
    ) -> Result<Option<ConfigPatch>, AgentSessionError> {
        if prompt.text == "/feature-invalid" {
            return Err(AgentSessionError::Rejected);
        }
        if prompt.text != "/feature-toggle" {
            return Ok(None);
        }
        let enabled = config
            .feature_values
            .as_ref()
            .and_then(|values| values.get("testToggle"))
            != Some(&json!(true));
        Ok(Some(ConfigPatch {
            feature_values: Some(BTreeMap::from([("testToggle".into(), json!(enabled))])),
            ..Default::default()
        }))
    }

    async fn out_of_band(
        &mut self,
        _prompt: &provider_core::protocol::prompt::AgentPrompt,
    ) -> Result<(), AgentSessionError> {
        let mut state = self.0.lock().unwrap();
        state.out_of_band_calls += 1;
        state.out_of_band_result
    }
    fn begin_child_guide(
        &mut self,
        id: &str,
        message: &str,
    ) -> Result<provider_core::ports::controls::ChildControlReceipt, AgentSessionError> {
        let mut state = self.0.lock().unwrap();
        if state.child_control_supported == ChildControlSupport::Unsupported {
            return Err(AgentSessionError::Unavailable);
        }
        state
            .child_control_requests
            .push((id.to_owned(), Some(message.to_owned())));
        Ok(provider_core::ports::controls::ChildControlReceipt {
            token: format!("receipt-{}", state.child_control_requests.len()),
        })
    }
    fn begin_child_stop(
        &mut self,
        id: &str,
    ) -> Result<provider_core::ports::controls::ChildControlReceipt, AgentSessionError> {
        let mut state = self.0.lock().unwrap();
        if state.child_control_supported == ChildControlSupport::Unsupported {
            return Err(AgentSessionError::Unavailable);
        }
        state.child_control_requests.push((id.to_owned(), None));
        Ok(provider_core::ports::controls::ChildControlReceipt {
            token: format!("receipt-{}", state.child_control_requests.len()),
        })
    }
    fn failure_diagnostic(&self) -> Option<provider_core::ports::diagnostics::Diagnostic> {
        self.0.lock().unwrap().failure_diagnostic
    }

    async fn respond_permission(
        &mut self,
        id: &str,
        response: &Value,
    ) -> Result<(), AgentSessionError> {
        let mut state = self.0.lock().unwrap();
        state
            .permission_responses
            .push((id.to_owned(), response.clone()));
        if state.permission_result.is_ok() {
            state
                .pending_permissions
                .retain(|request| request["id"] != id);
        }
        state.permission_result
    }

    fn pending_permissions(&self) -> Vec<Value> {
        self.0.lock().unwrap().pending_permissions.clone()
    }

    fn permission_requester(
        &self,
        id: &str,
    ) -> provider_core::ports::controls::PermissionRequester {
        self.0
            .lock()
            .unwrap()
            .permission_requesters
            .get(id)
            .cloned()
            .unwrap_or_default()
    }

    fn failure_message(&self) -> Option<Cow<'_, str>> {
        self.0.lock().unwrap().failure_message.map(Cow::Borrowed)
    }

    fn validate_config_update(&self, config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        self.0.lock().unwrap().validate_configs.push(config.clone());
        Ok(())
    }

    async fn start_turn(
        &mut self,
        _text: &str,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        let mut state = self.0.lock().unwrap();
        state.start_calls += 1;
        state.start_configs.push(config.clone());
        state.start_result?;
        Ok("native-turn".to_owned())
    }

    async fn start_input(
        &mut self,
        prompt: &provider_core::protocol::prompt::AgentPrompt,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        prompt.validate()?;
        if !prompt.images.is_empty()
            || !prompt.attachments.is_empty()
            || prompt.output_schema.is_some()
        {
            return Err(AgentSessionError::Rejected);
        }
        self.start_turn(&prompt.text, config).await
    }

    async fn steer_turn(&mut self, turn_id: &str, text: &str) -> Result<(), AgentSessionError> {
        let mut state = self.0.lock().unwrap();
        state
            .steer_calls
            .push((turn_id.to_owned(), text.to_owned()));
        state.steer_result
    }

    async fn steer_input(
        &mut self,
        turn_id: &str,
        prompt: &provider_core::protocol::prompt::AgentPrompt,
    ) -> Result<(), AgentSessionError> {
        prompt.validate()?;
        let accept_rich = matches!(self.0.lock().unwrap().rich_steer, RichSteer::Accept);
        if accept_rich {
            return self.steer_turn(turn_id, &prompt.text).await;
        }
        if !prompt.images.is_empty()
            || !prompt.attachments.is_empty()
            || prompt.output_schema.is_some()
            || (prompt.client_message_id.is_some() && !prompt.host_generated_id)
        {
            return Err(AgentSessionError::Rejected);
        }
        self.steer_turn(turn_id, &prompt.text).await
    }

    async fn cancel_pending(&mut self) -> Result<(), AgentSessionError> {
        let stalled = matches!(
            self.0.lock().expect("state").cancellation_stall,
            Some(CancellationStall::Pending)
        );
        if stalled {
            return std::future::pending().await;
        }
        Ok(())
    }

    async fn cancel_turn(&mut self, _turn_id: &str) -> Result<(), AgentSessionError> {
        {
            let mut state = self.0.lock().expect("state");
            state.cancel_turn_calls += 1;
            if !matches!(state.cancellation_stall, Some(CancellationStall::Turn)) {
                state.events.push_back(AgentTurnEvent::Cancelled);
                return Ok(());
            }
        }
        std::future::pending().await
    }

    fn poll_turn(&mut self) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        let mut state = self.0.lock().unwrap();
        if let Some(error) = state.poll_error {
            return Err(error);
        }
        Ok(state.events.pop_front())
    }
    fn provider(&self) -> &'static str {
        "codex"
    }

    async fn runtime_info(&mut self) -> Result<StoredAgentRuntimeInfo, AgentSessionError> {
        let state = self.0.lock().expect("state");
        if state.fail_info {
            return Err(AgentSessionError::Failed);
        }
        if let Some(info) = &state.runtime_info {
            return Ok(info.clone());
        }
        Ok(StoredAgentRuntimeInfo {
            provider: "codex".to_owned(),
            session_id: Some("native-1".to_owned()),
            model: Some("gpt-6".to_owned()),
            thinking_option_id: None,
            mode_id: None,
            extra: None,
        })
    }

    fn persistence(&self) -> Option<AgentPersistenceHandle> {
        Some(AgentPersistenceHandle {
            provider: "codex".to_owned(),
            session_id: self.0.lock().expect("state").handle_session_id.clone(),
            native_handle: None,
            metadata: None,
        })
    }

    fn pending_foreground(&self) -> bool {
        self.0.lock().expect("state").session_hold == SessionHold::PendingForeground
    }

    fn realtime_active(&self) -> bool {
        self.0.lock().expect("state").session_hold == SessionHold::RealtimeActive
    }

    async fn release_idle(&mut self) -> Result<(), AgentSessionError> {
        let mut state = self.0.lock().expect("state");
        state.release_idle_calls += 1;
        state.release_idle_result
    }

    async fn close(&mut self) -> Result<(), AgentSessionError> {
        let mut state = self.0.lock().expect("state");
        state.close_calls += 1;
        if state.fail_close {
            Err(AgentSessionError::Failed)
        } else {
            Ok(())
        }
    }
}

fn spec() -> AgentSessionSpec {
    AgentSessionSpec {
        provider: "codex".to_owned(),
        cwd: "/tmp/project".to_owned(),
        config: StoredAgentConfig {
            model: Some("gpt-6".to_owned()),
            ..StoredAgentConfig::default()
        },
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    }
}

fn make_manager() -> (AgentManager, MemoryRegistry, FakeClient) {
    let registry = MemoryRegistry::default();
    let client = FakeClient::default();
    let mut manager = AgentManager::new(Box::new(registry.clone()));
    manager
        .register_client(Box::new(client.clone()))
        .expect("register client");
    (manager, registry, client)
}

pub(super) fn stored_record() -> PersistedAgentRuntimeRecord {
    PersistedAgentRuntimeRecord {
        model_preset: None,
        config_revision: 0,
        id: "agent-1".to_owned(),
        provider: "codex".to_owned(),
        cwd: "/tmp/project".to_owned(),
        workspace_id: Some("workspace-1".to_owned()),
        created_at: "2026-09-20T10:00:00.000Z".to_owned(),
        updated_at: "2026-09-20T10:01:00.000Z".to_owned(),
        last_activity_at: Some("2026-09-20T10:02:00.000Z".to_owned()),
        last_user_message_at: None,
        title: Some("Existing".to_owned()),
        title_origin: None,
        labels: BTreeMap::new(),
        last_status: AgentRuntimeStatus::Closed,
        last_mode_id: None,
        config: Some(spec().config),
        runtime_info: None,
        features: Vec::new(),
        persistence: Some(AgentPersistenceHandle {
            provider: "codex".to_owned(),
            session_id: "native-1".to_owned(),
            native_handle: None,
            metadata: None,
        }),
        last_error: None,
        requires_attention: true,
        attention_reason: None,
        attention_timestamp: None,
        muted_attention: None,
        shared_attention: None,
        internal: false,
        archived_at: None,
        owner: None,
        observation: None,
    }
}

#[tokio::test]
async fn create_registers_live_session_and_durable_snapshot() {
    let (mut manager, registry, client) = make_manager();
    let registration = AgentRegistration {
        workspace_id: Some("workspace-1".to_owned()),
        title: Some("New".to_owned()),
        ..AgentRegistration::default()
    };

    let created = manager
        .create("agent-1", &spec(), registration)
        .await
        .expect("create");

    assert_eq!(created.last_status, AgentRuntimeStatus::Idle);
    assert_eq!(created.title.as_deref(), Some("New"));
    assert_eq!(
        created
            .persistence
            .as_ref()
            .map(|handle| handle.session_id.as_str()),
        Some("native-1")
    );
    assert_eq!(registry.get("agent-1").expect("get"), Some(created));
    assert!(manager.live_snapshot("agent-1").is_some());
    assert_eq!(client.0.lock().expect("state").create_calls, 1);
}

#[tokio::test]
async fn duplicate_and_invalid_id_do_not_launch_provider() {
    let (mut manager, registry, client) = make_manager();
    registry.upsert(&stored_record()).expect("seed");

    assert_eq!(
        manager
            .create("agent-1", &spec(), AgentRegistration::default())
            .await,
        Err(AgentManagerError::AlreadyExists("agent-1".to_owned()))
    );
    assert_eq!(
        manager
            .create("", &spec(), AgentRegistration::default())
            .await,
        Err(AgentManagerError::InvalidRequest)
    );
    assert_eq!(client.0.lock().expect("state").create_calls, 0);
}

#[tokio::test]
async fn unavailable_provider_does_not_create_session() {
    let (mut manager, _, client) = make_manager();
    client.0.lock().expect("state").available = false;

    assert_eq!(
        manager
            .create("agent-1", &spec(), AgentRegistration::default())
            .await,
        Err(AgentManagerError::ProviderUnavailable("codex".to_owned()))
    );
    assert_eq!(client.0.lock().expect("state").create_calls, 0);
}

#[tokio::test]
async fn rejected_creation_preserves_reason_without_registering_session() {
    let (mut manager, registry, client) = make_manager();
    client.0.lock().unwrap().create_error = Some(AgentSessionError::Rejected);

    assert_eq!(
        manager
            .create("agent-1", &spec(), AgentRegistration::default())
            .await,
        Err(AgentManagerError::SessionRejected)
    );
    assert!(manager.live_snapshot("agent-1").is_none());
    assert!(registry.get("agent-1").unwrap().is_none());
    assert_eq!(client.0.lock().unwrap().create_calls, 1);

    client.0.lock().unwrap().create_error = None;
    assert!(
        manager
            .create("agent-1", &spec(), AgentRegistration::default())
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn failed_inspection_or_mismatched_handle_closes_unregistered_session() {
    let (mut manager, registry, client) = make_manager();
    client.0.lock().expect("state").fail_info = true;
    assert_eq!(
        manager
            .create("agent-1", &spec(), AgentRegistration::default())
            .await,
        Err(AgentManagerError::Session)
    );
    assert_eq!(client.0.lock().expect("state").close_calls, 1);
    assert!(registry.get("agent-1").expect("get").is_none());

    let (mut manager, _, client) = make_manager();
    client.0.lock().expect("state").handle_session_id = "wrong".to_owned();
    assert_eq!(
        manager
            .create("agent-2", &spec(), AgentRegistration::default())
            .await,
        Err(AgentManagerError::Session)
    );
    assert_eq!(client.0.lock().expect("state").close_calls, 1);
}

#[tokio::test]
async fn failed_persistence_closes_session_and_reports_registry_error() {
    let (mut manager, registry, client) = make_manager();
    registry.0.lock().expect("registry").fail_upsert = true;

    assert_eq!(
        manager
            .create("agent-1", &spec(), AgentRegistration::default())
            .await,
        Err(AgentManagerError::Registry)
    );
    assert_eq!(client.0.lock().expect("state").close_calls, 1);
    assert!(manager.live_snapshot("agent-1").is_none());
}

#[tokio::test]
async fn failed_close_keeps_ownership_for_retry() {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .expect("create");
    client.0.lock().expect("state").fail_close = true;

    assert_eq!(
        manager.close("agent-1").await,
        Err(AgentManagerError::Session)
    );
    assert!(manager.live_snapshot("agent-1").is_some());
    assert_eq!(
        registry
            .get("agent-1")
            .expect("get")
            .expect("record")
            .last_status,
        AgentRuntimeStatus::Idle
    );
    client.0.lock().expect("state").fail_close = false;
    manager.close("agent-1").await.expect("retry close");
    assert!(manager.live_snapshot("agent-1").is_none());
    assert_eq!(
        registry
            .get("agent-1")
            .expect("get")
            .expect("record")
            .last_status,
        AgentRuntimeStatus::Closed
    );
}

#[tokio::test]
async fn archived_resume_uses_history_purpose_and_preserves_metadata() {
    let (mut manager, registry, client) = make_manager();
    let mut record = stored_record();
    record.archived_at = Some("2026-09-21T10:00:00.000Z".to_owned());
    registry.upsert(&record).expect("seed");

    let resumed = manager.resume("agent-1").await.expect("resume");

    assert_eq!(
        client.0.lock().expect("state").resume_purposes,
        vec![AgentResumePurpose::History]
    );
    assert_eq!(resumed.created_at, record.created_at);
    assert_eq!(resumed.updated_at, record.updated_at);
    assert_eq!(resumed.last_activity_at, record.last_activity_at);
    assert_eq!(resumed.archived_at, record.archived_at);
    assert!(resumed.requires_attention);
    assert_eq!(
        manager.resume("agent-1").await.expect("idempotent"),
        resumed
    );
    assert_eq!(client.0.lock().expect("state").resume_purposes.len(), 1);
}

#[tokio::test]
async fn active_resume_is_interactive_and_missing_handle_is_rejected() {
    let (mut manager, registry, client) = make_manager();
    registry.upsert(&stored_record()).expect("seed");
    manager.resume("agent-1").await.expect("resume");
    assert_eq!(
        client.0.lock().expect("state").resume_purposes,
        vec![AgentResumePurpose::Interactive]
    );

    let mut without_handle = stored_record();
    without_handle.id = "agent-2".to_owned();
    without_handle.persistence = None;
    registry.upsert(&without_handle).expect("seed");
    assert_eq!(
        manager.resume("agent-2").await,
        Err(AgentManagerError::MissingPersistence("agent-2".to_owned()))
    );
    assert_eq!(
        manager.resume("missing").await,
        Err(AgentManagerError::NotFound("missing".to_owned()))
    );
}

#[tokio::test]
async fn failed_cleanup_retains_live_session_until_close_succeeds() {
    let (mut manager, registry, client) = make_manager();
    {
        let mut state = client.0.lock().expect("state");
        state.fail_info = true;
        state.fail_close = true;
    }

    assert_eq!(
        manager
            .create("agent-1", &spec(), AgentRegistration::default())
            .await,
        Err(AgentManagerError::Session)
    );
    assert!(manager.live.contains_key("agent-1"));
    assert_eq!(
        manager.resume("agent-1").await,
        Err(AgentManagerError::Session)
    );
    client.0.lock().expect("state").fail_close = false;
    manager
        .close("agent-1")
        .await
        .expect("close retained runtime");
    assert!(manager.live_snapshot("agent-1").is_none());
    assert!(registry.get("agent-1").expect("get").is_none());
}

#[test]
fn duplicate_provider_registration_is_rejected() {
    let (mut manager, _, client) = make_manager();

    assert_eq!(
        manager.register_client(Box::new(client)),
        Err(AgentManagerError::AlreadyExists("codex".to_owned()))
    );
}

#[tokio::test]
async fn close_all_attempts_every_live_session() {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .expect("first");
    manager
        .create("agent-2", &spec(), AgentRegistration::default())
        .await
        .expect("second");

    manager.close_all().await.expect("close all");

    assert_eq!(client.0.lock().expect("state").close_calls, 2);
    assert!(manager.live.is_empty());
    assert!(
        registry
            .list()
            .expect("list")
            .iter()
            .all(|record| { record.last_status == AgentRuntimeStatus::Closed })
    );
}

#[tokio::test]
async fn terminal_write_failures_retain_work_and_close_preserves_concurrent_metadata() {
    let (mut manager, registry, client) = make_manager();
    let connection = manager.events().connect();
    let notifications = Arc::new(Mutex::new(Vec::new()));
    let sink = notifications.clone();
    let subscription = connection
        .subscribe(
            domain::session::protocol::EventsRequest {
                events: vec!["agent_attention_required".to_owned()],
                notifications: false,
            },
            Arc::new(move |_, payload| {
                sink.lock().unwrap().push(payload);
                Ok(())
            }),
        )
        .unwrap();
    subscription.activate().unwrap();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.send("agent-1", "hello").await.unwrap();
    manager.poll().await.unwrap();
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::Completed(Some("answer".to_owned())));
    registry.0.lock().unwrap().fail_update = true;
    assert_eq!(manager.poll().await, Err(AgentManagerError::Registry));
    assert!(notifications.lock().unwrap().is_empty());
    assert_eq!(manager.active_turn("agent-1"), Some("native-turn"));
    assert_eq!(manager.last_message("agent-1"), None);
    registry.0.lock().unwrap().fail_update = false;
    registry
        .update("agent-1", &|current| {
            let mut next = current.clone();
            next.title = Some("Newest title".to_owned());
            next.labels.insert("new".to_owned(), "label".to_owned());
            next
        })
        .unwrap();
    manager.poll().await.unwrap();
    manager.poll().await.unwrap();
    assert_eq!(notifications.lock().unwrap().len(), 1);
    assert_eq!(notifications.lock().unwrap()[0]["reason"], "finished");
    assert_eq!(manager.last_message("agent-1"), Some("answer"));
    assert_eq!(manager.active_turn("agent-1"), None);
    registry.0.lock().unwrap().fail_update = true;
    assert_eq!(
        manager.close("agent-1").await,
        Err(AgentManagerError::Registry)
    );
    assert!(manager.live_snapshot("agent-1").is_some());
    registry.0.lock().unwrap().fail_update = false;
    manager.close("agent-1").await.unwrap();
    let latest = registry.get("agent-1").unwrap().unwrap();
    assert_eq!(latest.title.as_deref(), Some("Newest title"));
    assert_eq!(latest.labels["new"], "label");
}

#[tokio::test]
async fn accepted_turn_survives_runtime_write_failure_and_reports_inspection_failure() {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.send("agent-1", "hello").await.unwrap();
    registry.0.lock().unwrap().fail_update = true;
    assert_eq!(manager.poll().await, Err(AgentManagerError::Registry));
    assert_eq!(manager.active_turn("agent-1"), Some("native-turn"));
    registry.0.lock().unwrap().fail_update = false;
    manager.poll().await.unwrap();
    assert_eq!(manager.active_turn("agent-1"), Some("native-turn"));
    assert!(manager.live["agent-1"].pending_runtime.is_none());
    manager.cancel("agent-1").await.unwrap();
    manager.poll().await.unwrap();
    let connection = manager.events().connect();
    let activities = Arc::new(Mutex::new(Vec::new()));
    let captured = activities.clone();
    let subscription = connection
        .subscribe(
            domain::session::protocol::EventsRequest {
                events: vec!["activity.log".to_owned()],
                notifications: false,
            },
            Arc::new(move |_, payload| {
                captured.lock().expect("activity log").push(payload);
                Ok(())
            }),
        )
        .expect("activity subscription");
    subscription.activate().expect("activate");
    client.0.lock().unwrap().fail_info = true;
    manager
        .send("agent-1", "second accepted turn")
        .await
        .unwrap();
    assert_eq!(manager.active_turn("agent-1"), Some("native-turn"));
    manager.poll().await.unwrap();
    assert!(manager.live_snapshot("agent-1").is_none());
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Error
    );
    assert_eq!(client.0.lock().unwrap().close_calls, 1);
    assert_eq!(
        activities.lock().unwrap()[0]["metadata"]["agentId"],
        "agent-1"
    );
}

#[tokio::test]
async fn cancelled_internal_archived_and_deleted_agents_do_not_publish_attention() {
    for outcome in ["cancelled", "internal", "archived", "deleted"] {
        let (mut manager, registry, client) = make_manager();
        manager
            .create(
                "agent-1",
                &spec(),
                AgentRegistration {
                    internal: outcome == "internal",
                    ..AgentRegistration::default()
                },
            )
            .await
            .unwrap();
        manager.send("agent-1", "hello").await.unwrap();
        manager.poll().await.unwrap();
        let connection = manager.events().connect();
        let events = Arc::new(Mutex::new(Vec::new()));
        let captured = events.clone();
        let subscription = connection
            .subscribe(
                domain::session::protocol::EventsRequest {
                    events: vec!["agent_attention_required".to_owned()],
                    notifications: false,
                },
                Arc::new(move |_, payload| {
                    captured.lock().unwrap().push(payload);
                    Ok(())
                }),
            )
            .unwrap();
        subscription.activate().unwrap();
        if outcome == "archived" {
            registry
                .update("agent-1", &|record| {
                    let mut next = record.clone();
                    next.archived_at = Some("2026-09-24T00:00:00Z".to_owned());
                    next
                })
                .unwrap();
        } else if outcome == "deleted" {
            registry.remove("agent-1").unwrap();
        }
        client
            .0
            .lock()
            .unwrap()
            .events
            .push_back(if outcome == "cancelled" {
                AgentTurnEvent::Cancelled
            } else {
                AgentTurnEvent::Completed(None)
            });
        manager.poll().await.unwrap();
        assert!(events.lock().unwrap().is_empty(), "{outcome}");
        assert_eq!(manager.active_turn("agent-1"), None);
        if outcome == "deleted" {
            assert!(registry.get("agent-1").unwrap().is_none());
        }
        manager.close_all().await.unwrap();
    }
}

#[tokio::test]
async fn model_change_keeps_an_offered_thinking_level_and_defaults_one_the_model_lacks() {
    use provider_core::protocol::agent_config::NullableSetting;

    let (manager, registry, client) = make_manager();
    let mut record = stored_record();
    record.config.as_mut().unwrap().thinking_option_id = Some("xhigh".to_owned());
    registry.upsert(&record).unwrap();
    client.0.lock().unwrap().unsupported_level = Some(("limited", "xhigh"));
    let select = |model: &str, thinking_option_id| ConfigPatch {
        model_id: NullableSetting::Set(model.to_owned()),
        thinking_option_id,
        ..ConfigPatch::default()
    };
    let stored = || {
        let config = registry.get("agent-1").unwrap().unwrap().config.unwrap();
        (config.model.unwrap(), config.thinking_option_id)
    };

    manager
        .configure("agent-1", &select("capable", NullableSetting::Unchanged))
        .await
        .unwrap();
    assert_eq!(stored(), ("capable".to_owned(), Some("xhigh".to_owned())));

    // A level named together with the model is the caller's own choice and stays refused.
    assert_eq!(
        manager
            .configure(
                "agent-1",
                &select("limited", NullableSetting::Set("xhigh".to_owned()))
            )
            .await,
        Err(AgentManagerError::InvalidRequest)
    );
    assert_eq!(stored(), ("capable".to_owned(), Some("xhigh".to_owned())));

    manager
        .configure("agent-1", &select("limited", NullableSetting::Unchanged))
        .await
        .unwrap();
    assert_eq!(stored(), ("limited".to_owned(), None));
}

#[tokio::test]
async fn configuration_write_failure_preserves_the_previous_bundle_and_unrelated_metadata() {
    let (manager, registry, _) = make_manager();
    registry.upsert(&stored_record()).unwrap();
    let original = registry.get("agent-1").unwrap().unwrap();
    let patch = ConfigPatch {
        model_id: provider_core::protocol::agent_config::NullableSetting::Set("new".to_owned()),
        thinking_option_id: provider_core::protocol::agent_config::NullableSetting::Set(
            "high".to_owned(),
        ),
        ..ConfigPatch::default()
    };
    registry.0.lock().unwrap().fail_update = true;
    assert_eq!(
        manager.configure("agent-1", &patch).await,
        Err(AgentManagerError::Registry)
    );
    assert_eq!(registry.get("agent-1").unwrap().unwrap(), original);
    registry.0.lock().unwrap().fail_update = false;
    manager.configure("agent-1", &patch).await.unwrap();
    let updated = registry.get("agent-1").unwrap().unwrap();
    assert_eq!(updated.config.unwrap().model.as_deref(), Some("new"));
    assert_eq!(updated.title, original.title);
    assert_eq!(updated.persistence, original.persistence);
    assert!(matches!(
        manager.configure("missing", &patch).await,
        Err(AgentManagerError::NotFound(_))
    ));
    let mut unsupported = original;
    unsupported.provider = "unknown".to_owned();
    registry.upsert(&unsupported).unwrap();
    assert!(matches!(
        manager.configure("agent-1", &patch).await,
        Err(AgentManagerError::ProviderUnavailable(_))
    ));
}

#[tokio::test]
async fn resume_merges_runtime_facts_without_overwriting_changes_during_native_io() {
    let (mut manager, registry, client) = make_manager();
    registry.upsert(&stored_record()).unwrap();
    client.0.lock().unwrap().during_resume = Some(registry.clone());
    let resumed = manager.resume("agent-1").await.unwrap();
    assert_eq!(resumed.title.as_deref(), Some("Changed during resume"));
    assert!(resumed.requires_attention);
    manager.close_all().await.unwrap();
}

#[tokio::test]
async fn failed_start_is_persisted_and_native_ownership_is_released() {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    client.0.lock().unwrap().start_result = Err(AgentSessionError::Failed);
    assert_eq!(
        manager.send("agent-1", "hello").await,
        Err(AgentManagerError::Session)
    );
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Error
    );
    assert!(manager.live_snapshot("agent-1").is_none());
    assert_eq!(client.0.lock().unwrap().close_calls, 1);
}

#[tokio::test]
async fn rejected_and_busy_admission_persist_changed_runtime_before_closing() {
    for error in [AgentSessionError::Rejected, AgentSessionError::Busy] {
        let (mut manager, registry, client) = make_manager();
        let created = manager
            .create("agent-1", &spec(), AgentRegistration::default())
            .await
            .unwrap();
        let initial = created.runtime_info.unwrap();
        let changed = StoredAgentRuntimeInfo {
            model: Some("native-model".to_owned()),
            thinking_option_id: Some("high".to_owned()),
            ..initial.clone()
        };
        {
            let mut state = client.0.lock().unwrap();
            state.start_result = Err(error);
            state.runtime_info = Some(changed.clone());
        }

        assert_eq!(
            manager.send("agent-1", "hello").await,
            Err(AgentManagerError::Session)
        );

        let record = registry.get("agent-1").unwrap().unwrap();
        assert_ne!(record.runtime_info.as_ref(), Some(&initial));
        assert_eq!(record.runtime_info, Some(changed));
        assert_eq!(record.config, created.config);
        assert_eq!(record.last_status, AgentRuntimeStatus::Error);
        assert!(record.last_error.is_some());
        assert!(manager.live_snapshot("agent-1").is_none());
        assert_eq!(client.0.lock().unwrap().close_calls, 1);
        manager.poll().await.unwrap();
        assert_eq!(registry.get("agent-1").unwrap().unwrap(), record);
    }
}

#[tokio::test]
async fn live_session_admission_is_bounded() {
    let (mut manager, registry, client) = make_manager();
    for index in 0..32 {
        manager
            .create(
                &format!("agent-{index}"),
                &spec(),
                AgentRegistration::default(),
            )
            .await
            .unwrap();
    }
    assert_eq!(
        manager
            .create("overflow", &spec(), AgentRegistration::default())
            .await,
        Err(AgentManagerError::Busy)
    );
    let mut stored = stored_record();
    stored.id = "stored-overflow".to_owned();
    registry.upsert(&stored).unwrap();
    assert_eq!(
        manager.resume("stored-overflow").await,
        Err(AgentManagerError::Busy)
    );
    assert_eq!(client.0.lock().unwrap().create_calls, 32);
    manager.close_all().await.unwrap();
}

#[tokio::test]
async fn active_turn_cadence_tracks_accepted_native_work_only() {
    let (mut manager, _, client) = make_manager();
    assert!(!manager.has_active_turns());
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    assert!(manager.has_sessions());
    assert!(!manager.has_active_turns());
    manager.send("agent-1", "hello").await.unwrap();
    assert!(manager.has_active_turns());
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::Completed(None));
    manager.poll().await.unwrap();
    assert!(manager.has_sessions());
    assert!(!manager.has_active_turns());
    manager.close_all().await.unwrap();
}

#[tokio::test]
async fn deterministic_event_rejection_fails_the_turn_instead_of_wedging_the_lane() {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.send("agent-1", "hello").await.unwrap();
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::Started("another-turn".to_owned()));

    manager.poll().await.unwrap();

    assert!(manager.live_snapshot("agent-1").is_none());
    assert_eq!(client.0.lock().unwrap().close_calls, 1);
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Error
    );
}

#[tokio::test]
async fn invalid_native_handle_fails_the_turn_and_never_blocks_close() {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.send("agent-1", "hello").await.unwrap();
    client.0.lock().unwrap().handle_session_id = String::new();

    manager.poll().await.unwrap();

    assert!(manager.live_snapshot("agent-1").is_none());
    assert_eq!(client.0.lock().unwrap().close_calls, 1);
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Error
    );

    client.0.lock().unwrap().handle_session_id = "native-1".to_owned();
    manager.resume("agent-1").await.unwrap();
    client.0.lock().unwrap().handle_session_id = String::new();
    manager.close("agent-1").await.unwrap();
    assert!(manager.live_snapshot("agent-1").is_none());
    assert_eq!(client.0.lock().unwrap().close_calls, 2);
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Closed
    );
}

#[tokio::test]
async fn transient_registry_failure_keeps_a_changed_handle_and_close_retryable() {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    client.0.lock().unwrap().handle_session_id = "native-2".to_owned();
    registry.0.lock().unwrap().fail_update = true;

    assert_eq!(
        manager.close("agent-1").await,
        Err(AgentManagerError::Registry)
    );
    assert!(manager.live_snapshot("agent-1").is_some());
    assert_eq!(client.0.lock().unwrap().close_calls, 0);

    registry.0.lock().unwrap().fail_update = false;
    manager.close("agent-1").await.unwrap();
    assert_eq!(client.0.lock().unwrap().close_calls, 1);
    let record = registry.get("agent-1").unwrap().unwrap();
    assert_eq!(record.persistence.unwrap().session_id, "native-2");
}
