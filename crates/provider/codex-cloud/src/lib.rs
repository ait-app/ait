//! Codex Cloud through one non-interactive CLI process per native turn.

mod config;
mod events;
mod exec;
mod repositories;
mod session;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig};
use provider_core::ports::agent_session::{
    AgentClient, AgentResumePurpose, AgentSession, AgentSessionError, AgentSessionSpec,
};
use provider_core::ports::catalog::{CatalogPresentation, DefaultMode};
use provider_core::protocol::provider::Details;
use provider_native::images::ImageStore;
use serde_json::Value;
use tokio::process::Command;

const PROVIDER: &str = "codex-cloud";
type Members = dyn Fn(&str) -> Option<Vec<PathBuf>> + Send + Sync;

/// The local Codex launcher and the Host's read-only Workspace membership lookup.
#[derive(Clone)]
pub struct CodexCloudClient {
    program: PathBuf,
    images: ImageStore,
    members: Arc<Members>,
}

impl std::fmt::Debug for CodexCloudClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CodexCloudClient")
            .field("program", &self.program)
            .finish_non_exhaustive()
    }
}

impl CodexCloudClient {
    /// Build an offline adapter for `program`, with artifacts under `images`. For a Workspace ID,
    /// `members` returns the super workspace checkout roots, an empty list for an ordinary
    /// Workspace, or `None` on lookup failure. No credentials are read here.
    #[must_use]
    pub fn new(
        program: PathBuf,
        images: &Path,
        members: impl Fn(&str) -> Option<Vec<PathBuf>> + Send + Sync + 'static,
    ) -> Self {
        Self {
            program,
            images: ImageStore::new(images.to_owned()),
            members: Arc::new(members),
        }
    }

    async fn help(&self) -> Result<String, AgentSessionError> {
        let mut command = Command::new(&self.program);
        command.args(["exec", "--help"]);
        let help = tokio::time::timeout(
            Duration::from_secs(5),
            provider_native::metadata_process::output(&mut command),
        )
        .await
        .map_err(|_| AgentSessionError::Unavailable)??;
        if !["--cloud", "--env", "--json"]
            .iter()
            .all(|flag| help.contains(flag))
        {
            return Err(AgentSessionError::Unavailable);
        }
        Ok(help)
    }
}

#[async_trait::async_trait]
impl AgentClient for CodexCloudClient {
    fn provider(&self) -> &'static str {
        PROVIDER
    }

    fn catalog_presentation(&self) -> Option<CatalogPresentation> {
        Some(CatalogPresentation {
            label: "CodexCloud",
            description: "Run tasks in Codex Cloud with GitHub or a saved environment",
            default_mode: DefaultMode::Omitted,
        })
    }

    fn supports_history_replay(&self) -> bool {
        false
    }

    fn settings(&self, _: &StoredAgentConfig) -> Value {
        serde_json::json!({
            "availableModes":[], "features":[],
            "capabilities":{
                "supportsStreaming":true, "supportsSessionPersistence":true,
                "supportsDynamicModes":false, "supportsMcpServers":false,
                "supportsReasoningStream":false, "supportsToolInvocations":false,
                "supportsSteer":false
            }
        })
    }

    fn validate_config(&self, config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        config::validate(config)
    }

    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        Ok(provider_native::configuration::executable(&self.program) && self.help().await.is_ok())
    }

    async fn diagnostic(&self) -> Result<String, AgentSessionError> {
        Ok("Install Codex CLI with 'exec --cloud' support and sign in with ChatGPT.".to_owned())
    }

    async fn discover(&self, _: &str) -> Result<Details, AgentSessionError> {
        Ok(config::details(self.help().await?.contains("--effort")))
    }

    async fn draft_features(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<Vec<Value>, AgentSessionError> {
        config::validate(&spec.config)?;
        Ok(vec![config::environment_feature(&spec.config)])
    }

    async fn create_session(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        session::open(self, spec, None)
    }

    async fn resume_session(
        &self,
        handle: &AgentPersistenceHandle,
        spec: &AgentSessionSpec,
        purpose: AgentResumePurpose,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        if purpose != AgentResumePurpose::Interactive {
            return Err(AgentSessionError::Unavailable);
        }
        session::open(self, spec, Some(handle))
    }
}

#[cfg(test)]
mod tests;
