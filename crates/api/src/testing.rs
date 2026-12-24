//! Offline service set for tests of the API and of hosts that serve it.
//!
//! Every business service is built from file-backed stores under one root directory and from
//! stubs that never reach a native program, the network, or an operating-system PTY. Tests
//! replace the service they exercise and keep the rest of this set.

mod stubs;

use std::path::Path;
use std::sync::{Arc, Mutex};

use bot::mcp::Scopes;
use bot::ports::Executor;
use bot::service::Bots;
use browser::broker::Broker;
use filesystem::files::{local::LocalFiles, service::files::Files};
use filesystem::forge::local::{forge::LocalForge, github_projects::LocalGithubProjects};
use filesystem::forge::service::Forge;
use filesystem::git::local::provisioning::LocalDirectorySource;
use filesystem::git::local::worktrees::LocalManagedWorktrees;
use filesystem::git::local::{checkout::LocalCheckout, git_fetch::LocalGitFetch};
use filesystem::git::service::{checkout::Checkout, git_fetch::GitFetch};
use metadata::automation::local::LocalWorkspaceAutomation;
use metadata::automation::service::WorkspaceAutomation;
use metadata::daemon::service::{Daemon, DaemonRuntime};
use metadata::directory::service::directory::{Directory, DirectoryDependencies};
use metadata::directory::service::github_projects::GithubProjects;
use metadata::directory::service::workspace_names::WorkspaceNames;
use metadata::directory::service::workspace_state::WorkspaceState;
use metadata::labels::service::WorkspaceLabels;
use metadata::notepad::service::WorkspaceNotepads;
use metadata::push::service::PushTokens;
use metadata::worktrees::local::LocalDirectoryMeter;
use metadata::worktrees::service::storage::WorkspaceStorage;
use metadata::worktrees::service::workspace_recovery::WorkspaceRecovery;
use metadata::worktrees::service::worktrees::Worktrees;
use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;
use persistence::storage::bot::FileStore;
use persistence::storage::daemon_config::FileDaemonConfigStore;
use persistence::storage::project_config::LocalProjectConfigStore;
use persistence::storage::project_icon::LocalProjectIconStore;
use persistence::storage::registry::{FileBackedProjectRegistry, FileBackedWorkspaceRegistry};
use provider::mcp_servers::service::McpServers;
use provider::service::agent_execution::{AgentExecution, ExecutionDependencies};
use provider::service::agent_manager::AgentManager;
use provider::service::agent_runtime::AgentRuntimeDirectory;
use provider::service::workspace_attention::AgentWorkspaceAttention;
use provider::skills::local::LocalSkills;
use provider::skills::service::Skills;
use schedule::service::Schedules;
use terminal::service::Terminals;
use voice::service::Speech;

use crate::{Services, summary_source};

pub use stubs::{Idle, Pty, Silent};

/// The server id every offline service reports.
pub const SERVER_ID: &str = "test-server";

/// File-backed Project, Workspace and Agent registries shared by the offline services.
#[derive(Clone)]
pub struct Registries {
    /// Projects, in `projects.json`.
    pub projects: FileBackedProjectRegistry,
    /// Workspaces, in `workspaces.json`.
    pub workspaces: FileBackedWorkspaceRegistry,
    /// Agent runtime records, in `agents.json`.
    pub agents: FileBackedAgentRuntimeRegistry,
}

impl Registries {
    /// Registries stored in `data`, which must exist.
    #[must_use]
    pub fn new(data: &Path) -> Self {
        Self {
            projects: FileBackedProjectRegistry::new(data.join("projects.json")),
            workspaces: FileBackedWorkspaceRegistry::new(data.join("workspaces.json")),
            agents: FileBackedAgentRuntimeRegistry::new(data.join("agents.json")),
        }
    }
}

/// Every business service, stored under `root`, which need not exist.
///
/// Agents have no registered provider, Bot turns and schedules never run, terminals spawn
/// stub processes, and voice has no engines.
///
/// # Panics
///
/// When a store under `root` cannot be opened or a service worker cannot start.
#[must_use]
pub fn services(root: &Path) -> Services {
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    let registries = Registries::new(&data);
    services_with(root, &registries, directory(&data, &registries))
}

/// [`services`] over `registries`, with metadata answering from `directory`.
///
/// # Panics
///
/// When a store under `root` cannot be opened or a service worker cannot start.
#[must_use]
pub fn services_with(root: &Path, registries: &Registries, directory: Directory) -> Services {
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    let manager = AgentManager::new(Box::new(registries.agents.clone()));
    Services {
        bot: bots(
            Arc::new(FileStore::new(data.join("bots"))),
            registries,
            Arc::new(Idle),
            Scopes::new(),
        ),
        metadata: metadata(&data, registries, directory),
        filesystem: filesystem(root),
        provider: provider(root, registries, manager),
        schedule: schedules(&data),
        browser: Broker::default(),
        terminal: terminals(registries, Pty::default()),
        voice: Speech::new(None, None, None),
        wait_observer: None,
    }
}

/// The Project and Workspace directory over `registries`, with icons under `data`.
#[must_use]
pub fn directory(data: &Path, registries: &Registries) -> Directory {
    Directory::new(DirectoryDependencies {
        projects: Box::new(registries.projects.clone()),
        workspaces: Box::new(registries.workspaces.clone()),
        source: Box::new(LocalDirectorySource),
        config_store: Box::new(LocalProjectConfigStore),
        icon_store: Box::new(LocalProjectIconStore::new(data.join("icons"), data)),
        server_id: SERVER_ID.into(),
    })
}

/// Metadata over `directory`, with every other store under `data` and no summary generator.
///
/// # Panics
///
/// When a store under `data` cannot be opened.
#[must_use]
pub fn metadata(data: &Path, registries: &Registries, directory: Directory) -> metadata::Service {
    let managed = data.join("worktrees");
    let worktrees = || {
        Box::new(LocalManagedWorktrees::new(
            managed.clone(),
            Arc::new(LocalForge::new()),
        ))
    };
    metadata::Service::new(metadata::Dependencies {
        push_tokens: PushTokens::open(
            Box::new(persistence::storage::push::FileTokenStore::new(
                data.join("push-tokens.json"),
            )),
            0,
        )
        .unwrap(),
        daemon: Daemon::new(
            DaemonRuntime {
                server_id: SERVER_ID.to_owned(),
                version: None,
                pid: std::process::id(),
                executable: "ait-server".to_owned(),
                started_at: None,
                listen: "127.0.0.1:7316".to_owned(),
            },
            Box::new(FileDaemonConfigStore::with_defaults(
                data.join("config.json"),
            )),
        ),
        github_projects: GithubProjects::new(
            directory.clone(),
            Box::new(LocalGithubProjects::new()),
        ),
        directory,
        workspace_labels: WorkspaceLabels::new(Box::new(
            persistence::storage::workspace_labels::FileWorkspaceLabelStore::new(
                data,
                registries.workspaces.clone(),
            ),
        ))
        .unwrap(),
        workspace_notepads: WorkspaceNotepads::new(
            Arc::new(persistence::storage::notepad::FileNotepadStore::new(
                data.join("notepads"),
            )),
            Box::new(registries.workspaces.clone()),
        ),
        workspace_automation: Arc::new(Mutex::new(WorkspaceAutomation::new(
            Box::new(registries.workspaces.clone()),
            Box::new(LocalWorkspaceAutomation::new(Arc::new(
                LocalProjectConfigStore,
            ))),
        ))),
        workspace_state: WorkspaceState::new(
            Box::new(AgentWorkspaceAttention::new(Box::new(
                registries.agents.clone(),
            ))),
            Box::new(registries.workspaces.clone()),
        ),
        workspace_names: WorkspaceNames::new(
            Arc::new(registries.workspaces.clone()),
            summary_source(Arc::new(Silent)),
            Arc::new(LocalCheckout::new(managed.clone())),
        ),
        worktrees: Arc::new(Mutex::new(Worktrees::new(
            Box::new(registries.projects.clone()),
            Box::new(registries.workspaces.clone()),
            worktrees(),
            SERVER_ID.to_owned(),
        ))),
        workspace_storage: WorkspaceStorage::new(
            Box::new(registries.workspaces.clone()),
            worktrees(),
            Arc::new(LocalDirectoryMeter::default()),
        ),
        workspace_recovery: WorkspaceRecovery::new(
            Box::new(registries.workspaces.clone()),
            Box::new(registries.projects.clone()),
            worktrees(),
        ),
    })
}

/// Files, Git and Forge rooted at `root`, with managed worktrees under `root/worktrees`.
#[must_use]
pub fn filesystem(root: &Path) -> filesystem::Service {
    filesystem::Service::new(filesystem::Dependencies {
        checkout: Checkout::new(Box::new(LocalCheckout::new(root.join("worktrees")))),
        forge: Forge::new(Box::new(LocalForge::new())),
        files: Files::new(Box::new(LocalFiles::new(
            root.to_owned(),
            &root.join("data"),
        ))),
        git_fetch: GitFetch::new(Arc::new(LocalGitFetch::new(root.join("worktrees")))),
    })
}

/// The provider service running `manager`'s Agents over `registries`, with skills under
/// `root/skills` and no summary generator.
///
/// # Panics
///
/// When the execution worker cannot start or the skill directories cannot be created.
#[must_use]
pub fn provider(root: &Path, registries: &Registries, manager: AgentManager) -> provider::Service {
    let execution = AgentExecution::spawn(ExecutionDependencies {
        manager,
        directory: AgentRuntimeDirectory::new(
            Box::new(registries.agents.clone()),
            Box::new(registries.workspaces.clone()),
            Box::new(registries.projects.clone()),
        ),
        registry: Box::new(registries.agents.clone()),
        workspaces: Box::new(registries.workspaces.clone()),
        projects: Box::new(registries.projects.clone()),
        import_directory: None,
        workspace_automation: None,
        lifetime: Arc::new(()),
    })
    .unwrap();
    let skills = root.join("skills");
    let targets = ["a", "b", "c"].map(|name| skills.join(name));
    provider::Service::new(provider::Dependencies {
        mcp_servers: McpServers::new(Vec::new(), root),
        skills: Skills::new(Box::new(
            LocalSkills::new(&skills.join("source"), &targets, &skills.join("state")).unwrap(),
        )),
        execution,
        summary_generator: Arc::new(Silent),
    })
}

/// Workspace Bots kept in `store`, whose turns `executor` runs; credentials and worktrees are
/// unavailable.
///
/// # Panics
///
/// When the Bot worker cannot start.
#[must_use]
pub fn bots(
    store: Arc<dyn model::bot::Store>,
    registries: &Registries,
    executor: Arc<dyn Executor>,
    scopes: Arc<Scopes>,
) -> Bots {
    Bots::spawn(bot::service::Dependencies {
        store,
        workspaces: Arc::new(registries.workspaces.clone()),
        projects: Arc::new(registries.projects.clone()),
        executor,
        credentials: Arc::new(Idle),
        scopes,
        image_directory: None,
        worktrees: Arc::new(Idle),
    })
    .unwrap()
}

/// Schedules stored in `data/schedules.json` that never run.
///
/// `data` is created if absent and canonicalized so platforms whose temporary directory sits
/// behind a symlink (such as `/var` on macOS) satisfy the schedule store's symlink check on
/// `schedules.json` without weakening it.
///
/// # Panics
///
/// When `data` cannot be created or canonicalized, or the schedule worker cannot start.
#[must_use]
pub fn schedules(data: &Path) -> Schedules {
    std::fs::create_dir_all(data).unwrap();
    let data = data.canonicalize().unwrap();
    Schedules::spawn(
        Box::new(persistence::storage::schedule::FileStore::new(
            data.join("schedules.json"),
        )),
        Arc::new(Idle),
    )
    .unwrap()
}

/// Terminals in `registries`' Workspaces, spawning `pty`'s stub processes.
#[must_use]
pub fn terminals(registries: &Registries, pty: Pty) -> Terminals {
    Terminals::new(
        Box::new(registries.workspaces.clone()),
        Box::new(registries.projects.clone()),
        Box::new(pty),
    )
}

#[cfg(test)]
mod tests;
