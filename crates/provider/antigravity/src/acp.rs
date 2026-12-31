//! Official ACP sessions. One owned asynchronous reader also answers permission and question
//! callbacks.

mod child_events;
mod config;
mod daemons;
pub(super) mod history;
mod projection;
mod questions;
pub(super) mod side;
mod turn;
mod usage;
pub(super) mod version;

use std::{borrow::Cow, collections::VecDeque, path::Path, time::Duration};

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig, StoredAgentRuntimeInfo};
use provider_core::{
    ports::{
        agent_session::{AgentSession, AgentSessionError, AgentSessionSpec, AgentTurnEvent},
        diagnostics::{Category, Diagnostic},
    },
    protocol::{prompt::AgentPrompt, usage::AgentUsage},
};
use provider_native::{
    acp_config, acp_session, acp_transport::Transport, diagnostics::Diagnostics,
};
use serde_json::{Value, json};

use super::{AntigravityClient, PROVIDER, discovery};

/// Check the local ACP command without authentication, a conversation or a model turn.
pub(super) async fn available(client: &AntigravityClient, cwd: &Path) -> bool {
    super::transport::query(client, cwd, &["acp".as_ref(), "--help".as_ref()])
        .await
        .is_ok()
}

/// Startup failure with optional classified native diagnostic for reconnect reporting.
#[derive(Debug, thiserror::Error)]
pub(super) enum OpenError {
    #[error("AGY does not advertise the required ACP capability")]
    Unsupported,
    #[error(transparent)]
    Session(AgentSessionError),
    #[error("AGY ACP control request failed: {error}")]
    Diagnosed {
        error: AgentSessionError,
        diagnostic: Diagnostic,
    },
}

impl OpenError {
    /// Convert startup failures to the stable provider port error without retrying input.
    pub(super) fn session(self) -> AgentSessionError {
        match self {
            Self::Unsupported => AgentSessionError::Rejected,
            Self::Diagnosed { diagnostic, .. }
                if diagnostic.category == Category::Authentication =>
            {
                AgentSessionError::SignInRequired
            }
            Self::Session(error) | Self::Diagnosed { error, .. } => error,
        }
    }
}

impl From<AgentSessionError> for OpenError {
    fn from(error: AgentSessionError) -> Self {
        Self::Session(error)
    }
}

/// Grace period for trailing same-process harness frames after a prompt completes.
const HARNESS_SETTLE_GRACE: Duration = Duration::from_secs(5);

/// Lifecycle state for idle ACP transport release while the session stays registered.
#[derive(Debug, Default, Clone, Copy)]
enum IdleState {
    #[default]
    Live,
    Settling(tokio::time::Instant),
    Parked {
        supports_steer: bool,
    },
}

/// One native conversation over official ACP, with no history replay.
#[derive(Debug)]
pub(super) struct Session {
    client: AntigravityClient,
    spec: AgentSessionSpec,
    id: String,
    options: Value,
    capabilities: Value,
    usage: AgentUsage,
    context: (Option<u64>, Option<u64>),
    completion_fixes: bool,
    warned_resume: bool,
    transport: Option<Transport>,
    daemons: daemons::Daemons,
    diagnostics: Diagnostics,
    running: Option<turn::Running>,
    active: Option<String>,
    events: VecDeque<AgentTurnEvent>,
    input_error: Option<&'static str>,
    closed: bool,
    harness: Option<super::harness::bridge::Bridge>,
    idle: IdleState,
    account: Option<provider_core::ports::account_usage::UsageIdentity>,
    child_events: child_events::Pending,
}

/// Create or resume the same native conversation after one authentication/model preflight.
/// The native handshake decides capability support; a version string never blocks admission.
pub(super) async fn open(
    client: &AntigravityClient,
    spec: &AgentSessionSpec,
    handle: Option<&AgentPersistenceHandle>,
) -> Result<Session, OpenError> {
    super::config::validate_spec(spec)?;
    if let Some(handle) = handle {
        validate_handle(handle, &spec.cwd)?;
    }
    let usage = usage::restore(handle)?;
    let selection = discovery::catalog(client, &spec.cwd)
        .await?
        .select(&spec.config)?;
    open_with_selection(client, spec, handle, usage, &selection).await
}

fn command(
    client: &AntigravityClient,
    spec: &AgentSessionSpec,
) -> Result<(tokio::process::Command, Option<super::harness::Prepared>), AgentSessionError> {
    let mut command = provider_native::sandbox::command(
        &client.program,
        spec.confinement.as_ref(),
        provider_native::sandbox::ANTIGRAVITY_STATE,
        &|name| client.environment.variable(name),
    )?;
    command
        .arg("acp")
        .envs(client.environment.entries())
        .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
    provider_native::workspace::export(&mut command, spec.workspace_id.as_deref());
    if spec.config.mode_id.as_deref() == Some("full-access") {
        command.arg("--dangerously-skip-permissions");
    }
    if spec.confinement.is_some() {
        command.arg("--sandbox=false");
    }
    let harness = client
        .environment
        .variable("HOME")
        .or_else(|| client.environment.variable("USERPROFILE"))
        .and_then(|home| super::harness::Prepared::new(Path::new(&home)).ok());
    if let Some(harness) = &harness {
        harness.configure(&mut command);
    }
    Ok((command, harness))
}

async fn open_with_selection(
    client: &AntigravityClient,
    spec: &AgentSessionSpec,
    handle: Option<&AgentPersistenceHandle>,
    usage: AgentUsage,
    selection: &discovery::Selection,
) -> Result<Session, OpenError> {
    let account = super::quota::identity(client).await;
    let (command, harness) = command(client, spec)?;
    let mut transport = Transport::spawn(command, &spec.cwd, client.deadline, PROVIDER)?;
    let initialized = config::request(
        &mut transport,
        "initialize",
        // AGY sends its questions as forms only to a client that declares form elicitation.
        json!({"protocolVersion":1,
        "clientInfo":{"name":"ait","version":env!("CARGO_PKG_VERSION")},
        "clientCapabilities":{"elicitation":{"form":{}}}}),
    )
    .await?;
    if initialized["protocolVersion"] != 1 {
        return Err(AgentSessionError::Failed.into());
    }
    let capabilities = &initialized["agentCapabilities"];
    client.record_capabilities(history::Capabilities::from_agent(capabilities));
    if handle.is_some() && !capabilities["sessionCapabilities"]["resume"].is_object() {
        return Err(OpenError::Unsupported);
    }
    // AGY connects HTTP servers on both openings without advertising `mcpCapabilities.http`.
    let mut params = json!({"cwd":spec.cwd,"mcpServers":acp_config::mcp_servers(&spec.config)});
    let method = if let Some(handle) = handle {
        params["sessionId"] = json!(handle.session_id);
        "session/resume"
    } else {
        "session/new"
    };
    let result = config::request(&mut transport, method, params).await?;
    let id = match handle {
        Some(handle) => {
            if result
                .get("sessionId")
                .is_some_and(|id| id != &handle.session_id)
            {
                return Err(AgentSessionError::Failed.into());
            }
            handle.session_id.clone()
        }
        None => acp_config::text(&result, "sessionId")?.to_owned(),
    };
    // The official CLI uses conversation UUIDs across sessions; never invent a mapping.
    uuid::Uuid::parse_str(&id).map_err(|_| AgentSessionError::Failed)?;
    let mut options = acp_config::state(&result)?;
    config::apply(
        &mut transport,
        &id,
        &mut options,
        selection,
        spec.config.mode_id.as_deref(),
    )
    .await?;
    let observed_account = super::quota::identity(client).await;
    let mut session = Session {
        client: client.clone(),
        spec: spec.clone(),
        id,
        options,
        capabilities: capabilities.clone(),
        usage,
        context: (None, None),
        completion_fixes: version::classify(
            initialized["agentInfo"]["version"]
                .as_str()
                .unwrap_or_default()
                .as_bytes(),
        )
        .has_completion_fixes(),
        warned_resume: false,
        diagnostics: transport.diagnostics.clone(),
        transport: Some(transport),
        daemons: daemons::Daemons::default(),
        running: None,
        active: None,
        events: VecDeque::new(),
        child_events: child_events::Pending::default(),
        input_error: None,
        closed: false,
        harness: None,
        idle: IdleState::Live,
        account: account.filter(|identity| Some(identity) == observed_account.as_ref()),
    };
    session.connect_harness(harness, handle.is_some()).await;
    Ok(session)
}

fn validate_handle(handle: &AgentPersistenceHandle, cwd: &str) -> Result<(), AgentSessionError> {
    if !acp_session::resumable(handle, PROVIDER, cwd)
        || uuid::Uuid::parse_str(&handle.session_id).is_err()
    {
        return Err(AgentSessionError::Rejected);
    }
    match handle
        .metadata
        .as_ref()
        .and_then(|meta| meta.get("transport"))
    {
        None => Ok(()),
        Some(value) if value == "acp" => Ok(()),
        Some(_) => Err(AgentSessionError::Rejected),
    }
}

impl Session {
    async fn connect_harness(&mut self, prepared: Option<super::harness::Prepared>, resumed: bool) {
        let Some(prepared) = prepared else {
            tracing::warn!(
                "Antigravity harness log is missing; private harness features are unavailable"
            );
            return;
        };
        let Ok(client) = prepared.bind(&self.id).await else {
            return;
        };
        let history_source = self
            .client
            .environment
            .variable("HOME")
            .or_else(|| self.client.environment.variable("USERPROFILE"))
            .map(|home| (self.client.program.clone(), home.into()));
        self.harness = super::harness::bridge::Bridge::open(
            client,
            self.spec.cwd.clone(),
            self.runtime(),
            history_source,
            resumed,
        )
        .await
        .inspect_err(|error| tracing::warn!(reason = %error, "Antigravity harness stream failed"))
        .ok();
    }

    async fn reap(&mut self) -> Result<(), AgentSessionError> {
        if let Some(running) = self.running.take()
            && let Some((transport, daemons)) = running.finish().await?
        {
            self.transport = Some(transport);
            self.daemons = daemons;
        }
        Ok(())
    }

    fn handle(&self) -> AgentPersistenceHandle {
        let mut handle = acp_session::persistence(PROVIDER, &self.id, &self.spec.cwd);
        if let Some(metadata) = &mut handle.metadata {
            metadata.insert("transport".to_owned(), json!("acp"));
            if self.usage != AgentUsage::default() {
                metadata.insert("acpUsage".to_owned(), json!(self.usage));
            }
        }
        handle
    }

    fn runtime(&self) -> StoredAgentRuntimeInfo {
        let value = |category| {
            acp_config::option(&self.options, category)
                .and_then(|option| option["currentValue"].as_str())
                .map(str::to_owned)
        };
        let mut runtime = StoredAgentRuntimeInfo {
            provider: PROVIDER.to_owned(),
            session_id: Some(self.id.clone()),
            model: value("model"),
            thinking_option_id: value("thought_level"),
            mode_id: Some(
                self.spec
                    .config
                    .mode_id
                    .as_deref()
                    .unwrap_or("default")
                    .to_owned(),
            ),
            extra: None,
        };
        if let Some(harness) = &self.harness {
            harness.runtime(&mut runtime);
        }
        runtime
    }

    async fn reconnect(&mut self, config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        if !self.capabilities["sessionCapabilities"]["resume"].is_object() {
            self.input_error = Some(
                "This AGY version does not support resuming this conversation or changing its configuration. Upgrade agy to 1.5.15 or newer. The previous configuration is retained; no input was sent.",
            );
            return Err(AgentSessionError::Rejected);
        }
        self.harness.take();
        self.idle = IdleState::Live;
        if let Some(mut transport) = self.transport.take() {
            transport.close().await?;
        }
        let spec = AgentSessionSpec {
            config: config.clone(),
            ..self.spec.clone()
        };
        match open(&self.client, &spec, Some(&self.handle())).await {
            Ok(mut replacement) => {
                replacement.events = std::mem::take(&mut self.events);
                replacement.child_events = std::mem::take(&mut self.child_events);
                replacement.context = self.context;
                *self = replacement;
                Ok(())
            }
            Err(error) => {
                if let OpenError::Diagnosed { diagnostic, .. } = &error {
                    self.diagnostics.observe(*diagnostic, "session/resume");
                } else if matches!(error, OpenError::Unsupported) {
                    self.input_error = Some(
                        "This AGY version does not support the requested model, thinking level, mode or conversation recovery over ACP. Upgrade agy to 1.5.15 or newer. The previous configuration is retained; no input was sent.",
                    );
                } else if matches!(error, OpenError::Session(AgentSessionError::SignInRequired)) {
                    self.input_error = Some(super::diagnostics::Failure::Authentication.message());
                } else {
                    self.input_error = Some(
                        "AGY could not confirm the requested model, thinking level, mode or MCP servers on the original conversation. The previous configuration is retained; no input was sent.",
                    );
                }
                Err(error.session())
            }
        }
    }

    async fn start(
        &mut self,
        prompt: &AgentPrompt,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        if self.closed || self.active.is_some() || self.events.iter().any(turn::terminal) {
            return Err(AgentSessionError::Rejected);
        }
        self.input_error = None;
        super::config::validate(config).inspect_err(|_| {
            self.input_error = Some("AGY does not support the requested session configuration.");
        })?;
        if prompt.output_schema.is_some() {
            self.input_error = Some(
                "AGY does not support JSON schema output constraints. Remove the output schema and retry.",
            );
            return Err(AgentSessionError::Rejected);
        }
        let blocks = prompt.blocks().inspect_err(|_| {
            self.input_error = Some("AGY input is empty, invalid or too large.");
        })?;
        if !prompt.images.is_empty() && !self.accepts_images() {
            self.input_error = Some(
                "This AGY version does not support image input over ACP. Upgrade agy to 1.5.15 or newer and reopen the session, or send text without images.",
            );
            return Err(AgentSessionError::Rejected);
        }
        let sources = blocks.iter().filter(|block| block["type"] == "image")
            .map(|block| self.client.images.source(block).map(Cow::into_owned))
            .collect::<Result<Vec<_>,_>>().inspect_err(|_| self.input_error = Some("Ait could not save AGY image attachments. Check disk space and provider image directory permissions."))?;
        self.reap().await?;
        if self.transport.is_none() || self.spec.config != *config {
            self.reconnect(config).await?;
        }
        self.idle = IdleState::Live;
        self.diagnostics.clear();
        if let Some(harness) = &self.harness {
            harness.begin_turn().await;
        }
        let mut transport = self.transport.take().ok_or_else(|| {
            if let Some(harness) = &self.harness {
                harness.end_turn();
            }
            AgentSessionError::Failed
        })?;
        // Ownership stays here until admission is written exactly once. A failed write drops it.
        let rpc = transport
            .begin(
                "session/prompt",
                json!({"sessionId":self.id,"prompt":blocks}),
            )
            .await
            .inspect_err(|_| {
                if let Some(harness) = &self.harness {
                    harness.end_turn();
                }
                if self.diagnostics.failure().is_none() {
                    self.diagnostics
                        .observe(Diagnostic::new(Category::Closed, "acp"), "session/prompt");
                }
            })?;
        let turn = uuid::Uuid::new_v4().to_string();
        self.events
            .push_back(AgentTurnEvent::RuntimeInfo(self.runtime()));
        self.events.extend(super::input::timeline(
            &self.id,
            &turn,
            &provider_native::prompt_blocks::text(&blocks),
            &sources,
            prompt.client_message_id.as_deref(),
        ));
        if !self.warned_resume && !self.capabilities["sessionCapabilities"]["resume"].is_object() {
            self.events.push_back(projection::notice(&turn, "resume", "当前 AGY 不支持恢复会话或在会话中切换配置；当前对话可继续使用。需要这些功能时，请升级 AGY 到 1.5.15 或更新版本。"));
            self.warned_resume = true;
        }
        self.running = Some(turn::spawn(
            transport,
            (&self.id, &turn, &rpc),
            self.client.images.clone(),
            self.completion_fixes,
            std::mem::take(&mut self.daemons),
        ));
        self.active = Some(turn.clone());
        Ok(turn)
    }

    fn observe(&mut self, event: AgentTurnEvent) -> AgentTurnEvent {
        if let AgentTurnEvent::RequestUsage(request) = &event {
            if usage::accumulate(&mut self.usage, request).is_err() {
                self.running.take();
                self.events.clear();
                self.active = None;
                if let Some(harness) = &self.harness {
                    harness.end_turn();
                }
                self.diagnostics.observe(
                    Diagnostic::new(Category::Protocol, "usage"),
                    "session/prompt",
                );
                return AgentTurnEvent::Failed;
            }
            self.events
                .push_front(AgentTurnEvent::Usage(self.usage_snapshot()));
        }
        if let AgentTurnEvent::Usage(usage) = &event {
            if usage.context_window_used_tokens.is_some()
                || usage.context_window_max_tokens.is_some()
            {
                self.context = (
                    usage.context_window_used_tokens,
                    usage.context_window_max_tokens,
                );
            }
            return AgentTurnEvent::Usage(self.usage_snapshot());
        }
        if turn::terminal(&event) {
            self.active = None;
            if let Some(harness) = &self.harness {
                harness.end_turn();
            }
        }
        event
    }

    fn route_event(
        &mut self,
        event: AgentTurnEvent,
    ) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        let event = self.observe(event);
        match &self.harness {
            Some(harness) => self
                .child_events
                .admit(event, |call| harness.requester(call)),
            None => self.child_events.admit(event, |_| {
                provider_core::ports::controls::PermissionRequester::Unknown
            }),
        }
    }

    fn usage_snapshot(&self) -> AgentUsage {
        AgentUsage {
            context_window_used_tokens: self.context.0,
            context_window_max_tokens: self.context.1,
            ..self.usage.clone()
        }
    }
}

#[async_trait::async_trait]
impl AgentSession for Session {
    async fn service_realtime(&mut self) -> Result<(), AgentSessionError> {
        if self.active.is_none() && !self.closed {
            self.reap().await?;
            if let Some(transport) = &mut self.transport
                && self
                    .daemons
                    .poll_idle(transport, &self.id, &mut self.events)
                    .is_err()
            {
                // No active prompt can fail here. Reconnect on the next explicit input.
                self.harness.take();
                self.idle = IdleState::Live;
                self.transport = None;
                self.daemons = daemons::Daemons::default();
            }
        }
        Ok(())
    }

    async fn release_idle(&mut self) -> Result<(), AgentSessionError> {
        if self.closed || self.active.is_some() {
            return Ok(());
        }
        self.reap().await?;
        if self.running.is_some() || !self.events.is_empty() || !self.child_events.is_empty() {
            return Ok(());
        }
        if self.transport.is_none() {
            self.harness.take();
            if matches!(self.idle, IdleState::Settling(_)) {
                self.idle = IdleState::Live;
            }
            return Ok(());
        }
        if !self.capabilities["sessionCapabilities"]["resume"].is_object() {
            return Ok(());
        }
        if self.daemons.has_active() {
            self.idle = IdleState::Live;
            return Ok(());
        }
        if let Some(harness) = &self.harness {
            if harness.has_pending_events() {
                return Ok(());
            }
            if harness.connected()
                && (harness.has_running_children() || harness.has_active_background_tasks())
            {
                let since = match self.idle {
                    IdleState::Settling(since) => since,
                    IdleState::Live | IdleState::Parked { .. } => {
                        let now = tokio::time::Instant::now();
                        self.idle = IdleState::Settling(now);
                        now
                    }
                };
                if since.elapsed() < HARNESS_SETTLE_GRACE {
                    return Ok(());
                }
            }
        }
        let had_background = self
            .harness
            .as_ref()
            .is_some_and(super::harness::bridge::Bridge::has_active_background_tasks);
        let supports_steer = self
            .harness
            .as_ref()
            .is_some_and(super::harness::bridge::Bridge::connected);
        self.harness.take();
        self.idle = IdleState::Parked { supports_steer };
        self.daemons = daemons::Daemons::default();
        let Some(mut transport) = self.transport.take() else {
            return Ok(());
        };
        let closed = acp_session::close(&mut transport, &self.id, &self.capabilities).await;
        if closed.is_err() {
            self.diagnostics.clear();
        }
        if had_background {
            self.events
                .push_back(AgentTurnEvent::RuntimeInfo(self.runtime()));
        }
        closed
    }

    fn supports_descendant_controls(&self) -> bool {
        self.harness
            .as_ref()
            .is_some_and(super::harness::bridge::Bridge::connected)
    }
    fn subagents(&self) -> Vec<provider_core::ports::controls::NativeSubagent> {
        self.harness
            .as_ref()
            .map_or_else(Vec::new, super::harness::bridge::Bridge::children)
    }
    fn control_settings(&self, config: &StoredAgentConfig) -> Option<Value> {
        use provider_core::ports::agent_session::AgentClient;
        let mut settings = self.client.settings(config);
        let connected = self
            .harness
            .as_ref()
            .is_some_and(super::harness::bridge::Bridge::connected);
        let supports_steer = connected
            || (self.transport.is_none()
                && !self.closed
                && self.active.is_none()
                && matches!(
                    self.idle,
                    IdleState::Parked {
                        supports_steer: true
                    }
                ));
        settings["capabilities"]["supportsChildGuide"] = json!(connected);
        settings["capabilities"]["supportsChildStop"] = json!(connected);
        settings["capabilities"]["supportsSteer"] = json!(supports_steer);
        Some(settings)
    }
    async fn steer_turn(&mut self, turn_id: &str, text: &str) -> Result<(), AgentSessionError> {
        self.steer_input(turn_id, &AgentPrompt::text(text)).await
    }
    async fn steer_input(
        &mut self,
        turn_id: &str,
        prompt: &AgentPrompt,
    ) -> Result<(), AgentSessionError> {
        prompt.validate()?;
        if self.active.as_deref() != Some(turn_id) || self.closed || prompt.output_schema.is_some()
        {
            return Err(AgentSessionError::Busy);
        }
        if !prompt.images.is_empty() && !self.accepts_images() {
            return Err(AgentSessionError::Busy);
        }
        let Some(harness) = self.harness.as_ref().filter(|bridge| bridge.connected()) else {
            return Err(AgentSessionError::Busy);
        };
        let Some(running) = &self.running else {
            return Err(AgentSessionError::Busy);
        };
        let blocks = prompt.blocks()?;
        let (text, image_blocks) = provider_native::prompt_blocks::split(blocks);
        let mut image_sources = Vec::with_capacity(image_blocks.len());
        let mut media = Vec::with_capacity(image_blocks.len());
        for block in &image_blocks {
            let source = self
                .client
                .images
                .source(block)
                .map(Cow::into_owned)
                .map_err(|_| AgentSessionError::Busy)?;
            let Some(mime_type) = block["mimeType"].as_str() else {
                return Err(AgentSessionError::Busy);
            };
            let Some(inline_data) = block["data"].as_str() else {
                return Err(AgentSessionError::Busy);
            };
            image_sources.push(source);
            media.push(super::harness::SteerMedia {
                mime_type: mime_type.to_owned(),
                inline_data: inline_data.to_owned(),
            });
        }
        let has_text = !text.trim().is_empty();
        if !has_text && media.is_empty() {
            return Err(AgentSessionError::Busy);
        }
        if has_text {
            running.push_pending_steer(
                prompt.client_message_id.clone(),
                &text,
                image_sources.clone(),
            );
        }
        let input = super::harness::SteerInput {
            text: if has_text { &text } else { "" },
            media: &media,
            client_message_id: prompt.client_message_id.as_deref(),
        };
        match harness.steer_root(&input).await {
            Ok(()) => {
                if !has_text {
                    running.emit_image_steer(prompt.client_message_id.clone(), image_sources);
                }
                Ok(())
            }
            Err(AgentSessionError::Busy | AgentSessionError::Rejected) => {
                if has_text && let Some(running) = &self.running {
                    running.remove_pending_steer(prompt.client_message_id.as_deref(), &text);
                }
                Err(AgentSessionError::Busy)
            }
            Err(error) => Err(error),
        }
    }
    fn begin_child_guide(
        &mut self,
        id: &str,
        message: &str,
    ) -> Result<provider_core::ports::controls::ChildControlReceipt, AgentSessionError> {
        self.harness
            .as_ref()
            .ok_or(AgentSessionError::Unavailable)?
            .control(id, Some(message))
    }
    fn begin_child_stop(
        &mut self,
        id: &str,
    ) -> Result<provider_core::ports::controls::ChildControlReceipt, AgentSessionError> {
        self.harness
            .as_ref()
            .ok_or(AgentSessionError::Unavailable)?
            .control(id, None)
    }
    fn permission_requester(
        &self,
        request_id: &str,
    ) -> provider_core::ports::controls::PermissionRequester {
        use provider_core::ports::controls::PermissionRequester;
        let requests = self.pending_permissions();
        let Some(request) = requests.iter().find(|request| request["id"] == request_id) else {
            return PermissionRequester::Unknown;
        };
        let Some(call) = request["metadata"]["toolCallId"].as_str() else {
            return PermissionRequester::Session;
        };
        if let Some(harness) = &self.harness {
            return harness.requester(call);
        }
        if call
            .split_once(':')
            .is_some_and(|(prefix, _)| uuid::Uuid::parse_str(prefix).is_ok())
        {
            PermissionRequester::Unknown
        } else {
            PermissionRequester::Session
        }
    }
    fn pending_permissions(&self) -> Vec<Value> {
        self.running
            .as_ref()
            .map_or_else(Vec::new, turn::Running::pending_permissions)
    }
    fn prepare_permission_response(
        &self,
        id: &str,
        response: &Value,
    ) -> Result<Option<AgentPrompt>, AgentSessionError> {
        self.running
            .as_ref()
            .ok_or(AgentSessionError::Rejected)?
            .prepare_permission_response(id, response)?;
        Ok(None)
    }
    async fn respond_permission(
        &mut self,
        id: &str,
        response: &Value,
    ) -> Result<(), AgentSessionError> {
        self.running
            .as_ref()
            .ok_or(AgentSessionError::Rejected)?
            .respond_permission(id, response, self.client.deadline)
            .await
    }
    fn provider(&self) -> &'static str {
        PROVIDER
    }
    fn reports_token_usage(&self) -> bool {
        true
    }
    fn persistence(&self) -> Option<AgentPersistenceHandle> {
        Some(self.handle())
    }
    fn failure_message(&self) -> Option<Cow<'_, str>> {
        if let Some(message) = self.input_error {
            return Some(Cow::Borrowed(message));
        }
        self.diagnostics.message().map(Cow::Owned)
    }
    fn failure_diagnostic(&self) -> Option<Diagnostic> {
        if self.input_error.is_some() {
            return Some(Diagnostic::new(Category::Protocol, "input"));
        }
        self.diagnostics.failure()
    }
    async fn prepare_account_usage(
        &self,
    ) -> Result<provider_core::ports::account_usage::PreparedUsage<'_>, AgentSessionError> {
        let expected = self
            .account
            .as_ref()
            .ok_or(AgentSessionError::Unavailable)?;
        let prepared = super::quota::prepare(&self.client, &self.spec.cwd).await;
        if prepared.identity.as_ref() != Some(expected) {
            return Err(AgentSessionError::Unavailable);
        }
        Ok(prepared)
    }
    async fn account_usage(&self) -> Result<Value, AgentSessionError> {
        self.prepare_account_usage().await?.report.await
    }
    async fn runtime_info(&mut self) -> Result<StoredAgentRuntimeInfo, AgentSessionError> {
        Ok(self.runtime())
    }
    async fn start_turn(
        &mut self,
        text: &str,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        self.start(&AgentPrompt::text(text), config).await
    }
    fn accepts_images(&self) -> bool {
        !self.closed && self.capabilities["promptCapabilities"]["image"] == true
    }

    async fn start_input(
        &mut self,
        prompt: &AgentPrompt,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        self.start(prompt, config).await
    }
    fn poll_turn(&mut self) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        if let Some(event) = self.events.pop_front() {
            return self.route_event(event);
        }
        if let Some(harness) = &mut self.harness
            && let Ok(event) = harness.events.try_recv()
        {
            return Ok(Some(event));
        }
        if let Some(harness) = &self.harness
            && let Some(event) = self.child_events.poll(|call| harness.requester(call))
        {
            return Ok(Some(event));
        }
        let Some(running) = &mut self.running else {
            return Ok(None);
        };
        let event = match running.events.try_recv() {
            Ok(event) => Some(event),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty) => None,
            Err(_) if self.active.is_some() => Some(AgentTurnEvent::Failed),
            Err(_) => None,
        };
        match event {
            Some(event) => self.route_event(event),
            None => Ok(None),
        }
    }
    async fn cancel_turn(&mut self, id: &str) -> Result<(), AgentSessionError> {
        if self.active.as_deref() != Some(id) || self.closed {
            return Err(AgentSessionError::Rejected);
        }
        if !self.completion_fixes {
            self.events.push_back(projection::notice(id, "cancel", "当前 AGY 版本可能缺少取消后的工具状态收尾；Ait 会结束仍显示运行中的工具卡片。升级 AGY 到 1.5.15 或更新版本可获得原生修复。"));
        }
        let running = self.running.as_mut().ok_or(AgentSessionError::Failed)?;
        let _ = running.cancel.try_send(());
        let result = tokio::time::timeout(self.client.deadline + Duration::from_secs(10), async {
            while let Some(event) = running.events.recv().await {
                let finished = turn::terminal(&event);
                let cancelled = event == AgentTurnEvent::Cancelled;
                self.events.push_back(event);
                if finished {
                    return Some(if cancelled {
                        Ok(())
                    } else {
                        Err(AgentSessionError::Rejected)
                    });
                }
            }
            None
        })
        .await;
        self.active = None;
        if let Some(harness) = &self.harness {
            harness.end_turn();
        }
        match result {
            Ok(None) | Err(_) => {
                self.running.take();
                self.events.push_back(AgentTurnEvent::Failed);
                Err(AgentSessionError::Failed)
            }
            Ok(Some(result)) => {
                self.reap().await?;
                result
            }
        }
    }
    async fn close(&mut self) -> Result<(), AgentSessionError> {
        if self.closed {
            return Ok(());
        }
        if let Some(id) = self.active.clone() {
            let _ = self.cancel_turn(&id).await;
        }
        self.closed = true;
        self.harness.take();
        self.idle = IdleState::Live;
        self.reap().await?;
        if let Some(mut transport) = self.transport.take() {
            acp_session::close(&mut transport, &self.id, &self.capabilities).await?;
        }
        Ok(())
    }
}

#[cfg(all(test, unix))]
mod tests;
