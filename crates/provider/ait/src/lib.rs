//! AIT's in-process coding agent. Only this adapter knows Pi types or reads API keys.

mod context;
mod diagnostics;
mod events;
mod models;
mod session;
mod storage;
mod thinking;
mod tools;

#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};

use async_trait::async_trait;
use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig};
use provider_core::ports::agent_session::{
    AgentClient, AgentResumePurpose, AgentSession, AgentSessionError as Error, AgentSessionSpec,
};
use provider_core::ports::catalog::{CatalogPresentation, DefaultMode};
use provider_core::protocol::provider::Details;
use serde_json::{Value, json};
use uuid::Uuid;

use models::Connections;
use session::AitSession;

const PROVIDER: &str = "ait-agent";

/// Built-in provider, with a separate set of connections per daemon.
#[derive(Debug, Clone)]
pub struct AitClient {
    data_dir: PathBuf,
    root: PathBuf,
    connections: Connections,
}

impl AitClient {
    /// Bind the adapter to the daemon's private data directory without starting a runtime.
    #[must_use]
    pub fn new(data_dir: &Path) -> Self {
        let root = data_dir.join("agents").join(PROVIDER);
        Self {
            data_dir: data_dir.to_owned(),
            connections: Connections::new(root.join("connections.json")),
            root,
        }
    }
}

fn modes() -> Vec<Value> {
    vec![
        json!({"id":"review","label":"Review edits and commands","description":"Approve each file change and Bash command on the host.","colorTier":"safe","isUnattended":false}),
        json!({"id":"read-only","label":"Read only","description":"List, find, read and search project files without running commands.","colorTier":"safe","isUnattended":false}),
    ]
}

fn validate(config: &StoredAgentConfig) -> Result<(), Error> {
    thinking::parse(config.thinking_option_id.as_deref())?;
    if !matches!(
        config.mode_id.as_deref(),
        None | Some("review" | "read-only")
    ) || config.tool_policy.is_some()
        || [
            &config.provider_options,
            &config.feature_values,
            &config.mcp_servers,
        ]
        .iter()
        .any(|v| v.as_ref().is_some_and(|v| !v.is_empty()))
        || config
            .model
            .as_ref()
            .is_some_and(|m| Uuid::parse_str(m).is_err())
    {
        return Err(Error::Rejected);
    }
    Ok(())
}

#[async_trait]
impl AgentClient for AitClient {
    fn provider(&self) -> &'static str {
        PROVIDER
    }

    // Pi checkpoints resume model context. AIT already persists the display timeline,
    // including approvals and compaction markers, so there is no native replay to fetch.
    fn supports_history_replay(&self) -> bool {
        false
    }

    fn catalog_presentation(&self) -> Option<CatalogPresentation> {
        Some(CatalogPresentation {
            label: "AIT Agent",
            description: "Built-in coding agent with reviewed edits and Bash commands",
            default_mode: DefaultMode::Fixed("review"),
        })
    }

    async fn is_available(&self) -> Result<bool, Error> {
        self.connections.available().await
    }

    async fn diagnostic(&self) -> Result<String, Error> {
        Ok(if self.is_available().await? {
            "Model connection configured"
        } else {
            "Add a model in Settings → Providers → AIT Agent"
        }
        .into())
    }

    async fn model_connections(&self, request: Value) -> Result<Vec<Value>, Error> {
        self.connections.configure(request).await
    }

    fn settings(&self, _config: &StoredAgentConfig) -> Value {
        json!({"availableModes":modes(),"features":[]})
    }

    async fn discover(&self, _cwd: &str) -> Result<Details, Error> {
        Ok(Details {
            models: self.connections.catalog().await?,
            modes: modes(),
            features: Vec::new(),
        })
    }

    async fn commands(&self, _spec: &AgentSessionSpec) -> Result<Vec<Value>, Error> {
        Ok(vec![json!({
            "name":"compact","kind":"command","argumentHint":"",
            "description":"Summarize earlier turns and keep the latest exchange"
        })])
    }

    fn validate_config(&self, config: &StoredAgentConfig) -> Result<(), Error> {
        validate(config)
    }

    async fn validate_selection(&self, spec: &AgentSessionSpec) -> Result<(), Error> {
        if spec.provider != PROVIDER || spec.confinement.is_some() {
            return Err(Error::Rejected);
        }
        validate(&spec.config)?;
        let mut target = self
            .connections
            .select(spec.config.model.as_deref())
            .await?;
        thinking::configure(&mut target.model, spec.config.thinking_option_id.as_deref())?;
        Ok(())
    }

    async fn create_session(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, Error> {
        self.validate_selection(spec).await?;
        AitSession::open(self, spec, Uuid::new_v4(), None).await
    }

    async fn resume_session(
        &self,
        handle: &AgentPersistenceHandle,
        spec: &AgentSessionSpec,
        purpose: AgentResumePurpose,
    ) -> Result<Box<dyn AgentSession>, Error> {
        if handle.provider != PROVIDER || spec.provider != PROVIDER || spec.confinement.is_some() {
            return Err(Error::Rejected);
        }
        validate(&spec.config)?;
        let id = Uuid::parse_str(&handle.session_id).map_err(|_| Error::Rejected)?;
        AitSession::open(self, spec, id, Some(purpose)).await
    }
}
