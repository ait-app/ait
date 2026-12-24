//! `MiniMax` Code over its official ACP interface, matching Paseo's integration.

mod catalog;
mod config;
mod file_changes;
pub mod native_mcp;
mod questions;
mod quota;
mod session;
mod summary;

use std::path::PathBuf;
use std::time::Duration;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig};
use serde_json::{Value, json};

use provider_core::ports::account_usage::{PreparedUsage, UsageIdentity};
use provider_core::ports::agent_session::{
    AgentClient, AgentResumePurpose, AgentSession, AgentSessionError, AgentSessionSpec,
};
use provider_core::ports::environment::AgentEnvironment;
use provider_core::protocol::provider::Details;

const PROVIDER: &str = "minimax-code";

/// Official `MiniMax` Code executable; native credentials and history remain provider-owned.
#[derive(Debug, Clone)]
pub struct MiniMaxClient {
    program: PathBuf,
    deadline: Duration,
    environment: AgentEnvironment,
    images: provider_native::images::ImageStore,
    /// Native model variants confirmed or refused so far, shared with every session.
    outcomes: catalog::Outcomes,
}

impl MiniMaxClient {
    /// Select `program` without shell interpretation or installation side effects.
    /// Control requests are bounded to thirty seconds; inference has no host timeout.
    #[must_use]
    pub fn new(program: PathBuf) -> Self {
        Self {
            program,
            deadline: Duration::from_secs(30),
            environment: AgentEnvironment::default(),
            images: provider_native::images::ImageStore::default(),
            outcomes: catalog::Outcomes::default(),
        }
    }

    /// Keep submitted and returned images in the host's durable artifact directory.
    #[must_use]
    pub fn with_image_directory(mut self, directory: PathBuf) -> Self {
        self.images = provider_native::images::ImageStore::new(directory);
        self
    }
}

#[async_trait::async_trait]
impl AgentClient for MiniMaxClient {
    fn native_mcp(&self) -> Option<Box<dyn provider_core::ports::native_mcp::NativeMcp>> {
        native_mcp::native_mcp(|name| provider_native::mcp_json::variable(&self.environment, name))
            .map(|servers| Box::new(servers) as _)
    }

    fn supports_agent_mcp(&self) -> bool {
        true
    }

    fn supports_write_confinement(&self) -> bool {
        true
    }

    fn supports_system_prompt(&self) -> bool {
        true
    }

    fn provider(&self) -> &'static str {
        PROVIDER
    }

    fn catalog_presentation(&self) -> Option<provider_core::ports::catalog::CatalogPresentation> {
        Some(provider_core::ports::catalog::CatalogPresentation {
            label: "MiniMax Code",
            description: "MiniMax Code via Agent Client Protocol",
            default_mode: provider_core::ports::catalog::DefaultMode::Omitted,
        })
    }

    fn supports_summary_generation(&self) -> bool {
        true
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

    fn supports_history_replay(&self) -> bool {
        false
    }

    fn validate_config(&self, config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        config::validate(config)
    }

    fn settings(&self, config: &StoredAgentConfig) -> Value {
        config::settings(&json!([]), &self.outcomes, config)
    }

    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        Ok(provider_native::configuration::executable(&self.program))
    }

    async fn usage_cache_key(&self) -> Option<UsageIdentity> {
        quota::login_key(self).await
    }

    async fn prepare_usage(&self) -> Result<PreparedUsage<'_>, AgentSessionError> {
        quota::prepare(self, None, None).await
    }

    async fn usage(&self) -> Result<Value, AgentSessionError> {
        self.prepare_usage().await?.report.await
    }

    async fn usage_cache_key_in(&self, _cwd: &str) -> Option<UsageIdentity> {
        quota::login_key(self).await
    }

    async fn prepare_usage_in(&self, cwd: &str) -> Result<PreparedUsage<'_>, AgentSessionError> {
        quota::prepare(self, Some(cwd), None).await
    }

    async fn diagnostic(&self) -> Result<String, AgentSessionError> {
        Ok(if self.is_available().await? {
            "MiniMax Code ACP requires native authentication; run mcode login."
        } else {
            "MiniMax Code executable is unavailable; install @minimax-ai/code \
                 or set AIT_SERVER_MINIMAX_CODE_BIN."
        }
        .to_owned())
    }

    async fn discover(&self, cwd: &str) -> Result<Details, AgentSessionError> {
        let spec = AgentSessionSpec {
            provider: PROVIDER.to_owned(),
            cwd: cwd.to_owned(),
            config: StoredAgentConfig::default(),
            confinement: None,
            prompt_suggestions: false,
            workspace_id: None,
        };
        let mut session = session::open(self, &spec, None).await?;
        let details = tokio::time::timeout(self.deadline, session.discover())
            .await
            .unwrap_or(Err(AgentSessionError::Failed));
        session.close().await?;
        details
    }

    async fn draft_features(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<Vec<Value>, AgentSessionError> {
        let mut session = session::open(self, spec, None).await?;
        let features = session.draft_features().await;
        session.close().await?;
        features
    }

    async fn create_session(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        Ok(Box::new(session::open(self, spec, None).await?) as Box<dyn AgentSession>)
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
        Ok(Box::new(session::open(self, spec, Some(handle)).await?) as Box<dyn AgentSession>)
    }
}

#[cfg(all(test, unix))]
mod tests;
