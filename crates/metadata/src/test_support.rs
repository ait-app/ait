//! Complete offline dispatch state for crate tests.
//!
//! Every service is built from file-backed stores under one root and from [`Offline`], which
//! never touches Git, the network, or another crate's runtime. Tests replace the service they
//! exercise and keep the rest.

use std::path::Path;
use std::sync::{Arc, Mutex};

use domain::workspace::attention::WorkspaceStateError;
use domain::workspace::provisioning::{
    Checkout, DirectorySourceError, GithubCloneProgress, GithubProjectsError, GithubRepository,
};
use domain::workspace::worktrees::{
    AppliedDirectory, ArchivedWorktreeRestore, CreatedIsolatedDirectory, CreatedManagedWorktree,
    DirectoryGit, IsolatedDirectoryCreate, ManagedWorktreeCreate, ManagedWorktreeInfo,
    OwnedSuperWorkspace, OwnedWorktree, SuperWorkspaceSlot, WorkspaceRecoveryRuntimeError,
    WorktreeError,
};
use model::Runtime;
use model::workspace::attention::{WorkspaceAttention, WorkspaceAttentionScan};
use model::workspace::provisioning::{DirectorySource, GithubProjectsRuntime};
use model::workspace::worktrees::{ManagedWorktrees, WorkspaceRecoveryRuntime};
use persistence::storage::daemon_config::FileDaemonConfigStore;
use persistence::storage::notepad::FileNotepadStore;
use persistence::storage::project_config::LocalProjectConfigStore;
use persistence::storage::project_icon::LocalProjectIconStore;
use persistence::storage::push::FileTokenStore;
use persistence::storage::registry::{FileBackedProjectRegistry, FileBackedWorkspaceRegistry};
use persistence::storage::workspace_labels::FileWorkspaceLabelStore;

use crate::automation::local::LocalWorkspaceAutomation;
use crate::automation::service::WorkspaceAutomation;
use crate::daemon::service::{Daemon, DaemonRuntime};
use crate::directory::service::directory::{Directory, DirectoryDependencies};
use crate::directory::service::github_projects::GithubProjects;
use crate::directory::service::workspace_state::WorkspaceState;
use crate::dispatch::State;
use crate::labels::service::WorkspaceLabels;
use crate::notepad::service::WorkspaceNotepads;
use crate::push::service::PushTokens;
use crate::worktrees::local::LocalDirectoryMeter;
use crate::worktrees::service::storage::WorkspaceStorage;
use crate::worktrees::service::workspace_recovery::WorkspaceRecovery;
use crate::worktrees::service::worktrees::Worktrees;

const SERVER_ID: &str = "test-server";

/// Dispatch state over `runtime` with every service stored under `root`.
/// Panics when a store under `root` cannot be opened.
pub(crate) fn state(root: &Path, runtime: Arc<Runtime>) -> State {
    let projects = FileBackedProjectRegistry::new(root.join("projects.json"));
    let workspaces = FileBackedWorkspaceRegistry::new(root.join("workspaces.json"));
    let directory = Directory::new(DirectoryDependencies {
        projects: Box::new(projects.clone()),
        workspaces: Box::new(workspaces.clone()),
        source: Box::new(Offline),
        config_store: Box::new(LocalProjectConfigStore),
        icon_store: Box::new(LocalProjectIconStore::new(root.join("icons"), root)),
        server_id: SERVER_ID.to_owned(),
    });
    State {
        push_tokens: Arc::new(Mutex::new(
            PushTokens::open(
                Box::new(FileTokenStore::new(root.join("push-tokens.json"))),
                0,
            )
            .unwrap(),
        )),
        runtime,
        daemon: Arc::new(Daemon::new(
            DaemonRuntime {
                server_id: SERVER_ID.to_owned(),
                version: None,
                pid: std::process::id(),
                executable: "ait-server".to_owned(),
                started_at: None,
                listen: "127.0.0.1:7316".to_owned(),
            },
            Box::new(FileDaemonConfigStore::with_defaults(
                root.join("config.json"),
            )),
        )),
        github_projects: Arc::new(Mutex::new(GithubProjects::new(
            directory.clone(),
            Box::new(Offline),
        ))),
        directory: Arc::new(Mutex::new(directory)),
        workspace_labels: Arc::new(Mutex::new(
            WorkspaceLabels::new(Box::new(FileWorkspaceLabelStore::new(
                root,
                workspaces.clone(),
            )))
            .unwrap(),
        )),
        workspace_notepads: Arc::new(Mutex::new(WorkspaceNotepads::new(
            Arc::new(FileNotepadStore::new(root.join("notepads"))),
            Box::new(workspaces.clone()),
        ))),
        workspace_automation: Arc::new(Mutex::new(WorkspaceAutomation::new(
            Box::new(workspaces.clone()),
            Box::new(LocalWorkspaceAutomation::new(Arc::new(
                LocalProjectConfigStore,
            ))),
        ))),
        workspace_state: Arc::new(Mutex::new(WorkspaceState::new(
            Box::new(Offline),
            Box::new(workspaces.clone()),
        ))),
        worktrees: Arc::new(Mutex::new(Worktrees::new(
            Box::new(projects.clone()),
            Box::new(workspaces.clone()),
            Box::new(Offline),
            SERVER_ID.to_owned(),
        ))),
        workspace_storage: Arc::new(WorkspaceStorage::new(
            Box::new(workspaces.clone()),
            Box::new(Offline),
            Arc::new(LocalDirectoryMeter::default()),
        )),
        workspace_recovery: Arc::new(Mutex::new(WorkspaceRecovery::new(
            Box::new(workspaces),
            Box::new(projects),
            Box::new(Offline),
        ))),
        creations: model::creation::Creations::default(),
        session_events: model::session::SessionEvents::default(),
    }
}

/// Ports whose every operation is unavailable.
#[derive(Debug)]
struct Offline;

fn unavailable() -> WorktreeError {
    WorktreeError::Io("offline".to_owned())
}

impl ManagedWorktrees for Offline {
    fn prepare_directory(&self, _: &str, _: &DirectoryGit) -> Result<(), WorktreeError> {
        Err(unavailable())
    }

    fn list(&self, _: &str) -> Result<Vec<ManagedWorktreeInfo>, WorktreeError> {
        Err(unavailable())
    }

    fn repository_root(&self, _: &str) -> Result<String, WorktreeError> {
        Err(unavailable())
    }

    fn create(&self, _: &ManagedWorktreeCreate) -> Result<CreatedManagedWorktree, WorktreeError> {
        Err(unavailable())
    }

    fn isolated_source(&self, _: &str) -> Result<Option<String>, WorktreeError> {
        Err(unavailable())
    }

    fn create_isolated_directory(
        &self,
        _: &IsolatedDirectoryCreate,
    ) -> Result<CreatedIsolatedDirectory, WorktreeError> {
        Err(unavailable())
    }

    fn apply_isolated_directory(
        &self,
        _: &str,
        _: bool,
    ) -> Result<AppliedDirectory, WorktreeError> {
        Err(unavailable())
    }

    fn super_project_root(&self) -> Result<String, WorktreeError> {
        Err(unavailable())
    }

    fn create_super_directory(&self, _: &str, _: &[String]) -> Result<String, WorktreeError> {
        Err(unavailable())
    }

    fn create_member(
        &self,
        _: &ManagedWorktreeCreate,
        _: &SuperWorkspaceSlot,
    ) -> Result<CreatedManagedWorktree, WorktreeError> {
        Err(unavailable())
    }

    fn discard_branch(&self, _: &str, _: &str) -> Result<(), WorktreeError> {
        Err(unavailable())
    }

    fn remove_member(&self, _: &SuperWorkspaceSlot, _: &str) -> Result<(), WorktreeError> {
        Err(unavailable())
    }

    fn has_local_branch(&self, _: &str, _: &str) -> bool {
        false
    }

    fn remove_super_directory(&self, _: &OwnedSuperWorkspace) -> Result<(), WorktreeError> {
        Err(unavailable())
    }

    fn owned(&self, _: &str) -> Result<OwnedWorktree, WorktreeError> {
        Err(unavailable())
    }

    fn path_for_slug(&self, _: &str, _: &str) -> Result<String, WorktreeError> {
        Err(unavailable())
    }

    fn contains(&self, _: &str, _: &str) -> bool {
        false
    }

    fn remove(&self, _: &OwnedWorktree) -> Result<(), WorktreeError> {
        Err(unavailable())
    }
}

impl WorkspaceRecoveryRuntime for Offline {
    fn is_directory(&self, _: &str) -> bool {
        false
    }

    fn restore_worktree(
        &self,
        _: &ArchivedWorktreeRestore,
    ) -> Result<(), WorkspaceRecoveryRuntimeError> {
        Err(WorkspaceRecoveryRuntimeError::Io("offline".to_owned()))
    }
}

impl WorkspaceAttention for Offline {
    fn scan(&self) -> Result<Box<dyn WorkspaceAttentionScan + '_>, WorkspaceStateError> {
        Err(WorkspaceStateError::AgentRegistry)
    }

    fn mark_unread(&self, _: &str, _: &str) -> Result<String, WorkspaceStateError> {
        Err(WorkspaceStateError::AgentRegistry)
    }
}

impl GithubProjectsRuntime for Offline {
    fn search_repositories(
        &self,
        _: &str,
        _: usize,
    ) -> Result<Vec<GithubRepository>, GithubProjectsError> {
        Err(GithubProjectsError::CliMissing)
    }

    fn checkout_path(&self, _: &str, _: &str) -> Result<String, GithubProjectsError> {
        Err(GithubProjectsError::CliMissing)
    }

    fn clone_repository(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: &mut dyn FnMut(GithubCloneProgress),
    ) -> Result<String, GithubProjectsError> {
        Err(GithubProjectsError::CliMissing)
    }
}

impl DirectorySource for Offline {
    fn inspect(&self, _: &str) -> Result<Checkout, DirectorySourceError> {
        Err(DirectorySourceError::Io)
    }

    fn create_child(&self, _: &str, _: &str) -> Result<String, DirectorySourceError> {
        Err(DirectorySourceError::Io)
    }

    fn remove_empty(&self, _: &str) -> Result<(), DirectorySourceError> {
        Err(DirectorySourceError::Io)
    }

    fn equivalent(&self, left: &str, right: &str) -> bool {
        left == right
    }

    fn same_repository(&self, _: &str, _: &str) -> bool {
        false
    }

    fn canonical(&self, path: &str) -> Result<String, DirectorySourceError> {
        Ok(path.to_owned())
    }
}
