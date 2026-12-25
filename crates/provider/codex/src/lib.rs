//! Codex app-server session adapter, following Paseo's native thread/turn ownership.

mod async_questions;
mod commands;
pub(crate) mod controls;
mod discovery;
mod hooks;
mod inspection;
mod metadata;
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
mod session;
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

use std::path::{Path, PathBuf};
use std::time::Duration;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig, StoredAgentRuntimeInfo};
use serde_json::{Value, json};
use session::{CodexSession, Stop};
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
