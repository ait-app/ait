//! `OpenCode` factory using official ACP and read-only native model discovery.
use std::{
    collections::{BTreeMap, HashMap},
    path::PathBuf,
    sync::{Arc, Mutex, RwLock},
    time::Duration,
};

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig};
use serde_json::{Value, json};

use super::{PROVIDER, config, history, launcher, quota, rewind, session};
use provider_core::{
    ports::{
        account_usage::{PreparedUsage, UsageIdentity},
        agent_session::{
            AgentClient, AgentResumePurpose, AgentSession, AgentSessionError, AgentSessionSpec,
        },
        native_history::{ListOptions, SessionDescriptor, SessionHistory},
    },
    protocol::{provider::Details, timeline::NativeItem},
};

/// Native `OpenCode` ACP subprocess. The installed executable owns authentication and history.
#[derive(Clone, Debug)]
pub struct OpenCodeClient {
    pub(super) program: PathBuf,
    pub(super) deadline: Duration,
    pub(super) startup_timeout: Duration,
    pub(super) environment: BTreeMap<String, String>,
    pub(super) images: provider_native::images::ImageStore,
    pub(super) capabilities: Arc<RwLock<Option<Capabilities>>>,
    pub(super) startup: Arc<tokio::sync::Mutex<()>>,
    /// Validated CLI versions by launch directory, shared by clones; launches reuse them.
    /// Availability and diagnostics probe again and reset this cache.
    pub(super) versions: Arc<Mutex<HashMap<String, String>>>,
    #[cfg(test)]
    pub(super) usage_endpoint: Option<String>,
}

/// Session methods actually advertised by the installed native ACP process.
// Independent native capability flags, each read on its own; not a state machine.
#[allow(clippy::struct_excessive_bools)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Capabilities {
    pub(super) history: bool,
    pub(super) listing: bool,
    pub(super) deletion: bool,
    /// Release forks before a message and ACP can replay and list the fork.
    pub(super) rewind: bool,
}

impl OpenCodeClient {
    /// Launch `program acp` directly, inheriting native configuration and credentials.
    /// Ordinary controls use thirty seconds; startup and session creation have separate budgets.
    /// Model prompts have no duration limit.
    #[must_use]
    pub fn new(program: PathBuf) -> Self {
        Self {
            program,
            deadline: Duration::from_secs(30),
            startup_timeout: Duration::from_secs(120),
            environment: BTreeMap::new(),
            images: provider_native::images::ImageStore::default(),
            capabilities: Arc::new(RwLock::new(None)),
            startup: Arc::default(),
            versions: Arc::default(),
            #[cfg(test)]
            usage_endpoint: None,
        }
    }

    async fn list(
        &self,
        options: &ListOptions,
    ) -> Result<Vec<SessionDescriptor>, AgentSessionError> {
        let cwd = options.cwd.clone().map_or_else(
            || {
                std::env::current_dir()
                    .map_err(|_| AgentSessionError::Failed)
                    .map(|cwd| cwd.to_string_lossy().into_owned())
            },
            Ok,
        )?;
        config::validate_spec(&AgentSessionSpec {
            provider: PROVIDER.into(),
            cwd: cwd.clone(),
            config: StoredAgentConfig::default(),
            confinement: None,
            prompt_suggestions: false,
            workspace_id: None,
        })?;
        let (mut transport, capabilities) =
            launcher::spawn(self, &cwd, &StoredAgentConfig::default()).await?;
        if !capabilities["sessionCapabilities"]["list"].is_object() {
            return Err(AgentSessionError::Unavailable);
        }
        let result = history::list(&mut transport, options).await;
        transport.close().await?;
        let mut sessions = result?;
        history::previews::populate(self, &mut sessions).await;
        Ok(sessions)
    }
}

#[async_trait::async_trait]
impl AgentClient for OpenCodeClient {
    fn native_mcp(&self) -> Option<Box<dyn provider_core::ports::native_mcp::NativeMcp>> {
        crate::native_mcp::native_mcp(|name| {
            self.environment
                .get(name)
                .map(std::ffi::OsString::from)
                .or_else(|| std::env::var_os(name))
        })
        .map(|servers| Box::new(servers) as _)
    }

    async fn create_side_questions(
        &self,
        spec: &provider_core::ports::side_questions::SideRunnerSpec,
    ) -> Result<Box<dyn provider_core::ports::side_questions::SideQuestions>, AgentSessionError>
    {
        let mut client = self.clone();
        client.environment.extend(
            spec.environment
                .entries()
                .map(|(key, value)| (key.to_owned(), value.to_owned())),
        );
        Ok(Box::new(
            super::side::Runner::open(client, spec.clone()).await?,
        ))
    }

    fn supports_write_confinement(&self) -> bool {
        true
    }

    /// ACP `session/new`, `session/load` and `session/resume` attach HTTP MCP servers to the
    /// private server that each `opencode acp` process starts; nothing is written to config.
    fn supports_agent_mcp(&self) -> bool {
        true
    }

    fn supports_system_prompt(&self) -> bool {
        true
    }

    async fn subagents(
        &self,
        cwd: &str,
    ) -> Result<Vec<provider_core::ports::controls::NativeSubagent>, AgentSessionError> {
        super::subagents::history::discover(self, cwd).await
    }

    async fn reconcile_subagents(
        &self,
        children: Vec<provider_core::ports::controls::NativeSubagent>,
    ) -> Result<Vec<provider_core::ports::controls::NativeSubagent>, AgentSessionError> {
        super::subagents::durable::reconcile(self, children).await
    }
    async fn diagnostic(&self) -> Result<String, AgentSessionError> {
        let cwd = std::env::current_dir().map_err(|_| AgentSessionError::Unavailable)?;
        match launcher::refresh_version(self, &cwd.to_string_lossy()).await {
            Ok(version) if !launcher::supported(&version) => Ok(format!(
                "OpenCode {version} predates the supported ACP catalog and form implementation. \
                     Upgrade OpenCode to 2.0.25 or newer, then refresh the provider."
            )),
            Ok(version) => {
                match launcher::spawn(self, &cwd.to_string_lossy(), &StoredAgentConfig::default())
                    .await
                {
                    Ok((mut transport, _)) => {
                        transport.close().await?;
                        Ok(format!("OpenCode {version}: ACP initialized."))
                    }
                    Err(error) => Ok(format!("OpenCode {version}: ACP initialization {error}.")),
                }
            }
            Err(_) => Ok("OpenCode ACP requires an installed OpenCode 1.x or 2.x release.".into()),
        }
    }
    fn supports_summary_generation(&self) -> bool {
        true
    }
    async fn generate_summary(
        &self,
        spec: &AgentSessionSpec,
        prompt: &str,
        schema: &Value,
    ) -> Result<String, AgentSessionError> {
        super::summary::generate(self, spec, prompt, schema).await
    }
    fn summary_model(&self, models: &[Value]) -> Option<domain::summary::SummarySelection> {
        if !self.capabilities.read().ok()?.as_ref()?.deletion {
            return None;
        }
        provider_native::summary_model::select(
            PROVIDER,
            models,
            &["haiku", "mini", "flash", "minimax-m3", "nemotron-3-super"],
        )
    }
    async fn list_sessions(
        &self,
        options: &ListOptions,
    ) -> Result<Vec<SessionDescriptor>, AgentSessionError> {
        self.list(options).await
    }
    fn provider(&self) -> &'static str {
        PROVIDER
    }

    fn live_subagents_are_complete(&self) -> bool {
        true
    }

    fn harness_evidence(
        &self,
    ) -> Option<provider_core::ports::harness_evidence::HarnessEvidenceSource> {
        Some(
            provider_core::ports::harness_evidence::HarnessEvidenceSource {
                program_variable: "AIT_SERVER_OPENCODE_BIN",
                default_program: "opencode",
                log_directory_variable: "AIT_DIAGNOSTICS_OPENCODE_LOG_DIR",
                native_logs: provider_core::ports::harness_evidence::NativeLogs::ReportedByProgram(
                    &["debug", "paths", "log"],
                ),
            },
        )
    }
    fn discovery_timeout(&self) -> Duration {
        // Include the executable probe, native initialization and session catalog inspection.
        self.startup_timeout * 2 + Duration::from_secs(60)
    }
    fn supports_session_import(&self) -> bool {
        self.capabilities
            .read()
            .ok()
            .and_then(|caps| *caps)
            .is_none_or(|caps| caps.history)
    }
    fn validate_config(&self, selected: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        config::validate(selected)
    }
    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        let cwd = std::env::current_dir().map_err(|_| AgentSessionError::Unavailable)?;
        // Discovery validates ACP and records capabilities in the requested directory.
        // Probing it here would cold-start plugins twice, first in the daemon's directory.
        Ok(launcher::refresh_version(self, &cwd.to_string_lossy())
            .await
            .is_ok_and(|version| launcher::supported(&version)))
    }
    async fn usage_cache_key(&self) -> Option<UsageIdentity> {
        quota::login_key(self)
    }
    async fn usage_cache_key_in(&self, _cwd: &str) -> Option<UsageIdentity> {
        quota::login_key(self)
    }
    async fn prepare_usage(&self) -> Result<PreparedUsage<'_>, AgentSessionError> {
        quota::prepare(self, None).await
    }
    async fn prepare_usage_in(&self, cwd: &str) -> Result<PreparedUsage<'_>, AgentSessionError> {
        quota::prepare(self, Some(cwd)).await
    }
    async fn usage(&self) -> Result<Value, AgentSessionError> {
        self.prepare_usage().await?.report.await
    }
    fn settings(&self, selected: &StoredAgentConfig) -> Value {
        let capabilities = self.capabilities.read().ok().and_then(|caps| *caps);
        let listing = capabilities.is_some_and(|caps| caps.listing);
        let rewind = capabilities.is_some_and(|caps| caps.rewind);
        json!({"availableModes":[],"features":config::features(selected),
            "capabilities":{"supportsStreaming":true,"supportsSessionListing":listing,
                "supportsDynamicModes":true,"supportsMcpServers":false,
                "supportsRewindConversation":rewind}})
    }
    async fn discover(&self, cwd: &str) -> Result<Details, AgentSessionError> {
        config::validate_spec(&AgentSessionSpec {
            provider: PROVIDER.into(),
            cwd: cwd.into(),
            config: StoredAgentConfig::default(),
            confinement: None,
            prompt_suggestions: false,
            workspace_id: None,
        })?;
        super::discovery::discover(self, cwd).await
    }
    async fn create_session(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        Ok(Box::new(session::open(self, spec, None).await?) as Box<dyn AgentSession>)
    }
    async fn resume_session(
        &self,
        handle: &AgentPersistenceHandle,
        spec: &AgentSessionSpec,
        purpose: AgentResumePurpose,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        Ok(
            Box::new(session::open(self, spec, Some((handle, purpose))).await?)
                as Box<dyn AgentSession>,
        )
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
        history::page(self, handle, cwd, older).await
    }

    async fn history(
        &self,
        handle: &AgentPersistenceHandle,
        cwd: &str,
    ) -> Result<Vec<NativeItem>, AgentSessionError> {
        Ok(history::inspect(self, handle, cwd).await?.entries)
    }
    async fn inspect_session(
        &self,
        handle: &AgentPersistenceHandle,
        cwd: &str,
    ) -> Result<SessionHistory, AgentSessionError> {
        history::inspect(self, handle, cwd).await
    }
    async fn rewind(
        &self,
        handle: &AgentPersistenceHandle,
        spec: &AgentSessionSpec,
        message_id: &str,
    ) -> Result<SessionHistory, AgentSessionError> {
        rewind::rewind(self, handle, spec, message_id).await
    }
}
