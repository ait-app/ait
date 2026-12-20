//! Shared fixtures for tests that need real workspaces and share settings.

use std::net::SocketAddr;
use std::sync::Arc;

use domain::workspace::records::PersistedWorkspaceRecord;
use domain::workspace::registry::{WorkspaceMutationContext, generate_workspace_id};
use filesystem::git::local::provisioning::LocalDirectorySource;
use metadata::directory::service::directory::{Directory, DirectoryDependencies};
use metadata::notepad::service::WorkspaceNotepads;
use model::share::{Accepted, Outcome, ResourceKind, Visitor};
use model::workspace::registry::WorkspaceRegistry;
use persistence::storage::notepad::FileNotepadStore;
use persistence::storage::project_config::LocalProjectConfigStore;
use persistence::storage::project_icon::LocalProjectIconStore;
use persistence::storage::registry::{FileBackedProjectRegistry, FileBackedWorkspaceRegistry};
use serde_json::json;
use uuid::Uuid;

use crate::{Api, Services};

pub(crate) const TOKEN: &str = "in-process-test-token-at-least-32-characters";

/// An API whose directory holds two projects in separate directories and whose notepad files
/// are kept under `notepads` in the fixture root. The shared project
/// owns the `shared` workspace at its root and a `sibling` workspace outside its root, the
/// way managed worktrees live; the other project owns the `other` workspace.
pub(crate) struct Workspaces {
    pub(crate) root: tempfile::TempDir,
    pub(crate) api: Api,
    pub(crate) shared: String,
    pub(crate) sibling: String,
    pub(crate) other: String,
    pub(crate) project: String,
    pub(crate) other_project: String,
    pub(crate) group: Uuid,
    /// The directory's own registry handle, for records no creation path writes in a test.
    registry: FileBackedWorkspaceRegistry,
}

impl Workspaces {
    /// Build the API for `address` with a shared project and an unrelated project.
    pub(crate) fn new(address: SocketAddr) -> Self {
        let root = tempfile::tempdir().unwrap();
        for name in ["shared", "sibling", "other", "registry"] {
            std::fs::create_dir(root.path().join(name)).unwrap();
        }
        let registry = root.path().join("registry");
        let workspaces = FileBackedWorkspaceRegistry::new(registry.join("workspaces.json"));
        let directory = Directory::new(DirectoryDependencies {
            projects: Box::new(FileBackedProjectRegistry::new(
                registry.join("projects.json"),
            )),
            workspaces: Box::new(workspaces.clone()),
            source: Box::new(LocalDirectorySource),
            config_store: Box::new(LocalProjectConfigStore),
            icon_store: Box::new(LocalProjectIconStore::new(
                registry.join("icons"),
                &registry,
            )),
            server_id: "test-server".into(),
        });
        // Register canonical paths so macOS temp directories under the `/var` symlink match.
        let base = root.path().canonicalize().unwrap();
        let path = |name: &str| base.join(name).to_str().unwrap().to_owned();
        let open = |name: &str| {
            directory
                .open_workspace(&path(name), "2026-10-30T00:00:00Z")
                .unwrap()
        };
        let (shared, other) = (open("shared"), open("other"));
        // Creation refuses a directory outside the project root and its repository, so the
        // record a managed worktree would leave is written directly.
        let sibling = PersistedWorkspaceRecord {
            workspace_id: generate_workspace_id().unwrap(),
            cwd: path("sibling"),
            display_name: "sibling".to_owned(),
            ..shared.clone()
        };
        workspaces
            .upsert(&sibling, WorkspaceMutationContext::default())
            .unwrap();
        let mut api = Api::new(
            address,
            "test-server".into(),
            "instance".into(),
            TOKEN.into(),
            Services::default(),
        )
        .unwrap();
        let state = Arc::get_mut(&mut api.shared).unwrap();
        let metadata = Arc::get_mut(&mut state.metadata).unwrap();
        metadata.directory = Some(crate::shared_service(directory));
        metadata.workspace_notepads = Some(crate::shared_service(WorkspaceNotepads::new(
            Arc::new(FileNotepadStore::new(root.path().join("notepads"))),
            Box::new(FileBackedWorkspaceRegistry::new(
                registry.join("workspaces.json"),
            )),
        )));
        Self {
            root,
            api,
            shared: shared.workspace_id,
            sibling: sibling.workspace_id,
            other: other.workspace_id,
            project: shared.project_id,
            other_project: other.project_id,
            group: Uuid::new_v4(),
            registry: workspaces,
        }
    }

    /// Rewrite the stored record of workspace `id` with `update`.
    pub(crate) fn update_workspace(
        &self,
        id: &str,
        update: &dyn Fn(&PersistedWorkspaceRecord) -> PersistedWorkspaceRecord,
    ) {
        self.registry.update(id, update).unwrap().unwrap();
    }

    /// Canonical directory of `name` below the fixture root.
    pub(crate) fn path(&self, name: &str) -> std::path::PathBuf {
        self.root.path().join(name).canonicalize().unwrap()
    }

    /// Canonical directory of the shared workspace and root of the shared project.
    pub(crate) fn shared_path(&self) -> std::path::PathBuf {
        self.path("shared")
    }

    /// Archive workspace `id` directly in the directory.
    pub(crate) fn archive(&self, id: &str) {
        self.api
            .shared
            .metadata
            .directory
            .as_ref()
            .unwrap()
            .lock()
            .unwrap()
            .archive_workspace(id, "2026-10-30T01:00:00Z")
            .unwrap();
    }

    /// Configure a group-wide share of the shared workspace and accept it.
    pub(crate) async fn accept_share(&self) -> Visitor {
        self.accept(ResourceKind::Workspace, &self.shared).await
    }

    /// Configure a group-wide share of `kind` and `key` and accept it.
    pub(crate) async fn accept(&self, kind: ResourceKind, key: &str) -> Visitor {
        let request = serde_json::from_value(json!({
            "resourceKind": kind,
            "resourceKey": key,
            "groupId": self.group,
            "permission": "operate",
            "audience": "group",
        }))
        .unwrap();
        let stored = self.api.shared.shares.set(request).await.unwrap();
        let setting_id = serde_json::from_value(stored["share"]["settingId"].clone()).unwrap();
        let share_id = Uuid::new_v4();
        self.api.share_book().apply(Outcome {
            revision: 1,
            accepted: vec![Accepted {
                share_id,
                resource_kind: kind,
                resource_key: key.to_owned(),
                group_id: Some(self.group),
                setting_id,
                missing_recipients: Vec::new(),
            }],
            rejected: Vec::new(),
            denied: Vec::new(),
            groups: Vec::new(),
        });
        Visitor {
            user_id: Uuid::new_v4(),
            display_name: Some("Guest".into()),
            owner_id: None,
            client: None,
            username: None,
            group_id: Some(self.group),
            share_id,
            resource_kind: kind,
            resource_key: key.to_owned(),
            permission: model::share::ShareRole::Operate,
        }
    }
}

/// An unassigned-port-free address for in-process APIs that never listen.
pub(crate) fn address() -> SocketAddr {
    "127.0.0.1:7316".parse().unwrap()
}

/// A Bot service over one Workspace (`wks_0123456789abcdef`, titled `workspace`) in
/// `root`, whose provider answers every turn with `Bot answer`.
pub(crate) mod bots {
    use std::sync::Arc;

    use ::bot::ports::{Credentials, Executor};
    use ::bot::service::{Bots, Dependencies};
    use domain::bot::AgentOwner;
    use model::workspace::registry::{ProjectRegistry, WorkspaceRegistry};
    use model::workspace::worktrees::WorktreeProvisioning;
    use persistence::storage::bot::FileStore;
    use persistence::storage::registry::{FileBackedProjectRegistry, FileBackedWorkspaceRegistry};
    use provider::service::bot_execution::Action;
    use secrecy::SecretString;
    use serde_json::{Value, json};

    /// Workspace of the Bot fixture.
    pub(crate) const WORKSPACE: &str = "wks_0123456789abcdef";

    #[derive(Debug)]
    struct Native;
    #[async_trait::async_trait]
    impl Executor for Native {
        async fn execute(&self, _: AgentOwner, action: Action) -> Result<Value, model::ErrorCode> {
            Ok(match action {
                Action::Create { .. } => {
                    json!({"created":true,"instructionDelivery":"system_prompt"})
                }
                _ => json!({"status":"idle","lastMessage":"Bot answer"}),
            })
        }
    }
    impl Credentials for Native {
        fn resolve(&self, _: &str) -> Result<SecretString, model::ErrorCode> {
            Err(model::ErrorCode::BotIo)
        }
    }
    impl WorktreeProvisioning for Native {
        fn prepare_directory(
            &self,
            _: &str,
            _: &domain::workspace::worktrees::DirectoryGit,
        ) -> Result<(), domain::workspace::worktrees::WorktreeCreationError> {
            Err(worktree_unavailable())
        }
        fn archive(
            &self,
            _: &str,
            _: &str,
        ) -> Result<(), domain::workspace::worktrees::WorktreeCreationError> {
            Err(worktree_unavailable())
        }
        fn create(
            &self,
            _: &domain::workspace::worktrees::WorktreeCreation,
            _: &str,
        ) -> Result<
            domain::workspace::worktrees::CreatedWorktreeWorkspace,
            domain::workspace::worktrees::WorktreeCreationError,
        > {
            Err(worktree_unavailable())
        }
    }
    fn worktree_unavailable() -> domain::workspace::worktrees::WorktreeCreationError {
        domain::workspace::worktrees::WorktreeCreationError {
            code: "test_unavailable",
            message: "Worktrees are unavailable in this fixture".to_owned(),
        }
    }

    pub(crate) fn service(root: &std::path::Path) -> Bots {
        let projects = FileBackedProjectRegistry::new(root.join("projects.json"));
        let workspaces = FileBackedWorkspaceRegistry::new(root.join("workspaces.json"));
        let cwd = root.to_str().unwrap();
        projects.upsert(&serde_json::from_value(json!({"projectId":"project-1","rootPath":cwd,"kind":"non_git","displayName":"project","createdAt":"2026-10-12T00:00:00Z","updatedAt":"2026-10-12T00:00:00Z","archivedAt":null})).unwrap()).unwrap();
        workspaces.upsert(&serde_json::from_value(json!({"workspaceId":WORKSPACE,"projectId":"project-1","cwd":cwd,"kind":"local_checkout","displayName":"workspace","createdAt":"2026-10-12T00:00:00Z","updatedAt":"2026-10-12T00:00:00Z","archivedAt":null})).unwrap(),domain::workspace::registry::WorkspaceMutationContext::default()).unwrap();
        Bots::spawn(Dependencies {
            store: Arc::new(FileStore::new(root.join("bots"))),
            workspaces: Arc::new(workspaces),
            projects: Arc::new(projects),
            executor: Arc::new(Native),
            credentials: Arc::new(Native),
            scopes: ::bot::mcp::Scopes::new(),
            image_directory: None,
            worktrees: Arc::new(Native),
        })
        .unwrap()
    }
}

impl Api {
    /// Reach the account's sibling Hosts through `peers` instead of the Hub link, for
    /// `host_list` and calls routed with `hostId`. Configure before sharing or serving the API.
    pub(crate) fn with_peers(mut self, peers: Arc<dyn model::peer::Peers>) -> Self {
        Arc::get_mut(&mut self.shared)
            .expect("peers are replaced before the API is shared")
            .peers = peers;
        self
    }
}
