//! Google Antigravity's official CLI, using the installed server's ACP capabilities.

mod acp;
mod config;
mod diagnostics;
mod discovery;
mod harness;
mod input;
pub mod native_mcp;
mod quota;
mod side;
mod summary;
mod transport;

use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig};
use serde_json::{Value, json};

use provider_core::ports::agent_session::{
    AgentClient, AgentResumePurpose, AgentSession, AgentSessionError, AgentSessionSpec,
};
use provider_core::ports::environment::AgentEnvironment;
use provider_core::ports::native_history::{ListOptions, SessionDescriptor, SessionHistory};
use provider_core::protocol::provider::Details;

/// Stable provider identity, independent of the executable's `agy` name.
const PROVIDER: &str = "antigravity";

/// Installed native CLI; credentials, permissions and conversation storage remain AGY-owned.
#[derive(Debug, Clone)]
pub struct AntigravityClient {
    program: PathBuf,
    deadline: Duration,
    environment: AgentEnvironment,
    images: provider_native::images::ImageStore,
    /// Shared by clones, so session and host quota reads skip a login check already made.
    verified_login: quota::VerifiedLogin,
    capabilities: Arc<RwLock<Option<acp::history::Capabilities>>>,
}

impl AntigravityClient {
    /// Use `program` directly without a shell or fallback to another installed executable.
    ///
    /// Startup and discovery are bounded to thirty seconds; foreground turns have no timeout.
    #[must_use]
    pub fn new(program: PathBuf) -> Self {
        Self {
            program,
            deadline: Duration::from_secs(30),
            environment: AgentEnvironment::default(),
            images: provider_native::images::ImageStore::default(),
            verified_login: quota::VerifiedLogin::default(),
            capabilities: Arc::new(RwLock::new(None)),
        }
    }

    pub(crate) fn record_capabilities(&self, capabilities: acp::history::Capabilities) {
        if let Ok(mut cached) = self.capabilities.write() {
            *cached = Some(capabilities);
        }
    }

    fn cached_capabilities(&self) -> Option<acp::history::Capabilities> {
        self.capabilities.read().ok().and_then(|cached| *cached)
    }

    /// Keep submitted images in the host's private artifact directory for native reads and history.
    #[must_use]
    pub fn with_image_directory(mut self, directory: PathBuf) -> Self {
        self.images = provider_native::images::ImageStore::new(directory);
        self
    }

    /// Find `agy` on PATH, then in official installer and Homebrew locations.
    ///
    /// Returns an unavailable launcher when no executable exists. Does not install software.
    #[must_use]
    pub fn installed() -> Self {
        Self::new(discovery::installed_program())
    }
}

#[async_trait::async_trait]
impl AgentClient for AntigravityClient {
    fn native_mcp(&self) -> Option<Box<dyn provider_core::ports::native_mcp::NativeMcp>> {
        native_mcp::native_mcp(|name| provider_native::mcp_json::variable(&self.environment, name))
            .map(|servers| Box::new(servers) as _)
    }

    /// ACP `session/new` and `session/resume` carry HTTP `mcpServers` for that process only;
    /// AGY's own `mcp_config.json` is never written.
    fn supports_agent_mcp(&self) -> bool {
        true
    }

    fn supports_write_confinement(&self) -> bool {
        true
    }

    fn provider(&self) -> &'static str {
        PROVIDER
    }

    fn catalog_presentation(&self) -> Option<provider_core::ports::catalog::CatalogPresentation> {
        Some(provider_core::ports::catalog::CatalogPresentation {
            label: "Antigravity",
            description: "Google Antigravity via the official AGY CLI",
            default_mode: provider_core::ports::catalog::DefaultMode::Fixed("default"),
        })
    }

    fn harness_evidence(
        &self,
    ) -> Option<provider_core::ports::harness_evidence::HarnessEvidenceSource> {
        Some(
            provider_core::ports::harness_evidence::HarnessEvidenceSource {
                program_variable: "AIT_SERVER_ANTIGRAVITY_BIN",
                default_program: "agy",
                log_directory_variable: "AIT_DIAGNOSTICS_ANTIGRAVITY_LOG_DIR",
                native_logs: provider_core::ports::harness_evidence::NativeLogs::UnderRoot {
                    root_variable: "HOME",
                    home_directory: "",
                    subdirectory: ".gemini/antigravity-cli/log",
                },
            },
        )
    }

    fn supports_summary_generation(&self) -> bool {
        true
    }

    async fn create_side_questions(
        &self,
        spec: &provider_core::ports::side_questions::SideRunnerSpec,
    ) -> Result<Box<dyn provider_core::ports::side_questions::SideQuestions>, AgentSessionError>
    {
        let mut client = self.clone();
        client.environment = spec.environment.clone();
        Ok(Box::new(side::Runner::open(client, spec.clone()).await?))
    }

    fn summary_model(&self, models: &[Value]) -> Option<domain::summary::SummarySelection> {
        summary::select_model(models)
    }

    async fn generate_summary(
        &self,
        spec: &AgentSessionSpec,
        prompt: &str,
        schema: &Value,
    ) -> Result<String, AgentSessionError> {
        summary::generate(self, spec, prompt, schema).await
    }

    fn supports_session_import(&self) -> bool {
        self.cached_capabilities()
            .is_none_or(|caps| caps.list && caps.load)
    }

    fn imported_session_mode(&self) -> &'static str {
        "default"
    }

    fn supports_history_replay(&self) -> bool {
        false
    }

    fn validate_config(&self, config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        config::validate(config)
    }

    fn settings(&self, _config: &StoredAgentConfig) -> Value {
        let listing = self.cached_capabilities().is_none_or(|caps| caps.list);
        json!({"availableModes":config::modes(),"features":[],"capabilities":{
            "supportsStreaming":true,"supportsReasoningStream":false,
            "supportsMcpServers":false,"supportsDynamicModes":false,
            "supportsSessionListing":listing,"supportsRewindConversation":false,
            "supportsRewindFiles":false,"supportsRewindBoth":false}})
    }

    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        if !provider_native::configuration::executable(&self.program) {
            return Ok(false);
        }
        let cwd = std::env::current_dir().map_err(|_| AgentSessionError::Unavailable)?;
        Ok(acp::available(self, &cwd).await)
    }

    async fn diagnostic(&self) -> Result<String, AgentSessionError> {
        if !provider_native::configuration::executable(&self.program) {
            return Ok("Antigravity CLI (agy) executable is unavailable".to_owned());
        }
        let cwd = std::env::current_dir().map_err(|_| AgentSessionError::Failed)?;
        if !acp::available(self, &cwd).await {
            return Ok("Antigravity CLI could not start `agy acp --help`. Check the CLI installation; versions without ACP need an upgrade to agy 1.5.15 or newer.".to_owned());
        }
        let status = acp::version::probe(self, &cwd).await;
        let catalog =
            discovery::catalog(self, cwd.to_str().ok_or(AgentSessionError::Failed)?).await?;
        Ok(format!(
            "Antigravity CLI ready; {} models. {}",
            catalog.len(),
            status.upgrade_guidance().unwrap_or_else(|| {
                "ACP capabilities are negotiated with the installed CLI.".to_owned()
            })
        ))
    }

    async fn usage(&self) -> Result<Value, AgentSessionError> {
        let cwd = std::env::current_dir().map_err(|_| AgentSessionError::Failed)?;
        quota::read(self, &cwd).await
    }

    async fn discover(&self, cwd: &str) -> Result<Details, AgentSessionError> {
        config::validate_directory(cwd)?;
        Ok(Details {
            models: discovery::catalog(self, cwd).await?.models(),
            modes: config::modes(),
            features: Vec::new(),
        })
    }

    async fn usage_cache_key(&self) -> Option<provider_core::ports::account_usage::UsageIdentity> {
        quota::login_key(self).await
    }

    async fn prepare_usage(
        &self,
    ) -> Result<provider_core::ports::account_usage::PreparedUsage<'_>, AgentSessionError> {
        let cwd = std::env::current_dir().map_err(|_| AgentSessionError::Failed)?;
        Ok(quota::prepare(self, cwd.to_str().ok_or(AgentSessionError::Failed)?).await)
    }

    async fn usage_cache_key_in(
        &self,
        _cwd: &str,
    ) -> Option<provider_core::ports::account_usage::UsageIdentity> {
        quota::login_key(self).await
    }

    async fn prepare_usage_in(
        &self,
        cwd: &str,
    ) -> Result<provider_core::ports::account_usage::PreparedUsage<'_>, AgentSessionError> {
        Ok(quota::prepare(self, cwd).await)
    }

    async fn validate_selection(&self, spec: &AgentSessionSpec) -> Result<(), AgentSessionError> {
        config::validate_spec(spec)?;
        discovery::catalog(self, &spec.cwd)
            .await?
            .validate(&spec.config)
    }

    async fn list_sessions(
        &self,
        options: &ListOptions,
    ) -> Result<Vec<SessionDescriptor>, AgentSessionError> {
        acp::history::list(self, options).await
    }

    async fn inspect_session(
        &self,
        handle: &AgentPersistenceHandle,
        cwd: &str,
    ) -> Result<SessionHistory, AgentSessionError> {
        acp::history::inspect(self, handle, cwd).await
    }

    async fn create_session(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        Ok(Box::new(
            acp::open(self, spec, None)
                .await
                .map_err(acp::OpenError::session)?,
        ))
    }

    async fn create_session_with_environment(
        &self,
        spec: &AgentSessionSpec,
        environment: &AgentEnvironment,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        let mut client = self.clone();
        client.environment = environment.clone();
        client.create_session(spec).await
    }

    async fn resume_session(
        &self,
        handle: &AgentPersistenceHandle,
        spec: &AgentSessionSpec,
        purpose: AgentResumePurpose,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        if purpose == AgentResumePurpose::History {
            return Err(AgentSessionError::Unavailable);
        }
        Ok(Box::new(
            acp::open(self, spec, Some(handle))
                .await
                .map_err(acp::OpenError::session)?,
        ))
    }
}

#[cfg(all(test, unix))]
mod tests;
