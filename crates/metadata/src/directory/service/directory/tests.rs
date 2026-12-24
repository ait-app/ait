use std::sync::{Arc, Mutex};

use domain::storage::project::{
    ProjectConfigDocument, ProjectConfigRevision as StoreConfigRevision, ProjectConfigStoreError,
    ProjectConfigWrite, ProjectIcon, ProjectIconStoreError,
};
use domain::workspace::provisioning::{Checkout, DirectorySourceError};
use domain::workspace::records::{
    PersistedProjectKind, PersistedProjectRecord, PersistedWorkspaceKind, PersistedWorkspaceRecord,
};
use domain::workspace::registry::{
    ActiveProjectInput, ProjectMutation, RegistryError, WorkspaceArchiveContext, WorkspaceMutation,
    WorkspaceMutationContext,
};
use domain::workspace::sandbox::WorkspaceSandbox;
use model::storage::project::{ProjectConfigStore, ProjectIconStore};
use model::workspace::provisioning::DirectorySource;
use model::workspace::registry::{
    MutationListener, MutationSubscription, ProjectRegistry, WorkspaceRegistry,
};

use super::{Directory, DirectoryDependencies, DirectoryError};

mod git_observation;
mod paseo;
mod paseo_api;
mod rpc_failures;
mod runtime;
mod super_workspace;
mod synchronization;
mod target;
mod wire_budgets;

#[test]
fn committed_registry_mutations_wake_directory_and_publish_project_updates() {
    use persistence::storage::registry::{FileBackedProjectRegistry, FileBackedWorkspaceRegistry};

    let root = tempfile::tempdir().expect("registry root");
    let projects = FileBackedProjectRegistry::new(root.path().join("projects.json"));
    let workspaces = FileBackedWorkspaceRegistry::new(root.path().join("workspaces.json"));
    let changes = model::changes::Changes::default();
    let mut receiver = changes.subscribe();
    let mutations = Arc::new(Mutex::new(Vec::new()));
    let capture = mutations.clone();
    let workspace_mutations = Arc::new(Mutex::new(Vec::new()));
    let workspace_capture = workspace_mutations.clone();
    let _directory = Directory::new(DirectoryDependencies {
        projects: Box::new(projects.clone()),
        workspaces: Box::new(workspaces.clone()),
        source: Box::<Source>::default(),
        config_store: Box::<ConfigStore>::default(),
        icon_store: Box::<IconStore>::default(),
        server_id: "server-test".to_owned(),
    })
    .with_changes(changes)
    .with_project_updates(Arc::new(move |mutation| {
        capture
            .lock()
            .expect("project updates")
            .push(mutation.clone());
    }))
    .with_workspace_updates(Arc::new(move |mutation| {
        workspace_capture
            .lock()
            .expect("workspace updates")
            .push(mutation.clone());
    }));

    projects.upsert(&project()).expect("project commit");
    assert!(receiver.has_changed().expect("project wake"));
    receiver.borrow_and_update();
    assert_eq!(
        mutations.lock().unwrap()[0].kind,
        domain::workspace::registry::MutationKind::Upsert
    );
    projects.remove("prj_a").expect("project removal");
    assert_eq!(
        mutations.lock().unwrap()[1].kind,
        domain::workspace::registry::MutationKind::Remove
    );
    assert!(receiver.has_changed().expect("project removal wake"));
    receiver.borrow_and_update();

    workspaces
        .upsert(&workspace(), WorkspaceMutationContext::default())
        .expect("workspace commit");
    assert!(receiver.has_changed().expect("workspace wake"));
    assert_eq!(workspace_mutations.lock().unwrap()[0].workspace_id, "wks_a");
}

#[derive(Debug, Default)]
struct Projects {
    records: Mutex<Vec<PersistedProjectRecord>>,
    unavailable: bool,
}

impl ProjectRegistry for Projects {
    fn initialize(&self) -> Result<(), RegistryError> {
        Ok(())
    }

    fn exists_on_disk(&self) -> bool {
        true
    }

    fn list(&self) -> Result<Vec<PersistedProjectRecord>, RegistryError> {
        if self.unavailable {
            return Err(RegistryError::Io);
        }
        Ok(self.records.lock().unwrap().clone())
    }

    fn get(&self, id: &str) -> Result<Option<PersistedProjectRecord>, RegistryError> {
        if self.unavailable {
            return Err(RegistryError::Io);
        }
        Ok(self
            .records
            .lock()
            .unwrap()
            .iter()
            .find(|project| project.project_id == id)
            .cloned())
    }

    fn get_or_create_active_by_root(
        &self,
        input: &ActiveProjectInput,
    ) -> Result<PersistedProjectRecord, RegistryError> {
        if self.unavailable {
            return Err(RegistryError::Io);
        }
        let mut records = self.records.lock().unwrap();
        if let Some(project) = records
            .iter_mut()
            .find(|project| project.root_path == input.root_path && project.archived_at.is_none())
        {
            project.kind = input.kind;
            project.project_key.clone_from(&input.project_key);
            return Ok(project.clone());
        }
        let project = PersistedProjectRecord {
            project_id: format!("prj_{}", records.len() + 1),
            root_path: input.root_path.clone(),
            kind: input.kind,
            display_name: input.display_name.clone(),
            project_key: input.project_key.clone(),
            custom_name: None,
            custom_icon_revision: None,
            created_at: input.timestamp.clone(),
            updated_at: input.timestamp.clone(),
            archived_at: None,
        };
        records.push(project.clone());
        Ok(project)
    }

    fn upsert(&self, record: &PersistedProjectRecord) -> Result<(), RegistryError> {
        let mut records = self.records.lock().unwrap();
        if let Some(existing) = records
            .iter_mut()
            .find(|project| project.project_id == record.project_id)
        {
            existing.clone_from(record);
        } else {
            records.push(record.clone());
        }
        Ok(())
    }

    fn update(
        &self,
        id: &str,
        update: &dyn Fn(&PersistedProjectRecord) -> PersistedProjectRecord,
    ) -> Result<Option<PersistedProjectRecord>, RegistryError> {
        if self.unavailable {
            return Err(RegistryError::Io);
        }
        let mut records = self.records.lock().unwrap();
        let Some(record) = records.iter_mut().find(|project| project.project_id == id) else {
            return Ok(None);
        };
        *record = update(record);
        Ok(Some(record.clone()))
    }

    fn archive(&self, id: &str, timestamp: &str) -> Result<(), RegistryError> {
        self.update(id, &|project| {
            let mut project = project.clone();
            project.archived_at = Some(timestamp.to_owned());
            project
        })?;
        Ok(())
    }

    fn remove(&self, id: &str) -> Result<(), RegistryError> {
        self.records
            .lock()
            .unwrap()
            .retain(|project| project.project_id != id);
        Ok(())
    }

    fn subscribe_to_mutations(
        &self,
        _listener: MutationListener<ProjectMutation>,
    ) -> Box<dyn MutationSubscription> {
        Box::new(Subscription)
    }
}

#[derive(Debug, Default)]
struct Workspaces(Mutex<Vec<PersistedWorkspaceRecord>>);

impl WorkspaceRegistry for Workspaces {
    fn initialize(&self) -> Result<(), RegistryError> {
        Ok(())
    }

    fn exists_on_disk(&self) -> bool {
        true
    }

    fn list(&self) -> Result<Vec<PersistedWorkspaceRecord>, RegistryError> {
        Ok(self.0.lock().unwrap().clone())
    }

    fn get(&self, id: &str) -> Result<Option<PersistedWorkspaceRecord>, RegistryError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .iter()
            .find(|workspace| workspace.workspace_id == id)
            .cloned())
    }

    fn upsert(
        &self,
        record: &PersistedWorkspaceRecord,
        _context: WorkspaceMutationContext,
    ) -> Result<(), RegistryError> {
        let mut records = self.0.lock().unwrap();
        if let Some(existing) = records
            .iter_mut()
            .find(|workspace| workspace.workspace_id == record.workspace_id)
        {
            existing.clone_from(record);
        } else {
            records.push(record.clone());
        }
        Ok(())
    }

    fn update(
        &self,
        id: &str,
        update: &dyn Fn(&PersistedWorkspaceRecord) -> PersistedWorkspaceRecord,
    ) -> Result<Option<PersistedWorkspaceRecord>, RegistryError> {
        let mut records = self.0.lock().unwrap();
        let Some(record) = records
            .iter_mut()
            .find(|workspace| workspace.workspace_id == id)
        else {
            return Ok(None);
        };
        *record = update(record);
        Ok(Some(record.clone()))
    }

    fn archive(
        &self,
        id: &str,
        timestamp: &str,
        _context: &WorkspaceArchiveContext,
    ) -> Result<(), RegistryError> {
        self.update(id, &|workspace| {
            let mut workspace = workspace.clone();
            workspace.archived_at = Some(timestamp.to_owned());
            workspace
        })?;
        Ok(())
    }

    fn remove(&self, id: &str) -> Result<(), RegistryError> {
        self.0
            .lock()
            .unwrap()
            .retain(|workspace| workspace.workspace_id != id);
        Ok(())
    }

    fn subscribe_to_mutations(
        &self,
        _listener: MutationListener<WorkspaceMutation>,
    ) -> Box<dyn MutationSubscription> {
        Box::new(Subscription)
    }

    fn block_all_mutations_until_restart(&self) -> Result<(), RegistryError> {
        Ok(())
    }
}

#[derive(Debug)]
struct Subscription;
impl MutationSubscription for Subscription {}

#[derive(Debug, Default)]
struct Source;

impl DirectorySource for Source {
    fn inspect(&self, path: &str) -> Result<Checkout, DirectorySourceError> {
        if path.contains("missing") {
            return Err(DirectorySourceError::NotFound);
        }
        let is_git = !path.contains("plain");
        Ok(Checkout {
            cwd: path.to_owned(),
            is_git,
            current_branch: is_git.then(|| "main".to_owned()),
            remote_url: is_git.then(|| "git@github.com:Example/Repo.git".to_owned()),
            worktree_root: is_git.then(|| {
                if path.contains("beta") {
                    "/tmp/beta".to_owned()
                } else {
                    "/tmp/alpha".to_owned()
                }
            }),
            is_paseo_owned_worktree: false,
            main_repo_root: None,
        })
    }

    fn create_child(&self, parent: &str, name: &str) -> Result<String, DirectorySourceError> {
        if name == "exists" {
            Err(DirectorySourceError::AlreadyExists)
        } else {
            Ok(format!("{parent}/{name}"))
        }
    }

    fn remove_empty(&self, _path: &str) -> Result<(), DirectorySourceError> {
        Ok(())
    }

    fn equivalent(&self, left: &str, right: &str) -> bool {
        left == right
    }

    fn same_repository(&self, left: &str, right: &str) -> bool {
        let root = |path| self.inspect(path).ok()?.worktree_root;
        root(left).is_some_and(|left| Some(left) == root(right))
    }

    fn canonical(&self, path: &str) -> Result<String, DirectorySourceError> {
        self.inspect(path).map(|checkout| checkout.cwd)
    }
}

/// Registries a racing source edits while it inspects a project root.
type RacingRegistries = (Arc<dyn ProjectRegistry>, Arc<dyn WorkspaceRegistry>);

/// Source that lands concurrent user edits while the project root is inspected.
#[derive(Debug, Default)]
struct RacingSource {
    registries: Arc<std::sync::OnceLock<RacingRegistries>>,
}

impl DirectorySource for RacingSource {
    fn inspect(&self, path: &str) -> Result<Checkout, DirectorySourceError> {
        if path == "/tmp/alpha"
            && let Some((projects, workspaces)) = self.registries.get()
        {
            projects
                .update("prj_a", &|project| {
                    let mut project = project.clone();
                    project.custom_name = Some("Renamed".to_owned());
                    project
                })
                .unwrap();
            workspaces
                .update("wks_a", &|workspace| {
                    let mut workspace = workspace.clone();
                    workspace.title = Some("Concurrent".to_owned());
                    workspace
                })
                .unwrap();
        }
        Source.inspect(path)
    }

    fn create_child(&self, parent: &str, name: &str) -> Result<String, DirectorySourceError> {
        Source.create_child(parent, name)
    }

    fn remove_empty(&self, path: &str) -> Result<(), DirectorySourceError> {
        Source.remove_empty(path)
    }

    fn equivalent(&self, left: &str, right: &str) -> bool {
        Source.equivalent(left, right)
    }

    fn same_repository(&self, left: &str, right: &str) -> bool {
        Source.same_repository(left, right)
    }

    fn canonical(&self, path: &str) -> Result<String, DirectorySourceError> {
        Source.canonical(path)
    }
}

#[derive(Debug, Default)]
struct ConfigStore(Mutex<Option<(serde_json::Value, StoreConfigRevision)>>);

impl ProjectConfigStore for ConfigStore {
    fn config_path(&self, root: &std::path::Path) -> std::io::Result<std::path::PathBuf> {
        Ok(root.join("ait.json"))
    }

    fn read(&self, _root: &str) -> Result<ProjectConfigDocument, ProjectConfigStoreError> {
        let value = self.0.lock().unwrap().clone();
        Ok(ProjectConfigDocument {
            config: value.as_ref().map(|(config, _)| config.clone()),
            revision: value.map(|(_, revision)| revision),
        })
    }

    fn write(
        &self,
        _root: &str,
        config: &serde_json::Value,
        expected_revision: Option<StoreConfigRevision>,
    ) -> Result<ProjectConfigWrite, ProjectConfigStoreError> {
        let mut value = self.0.lock().unwrap();
        let current = value.as_ref().map(|(_, revision)| *revision);
        if current != expected_revision {
            return Ok(ProjectConfigWrite::Stale {
                current_revision: current,
            });
        }
        let revision = StoreConfigRevision {
            mtime_ms: current.map_or(1.0, |revision| revision.mtime_ms + 1.0),
            size: 10.0,
        };
        *value = Some((config.clone(), revision));
        Ok(ProjectConfigWrite::Written {
            config: config.clone(),
            revision,
        })
    }
}

#[derive(Debug, Default)]
struct IconStore(Mutex<std::collections::BTreeMap<String, Vec<u8>>>);

impl ProjectIconStore for IconStore {
    fn write_custom(&self, project_id: &str, bytes: &[u8]) -> Result<(), ProjectIconStoreError> {
        if bytes.is_empty() {
            return Err(ProjectIconStoreError::Invalid);
        }
        self.0
            .lock()
            .unwrap()
            .insert(project_id.to_owned(), bytes.to_vec());
        Ok(())
    }

    fn remove_custom(&self, project_id: &str) -> Result<(), ProjectIconStoreError> {
        self.0.lock().unwrap().remove(project_id);
        Ok(())
    }

    fn read_custom(&self, project_id: &str) -> Result<Option<ProjectIcon>, ProjectIconStoreError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .get(project_id)
            .cloned()
            .map(|bytes| ProjectIcon {
                bytes,
                mime_type: "image/png".to_owned(),
            }))
    }

    fn find_automatic(
        &self,
        _project_root: &str,
    ) -> Result<Option<ProjectIcon>, ProjectIconStoreError> {
        Ok(None)
    }
}

fn project() -> PersistedProjectRecord {
    PersistedProjectRecord {
        project_id: "prj_a".to_owned(),
        root_path: "/tmp/alpha".to_owned(),
        kind: PersistedProjectKind::Git,
        display_name: "alpha".to_owned(),
        project_key: None,
        custom_name: None,
        custom_icon_revision: None,
        created_at: "created".to_owned(),
        updated_at: "created".to_owned(),
        archived_at: None,
    }
}

fn workspace() -> PersistedWorkspaceRecord {
    PersistedWorkspaceRecord {
        workspace_id: "wks_a".to_owned(),
        project_id: "prj_a".to_owned(),
        cwd: "/tmp/alpha".to_owned(),
        kind: PersistedWorkspaceKind::LocalCheckout,
        display_name: "main".to_owned(),
        title: None,
        branch: Some("main".to_owned()),
        worktree_root: Some("/tmp/alpha".to_owned()),
        base_branch: None,
        is_paseo_owned_worktree: false,
        main_repo_root: Some("/tmp/alpha".to_owned()),
        created_at: "created".to_owned(),
        updated_at: "created".to_owned(),
        archived_at: None,
        github: None,
        auto_archived_change_request_url: None,
        pinned_at: None,
        labels: None,
        auto_name: None,
        untrusted_source: None,
        super_workspace: None,
        sandbox: None,
    }
}

fn directory() -> Directory {
    Directory::new(DirectoryDependencies {
        projects: Box::new(Projects {
            records: Mutex::new(vec![project()]),
            unavailable: false,
        }),
        workspaces: Box::new(Workspaces(Mutex::new(vec![workspace()]))),
        source: Box::<Source>::default(),
        config_store: Box::<ConfigStore>::default(),
        icon_store: Box::<IconStore>::default(),
        server_id: "server-test".to_owned(),
    })
}

#[test]
fn coordinates_name_title_pin_and_archive_mutations() {
    let directory = directory();
    let renamed = directory
        .rename_project("prj_a", Some("Alpha"), "updated")
        .unwrap()
        .unwrap();
    assert_eq!(renamed.custom_name.as_deref(), Some("Alpha"));
    let titled = directory
        .set_workspace_title("wks_a", Some("Review"), "updated")
        .unwrap()
        .unwrap();
    assert_eq!(titled.title.as_deref(), Some("Review"));
    let pinned = directory
        .set_workspace_pin("wks_a", Some("pinned"), "updated")
        .unwrap()
        .unwrap();
    assert_eq!(pinned.pinned_at.as_deref(), Some("pinned"));
    let archived = directory
        .archive_workspace("wks_a", "archived")
        .unwrap()
        .unwrap();
    assert_eq!(archived.archived_at.as_deref(), Some("archived"));
}

#[test]
fn removal_archives_active_children_and_is_idempotent_for_missing_projects() {
    let directory = directory();
    assert_eq!(
        directory.remove_project("prj_a", "archived").unwrap(),
        ["wks_a"]
    );
    assert!(directory.list_projects().unwrap().is_empty());
    assert!(
        directory
            .remove_project("prj_a", "later")
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        directory.list_workspaces().unwrap()[0]
            .archived_at
            .as_deref(),
        Some("archived")
    );
}

#[test]
fn missing_mutation_targets_return_none() {
    let directory = directory();
    assert!(
        directory
            .rename_project("missing", None, "updated")
            .unwrap()
            .is_none()
    );
    assert!(
        directory
            .set_workspace_title("missing", None, "updated")
            .unwrap()
            .is_none()
    );
    assert!(
        directory
            .archive_workspace("missing", "updated")
            .unwrap()
            .is_none()
    );
}

#[test]
fn adds_selected_nested_roots_and_creates_fresh_workspaces() {
    let directory = directory();
    let project = directory.add_project("/tmp/alpha/nested", "one").unwrap();
    assert_eq!(project.root_path, "/tmp/alpha/nested");
    assert_eq!(
        project.project_key.as_deref(),
        Some("remote:github.com/example/repo#subdir:nested")
    );
    let first = directory
        .create_workspace(domain::workspace::lifecycle::WorkspaceCreation {
            path: "/tmp/alpha/nested",
            title: Some("  First  ".to_owned()),
            project_id: Some(&project.project_id),
            workspace_id: Some("wks_first".to_owned()),
            expects_initial_agent: true,
            timestamp: "two",
            sandbox: None,
        })
        .unwrap();
    let second = directory
        .create_workspace(domain::workspace::lifecycle::WorkspaceCreation {
            path: "/tmp/alpha/nested",
            title: None,
            project_id: Some(&project.project_id),
            workspace_id: Some("wks_second".to_owned()),
            expects_initial_agent: false,
            timestamp: "three",
            sandbox: None,
        })
        .unwrap();
    assert_eq!(first.title.as_deref(), Some("First"));
    assert_ne!(first.workspace_id, second.workspace_id);
}

#[test]
fn opening_reuses_active_and_restores_oldest_archived_workspace() {
    let directory = directory();
    assert_eq!(
        directory
            .open_workspace("/tmp/alpha", "later")
            .unwrap()
            .workspace_id,
        "wks_a"
    );
    directory.archive_workspace("wks_a", "archived").unwrap();
    let restored = directory.open_workspace("/tmp/alpha", "restored").unwrap();
    assert_eq!(restored.workspace_id, "wks_a");
    assert!(restored.archived_at.is_none());
}

fn stored(directory: &Directory, id: &str) -> Option<PersistedWorkspaceRecord> {
    directory
        .list_workspaces()
        .unwrap()
        .into_iter()
        .find(|workspace| workspace.workspace_id == id)
}

fn sandboxed_creation(
    id: &str,
    sandbox: WorkspaceSandbox,
) -> domain::workspace::lifecycle::WorkspaceCreation<'_> {
    domain::workspace::lifecycle::WorkspaceCreation {
        path: "/tmp/alpha",
        title: None,
        project_id: None,
        workspace_id: Some(id.to_owned()),
        expects_initial_agent: false,
        timestamp: "two",
        sandbox: Some(sandbox),
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn read_only_creation_records_the_level_on_the_existing_directory() {
    let directory = directory();

    let created = directory
        .create_workspace(sandboxed_creation("wks_sealed", WorkspaceSandbox::ReadOnly))
        .unwrap();

    assert_eq!(created.sandbox, Some(WorkspaceSandbox::ReadOnly));
    assert_eq!(created.kind, PersistedWorkspaceKind::LocalCheckout);
    assert_eq!(created.cwd, "/tmp/alpha");
    assert_eq!(stored(&directory, "wks_sealed"), Some(created));
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
#[test]
fn read_only_creation_is_rejected_without_an_os_sandbox() {
    let directory = directory();

    let error = directory
        .create_workspace(sandboxed_creation("wks_sealed", WorkspaceSandbox::ReadOnly))
        .unwrap_err();

    assert_eq!(error, DirectoryError::Sandbox(super::READ_ONLY_UNSUPPORTED));
    assert_eq!(stored(&directory, "wks_sealed"), None);
}

#[test]
fn worktree_sandbox_level_is_rejected_on_an_existing_directory() {
    let directory = directory();

    let error = directory
        .create_workspace(sandboxed_creation(
            "wks_sealed",
            WorkspaceSandbox::WorktreeWrites,
        ))
        .unwrap_err();

    assert_eq!(
        error,
        DirectoryError::Sandbox(super::SANDBOX_NEEDS_WORKTREE)
    );
    assert_eq!(
        error.to_string(),
        "Sandboxed worktree isolation needs a new worktree, not an existing directory"
    );
    assert_eq!(stored(&directory, "wks_sealed"), None);
}

#[test]
fn opening_a_directory_never_reuses_or_restores_its_read_only_workspace() {
    let mut sealed = workspace();
    sealed.sandbox = Some(WorkspaceSandbox::ReadOnly);
    let mut archived = workspace();
    archived.workspace_id = "wks_archived".to_owned();
    archived.sandbox = Some(WorkspaceSandbox::ReadOnly);
    archived.archived_at = Some("archived".to_owned());
    let directory = Directory::new(DirectoryDependencies {
        projects: Box::new(Projects {
            records: Mutex::new(vec![project()]),
            unavailable: false,
        }),
        workspaces: Box::new(Workspaces(Mutex::new(vec![sealed, archived]))),
        source: Box::<Source>::default(),
        config_store: Box::<ConfigStore>::default(),
        icon_store: Box::<IconStore>::default(),
        server_id: "server-test".to_owned(),
    });

    let opened = directory.open_workspace("/tmp/alpha", "later").unwrap();

    assert!(!["wks_a", "wks_archived"].contains(&opened.workspace_id.as_str()));
    assert_eq!(opened.sandbox, None);
    assert_eq!(opened.cwd, "/tmp/alpha");
    assert_eq!(
        directory.open_workspace("/tmp/alpha", "again").unwrap(),
        opened,
        "the ordinary Workspace is the one reused afterwards"
    );
}

#[test]
fn opening_refreshes_placement_without_clobbering_concurrent_edits() {
    let registries = Arc::new(std::sync::OnceLock::new());
    let mut nested = workspace();
    nested.cwd = "/tmp/alpha/nested".to_owned();
    let directory = Directory::new(DirectoryDependencies {
        projects: Box::new(Projects {
            records: Mutex::new(vec![project()]),
            unavailable: false,
        }),
        workspaces: Box::new(Workspaces(Mutex::new(vec![nested]))),
        source: Box::new(RacingSource {
            registries: registries.clone(),
        }),
        config_store: Box::<ConfigStore>::default(),
        icon_store: Box::<IconStore>::default(),
        server_id: "server-test".to_owned(),
    });
    registries
        .set((directory.projects.clone(), directory.workspaces.clone()))
        .unwrap();

    let opened = directory
        .open_workspace("/tmp/alpha/nested", "later")
        .unwrap();

    assert_eq!(opened.title.as_deref(), Some("Concurrent"));
    assert_eq!(opened.main_repo_root, None);
    let project = directory.projects.get("prj_a").unwrap().unwrap();
    assert_eq!(project.custom_name.as_deref(), Some("Renamed"));
    assert!(project.project_key.is_some());
}

#[test]
fn explicit_project_and_directory_creation_errors_match_paseo_classes() {
    let directory = directory();
    assert_eq!(
        directory.create_workspace(domain::workspace::lifecycle::WorkspaceCreation {
            path: "/tmp/alpha",
            title: None,
            project_id: Some("missing"),
            workspace_id: None,
            expects_initial_agent: false,
            timestamp: "now",
            sandbox: None,
        }),
        Err(DirectoryError::UnknownProject)
    );
    assert_eq!(
        directory.create_project_directory("/tmp", "../escape", "now"),
        Err(DirectoryError::InvalidDirectoryName)
    );
    assert_eq!(
        directory.create_project_directory("/tmp", "exists", "now"),
        Err(DirectoryError::DirectoryExists)
    );
    assert_eq!(
        directory.add_project("/tmp/missing", "now"),
        Err(DirectoryError::DirectoryNotFound)
    );
}

#[test]
fn project_config_requires_an_active_known_root_and_uses_revisions() {
    let directory = directory();
    let missing = directory.read_project_config("/tmp/alpha").unwrap();
    assert!(missing.config.is_none());
    let written = directory
        .write_project_config("/tmp/alpha", &serde_json::json!({"future":true}), None)
        .unwrap();
    assert_eq!(written.repo_root, "/tmp/alpha");
    assert_eq!(
        directory.read_project_config("/tmp/alpha").unwrap().config,
        Some(serde_json::json!({"future":true}))
    );
    assert!(matches!(
        directory.write_project_config("/tmp/alpha", &serde_json::json!({}), None),
        Err(DirectoryError::StaleProjectConfig {
            current_revision: Some(_)
        })
    ));
    assert_eq!(
        directory.read_project_config("/tmp/missing"),
        Err(DirectoryError::UnknownProject)
    );
}

#[test]
fn project_icon_round_trips_custom_bytes_and_returns_to_automatic() {
    let directory = directory();
    let updated = directory
        .set_project_icon("prj_a", Some(b"png"), "updated")
        .unwrap()
        .unwrap();
    assert!(updated.custom_icon_revision.is_some());
    let icon = directory.get_project_icon("prj_a").unwrap().unwrap();
    assert_eq!(icon.bytes, b"png");
    assert_eq!(icon.mime_type, "image/png");
    let automatic = directory
        .set_project_icon("prj_a", None, "later")
        .unwrap()
        .unwrap();
    assert!(automatic.custom_icon_revision.is_none());
    assert!(directory.get_project_icon("prj_a").unwrap().is_none());
    assert!(
        directory
            .set_project_icon("missing", Some(b"png"), "updated")
            .unwrap()
            .is_none()
    );
}

mod collaboration;
