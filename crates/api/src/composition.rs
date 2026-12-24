//! Transport composition of complete crate-level services into independently scoped request state.

use std::sync::{Arc, Mutex};

use filesystem::files::service::files::Files;
use filesystem::forge::service::Forge;
use filesystem::git::service::checkout::Checkout;
use metadata::automation::service::WorkspaceAutomation;
use metadata::daemon::service::Daemon;
use metadata::directory::service::{
    directory::Directory, github_projects::GithubProjects, workspace_state::WorkspaceState,
};
use metadata::labels::service::WorkspaceLabels;
use metadata::notepad::service::WorkspaceNotepads;
use metadata::worktrees::service::{
    storage::WorkspaceStorage, workspace_recovery::WorkspaceRecovery, worktrees::Worktrees,
};
use provider::service::agent_execution::AgentExecution;

use crate::Services;

/// Internal transport handles, split from the complete crate services.
pub(super) struct Parts {
    /// Workspace Bots, owned channels and private conversations.
    pub(super) bots: bot::service::Bots,
    /// Bounded model-backed wording generation shared by title and Git use cases.
    pub(super) summary_source: Arc<dyn model::summary::SummarySource>,
    /// First-prompt workspace naming with independently drained background work.
    pub(super) workspace_names: metadata::directory::service::workspace_names::WorkspaceNames,
    /// Persistent timed Agent executions.
    pub(super) schedules: schedule::service::Schedules,
    /// Connection-owned browser automation broker.
    pub(super) browser: browser::broker::Broker,
    /// Orchestration skill selection and installation.
    pub(super) skills: provider::skills::service::Skills,
    pub(super) mcp_servers: provider::mcp_servers::service::McpServers,
    /// Durable push registration and lease renewal.
    pub(super) push_tokens: metadata::push::service::PushTokens,
    /// Connection-owned voice and dictation with independently selected speech engines.
    pub(super) speech: voice::service::Speech,
    /// Local PTY terminal lifecycle, input, capture, and streaming.
    pub(super) terminals: terminal::service::Terminals,
    /// Native Provider execution and coordinated Agent runtime metadata.
    pub(super) agent_execution: AgentExecution,
    /// Archived Workspace recovery.
    pub(super) workspace_recovery: WorkspaceRecovery,
    /// Disk usage of Workspace directories.
    pub(super) workspace_storage: WorkspaceStorage,
    /// GitHub repository discovery and Project cloning.
    pub(super) github_projects: GithubProjects,
    /// Git checkout status, diff, refresh, and history use cases.
    pub(super) checkout: Checkout,
    /// Background origin fetches for actively observed workspace repositories.
    pub(super) git_fetch: filesystem::git::service::git_fetch::GitFetch,
    /// Daemon status, mutable configuration, diagnostics, and update boundary.
    pub(super) daemon: Daemon,
    /// Project and workspace registries.
    pub(super) directory: Directory,
    /// Forge search and pull request use cases.
    pub(super) forge: Forge,
    /// Scoped filesystem, upload, and download operations.
    pub(super) files: Files,
    /// Workspace label catalog, assignment, and subscription use cases.
    pub(super) workspace_labels: WorkspaceLabels,
    /// Notes shared by the Agents of one Workspace.
    pub(super) workspace_notepads: WorkspaceNotepads,
    /// Workspace setup and configured script runtime.
    pub(super) workspace_automation: Arc<Mutex<WorkspaceAutomation>>,
    /// Workspace attention and archived-placement recovery use cases.
    pub(super) workspace_state: WorkspaceState,
    /// Managed Git worktree lifecycle use cases.
    pub(super) worktrees: Arc<Mutex<Worktrees>>,
    /// Receives what waiting Agents read of the Agents they wait on.
    pub(super) wait_observer: Option<Arc<dyn model::agent_wait::WaitObserver>>,
}

impl From<Services> for Parts {
    fn from(services: Services) -> Self {
        let metadata = services.metadata.into_dependencies();
        let filesystem = services.filesystem.into_dependencies();
        let provider = services.provider.into_dependencies();
        Self {
            bots: services.bot,
            summary_source: summary_source(provider.summary_generator),
            workspace_names: metadata.workspace_names,
            schedules: services.schedule,
            browser: services.browser,
            skills: provider.skills,
            mcp_servers: provider.mcp_servers,
            push_tokens: metadata.push_tokens,
            speech: services.voice,
            terminals: services.terminal,
            agent_execution: provider.execution,
            workspace_recovery: metadata.workspace_recovery,
            workspace_storage: metadata.workspace_storage,
            github_projects: metadata.github_projects,
            checkout: filesystem.checkout,
            git_fetch: filesystem.git_fetch,
            daemon: metadata.daemon,
            directory: metadata.directory,
            forge: filesystem.forge,
            files: filesystem.files,
            workspace_labels: metadata.workspace_labels,
            workspace_notepads: metadata.workspace_notepads,
            workspace_automation: metadata.workspace_automation,
            workspace_state: metadata.workspace_state,
            worktrees: metadata.worktrees,
            wait_observer: services.wait_observer,
        }
    }
}

/// Adapt a provider-owned generator to the Workspace and Git summary consumption port.
///
/// `generator` is the shared provider instance. Returns a source that forwards requests and
/// shutdown directly, without adding a queue, worker, cache, or independent lifetime.
#[must_use]
pub fn summary_source(
    generator: Arc<dyn model::summary::SummaryGenerator>,
) -> Arc<dyn model::summary::SummarySource> {
    Arc::new(SummarySource(generator))
}

#[derive(Debug)]
struct SummarySource(Arc<dyn model::summary::SummaryGenerator>);

#[async_trait::async_trait]
impl model::summary::SummarySource for SummarySource {
    async fn generate(
        &self,
        request: domain::summary::SummaryRequest,
    ) -> Result<serde_json::Value, domain::summary::SummaryError> {
        self.0.generate(request).await
    }
    fn shutdown(&self) {
        self.0.shutdown();
    }
}

#[cfg(test)]
mod tests;
