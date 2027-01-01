//! Native Claude Code sessions over the CLI's Agent SDK streaming control protocol.

mod config;
mod history;
mod inputs;
mod inspection;
mod metadata;
mod permissions;
mod rewind;
mod roles;
mod session;
mod side;
mod streaming;
mod subagents;
mod synthetic;
mod tasks;
mod transport;

use std::path::PathBuf;
use std::time::Duration;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig};
use serde_json::{Value, json};

use provider_core::ports::agent_session::{
    AgentClient, AgentResumePurpose, AgentSession, AgentSessionError, AgentSessionSpec,
};
use provider_core::ports::bot_session::{BotSessionSupport, InstructionDelivery};
use provider_core::ports::native_history::{ListOptions, SessionDescriptor, SessionHistory};
use provider_core::protocol::{provider::Details, timeline::NativeItem};

/// What the CLI's model list says about one selectable model.
#[derive(Debug)]
struct ResolvedModel {
    id: String,
    capabilities: config::Capabilities,
}

/// Local Claude Code executable; credentials and native tools remain owned by Claude Code.
#[derive(Debug, Clone)]
pub struct ClaudeClient {
    program: PathBuf,
    config_dir: Option<PathBuf>,
    #[cfg(target_os = "linux")]
    config_dir_from_home: bool,
    deadline: Duration,
    images: provider_native::images::ImageStore,
    environment: provider_core::ports::environment::AgentEnvironment,
    resolved_models:
        std::sync::Arc<std::sync::RwLock<std::collections::BTreeMap<String, ResolvedModel>>>,
}

impl ClaudeClient {
    /// Use `program` without a shell and inherit Claude Code's configuration and authentication.
    /// Control requests time out after thirty seconds; foreground turns have no time limit.
    #[must_use]
    pub fn new(program: PathBuf) -> Self {
        Self {
            program,
            config_dir: std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from),
            #[cfg(target_os = "linux")]
            config_dir_from_home: false,
            deadline: Duration::from_secs(30),
            images: provider_native::images::ImageStore::default(),
            environment: provider_core::ports::environment::AgentEnvironment::default(),
            resolved_models: std::sync::Arc::default(),
        }
    }

    /// Store decoded native image output in a private, persistent directory.
    #[must_use]
    pub fn with_image_directory(mut self, directory: PathBuf) -> Self {
        self.images = provider_native::images::ImageStore::new(directory);
        self
    }

    /// Initialize a Claude process for `spec` to learn its models, then close it. It runs no
    /// turn, so it never asks for predictions, whatever the session it is probed for does.
    async fn probe(&self, spec: &AgentSessionSpec) -> Result<Value, AgentSessionError> {
        config::validate_spec(spec)?;
        let spec = &AgentSessionSpec {
            prompt_suggestions: false,
            workspace_id: None,
            ..spec.clone()
        };
        let mut transport = transport::Transport::spawn(self, spec, None, None)?;
        let result = transport.initialize().await;
        transport.finish().await?;
        if let Ok(response) = &result {
            self.remember_models(response)?;
        }
        result
    }

    fn remember_models(&self, response: &Value) -> Result<(), AgentSessionError> {
        config::models(response)?;
        let mut models = self
            .resolved_models
            .write()
            .map_err(|_| AgentSessionError::Failed)?;
        models.clear();
        for model in response["models"].as_array().into_iter().flatten() {
            if let (Some(alias), Some(resolved)) = (
                model["value"].as_str(),
                model["resolvedModel"]
                    .as_str()
                    .filter(|value| value.len() <= 256),
            ) {
                models.insert(
                    alias.to_owned(),
                    ResolvedModel {
                        id: resolved.to_owned(),
                        capabilities: config::Capabilities::reported(model),
                    },
                );
            }
        }
        Ok(())
    }

    fn with_environment(
        &self,
        environment: &provider_core::ports::environment::AgentEnvironment,
    ) -> Self {
        let mut client = self.clone();
        client.environment = environment.clone();
        client.resolved_models = std::sync::Arc::default();
        if let Some((_, directory)) = environment
            .entries()
            .find(|(key, _)| *key == "CLAUDE_CONFIG_DIR")
        {
            client.config_dir = Some(PathBuf::from(directory));
            #[cfg(target_os = "linux")]
            {
                client.config_dir_from_home = false;
            }
        } else if client.config_dir.is_none()
            && let Some((_, home)) = environment.entries().find(|(key, _)| *key == "HOME")
        {
            client.config_dir = Some(PathBuf::from(home).join(".claude"));
            #[cfg(target_os = "linux")]
            {
                client.config_dir_from_home = true;
            }
        }
        client
    }

    /// Project the aliases recorded by the last native probe into selectable model rows.
    ///
    /// Settings listings are synchronous, so they render from this cache rather than probing.
    /// A host that has not probed yet offers only the inherit/unset rows, which still apply.
    fn cached_models(&self) -> Vec<Value> {
        self.resolved_models.read().map_or_else(
            |_| Vec::new(),
            |models| {
                models
                    .iter()
                    .map(|(alias, resolved)| json!({"id":alias,"label":resolved.id}))
                    .collect()
            },
        )
    }

    /// The capabilities of the model `config` selects, as last reported by the CLI.
    fn capabilities(&self, config: &StoredAgentConfig) -> config::Capabilities {
        self.resolved_models
            .read()
            .ok()
            .and_then(|models| {
                models
                    .get(config.model.as_deref().unwrap_or("default"))
                    .map(|model| model.capabilities)
            })
            .unwrap_or_else(|| config::Capabilities::of_model(config.model.as_deref()))
    }
}

#[async_trait::async_trait]
impl AgentClient for ClaudeClient {
    async fn create_side_questions(
        &self,
        spec: &provider_core::ports::side_questions::SideRunnerSpec,
    ) -> Result<Box<dyn provider_core::ports::side_questions::SideQuestions>, AgentSessionError>
    {
        Ok(Box::new(
            side::Runner::open(self.with_environment(&spec.environment), spec.clone()).await?,
        ))
    }

    fn supports_mcp_isolation(&self) -> bool {
        true
    }

    fn supports_agent_mcp(&self) -> bool {
        true
    }

    /// Pre-approvals become extra `--allowedTools` entries next to the user's own.
    fn additive_tool_preapproval(&self) -> bool {
        true
    }

    fn supports_write_confinement(&self) -> bool {
        true
    }

    fn bot_session_support(&self) -> BotSessionSupport {
        BotSessionSupport {
            instructions: InstructionDelivery::SystemPrompt,
            read_only_mode: Some("default"),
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
        let client = self.with_environment(environment);
        session::open(&client, spec, None).await
    }

    fn summary_model(&self, models: &[Value]) -> Option<domain::summary::SummarySelection> {
        provider_native::summary_model::select(self.provider(), models, &["haiku"])
    }

    async fn generate_summary(
        &self,
        spec: &AgentSessionSpec,
        prompt: &str,
        schema: &Value,
    ) -> Result<String, AgentSessionError> {
        self.metadata(spec, prompt, schema).await
    }

    fn provider(&self) -> &'static str {
        "claude"
    }

    fn catalog_presentation(&self) -> Option<provider_core::ports::catalog::CatalogPresentation> {
        Some(provider_core::ports::catalog::CatalogPresentation {
            label: "Claude",
            description: "Anthropic's multi-tool assistant with MCP support, streaming, and deep reasoning",
            default_mode: provider_core::ports::catalog::DefaultMode::Fixed("auto"),
        })
    }

    fn imported_session_mode(&self) -> &'static str {
        "default"
    }

    fn harness_evidence(
        &self,
    ) -> Option<provider_core::ports::harness_evidence::HarnessEvidenceSource> {
        Some(
            provider_core::ports::harness_evidence::HarnessEvidenceSource {
                program_variable: "AIT_SERVER_CLAUDE_BIN",
                default_program: "claude",
                log_directory_variable: "AIT_DIAGNOSTICS_CLAUDE_LOG_DIR",
                native_logs: provider_core::ports::harness_evidence::NativeLogs::UnderRoot {
                    root_variable: "CLAUDE_CONFIG_DIR",
                    home_directory: ".claude",
                    subdirectory: "debug",
                },
            },
        )
    }

    fn validate_config(&self, config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        config::validate(config, self.capabilities(config))
    }

    async fn validate_selection(&self, spec: &AgentSessionSpec) -> Result<(), AgentSessionError> {
        config::validate_spec(spec)?;
        if self.validate_config(&spec.config).is_err() {
            self.probe(&AgentSessionSpec {
                config: StoredAgentConfig::default(),
                ..spec.clone()
            })
            .await?;
        }
        self.validate_config(&spec.config)
    }

    fn computer_use_available(&self) -> Option<bool> {
        Some(provider_native::configuration::computer_use_available())
    }

    fn settings(&self, config: &StoredAgentConfig) -> Value {
        json!({"availableModes":config::modes(),"features":config::features(config, self.capabilities(config), &self.cached_models()),"capabilities":{
            "supportsMcpServers":true,"computerUseConfigured":provider_native::configuration::computer_use_configured(config),
            "supportsDynamicModes":true,"supportsRewindConversation":true,"supportsRewindFiles":true,"supportsRewindBoth":true,
            "supportsStreaming":true,"supportsReasoningStream":true,"supportsSessionListing":true,"supportsSteer":true}})
    }

    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        Ok(provider_native::configuration::executable(&self.program))
    }

    async fn mcp_servers(&self, spec: &AgentSessionSpec) -> Result<Vec<Value>, AgentSessionError> {
        config::validate_spec(spec)?;
        let mut transport = transport::Transport::spawn_mcp_inventory(self, spec)?;
        let status = async {
            transport.initialize().await?;
            transport.request(json!({"subtype":"mcp_status"})).await
        }
        .await;
        transport.finish().await?;
        Ok(config::mcp_servers(&status?))
    }

    async fn diagnostic(&self) -> Result<String, AgentSessionError> {
        self.native_diagnostic().await
    }

    async fn usage_cache_key(&self) -> Option<provider_core::ports::account_usage::UsageIdentity> {
        self.usage_credential_key().await
    }

    async fn prepare_usage(
        &self,
    ) -> Result<provider_core::ports::account_usage::PreparedUsage<'_>, AgentSessionError> {
        self.prepare_native_usage().await
    }

    async fn usage(&self) -> Result<Value, AgentSessionError> {
        self.native_usage().await
    }

    async fn discover(&self, cwd: &str) -> Result<Details, AgentSessionError> {
        let spec = AgentSessionSpec {
            provider: "claude".to_owned(),
            cwd: cwd.to_owned(),
            config: StoredAgentConfig::default(),
            confinement: None,
            prompt_suggestions: false,
            workspace_id: None,
        };
        config::validate_spec(&spec)?;
        let mut transport = transport::Transport::spawn(self, &spec, None, None)?;
        let result = async {
            let response = transport.initialize().await?;
            let mut models = config::models(&response)?;
            transport.default_efforts(&mut models).await;
            Ok((response, models))
        }
        .await;
        transport.finish().await?;
        let (response, models) = result?;
        self.remember_models(&response)?;
        let default = StoredAgentConfig::default();
        Ok(Details {
            modes: config::modes(),
            features: config::features(&default, self.capabilities(&default), &models),
            models,
        })
    }

    async fn commands(&self, spec: &AgentSessionSpec) -> Result<Vec<Value>, AgentSessionError> {
        let response = self.probe(spec).await?;
        config::commands(&response)
    }

    async fn create_session(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        session::open(self, spec, None).await
    }

    async fn resume_session(
        &self,
        handle: &AgentPersistenceHandle,
        spec: &AgentSessionSpec,
        purpose: AgentResumePurpose,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        session::open(self, spec, Some((handle, purpose))).await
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
        let (client, handle, cwd, older) = (
            self.clone(),
            handle.clone(),
            cwd.to_owned(),
            older.map(str::to_owned),
        );
        blocking(move || history::windows::page(&client, &handle, &cwd, older.as_deref())).await
    }

    async fn history(
        &self,
        handle: &AgentPersistenceHandle,
        cwd: &str,
    ) -> Result<Vec<NativeItem>, AgentSessionError> {
        Ok(read_history(self, handle, cwd)
            .await?
            .ok_or(AgentSessionError::Unavailable)?
            .entries)
    }

    async fn inspect_session(
        &self,
        handle: &AgentPersistenceHandle,
        cwd: &str,
    ) -> Result<SessionHistory, AgentSessionError> {
        if handle
            .metadata
            .as_ref()
            .is_some_and(|metadata| metadata.contains_key(subagents::LOCATOR))
        {
            let (client, handle, cwd) = (self.clone(), handle.clone(), cwd.to_owned());
            return blocking(move || subagents::read(&client, &handle, &cwd)).await;
        }
        read_history(self, handle, cwd)
            .await?
            .ok_or(AgentSessionError::Unavailable)
    }

    async fn subagents(
        &self,
        cwd: &str,
    ) -> Result<Vec<provider_core::ports::controls::NativeSubagent>, AgentSessionError> {
        let (client, cwd) = (self.clone(), cwd.to_owned());
        blocking(move || subagents::list(&client, &cwd)).await
    }

    async fn rewind(
        &self,
        handle: &AgentPersistenceHandle,
        spec: &AgentSessionSpec,
        message: &str,
    ) -> Result<SessionHistory, AgentSessionError> {
        let (client, handle, spec, message) = (
            self.clone(),
            handle.clone(),
            spec.clone(),
            message.to_owned(),
        );
        blocking(move || rewind::conversation(&client, &handle, &spec, &message)).await
    }

    async fn rewind_files(
        &self,
        handle: &AgentPersistenceHandle,
        spec: &AgentSessionSpec,
        message: &str,
    ) -> Result<(), AgentSessionError> {
        rewind::files(self, handle, spec, message).await
    }

    async fn list_sessions(
        &self,
        options: &ListOptions,
    ) -> Result<Vec<SessionDescriptor>, AgentSessionError> {
        let (client, options) = (self.clone(), options.clone());
        blocking(move || history::list(&client, &options)).await
    }
}

/// Run synchronous transcript reads and parsing off the async reactor.
///
/// Claude transcripts reach 128 MiB, so their I/O and parsing must not stall runtime workers.
/// Returns the task's result, or `AgentSessionError::Failed` when the task panics.
async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, AgentSessionError> + Send + 'static,
) -> Result<T, AgentSessionError> {
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|_| AgentSessionError::Failed)?
}

/// Read and validate a native transcript on the blocking pool; see [`history::read`].
async fn read_history(
    client: &ClaudeClient,
    handle: &AgentPersistenceHandle,
    cwd: &str,
) -> Result<Option<SessionHistory>, AgentSessionError> {
    let (client, handle, cwd) = (client.clone(), handle.clone(), cwd.to_owned());
    blocking(move || history::read(&client, &handle, &cwd)).await
}

#[cfg(test)]
mod tests;
