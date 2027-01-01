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
use provider_native::metadata_process::Process;
use serde_json::Value;
use tokio::process::Command;

const PROVIDER: &str = "codex-cloud";
// The raw catalog includes model instructions and can exceed the one MiB metadata default.
const MAX_CATALOG_BYTES: u64 = 8 * 1024 * 1024;
type Members = dyn Fn(&str) -> Option<Vec<PathBuf>> + Send + Sync;

struct ExecOptions {
    model: bool,
    effort: bool,
}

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

    async fn exec_options(&self) -> Result<ExecOptions, AgentSessionError> {
        let mut command = Command::new(&self.program);
        command.args(["exec", "--help"]);
        let help = tokio::time::timeout(
            Duration::from_secs(5),
            provider_native::metadata_process::output(&mut command),
        )
        .await
        .map_err(|_| AgentSessionError::Unavailable)??;
        let supports = |flag: &str| {
            help.lines()
                .map(str::trim_start)
                .filter(|line| line.starts_with('-'))
                .any(|line| line.split_ascii_whitespace().any(|word| word == flag))
        };
        if !["--cloud", "--env", "--json"].into_iter().all(supports) {
            return Err(AgentSessionError::Unavailable);
        }
        Ok(ExecOptions {
            model: supports("--model"),
            effort: supports("--effort"),
        })
    }

    async fn model_catalog(&self, cwd: &str) -> Option<Value> {
        let mut command = Command::new(&self.program);
        command.args(["debug", "models"]).current_dir(cwd);
        let process = Process::spawn(&mut command).ok()?;
        let output =
            tokio::time::timeout(Duration::from_secs(5), process.output(MAX_CATALOG_BYTES))
                .await
                .ok()?
                .ok()?;
        serde_json::from_str(&output).ok()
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

    fn accepts_saved_config(
        &self,
        handle: &AgentPersistenceHandle,
        config: &StoredAgentConfig,
    ) -> bool {
        session::saved_preparation(handle, config).is_ok()
    }

    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        Ok(provider_native::configuration::executable(&self.program)
            && self.exec_options().await.is_ok())
    }

    async fn diagnostic(&self) -> Result<String, AgentSessionError> {
        Ok("Install Codex CLI with 'exec --cloud' support and sign in with ChatGPT.".to_owned())
    }

    async fn discover(&self, cwd: &str) -> Result<Details, AgentSessionError> {
        let options = self.exec_options().await?;
        let catalog = if options.model {
            self.model_catalog(cwd).await.unwrap_or_default()
        } else {
            Value::Null
        };
        Ok(config::details(&catalog, options.effort))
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
