//! Construction of the [`AgentManager`] and the services it is configured with.

use std::collections::BTreeMap;
use std::sync::Arc;

use domain::agent_runtime::registry::AgentRuntimeRegistry;
use model::session::SessionEvents;

use crate::ports::usage_ledger::NoopUsageLedger;
#[cfg(test)]
use crate::ports::usage_ledger::UsageLedger;
use crate::storage::usage_ledger::SqliteUsageLedger;

use super::{AgentManager, auto_archive, delivery, generated_titles, usage};

impl AgentManager {
    /// Compose the manager with a durable Agent runtime registry.
    #[must_use]
    pub fn new(registry: Box<dyn AgentRuntimeRegistry>) -> Self {
        Self {
            mcp: None,
            registry: registry.into(),
            clients: BTreeMap::new(),
            live: BTreeMap::new(),
            preset_refreshes: BTreeMap::new(),
            preset_ready: BTreeMap::new(),
            start_retries: delivery::retry::StartRetries::default(),
            events: SessionEvents::default(),
            timeline: None,
            side_store: None,
            side_runners: BTreeMap::new(),
            side_dirty: std::collections::BTreeSet::new(),
            side_specs: BTreeMap::new(),
            side_budget: Arc::new(tokio::sync::Semaphore::new(8)),
            side_permits: BTreeMap::new(),
            side_activity: BTreeMap::new(),
            launch_environments: Arc::default(),
            catalog: crate::service::provider_catalog::Catalog::default(),
            creations: model::creation::Creations::default(),
            history_states: Arc::default(),
            session_budget: Arc::new(tokio::sync::Semaphore::new(32)),
            history_budget: Arc::new(tokio::sync::Semaphore::new(8)),
            owner: None,
            generated_titles: generated_titles::Titles::default(),
            turn_changes: None,
            workspace_names: None,
            workspaces: None,
            auto_archives: auto_archive::AutoArchives::default(),
            usage_cache: usage::UsageCache::for_host(),
            usage_ledger: Arc::new(NoopUsageLedger),
            presets: None,
            daemon_config: None,
            data_directory: None,
        }
    }

    /// Hide the daemon data directory from sandboxed Agent processes, except user content.
    #[must_use]
    pub fn with_data_directory(mut self, data_directory: std::path::PathBuf) -> Self {
        self.data_directory = Some(data_directory);
        self
    }

    /// Install the daemon configuration that decides whether background turns notify.
    #[must_use]
    pub fn with_daemon_config(
        mut self,
        config: Arc<dyn model::storage::daemon_config::DaemonConfigStore>,
    ) -> Self {
        self.daemon_config = Some(config);
        self
    }

    /// The daemon configuration installed with [`Self::with_daemon_config`], if any.
    pub(crate) fn daemon_config(
        &self,
    ) -> Option<&dyn model::storage::daemon_config::DaemonConfigStore> {
        self.daemon_config.as_deref()
    }

    /// Install the host's private MCP connection policy before spawning execution lanes.
    #[must_use]
    pub fn with_agent_mcp(mut self, mcp: crate::service::agent_mcp::AgentMcp) -> Self {
        self.mcp = Some(mcp);
        self
    }

    /// Install the unified preset editor, which routes each provider to its owning store.
    #[must_use]
    pub fn with_presets(mut self, presets: crate::service::presets::PresetService) -> Self {
        self.presets = Some(presets);
        self
    }

    /// Install the same creation receipt service used by Workspace metadata.
    #[must_use]
    pub fn with_creations(mut self, creations: model::creation::Creations) -> Self {
        self.creations = creations;
        self
    }

    /// Return the shared creation coordinator shared with this manager.
    #[must_use]
    pub(crate) fn creations(&self) -> model::creation::Creations {
        self.creations.clone()
    }

    /// Record every provider call of this manager's Agents in the host `ledger` instead of
    /// discarding them.
    ///
    /// Install it before creating or resuming sessions; live sessions keep the previous ledger.
    #[must_use]
    pub fn with_usage_ledger(mut self, ledger: Arc<SqliteUsageLedger>) -> Self {
        self.usage_ledger = ledger;
        self
    }

    /// [`Self::with_usage_ledger`] with any ledger, such as a test double.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn with_ledger(mut self, ledger: Arc<dyn UsageLedger>) -> Self {
        self.usage_ledger = ledger;
        self
    }

    /// Install durable display history before admitting requests or creating native sessions.
    #[must_use]
    pub fn with_timeline(mut self, timeline: crate::storage::timeline::Timeline) -> Self {
        self.timeline = Some(timeline);
        self
    }

    /// Keep discovered Provider catalog entries in the file at `path`, so the catalog answers
    /// with the models known before a restart while discovery runs. Install before requests.
    #[must_use]
    pub fn with_catalog_cache(mut self, path: std::path::PathBuf) -> Self {
        self.catalog = crate::service::provider_catalog::Catalog::persistent(path);
        self
    }

    /// Install the durable BTW side-question store (task09).
    #[must_use]
    pub fn with_side_store(mut self, store: crate::storage::side::SideStore) -> Self {
        self.side_store = Some(store);
        self
    }

    /// Install shared auxiliary generation; foreground sessions retain their own lifecycle.
    #[must_use]
    pub fn with_summary_generation(
        mut self,
        generator: Arc<dyn model::summary::SummaryGenerator>,
    ) -> Self {
        self.generated_titles.generator = Some(generator);
        self
    }

    /// Share workspace naming for workspaces created before their first Agent prompt arrives.
    #[must_use]
    pub fn with_workspace_names(
        mut self,
        names: Arc<dyn model::workspace::lifecycle::WorkspaceNaming>,
    ) -> Self {
        self.workspace_names = Some(names);
        self
    }

    /// Read Workspace placement so launches in a sandboxed Workspace receive write confinement.
    #[must_use]
    pub fn with_workspaces(
        mut self,
        workspaces: Arc<dyn model::workspace::registry::WorkspaceRegistry>,
    ) -> Self {
        self.workspaces = Some(workspaces);
        self
    }
}
