//! Codex app-server session adapter, following Paseo's native thread/turn ownership.

mod async_questions;
mod commands;
pub(crate) mod controls;
mod discovery;
mod hooks;
mod inspection;
mod metadata;
pub mod native_mcp;
mod native_sessions;
mod permissions;
mod plans;
mod prediction;
mod prompts;
mod realtime;
mod realtime_history;
mod realtime_timeline;
mod rewind;
mod sandbox;
mod side_questions;
mod speed;
mod streaming;
mod subagents;
mod terminal;
#[cfg(all(unix, any(test, feature = "test-support")))]
pub mod testing;
mod timing;
mod transport;
mod user_images;
mod voice_transcript;
mod workflows;

use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::time::Duration;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig, StoredAgentRuntimeInfo};
use domain::workspace::sandbox::WriteConfinement;
use serde_json::{Value, json};
use transport::Transport;

/// A thread's native config. A strict session reads the effective config first (with `cwd`, so
/// a repository's `.codex/config.toml` layers count) and turns off every MCP server, plugin and
/// app it did not bring itself.
async fn native_config(
    transport: &mut Transport,
    config: &StoredAgentConfig,
    cwd: &str,
) -> Result<Value, AgentSessionError> {
    let mut native = provider_native::configuration::codex(config)?;
    if provider_native::configuration::strict_mcp(config) {
        let effective = transport
            .request("config/read", json!({"cwd": cwd}))
            .await?;
        provider_native::configuration::codex_strict(&mut native, &effective, config)?;
    }
    Ok(native)
}

use provider_core::ports::agent_session::{
    AgentClient, AgentResumePurpose, AgentSession, AgentSessionError, AgentSessionSpec,
    AgentTurnEvent,
};
use provider_core::ports::bot_session::{BotSessionSupport, InstructionDelivery};
// Only the `voice` peer diagnostics test installs a subscriber.
#[cfg(all(test, not(feature = "voice")))]
use tracing_subscriber as _;

/// A native Codex executable. Authentication remains in Codex's own environment and storage.
#[derive(Debug, Clone)]
pub struct CodexClient {
    program: PathBuf,
    realtime_media: realtime::media::Factory,
    deadline: Duration,
    capabilities: std::sync::Arc<std::sync::atomic::AtomicU8>,
    images: provider_native::images::ImageStore,
    environment: provider_core::ports::environment::AgentEnvironment,
    usage_connection: inspection::connection::Shared,
    model_catalog: std::sync::Arc<std::sync::RwLock<Vec<Value>>>,
}

impl CodexClient {
    fn launch_transport(&self, cwd: &str, goals: bool) -> Result<Transport, AgentSessionError> {
        self.launch_confined(transport::Launch {
            cwd,
            goals,
            confinement: None,
            workspace_id: None,
        })
    }

    /// Launch an app-server for an Agent session, under its confinement when it is sandboxed.
    fn launch_confined(
        &self,
        launch: transport::Launch<'_>,
    ) -> Result<Transport, AgentSessionError> {
        Transport::spawn(&self.program, launch, self.deadline, &self.environment)
    }

    /// Use `program` directly without invoking a shell. The twenty-second request budget
    /// excludes the native project instruction loading allowance on Codex 0.177 and later.
    #[must_use]
    pub fn new(program: PathBuf) -> Self {
        Self {
            program,
            realtime_media: realtime::media::open,
            deadline: Duration::from_secs(20),
            capabilities: std::sync::Arc::default(),
            images: provider_native::images::ImageStore::default(),
            environment: provider_core::ports::environment::AgentEnvironment::default(),
            usage_connection: inspection::connection::Shared::default(),
            model_catalog: std::sync::Arc::default(),
        }
    }

    /// Replace only upstream media with the offline native protocol fixture.
    #[cfg(all(unix, any(test, feature = "test-support")))]
    #[must_use]
    pub(crate) fn with_fixture_media(mut self) -> Self {
        self.realtime_media = realtime::media::offline::fixture;
        self
    }

    /// Store decoded native image output in a private, persistent directory.
    #[must_use]
    pub fn with_image_directory(mut self, directory: PathBuf) -> Self {
        self.images = provider_native::images::ImageStore::new(directory);
        self
    }

    async fn restore_children(
        &self,
        resume: Option<(&AgentPersistenceHandle, AgentResumePurpose)>,
        cwd: &str,
    ) -> subagents::Live {
        let Some((handle, AgentResumePurpose::Interactive)) = resume else {
            return subagents::Live::default();
        };
        match self
            .native_subagents(cwd)
            .await
            .and_then(|children| subagents::Live::restore(children, &handle.session_id))
        {
            Ok(children) => children,
            Err(error) => {
                tracing::warn!(
                    provider = "codex",
                    operation = "restore_subagents",
                    error = ?error,
                    "Subagent discovery failed; continuing parent session recovery"
                );
                subagents::Live::default()
            }
        }
    }

    async fn initialized_transport(
        &self,
        spec: &AgentSessionSpec,
        history: bool,
    ) -> Result<(Transport, Vec<Value>), AgentSessionError> {
        let launch = |goals| transport::Launch {
            cwd: &spec.cwd,
            goals,
            confinement: spec.confinement.as_ref(),
            workspace_id: spec.workspace_id.as_deref(),
        };
        let mut transport = self.launch_confined(launch(false))?;
        let result = async {
            transport.initialize().await?;
            self.inspect_workflows(&mut transport).await?;
            let models = if history {
                Vec::new()
            } else {
                self.validate_workflows(&spec.config)?;
                let models = self.inspect_models(&mut transport).await?;
                controls::validate_session_model(&spec.config, &models)?;
                models
            };
            if self.goals() {
                transport.close().await?;
                transport = self.launch_confined(launch(true))?;
                transport.initialize().await?;
            }
            Ok(models)
        }
        .await;
        match result {
            Ok(models) => Ok((transport, models)),
            Err(error) => {
                let _ = transport.close().await;
                Err(error)
            }
        }
    }

    // Later host discovery must not change an open session's account or model capabilities.
    fn session_client(&self, models: Vec<Value>) -> Self {
        Self {
            usage_connection: inspection::connection::Shared::default(),
            model_catalog: std::sync::Arc::new(std::sync::RwLock::new(models)),
            ..self.clone()
        }
    }

    async fn open(
        &self,
        spec: &AgentSessionSpec,
        resume: Option<(&AgentPersistenceHandle, AgentResumePurpose)>,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        validate(spec)?;
        let history = resume.is_some_and(|(_, purpose)| purpose == AgentResumePurpose::History);
        // A resumed Goal may start immediately. Finish auxiliary discovery before opening
        // its writer so slow or failed discovery cannot interrupt that native continuation.
        let children = self.restore_children(resume, &spec.cwd).await;
        let confined = spec.confinement.is_some();
        let (mut transport, models) = self.initialized_transport(spec, history).await?;
        let result = async {
            let mut sandbox = if history {
                sandbox::Sandbox::default()
            } else {
                sandbox::Sandbox::load(&mut transport, &spec.cwd, confined).await?
            };
            let (method, mut params) = if let Some((handle, _)) = resume {
                if handle.provider != "codex" || handle.session_id.trim().is_empty() {
                    return Err(AgentSessionError::Failed);
                }
                if history {
                    (
                        "thread/read",
                        json!({"threadId":handle.session_id,"includeTurns":false}),
                    )
                } else {
                    ("thread/resume", json!({"threadId":handle.session_id}))
                }
            } else {
                ("thread/start", json!({}))
            };
            if !history {
                let native = native_config(&mut transport, &spec.config, &spec.cwd).await?;
                launch_params(&mut params, spec, confined, native);
            }
            let (response, replaced) =
                native_sessions::open_thread(&mut transport, method, params, resume).await?;
            sandbox.observe(&response);
            let id = native_sessions::text(&response["thread"], "id")?.to_owned();
            if !replaced && resume.is_some_and(|(handle, _)| handle.session_id != id) {
                return Err(AgentSessionError::Failed);
            }
            // A resumed session has started no turn either, so its handle keeps saying so.
            let unsaved =
                replaced || resume.is_none_or(|(handle, _)| native_sessions::unsaved(handle));
            let info = runtime_info(&response, &id, spec);
            Ok((id, info, history, sandbox, unsaved))
        }
        .await;
        match result {
            Ok((id, info, history, sandbox, unsaved)) => {
                if history {
                    transport.close().await?;
                }
                Ok(Box::new(CodexSession {
                    transport: (!history).then_some(transport),
                    id: id.clone(),
                    info,
                    realtime: None,
                    voice_timeline: realtime_timeline::Timeline::default(),
                    sandbox,
                    active_turn: None,
                    stop: Stop::Idle,
                    unsaved,
                    last_message: None,
                    last_failure: None,
                    refused_prompt: None,
                    history,
                    cwd: spec.cwd.clone(),
                    confinement: spec.confinement.clone(),
                    workspace_id: spec.workspace_id.clone(),
                    permissions: std::collections::BTreeMap::new(),
                    questions: async_questions::Questions::restore(saved(
                        resume,
                        "asyncQuestions",
                    ))?,
                    pending_plan: plans::Plan::restore(saved(resume, "pendingPlan"))?,
                    latest_plan: None,
                    stream: streaming::Stream::default(),
                    terminal: terminal::Terminal::default(),
                    children,
                    notes: provider_native::notes::Notes::restore(saved(resume, "controlNotes"))?,
                    plan_updates: plan_updates(saved(resume, "planUpdates")),
                    last_anchor: None,
                    manual_compactions: 0,
                    pending_goal_start: false,
                    requests: provider_native::usage::requests::CodexRequests::default(),
                    timing: timing::ContentTiming::default(),
                    child_requests: std::collections::BTreeMap::new(),
                    prediction: prediction::Prediction::new(spec.prompt_suggestions && !history),
                    config: spec.config.clone(),
                    client: self.session_client(models),
                }))
            }
            Err(error) => {
                let _ = transport.close().await;
                Err(error)
            }
        }
    }
}

#[async_trait::async_trait]
impl AgentClient for CodexClient {
    fn native_mcp(&self) -> Option<Box<dyn provider_core::ports::native_mcp::NativeMcp>> {
        native_mcp::native_mcp(|name| provider_native::mcp_json::variable(&self.environment, name))
            .map(|servers| Box::new(servers) as _)
    }

    async fn create_side_questions(
        &self,
        spec: &provider_core::ports::side_questions::SideRunnerSpec,
    ) -> Result<Box<dyn provider_core::ports::side_questions::SideQuestions>, AgentSessionError>
    {
        let mut client = self.clone();
        client.environment = spec.environment.clone();
        Ok(Box::new(
            side_questions::Runner::open(client, spec.clone()).await?,
        ))
    }

    fn supports_mcp_isolation(&self) -> bool {
        true
    }

    fn supports_agent_mcp(&self) -> bool {
        true
    }

    fn supports_write_confinement(&self) -> bool {
        true
    }

    fn bot_session_support(&self) -> BotSessionSupport {
        BotSessionSupport {
            instructions: InstructionDelivery::SystemPrompt,
            read_only_mode: Some("read-only"),
            tool_preapproval: true,
            ait_tools: true,
        }
    }

    fn supports_summary_generation(&self) -> bool {
        true
    }

    fn supports_session_import(&self) -> bool {
        true
    }

    fn supports_prompt_suggestions(&self) -> bool {
        true
    }

    fn supports_system_prompt(&self) -> bool {
        true
    }

    async fn create_session_with_environment(
        &self,
        spec: &AgentSessionSpec,
        environment: &provider_core::ports::environment::AgentEnvironment,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        let mut client = self.clone();
        client.environment = environment.clone();
        if environment.entries().next().is_some() {
            client.model_catalog = std::sync::Arc::default();
        }
        client.open(spec, None).await
    }

    fn summary_model(&self, models: &[Value]) -> Option<domain::summary::SummarySelection> {
        provider_native::summary_model::select(
            self.provider(),
            models,
            &["gpt-6-luna", "gpt-5.6-luna", "gpt-5.4-mini", "mini"],
        )
    }

    async fn generate_summary(
        &self,
        spec: &AgentSessionSpec,
        prompt: &str,
        schema: &Value,
    ) -> Result<String, AgentSessionError> {
        self.metadata(spec, prompt, schema).await
    }

    fn handles_out_of_band(&self, text: &str) -> bool {
        commands::out_of_band(text)
    }
    fn persisted_permissions(&self, handle: &AgentPersistenceHandle) -> Vec<Value> {
        async_questions::Questions::restore(
            handle
                .metadata
                .as_ref()
                .and_then(|metadata| metadata.get("asyncQuestions")),
        )
        .map_or_else(|_| Vec::new(), |questions| questions.pending())
        .into_iter()
        .chain(
            plans::Plan::restore(
                handle
                    .metadata
                    .as_ref()
                    .and_then(|metadata| metadata.get("pendingPlan")),
            )
            .ok()
            .flatten()
            .map(|plan| plan.request()),
        )
        .collect()
    }
    fn computer_use_available(&self) -> Option<bool> {
        Some(provider_native::configuration::computer_use_available())
    }

    fn settings(&self, config: &StoredAgentConfig) -> Value {
        json!({"availableModes":self.modes(),"features":self.features(config),
            "capabilities":{"supportsDynamicModes":true,"supportsRewindConversation":true,"supportsMcpServers":true,"computerUseConfigured":provider_native::configuration::computer_use_configured(config),
                "supportsRealtimeVoice":cfg!(feature = "voice"),"supportsStreaming":true,"supportsReasoningStream":true,"supportsSessionListing":true,"supportsSteer":true}})
    }

    async fn draft_features(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<Vec<Value>, AgentSessionError> {
        if spec.config.model.is_none() {
            return Ok(Vec::new());
        }
        if !self.is_available().await? {
            return Err(AgentSessionError::Unavailable);
        }
        let catalog = self.discover_native(&spec.cwd).await?;
        let _ = catalog;
        Ok(self.features(&spec.config))
    }

    async fn validate_selection(&self, spec: &AgentSessionSpec) -> Result<(), AgentSessionError> {
        self.validate_remote(spec).await
    }

    async fn mcp_servers(&self, spec: &AgentSessionSpec) -> Result<Vec<Value>, AgentSessionError> {
        validate(spec)?;
        let mut transport = self.launch_transport(&spec.cwd, false)?;
        let effective = async {
            transport.initialize().await?;
            transport
                .request("config/read", json!({"cwd": spec.cwd}))
                .await
        }
        .await;
        transport.close().await?;
        Ok(provider_native::configuration::codex_mcp_servers(
            &effective?,
        ))
    }

    async fn diagnostic(&self) -> Result<String, AgentSessionError> {
        self.native_diagnostic().await
    }

    async fn close_usage(&self) -> Result<(), AgentSessionError> {
        self.usage_connection.close().await
    }

    async fn usage_cache_key(&self) -> Option<provider_core::ports::account_usage::UsageIdentity> {
        inspection::connection::fingerprint(self).await
    }

    async fn prepare_usage(
        &self,
    ) -> Result<provider_core::ports::account_usage::PreparedUsage<'_>, AgentSessionError> {
        self.prepare_native_usage().await
    }

    async fn usage(&self) -> Result<Value, AgentSessionError> {
        self.native_usage().await
    }

    async fn commands(&self, spec: &AgentSessionSpec) -> Result<Vec<Value>, AgentSessionError> {
        validate(spec)?;
        self.native_commands(&spec.cwd).await
    }

    async fn subagents(
        &self,
        cwd: &str,
    ) -> Result<Vec<provider_core::ports::controls::NativeSubagent>, AgentSessionError> {
        self.native_subagents(cwd).await
    }

    async fn rewind(
        &self,
        handle: &AgentPersistenceHandle,
        spec: &AgentSessionSpec,
        message: &str,
    ) -> Result<provider_core::ports::native_history::SessionHistory, AgentSessionError> {
        if handle.provider != "codex" {
            return Err(AgentSessionError::Unavailable);
        }
        let mut history = self
            .native_rewind(&handle.session_id, spec, message)
            .await?;
        let mut questions = async_questions::Questions::restore(
            handle
                .metadata
                .as_ref()
                .and_then(|metadata| metadata.get("asyncQuestions")),
        )?;
        let mut notes = provider_native::notes::Notes::restore(
            handle
                .metadata
                .as_ref()
                .and_then(|metadata| metadata.get("controlNotes")),
        )?;
        if let Some(plan) = plans::Plan::restore(
            handle
                .metadata
                .as_ref()
                .and_then(|metadata| metadata.get("pendingPlan")),
        )?
        .filter(|plan| plan.retained(&history.entries))
        {
            history
                .resume_metadata
                .insert("pendingPlan".to_owned(), json!(plan));
        }
        notes.retain(&history.entries);
        notes.history(&mut history.entries);
        if let Some(saved) = notes.saved() {
            history
                .resume_metadata
                .insert("controlNotes".to_owned(), saved);
        }
        questions.retain(&history.entries);
        questions.history(&mut history.entries)?;
        if let Some(saved) = questions.saved() {
            history
                .resume_metadata
                .insert("asyncQuestions".to_owned(), saved);
        }
        Ok(history)
    }

    fn provider(&self) -> &'static str {
        "codex"
    }

    fn catalog_presentation(&self) -> Option<provider_core::ports::catalog::CatalogPresentation> {
        Some(provider_core::ports::catalog::CatalogPresentation {
            label: "Codex",
            description: "OpenAI's Codex workspace agent with sandbox controls and optional network access",
            default_mode: provider_core::ports::catalog::DefaultMode::Fixed("auto"),
        })
    }

    fn continues_interrupted_turns(&self) -> bool {
        true
    }

    fn harness_evidence(
        &self,
    ) -> Option<provider_core::ports::harness_evidence::HarnessEvidenceSource> {
        Some(
            provider_core::ports::harness_evidence::HarnessEvidenceSource {
                program_variable: "AIT_SERVER_CODEX_BIN",
                default_program: "codex",
                log_directory_variable: "AIT_DIAGNOSTICS_CODEX_LOG_DIR",
                native_logs: provider_core::ports::harness_evidence::NativeLogs::UnderRoot {
                    root_variable: "CODEX_HOME",
                    home_directory: ".codex",
                    subdirectory: "log",
                },
            },
        )
    }

    fn validate_config(&self, config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        validate_config(config)
    }

    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        Ok(if self.program.components().count() > 1 {
            self.program.is_file()
        } else {
            std::env::var_os("PATH").is_some_and(|paths| {
                std::env::split_paths(&paths).any(|path| path.join(&self.program).is_file())
            })
        })
    }

    async fn discover(
        &self,
        cwd: &str,
    ) -> Result<provider_core::protocol::provider::Details, AgentSessionError> {
        self.discover_native(cwd).await
    }

    fn supports_history_pages(&self) -> bool {
        true
    }

    async fn history_page(
        &self,
        handle: &AgentPersistenceHandle,
        cwd: &str,
        older: Option<&str>,
    ) -> Result<provider_core::ports::native_history::HistoryPage, AgentSessionError> {
        if handle.provider != "codex" {
            return Err(AgentSessionError::Unavailable);
        }
        let (mut history, next) = self
            .inspect_window(handle, cwd, realtime_history::Read::Page(older))
            .await?;
        restore_annotations(
            handle,
            &mut history.entries,
            older.is_some() || next.is_some(),
        )?;
        Ok(provider_core::ports::native_history::HistoryPage {
            entries: history.entries,
            older: next,
        })
    }

    async fn history(
        &self,
        handle: &AgentPersistenceHandle,
        cwd: &str,
    ) -> Result<Vec<provider_core::protocol::timeline::NativeItem>, AgentSessionError> {
        if handle.provider != "codex" {
            return Err(AgentSessionError::Unavailable);
        }
        let mut entries = self.read_history(handle, cwd).await?;
        restore_annotations(handle, &mut entries, false)?;
        Ok(entries)
    }

    async fn create_session(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        self.open(spec, None).await
    }

    async fn list_sessions(
        &self,
        options: &provider_core::ports::native_history::ListOptions,
    ) -> Result<Vec<provider_core::ports::native_history::SessionDescriptor>, AgentSessionError>
    {
        self.list_native(options).await
    }

    async fn inspect_session(
        &self,
        handle: &AgentPersistenceHandle,
        cwd: &str,
    ) -> Result<provider_core::ports::native_history::SessionHistory, AgentSessionError> {
        if handle.provider != "codex" {
            return Err(AgentSessionError::Unavailable);
        }
        let mut history = self.inspect_native(handle, cwd).await?;
        if let Some(plan) = plans::Plan::restore(
            handle
                .metadata
                .as_ref()
                .and_then(|metadata| metadata.get("pendingPlan")),
        )? {
            history
                .resume_metadata
                .insert("pendingPlan".to_owned(), json!(plan));
        }
        let notes = provider_native::notes::Notes::restore(
            handle
                .metadata
                .as_ref()
                .and_then(|metadata| metadata.get("controlNotes")),
        )?;
        notes.history(&mut history.entries);
        if let Some(saved) = notes.saved() {
            history
                .resume_metadata
                .insert("controlNotes".to_owned(), saved);
        }
        let questions = async_questions::Questions::restore(
            handle
                .metadata
                .as_ref()
                .and_then(|metadata| metadata.get("asyncQuestions")),
        )?;
        questions.history(&mut history.entries)?;
        if let Some(saved) = questions.saved() {
            history
                .resume_metadata
                .insert("asyncQuestions".to_owned(), saved);
        }
        Ok(history)
    }

    async fn resume_session(
        &self,
        handle: &AgentPersistenceHandle,
        spec: &AgentSessionSpec,
        purpose: AgentResumePurpose,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        self.open(spec, Some((handle, purpose))).await
    }
}

#[derive(Debug)]
struct CodexSession {
    transport: Option<Transport>,
    sandbox: sandbox::Sandbox,
    id: String,
    info: StoredAgentRuntimeInfo,
    realtime: Option<realtime::Realtime>,
    voice_timeline: realtime_timeline::Timeline,
    active_turn: Option<String>,
    stop: Stop,
    /// The thread has had no turn, so Codex has not saved it ([`native_sessions::UNSAVED`]).
    unsaved: bool,
    last_message: Option<String>,
    last_failure: Option<String>,
    /// Why a hook kept the active turn's prompt from the model ([`hooks::refusal`]).
    refused_prompt: Option<String>,
    history: bool,
    cwd: String,
    confinement: Option<WriteConfinement>,
    /// Workspace exported to every relaunched app-server of this session.
    workspace_id: Option<String>,
    permissions: std::collections::BTreeMap<String, permissions::Pending>,
    questions: async_questions::Questions,
    pending_plan: Option<plans::Plan>,
    latest_plan: Option<plans::Plan>,
    children: subagents::Live,
    notes: provider_native::notes::Notes,
    /// Occurrences of each turn's non-plan-mode progress snapshots, so identical
    /// content restores distinct durable keys instead of reviving an earlier row.
    plan_updates: std::collections::BTreeMap<String, u64>,
    last_anchor: Option<String>,
    manual_compactions: u8,
    pending_goal_start: bool,
    /// Live per-request usage deduplicated by the thread's running token total.
    requests: provider_native::usage::requests::CodexRequests,
    timing: timing::ContentTiming,
    /// Live per-request usage of each sub-agent thread, keyed by its thread id.
    child_requests:
        std::collections::BTreeMap<String, provider_native::usage::requests::CodexRequests>,
    /// The next prompts Codex predicts after this session's turns.
    prediction: prediction::Prediction,
    stream: streaming::Stream,
    terminal: terminal::Terminal,
    config: StoredAgentConfig,
    client: CodexClient,
}

impl CodexSession {
    fn observe_children(&mut self, method: &str, params: &Value) -> Result<(), AgentSessionError> {
        let events = self
            .children
            .observe(method, params, (&self.id, &self.cwd), &self.client.images)
            .inspect_err(|_| {
                if let Some(transport) = &mut self.transport {
                    transport.observe_error(
                        &json!({"message":"Codex sub-agent event could not be processed."}),
                        provider_core::ports::diagnostics::Diagnostic::new(
                            provider_core::ports::diagnostics::Category::Protocol,
                            "subagent_event",
                        ),
                        "observe",
                    );
                }
            })?;
        self.stream.events.extend(events);
        Ok(())
    }

    /// Record a native `error` notification of the active `turn`.
    ///
    /// While Codex is still retrying, returns a chat notice, because a retry can hold the turn
    /// for minutes without any other event. Its key carries the host failure prefix, so the
    /// runtime keeps the notice when it reconciles native history; Codex does not identify the
    /// error, so every notice gets its own key.
    /// Observe an `error` or `hook/completed` notification of the active turn, returning the
    /// notice to show for an error Codex retries. A hook that refuses the prompt is kept for
    /// [`Self::finish_turn`].
    fn observe_turn_signal(
        &mut self,
        method: &str,
        params: &Value,
        turn: Option<&str>,
    ) -> Option<AgentTurnEvent> {
        if method == "hook/completed" {
            if let Some(reason) = hooks::refusal(params) {
                self.refused_prompt = Some(reason);
            }
            return None;
        }
        self.observe_turn_error(params, turn)
    }

    fn observe_turn_error(&mut self, params: &Value, turn: Option<&str>) -> Option<AgentTurnEvent> {
        let error = &params["error"];
        let mut diagnostic = provider_native::diagnostics::native(error, "notification");
        diagnostic.will_retry = params["willRetry"].as_bool();
        if let Some(transport) = &mut self.transport {
            transport.observe_error(error, diagnostic, "turn");
        }
        (diagnostic.will_retry == Some(true)).then(|| {
            let message =
                provider_native::diagnostics::failure::retry_notice("Codex", error, diagnostic);
            AgentTurnEvent::Timeline(provider_core::protocol::timeline::NativeItem {
                key: format!("host:provider-failure:retry:{}", uuid::Uuid::new_v4()),
                turn_id: turn.map(str::to_owned),
                timestamp: discovery::timestamp(),
                item: json!({"type":"error","message":message}),
            })
        })
    }

    fn finish_turn(&mut self, params: &Value) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        if params["turn"]["status"] == "failed"
            && !params["turn"]["error"].is_null()
            && let Some(transport) = &mut self.transport
        {
            transport.observe_error(
                &params["turn"]["error"],
                provider_native::diagnostics::native(&params["turn"]["error"], "result"),
                "turn",
            );
        }
        if let Some(turn) = &self.active_turn {
            self.stream.finish_compactions(turn)?;
        }
        self.last_anchor.clone_from(&self.active_turn);
        self.active_turn = None;
        if self.stop != Stop::Retired {
            self.stop = Stop::Idle;
        }
        self.permissions
            .retain(|_, pending| pending.request["input"]["threadId"] != self.id);
        let queued = std::mem::take(&mut self.stream.events);
        self.stream = streaming::Stream::default();
        self.stream.events = queued;
        self.manual_compactions = 0;
        let refused = self.refused_prompt.take();
        let terminal = match params.pointer("/turn/status").and_then(Value::as_str) {
            // Codex reports a turn whose prompt a hook refused as completed, with no items.
            Some("completed") if refused.is_some() => {
                self.last_failure = refused;
                AgentTurnEvent::Failed
            }
            Some("completed") => AgentTurnEvent::Completed(self.last_message.take()),
            Some("interrupted") => AgentTurnEvent::Cancelled,
            _ => AgentTurnEvent::Failed,
        };
        if matches!(terminal, AgentTurnEvent::Cancelled) {
            for request in self.questions.pending() {
                let id = request["id"].as_str().ok_or(AgentSessionError::Failed)?;
                let entry = self.questions.resolve(id, &json!({"behavior":"deny"}))?;
                self.stream
                    .events
                    .push_back(AgentTurnEvent::Timeline(entry));
                self.stream
                    .events
                    .push_back(AgentTurnEvent::PermissionResolved(id.to_owned()));
            }
        }
        let completed = matches!(terminal, AgentTurnEvent::Completed(_));
        self.finish_plan(completed)?;
        // A prediction follows a turn that completed without leaving the user a question.
        let completed_turn = (completed && self.pending_permissions().is_empty())
            .then(|| {
                self.last_anchor
                    .as_deref()
                    .or_else(|| params.pointer("/turn/id").and_then(Value::as_str))
            })
            .flatten();
        self.prediction.turn_ended(completed_turn);
        self.stream.events.push_back(terminal);
        Ok(self.stream.events.pop_front())
    }

    fn observe_interaction(&mut self, item: &Value, turn: &str) -> Result<(), AgentSessionError> {
        if item["type"] == "plan"
            && self
                .config
                .feature_values
                .as_ref()
                .is_some_and(|features| features.get("plan_mode") == Some(&json!(true)))
        {
            self.latest_plan = plans::Plan::receive(item, turn)?;
        }
        if async_questions::is_question(item)
            && let Some(request) = self.questions.receive(item)?
        {
            self.stream
                .events
                .push_back(AgentTurnEvent::PermissionRequested(request));
        }
        Ok(())
    }

    fn queue_completed_item(&mut self, item: &Value, turn: &str) -> Result<(), AgentSessionError> {
        if item["type"] == "agentMessage" && !async_questions::is_question(item) {
            self.last_message = item["text"].as_str().map(str::to_owned);
        }
        self.observe_interaction(item, turn)?;
        if self.realtime.is_some() || !self.voice_timeline.promoted.is_empty() {
            self.voice_timeline.ordinary(turn, item)?;
        }
        let entries =
            discovery::timeline_items(item, turn, &discovery::timestamp(), &self.client.images)?;
        if let Some(entry) = entries.last() {
            self.questions.observe(entry);
        }
        self.stream
            .events
            .extend(entries.into_iter().filter_map(|mut entry| {
                self.voice_timeline
                    .retain_handoff(&mut entry)
                    .then_some(AgentTurnEvent::Timeline(entry))
            }));
        Ok(())
    }

    async fn apply_configuration(
        &mut self,
        config: &StoredAgentConfig,
    ) -> Result<(), AgentSessionError> {
        if self.stop != Stop::Retired
            && self.config.provider_options == config.provider_options
            && self.config.mcp_servers == config.mcp_servers
            && self.config.tool_policy == config.tool_policy
            && self.config.system_prompt == config.system_prompt
            && provider_native::configuration::codex_computer_use_auto_approval(&self.config)
                == provider_native::configuration::codex_computer_use_auto_approval(config)
        {
            return Ok(());
        }
        if self.realtime.is_some() {
            return Err(AgentSessionError::Rejected);
        }
        self.relaunch(config).await
    }

    /// Start a new app-server and resume this thread in it under `config`.
    ///
    /// # Errors
    /// Returns the close, launch or resume failure; the session then has no app-server and a
    /// retired one stays retired, so the next prompt tries again.
    async fn relaunch(&mut self, config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        if let Some(mut transport) = self.transport.take() {
            transport.close().await?;
        }
        // Thread-level MCP/config changes require a new native process; resuming an
        // already-loaded thread can return its cached configuration unchanged.
        let confined = self.confinement.is_some();
        let mut transport = self.client.launch_confined(transport::Launch {
            cwd: &self.cwd,
            goals: self.client.goals(),
            confinement: self.confinement.as_ref(),
            workspace_id: self.workspace_id.as_deref(),
        })?;
        let result = async {
            transport.initialize().await?;
            let mut resolved_sandbox =
                sandbox::Sandbox::load(&mut transport, &self.cwd, confined).await?;
            let (approval, sandbox, _) = controls::policy(config, confined);
            let native = native_config(&mut transport, config, &self.cwd).await?;
            let response = native_sessions::resume(
                &mut transport,
                json!({"threadId":self.id,
                "cwd":self.cwd,"model":config.model,"approvalPolicy":approval,"sandbox":sandbox,
                "config":native,
                "approvalsReviewer":workflows::reviewer(config),
                "developerInstructions":config.system_prompt}),
            )
            .await?;
            if response["thread"]["id"] != self.id {
                return Err(AgentSessionError::Failed);
            }
            resolved_sandbox.observe(&response);
            self.sandbox = resolved_sandbox;
            Ok(())
        }
        .await;
        if let Err(error) = result {
            let _ = transport.close().await;
            return Err(error);
        }
        self.transport = Some(transport);
        self.stop = Stop::Idle;
        // The new process may restart the thread's running total; ledger ids stay idempotent.
        self.requests = provider_native::usage::requests::CodexRequests::default();
        self.child_requests.clear();
        self.prediction.reset_transport();
        Ok(())
    }

    /// Bring back the app-server a stop retired, for work that does not start a turn.
    ///
    /// # Errors
    /// Returns the launch or resume failure of [`Self::relaunch`].
    async fn revive(&mut self) -> Result<(), AgentSessionError> {
        if self.stop != Stop::Retired {
            return Ok(());
        }
        let config = self.config.clone();
        self.relaunch(&config).await
    }

    /// Settle the active turn as cancelled without its native terminal event, closing the
    /// app-server that did not deliver one.
    ///
    /// The thread stays saved in Codex; [`Self::relaunch`] resumes it before the next prompt.
    ///
    /// # Errors
    /// Returns an error when the process exit cannot be confirmed; polling then fails the turn.
    async fn retire_turn(&mut self, turn: &str) -> Result<(), AgentSessionError> {
        tracing::warn!(
            provider = "codex",
            operation = "interrupt",
            "Codex turn did not settle after its interruption; closing its app-server"
        );
        if let Some(transport) = &mut self.transport {
            transport.close().await?;
        }
        self.transport = None;
        self.stop = Stop::Retired;
        self.realtime = None;
        self.voice_timeline = realtime_timeline::Timeline::default();
        self.pending_goal_start = false;
        // Requests and sub-agents of the closed process can no longer be answered or observed.
        let resolved = std::mem::take(&mut self.permissions).into_keys();
        self.stream
            .events
            .extend(resolved.map(AgentTurnEvent::PermissionResolved));
        self.children.stopped();
        self.terminal = terminal::Terminal::default();
        let settled = json!({"turn":{"id":turn,"status":"interrupted"}});
        if let Some(event) = self.finish_turn(&settled)? {
            self.stream.events.push_front(event);
        }
        Ok(())
    }
}

/// How long a stopped turn may stay unsettled before another stop closes its app-server.
///
/// Codex answers `turn/interrupt` once it has aborted the turn, so the terminal notification
/// normally arrives with the answer and a repeated stop inside this window only repeats the
/// interruption.
const STOP_GRACE: Duration = Duration::from_secs(2);

/// How far stopping the active turn has gone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Stop {
    /// No stop of the active turn was answered, or no turn is active.
    Idle,
    /// The first stop of the active turn was answered at this time, whatever the answer.
    Answered(tokio::time::Instant),
    /// A stop closed the app-server of a turn that would not settle; the next native request
    /// starts a new one and resumes this thread in it.
    Retired,
}

#[async_trait::async_trait]
impl AgentSession for CodexSession {
    async fn start_realtime(
        &mut self,
        endpoint: model::realtime::Endpoint,
    ) -> Result<(), AgentSessionError> {
        self.revive().await?;
        self.open_realtime(endpoint).await
    }

    fn realtime_active(&self) -> bool {
        self.realtime.is_some()
    }

    async fn service_realtime(&mut self) -> Result<(), AgentSessionError> {
        self.drive_realtime().await?;
        self.service_prediction().await;
        Ok(())
    }

    fn failure_message(&self) -> Option<Cow<'_, str>> {
        self.transport
            .as_ref()
            .and_then(|transport| transport.failure.message())
            .or(self.last_failure.as_deref())
            .map(Cow::Borrowed)
    }

    fn failure_diagnostic(&self) -> Option<provider_core::ports::diagnostics::Diagnostic> {
        self.transport
            .as_ref()
            .and_then(|transport| transport.diagnostics.failure())
    }

    fn is_plan_window(&self, window: &Value) -> bool {
        matches!(
            window["id"].as_str(),
            Some("codex:primary" | "codex:secondary")
        )
    }

    async fn prepare_account_usage(
        &self,
    ) -> Result<provider_core::ports::account_usage::PreparedUsage<'_>, AgentSessionError> {
        self.client.prepare_native_usage_in(&self.cwd).await
    }

    async fn account_usage(&self) -> Result<Value, AgentSessionError> {
        self.client.native_usage_in(&self.cwd).await
    }

    fn pending_foreground(&self) -> bool {
        self.pending_goal_start || self.manual_compactions > 0
    }

    fn reports_token_usage(&self) -> bool {
        true
    }

    async fn cancel_pending(&mut self) -> Result<(), AgentSessionError> {
        if self.pending_goal_start {
            self.transport
                .as_mut()
                .ok_or(AgentSessionError::Failed)?
                .request(
                    "thread/goal/set",
                    json!({"threadId":self.id,"status":"paused"}),
                )
                .await?;
            self.pending_goal_start = false;
        }
        Ok(())
    }

    async fn out_of_band(
        &mut self,
        prompt: &provider_core::protocol::prompt::AgentPrompt,
    ) -> Result<(), AgentSessionError> {
        self.revive().await?;
        self.execute_command(prompt).await
    }
    fn subagents(&self) -> Vec<provider_core::ports::controls::NativeSubagent> {
        self.children.children()
    }
    fn prepare_permission_response(
        &self,
        id: &str,
        response: &Value,
    ) -> Result<Option<provider_core::protocol::prompt::AgentPrompt>, AgentSessionError> {
        if self.questions.contains(id) {
            self.questions.prepare(id, response)
        } else if let Some(plan) = self
            .pending_plan
            .as_ref()
            .filter(|plan| plan.request_id() == id)
        {
            let mut notes = self.notes.clone();
            notes.push(plan.resolution(response)?)?;
            plan.prepare(response)
        } else {
            Ok(None)
        }
    }

    fn permission_config_patch(
        &self,
        id: &str,
        response: &Value,
    ) -> Result<Option<provider_core::protocol::agent_config::ConfigPatch>, AgentSessionError> {
        self.plan_patch(id, response)
    }

    fn pending_permissions(&self) -> Vec<Value> {
        self.permissions
            .values()
            .map(|pending| pending.request.clone())
            .chain(self.questions.pending())
            .chain(self.pending_plan.as_ref().map(plans::Plan::request))
            .collect()
    }

    async fn respond_permission(
        &mut self,
        id: &str,
        response: &Value,
    ) -> Result<(), AgentSessionError> {
        if self.questions.contains(id) {
            let entry = self.questions.resolve(id, response)?;
            self.stream
                .events
                .push_back(AgentTurnEvent::Timeline(entry));
            return Ok(());
        }
        if self
            .pending_plan
            .as_ref()
            .is_some_and(|plan| plan.request_id() == id)
        {
            return self.resolve_plan(response);
        }
        self.answer_permission(id, response).await
    }

    fn provider(&self) -> &'static str {
        "codex"
    }

    async fn runtime_info(&mut self) -> Result<StoredAgentRuntimeInfo, AgentSessionError> {
        if self.client.goals()
            && self.active_turn.is_none()
            && !self.history
            && self.stop != Stop::Retired
        {
            let response = self
                .transport
                .as_mut()
                .ok_or(AgentSessionError::Failed)?
                .request("thread/goal/get", json!({"threadId":self.id}))
                .await;
            if let Ok(response) = response
                && let Some(goal) = response.get("goal")
            {
                self.observe_goal(goal);
            }
        }
        Ok(self.info.clone())
    }

    fn persistence(&self) -> Option<AgentPersistenceHandle> {
        let mut metadata = std::collections::BTreeMap::new();
        if let Some(plan) = &self.pending_plan {
            metadata.insert("pendingPlan".to_owned(), json!(plan));
        }
        if let Some(saved) = self.questions.saved() {
            metadata.insert("asyncQuestions".to_owned(), saved);
        }
        if let Some(saved) = self.notes.saved() {
            metadata.insert("controlNotes".to_owned(), saved);
        }
        if !self.plan_updates.is_empty() {
            metadata.insert("planUpdates".to_owned(), json!(self.plan_updates));
        }
        if self.unsaved {
            metadata.insert(native_sessions::UNSAVED.to_owned(), json!(true));
        }
        Some(AgentPersistenceHandle {
            provider: "codex".to_owned(),
            session_id: self.id.clone(),
            native_handle: None,
            metadata: (!metadata.is_empty()).then_some(metadata),
        })
    }

    fn validate_config_update(&self, config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        validate_config(config)?;
        let models = self
            .client
            .model_catalog
            .read()
            .map_err(|_| AgentSessionError::Failed)?;
        controls::validate_session_model(config, &models)
    }

    async fn start_turn(
        &mut self,
        text: &str,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        self.start_input(
            &provider_core::protocol::prompt::AgentPrompt::text(text),
            config,
        )
        .await
    }

    fn accepts_images(&self) -> bool {
        !self.history
    }

    async fn start_input(
        &mut self,
        prompt: &provider_core::protocol::prompt::AgentPrompt,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        self.validate_config_update(config)?;
        prompt.validate()?;
        if self.history || self.active_turn.is_some() {
            return Err(AgentSessionError::Failed);
        }
        self.preflight_plan(prompt)?;
        self.last_failure = None;
        self.refused_prompt = None;
        if let Some(transport) = &mut self.transport {
            transport.diagnostics.clear();
            transport.failure.clear();
        }

        self.apply_configuration(config).await?;
        self.prediction.invalidate();
        self.cancel_prediction().await;
        let (approval, _, _) = controls::policy(config, self.confinement.is_some());
        let sandbox = self.sandbox.policy(config);
        let transport = self.transport.as_mut().ok_or(AgentSessionError::Failed)?;
        let input = commands::input(transport, &self.cwd, prompt, &self.client.environment).await?;
        let collaboration = workflows::collaboration(
            transport,
            config,
            self.info.model.as_deref(),
            self.config
                .feature_values
                .as_ref()
                .is_some_and(|values| values.contains_key("plan_mode")),
        )
        .await?;
        let mut params = json!({"threadId":self.id,"input":input,
                "model":config.model,"effort":config.thinking_option_id,"approvalPolicy":approval,
                "clientUserMessageId":prompt.client_message_id,"outputSchema":prompt.output_schema,
                "approvalsReviewer":workflows::reviewer(config),
                "sandboxPolicy":sandbox,"serviceTier":self.client.service_tier(config)});
        if let Some(collaboration) = collaboration {
            params["collaborationMode"] = collaboration;
        }
        let response = transport.request("turn/start", params).await?;
        let id = response
            .pointer("/turn/id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .ok_or(AgentSessionError::Failed)?
            .to_owned();
        self.dismiss_plan_for(prompt)?;
        self.latest_plan = None;
        self.active_turn = Some(id.clone());
        self.stop = Stop::Idle;
        self.unsaved = false;
        if config.model.is_some() {
            self.info.model.clone_from(&config.model);
        }
        self.info.mode_id = Some(config.mode_id.clone().unwrap_or_else(|| "auto".to_owned()));
        if config.thinking_option_id.is_some()
            || self.config.thinking_option_id.is_some()
            || config.model != self.config.model
        {
            self.info
                .thinking_option_id
                .clone_from(&config.thinking_option_id);
        }
        self.config = config.clone();
        self.last_message = None;
        let queued = std::mem::take(&mut self.stream.events);
        self.stream = streaming::Stream::default();
        self.stream.events = queued;
        Ok(id)
    }

    async fn steer_turn(&mut self, turn_id: &str, text: &str) -> Result<(), AgentSessionError> {
        self.steer_input(
            turn_id,
            &provider_core::protocol::prompt::AgentPrompt::text(text),
        )
        .await
    }

    async fn steer_input(
        &mut self,
        turn_id: &str,
        prompt: &provider_core::protocol::prompt::AgentPrompt,
    ) -> Result<(), AgentSessionError> {
        prompt.validate()?;
        if self.history
            || self.active_turn.as_deref() != Some(turn_id)
            || prompt.text.starts_with('/')
            || prompt.output_schema.is_some()
            || !self.permissions.is_empty()
        {
            return Err(AgentSessionError::Rejected);
        }
        let response = self
            .transport
            .as_mut()
            .ok_or(AgentSessionError::Failed)?
            .request(
                "turn/steer",
                json!({"threadId":self.id,"expectedTurnId":turn_id,
                    "clientUserMessageId":prompt.client_message_id,"input":prompt.codex_input()?}),
            )
            .await?;
        if response
            .get("turnId")
            .or_else(|| response.pointer("/turn/id"))
            .and_then(Value::as_str)
            != Some(turn_id)
        {
            return Err(AgentSessionError::Failed);
        }
        Ok(())
    }

    async fn cancel_turn(&mut self, turn_id: &str) -> Result<(), AgentSessionError> {
        if self.active_turn.as_deref() != Some(turn_id) {
            return Err(AgentSessionError::Failed);
        }
        // An earlier stop was answered and the turn is still open after the grace period:
        // asking again would not settle it.
        if matches!(self.stop, Stop::Answered(answered) if answered.elapsed() >= STOP_GRACE) {
            return self.retire_turn(turn_id).await;
        }
        let interrupted = self
            .transport
            .as_mut()
            .ok_or(AgentSessionError::Failed)?
            .request(
                "turn/interrupt",
                json!({"threadId":self.id,"turnId":turn_id}),
            )
            .await;
        match interrupted {
            // The request closed its app-server (no answer in time, or the process is gone),
            // so no terminal notification can follow: the stop settles the turn itself.
            Err(AgentSessionError::Failed) => self.retire_turn(turn_id).await,
            answer => {
                if self.stop == Stop::Idle {
                    self.stop = Stop::Answered(tokio::time::Instant::now());
                }
                answer.map(drop)
            }
        }
    }

    fn poll_turn(&mut self) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        if self.transport.is_none() {
            // A retired app-server leaves the events that settled its turn.
            return Ok(self.stream.events.pop_front());
        }
        // Bound per-session work so an output-heavy provider cannot starve other Agents.
        for _ in 0..128 {
            if let Some(event) = self.stream.events.pop_front() {
                return Ok(Some(event));
            }
            let Some(message) = self
                .transport
                .as_mut()
                .ok_or(AgentSessionError::Failed)?
                .poll()?
            else {
                return Ok(None);
            };
            if self.observe_prediction_response(&message)? {
                continue;
            }
            let method = message
                .get("method")
                .and_then(Value::as_str)
                .ok_or(AgentSessionError::Failed)?;
            if method == "server/unsupportedRequest" {
                return Err(AgentSessionError::Unavailable);
            }
            if message.get("id").is_some() {
                let event = self.capture_permission(&message)?;
                if let AgentTurnEvent::PermissionRequested(request) = &event
                    && self.approve_computer_use(
                        request["id"].as_str().ok_or(AgentSessionError::Failed)?,
                    )?
                {
                    continue;
                }
                return Ok(Some(event));
            }
            let params = &message["params"];
            self.observe_children(method, params)?;
            if method == "serverRequest/resolved"
                && params["threadId"]
                    .as_str()
                    .is_some_and(|id| id == self.id || self.children.contains(id))
            {
                if let Some(id) = self.resolve_native_permission(&params["requestId"]) {
                    return Ok(Some(AgentTurnEvent::PermissionResolved(id)));
                }
                continue;
            }
            if params.get("threadId").and_then(Value::as_str) != Some(&self.id) {
                if method == "thread/tokenUsage/updated" {
                    self.child_token_usage(params);
                }
                continue;
            }
            if method.starts_with("thread/realtime/") {
                self.observe_realtime(method, params)?;
                continue;
            }
            if let Some(event) = self.control_event(method, params)? {
                return Ok(Some(event));
            }
            let turn_id = params
                .get("turnId")
                .or_else(|| params.pointer("/turn/id"))
                .and_then(Value::as_str);
            let Some(turn) = turn_id.filter(|id| Some(*id) == self.active_turn.as_deref()) else {
                continue;
            };
            self.timing.observe(turn, method, &message);
            if matches!(method, "error" | "hook/completed") {
                if let Some(notice) = self.observe_turn_signal(method, params, turn_id) {
                    return Ok(Some(notice));
                }
                continue;
            }
            if let Some(event) = self.terminal.observe(method, params)? {
                return Ok(Some(event));
            }
            if let Some(event) = self.stream.progress(method, params)? {
                if let AgentTurnEvent::Progress { entry, .. } = &event {
                    self.questions.observe(entry);
                }
                return Ok(Some(event));
            }
            if method == "item/completed" && !self.stream.complete(&params["item"])? {
                continue;
            }
            if method == "item/completed" {
                let turn = turn_id.ok_or(AgentSessionError::Failed)?;
                self.queue_completed_item(&params["item"], turn)?;
                if let Some(event) = self.stream.events.pop_front() {
                    return Ok(Some(event));
                }
            }
            if method == "turn/completed" {
                return self.finish_turn(params);
            }
        }
        Ok(None)
    }

    async fn close(&mut self) -> Result<(), AgentSessionError> {
        let usage_closed = self.client.usage_connection.close().await;
        if let Some(transport) = &mut self.transport {
            if let Some(message) = transport.failure.take_message() {
                self.last_failure = Some(message);
            }
            transport.close().await?;
        }
        self.transport = None;
        self.stop = Stop::Idle;
        self.realtime = None;
        self.active_turn = None;
        self.permissions.clear();
        self.children.stopped();
        self.stream = streaming::Stream::default();
        usage_closed
    }
}

fn runtime_info(response: &Value, id: &str, spec: &AgentSessionSpec) -> StoredAgentRuntimeInfo {
    StoredAgentRuntimeInfo {
        provider: "codex".to_owned(),
        session_id: Some(id.to_owned()),
        model: response
            .get("model")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .or_else(|| spec.config.model.clone()),
        // The nested thread can describe the last turn before a resume override.
        thinking_option_id: response["reasoningEffort"]
            .as_str()
            .filter(|effort| valid_effort(effort))
            .or(spec.config.thinking_option_id.as_deref())
            .or_else(|| {
                response["thread"]["reasoningEffort"]
                    .as_str()
                    .filter(|id| valid_effort(id))
            })
            .map(str::to_owned),
        mode_id: Some(
            spec.config
                .mode_id
                .clone()
                .unwrap_or_else(|| "auto".to_owned()),
        ),
        extra: None,
    }
}

fn validate(spec: &AgentSessionSpec) -> Result<(), AgentSessionError> {
    if spec.provider != "codex"
        || !Path::new(&spec.cwd).is_absolute()
        || !Path::new(&spec.cwd).is_dir()
    {
        return Err(AgentSessionError::Unavailable);
    }
    validate_config(&spec.config)
}

// Codex accepts model-defined effort IDs as well as its built-in levels. History may
// contain a level no longer offered by the current account.
fn valid_effort(effort: &str) -> bool {
    !effort.is_empty()
        && effort.len() <= 256
        && effort.trim() == effort
        && !effort.chars().any(char::is_control)
}

fn validate_config(config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
    if config.model.as_ref().is_some_and(|model| {
        model.trim().is_empty() || model.len() > 256 || model.chars().any(char::is_control)
    }) || config
        .thinking_option_id
        .as_deref()
        .is_some_and(|effort| !valid_effort(effort))
        || config.mode_id.as_deref().is_some_and(|mode| {
            !matches!(mode, "read-only" | "auto" | "auto-review" | "full-access")
        })
        || config.feature_values.as_ref().is_some_and(|map| {
            map.iter().any(|(id, value)| match id.as_str() {
                "service_tier" => !value
                    .as_str()
                    .is_some_and(|tier| !tier.is_empty() && tier.len() <= 128),
                "fast_mode" | "plan_mode" => !value.is_boolean(),
                _ => true,
            })
        })
    {
        return Err(AgentSessionError::Unavailable);
    }
    provider_native::configuration::validate(config, "codex")
}

#[cfg(all(test, unix))]
mod tests;

/// Add the cwd, policies, model and instructions that start or resume a live thread.
///
/// # Arguments
///
/// * `params` - `thread/start` or `thread/resume` parameters to extend in place
/// * `spec` - Session specification supplying the cwd and configuration
/// * `confined` - Whether the session runs under write confinement
/// * `native` - The thread's native config ([`native_config`])
fn launch_params(params: &mut Value, spec: &AgentSessionSpec, confined: bool, native: Value) {
    params["cwd"] = json!(spec.cwd);
    let (approval, sandbox, _) = controls::policy(&spec.config, confined);
    params["approvalPolicy"] = json!(approval);
    params["sandbox"] = json!(sandbox);
    params["approvalsReviewer"] = json!(workflows::reviewer(&spec.config));
    if let Some(model) = &spec.config.model {
        params["model"] = json!(model);
    }
    if let Some(prompt) = &spec.config.system_prompt {
        params["developerInstructions"] = json!(prompt);
    }
    params["config"] = native;
}

fn saved<'a>(
    resume: Option<(&'a AgentPersistenceHandle, AgentResumePurpose)>,
    key: &str,
) -> Option<&'a Value> {
    resume
        .and_then(|(handle, _)| handle.metadata.as_ref())
        .and_then(|metadata| metadata.get(key))
}

/// Restore each turn's durable progress-snapshot occurrence count; malformed or
/// oversized state starts fresh rather than failing the session.
fn plan_updates(saved: Option<&Value>) -> std::collections::BTreeMap<String, u64> {
    let Some(entries) = saved.and_then(Value::as_object) else {
        return std::collections::BTreeMap::new();
    };
    entries
        .iter()
        .filter(|(turn, _)| !turn.is_empty() && turn.len() <= 512)
        .map(|(turn, count)| {
            let bounded = count.as_u64().filter(|count| *count <= 4096).unwrap_or(0);
            (turn.clone(), bounded)
        })
        .take(1024)
        .collect()
}

fn restore_annotations(
    handle: &AgentPersistenceHandle,
    entries: &mut Vec<provider_core::protocol::timeline::NativeItem>,
    partial: bool,
) -> Result<(), AgentSessionError> {
    let mut notes = provider_native::notes::Notes::restore(
        handle
            .metadata
            .as_ref()
            .and_then(|metadata| metadata.get("controlNotes")),
    )?;
    if partial {
        notes.retain(entries);
    }
    notes.history(entries);
    async_questions::Questions::restore(
        handle
            .metadata
            .as_ref()
            .and_then(|metadata| metadata.get("asyncQuestions")),
    )?
    .history(entries)?;
    Ok(())
}
