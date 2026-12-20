use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

use domain::workspace::records::{
    PersistedProjectRecord, PersistedWorkspaceKind, PersistedWorkspaceRecord,
};
use domain::workspace::registry::{
    ActiveProjectInput, ProjectMutation, RegistryError, WorkspaceArchiveContext, WorkspaceMutation,
    WorkspaceMutationContext,
};
use model::workspace::registry::{
    MutationListener, MutationSubscription, ProjectRegistry, WorkspaceRegistry,
};

use super::*;
use domain::workspace::worktrees::WorkspaceRecoveryRuntimeError;

#[test]
fn recovery_rpc_exposes_restore_intent_and_failed_restores_never_publish_an_update() {
    let (service, workspaces, _, recovery) = service();
    let request = serde_json::json!({"workspaceId":"archived"});
    let rejected = crate::worktrees::rpc::workspace_recovery::execute(
        &service,
        "workspace.recovery.restore.request",
        request.clone(),
    )
    .unwrap();
    assert_eq!(rejected.value["accepted"], false);
    assert!(rejected.value["error"].is_string());
    assert!(rejected.event.is_none());
    assert!(
        workspaces
            .get("archived")
            .unwrap()
            .unwrap()
            .archived_at
            .is_some()
    );
    assert!(recovery.restores.lock().unwrap().is_empty());

    recovery
        .directories
        .lock()
        .unwrap()
        .insert("/repo".to_owned());
    let inspection = crate::worktrees::rpc::workspace_recovery::execute(
        &service,
        "workspace.recovery.inspect.request",
        request,
    )
    .unwrap();
    assert_eq!(inspection.value["state"]["action"], "restore");
    assert!(inspection.event.is_none());
}

#[test]
fn unavailable_recovery_explains_missing_placement_and_does_not_unarchive_records() {
    for reason in [
        WorkspaceRecoveryUnavailableReason::ProjectNotFound,
        WorkspaceRecoveryUnavailableReason::WorktreeBranchMissing,
        WorkspaceRecoveryUnavailableReason::ProjectDirectoryMissing,
    ] {
        let (service, workspaces, projects, recovery) = service();
        match reason {
            WorkspaceRecoveryUnavailableReason::ProjectNotFound => {
                projects.0.lock().unwrap().clear();
            }
            WorkspaceRecoveryUnavailableReason::WorktreeBranchMissing => workspaces
                .0
                .lock()
                .unwrap()
                .iter_mut()
                .for_each(|workspace| workspace.branch = None),
            WorkspaceRecoveryUnavailableReason::ProjectDirectoryMissing => {}
            _ => unreachable!(),
        }
        assert!(
            matches!(service.inspect_recovery("archived").unwrap(), WorkspaceRecoveryState::Unavailable { reason: actual, .. } if actual == reason)
        );
        assert!(matches!(
            service.restore("archived", "later"),
            Err(WorkspaceRecoveryError::RecoveryUnavailable(_))
        ));
        assert!(
            workspaces
                .get("archived")
                .unwrap()
                .unwrap()
                .archived_at
                .is_some()
        );
        assert!(recovery.restores.lock().unwrap().is_empty());
    }
}
#[derive(Debug, Clone, Default)]
struct Workspaces(Arc<Mutex<Vec<PersistedWorkspaceRecord>>>, Arc<Mutex<bool>>);

impl WorkspaceRegistry for Workspaces {
    fn initialize(&self) -> Result<(), RegistryError> {
        Ok(())
    }
    fn exists_on_disk(&self) -> bool {
        true
    }
    fn list(&self) -> Result<Vec<PersistedWorkspaceRecord>, RegistryError> {
        Ok(self.0.lock().expect("workspaces").clone())
    }
    fn get(&self, id: &str) -> Result<Option<PersistedWorkspaceRecord>, RegistryError> {
        Ok(self
            .0
            .lock()
            .expect("workspaces")
            .iter()
            .find(|record| record.workspace_id == id)
            .cloned())
    }
    fn upsert(
        &self,
        record: &PersistedWorkspaceRecord,
        _context: WorkspaceMutationContext,
    ) -> Result<(), RegistryError> {
        let mut records = self.0.lock().expect("workspaces");
        if let Some(current) = records
            .iter_mut()
            .find(|current| current.workspace_id == record.workspace_id)
        {
            current.clone_from(record);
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
        if *self.1.lock().expect("workspace failure") {
            return Err(RegistryError::Io);
        }
        let mut records = self.0.lock().expect("workspaces");
        let Some(record) = records.iter_mut().find(|record| record.workspace_id == id) else {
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
        self.update(id, &|record| {
            let mut record = record.clone();
            record.archived_at = Some(timestamp.to_owned());
            record
        })?;
        Ok(())
    }
    fn remove(&self, id: &str) -> Result<(), RegistryError> {
        self.0
            .lock()
            .expect("workspaces")
            .retain(|record| record.workspace_id != id);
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

#[derive(Debug, Clone, Default)]
struct Projects(Arc<Mutex<Vec<PersistedProjectRecord>>>);

impl ProjectRegistry for Projects {
    fn initialize(&self) -> Result<(), RegistryError> {
        Ok(())
    }
    fn exists_on_disk(&self) -> bool {
        true
    }
    fn list(&self) -> Result<Vec<PersistedProjectRecord>, RegistryError> {
        Ok(self.0.lock().expect("projects").clone())
    }
    fn get(&self, id: &str) -> Result<Option<PersistedProjectRecord>, RegistryError> {
        Ok(self
            .0
            .lock()
            .expect("projects")
            .iter()
            .find(|record| record.project_id == id)
            .cloned())
    }
    fn get_or_create_active_by_root(
        &self,
        _input: &ActiveProjectInput,
    ) -> Result<PersistedProjectRecord, RegistryError> {
        Err(RegistryError::InvalidRecord)
    }
    fn upsert(&self, record: &PersistedProjectRecord) -> Result<(), RegistryError> {
        let mut records = self.0.lock().expect("projects");
        if let Some(current) = records
            .iter_mut()
            .find(|current| current.project_id == record.project_id)
        {
            current.clone_from(record);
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
        let mut records = self.0.lock().expect("projects");
        let Some(record) = records.iter_mut().find(|record| record.project_id == id) else {
            return Ok(None);
        };
        *record = update(record);
        Ok(Some(record.clone()))
    }
    fn archive(&self, id: &str, timestamp: &str) -> Result<(), RegistryError> {
        self.update(id, &|record| {
            let mut record = record.clone();
            record.archived_at = Some(timestamp.to_owned());
            record
        })?;
        Ok(())
    }
    fn remove(&self, id: &str) -> Result<(), RegistryError> {
        self.0
            .lock()
            .expect("projects")
            .retain(|record| record.project_id != id);
        Ok(())
    }
    fn subscribe_to_mutations(
        &self,
        _listener: MutationListener<ProjectMutation>,
    ) -> Box<dyn MutationSubscription> {
        Box::new(Subscription)
    }
}

#[derive(Debug, Clone, Default)]
struct Recovery {
    directories: Arc<Mutex<BTreeSet<String>>>,
    restores: Arc<Mutex<Vec<ArchivedWorktreeRestore>>>,
}

impl WorkspaceRecoveryRuntime for Recovery {
    fn is_directory(&self, path: &str) -> bool {
        self.directories.lock().expect("directories").contains(path)
    }

    fn check_restore(
        &self,
        input: &ArchivedWorktreeRestore,
    ) -> Result<(), WorkspaceRecoveryRuntimeError> {
        if input.branch == "busy" {
            return Err(WorkspaceRecoveryRuntimeError::BranchAlreadyCheckedOut(
                input.branch.clone(),
            ));
        }
        Ok(())
    }

    fn restore_worktree(
        &self,
        input: &ArchivedWorktreeRestore,
    ) -> Result<(), WorkspaceRecoveryRuntimeError> {
        self.restores.lock().expect("restores").push(input.clone());
        Ok(())
    }
}

#[test]
fn recovery_inspection_distinguishes_unarchive_restore_and_unavailable() {
    let (service, workspaces, _, recovery) = service();
    recovery
        .directories
        .lock()
        .expect("directories")
        .extend(["/repo".to_owned(), "/existing".to_owned()]);
    workspaces.0.lock().expect("workspaces").extend([
        PersistedWorkspaceRecord {
            workspace_id: "existing".to_owned(),
            cwd: "/existing".to_owned(),
            archived_at: Some("2026-09-22T09:00:00.000Z".to_owned()),
            ..workspace("existing", false)
        },
        PersistedWorkspaceRecord {
            workspace_id: "missing-directory".to_owned(),
            kind: PersistedWorkspaceKind::Directory,
            cwd: "/gone".to_owned(),
            archived_at: Some("2026-09-22T09:00:00.000Z".to_owned()),
            ..workspace("missing-directory", false)
        },
    ]);

    assert!(matches!(
        service.inspect_recovery("existing").expect("inspect"),
        WorkspaceRecoveryState::Recoverable {
            action: WorkspaceRecoveryAction::Unarchive,
            ..
        }
    ));
    assert!(matches!(
        service.inspect_recovery("archived").expect("inspect"),
        WorkspaceRecoveryState::Recoverable {
            action: WorkspaceRecoveryAction::Restore,
            ..
        }
    ));
    assert!(matches!(
        service
            .inspect_recovery("missing-directory")
            .expect("inspect"),
        WorkspaceRecoveryState::Unavailable {
            reason: WorkspaceRecoveryUnavailableReason::WorkspaceDirectoryMissing,
            ..
        }
    ));
    assert!(matches!(
        service.inspect_recovery("unknown").expect("inspect"),
        WorkspaceRecoveryState::Unavailable {
            reason: WorkspaceRecoveryUnavailableReason::WorkspaceNotFound,
            ..
        }
    ));
}

#[test]
fn restore_recreates_saved_placement_and_unarchives_workspace_and_project() {
    let (service, workspaces, projects, recovery) = service();
    recovery
        .directories
        .lock()
        .expect("directories")
        .insert("/repo".to_owned());

    let restored = service
        .restore("archived", "2026-09-22T12:00:00.000Z")
        .expect("restore");

    assert_eq!(restored.action, WorkspaceRecoveryAction::Restore);
    assert!(restored.workspace.archived_at.is_none());
    assert!(restored.project.archived_at.is_none());
    assert_eq!(
        recovery.restores.lock().expect("restores").as_slice(),
        [ArchivedWorktreeRestore {
            source_repo_root: "/repo".to_owned(),
            previous_worktree_root: "/managed/feature".to_owned(),
            workspace_cwd: "/managed/feature/subdir".to_owned(),
            branch: "feature".to_owned(),
            base_ref: Some("main".to_owned()),
        }]
    );
    assert!(
        workspaces
            .get("archived")
            .expect("get")
            .expect("workspace")
            .archived_at
            .is_none()
    );
    assert!(
        projects
            .get("project")
            .expect("get")
            .expect("project")
            .archived_at
            .is_none()
    );
}

#[test]
fn failed_workspace_unarchive_rolls_project_back_to_archived_state() {
    let (service, workspaces, projects, recovery) = service();
    recovery
        .directories
        .lock()
        .expect("directories")
        .insert("/repo".to_owned());
    *workspaces.1.lock().expect("workspace failure") = true;

    assert_eq!(
        service.restore("archived", "2026-09-22T12:00:00.000Z"),
        Err(WorkspaceRecoveryError::WorkspaceRegistry)
    );
    assert!(
        workspaces
            .get("archived")
            .expect("get")
            .expect("workspace")
            .is_archived()
    );
    assert!(
        projects
            .get("project")
            .expect("get")
            .expect("project")
            .is_archived()
    );
}

#[test]
fn archived_listing_is_newest_first_bounded_and_only_recoverable() {
    let (service, workspaces, _, recovery) = service();
    recovery.directories.lock().expect("directories").extend([
        "/repo".to_owned(),
        "/older".to_owned(),
        "/newest".to_owned(),
    ]);
    workspaces.0.lock().expect("workspaces").extend([
        PersistedWorkspaceRecord {
            workspace_id: "conflict".to_owned(),
            branch: Some("busy".to_owned()),
            archived_at: Some("2026-09-25T08:00:00.000Z".to_owned()),
            ..workspace("archived", false)
        },
        PersistedWorkspaceRecord {
            cwd: "/older".to_owned(),
            archived_at: Some("2026-09-22T08:00:00.000Z".to_owned()),
            ..workspace("older", false)
        },
        PersistedWorkspaceRecord {
            cwd: "/newest".to_owned(),
            archived_at: Some("2026-09-23T08:00:00.000Z".to_owned()),
            ..workspace("newest", false)
        },
        PersistedWorkspaceRecord {
            kind: PersistedWorkspaceKind::Directory,
            cwd: "/gone".to_owned(),
            archived_at: Some("2026-09-24T08:00:00.000Z".to_owned()),
            ..workspace("unrecoverable", false)
        },
    ]);

    let listed = service.list_archived(50).expect("list");
    let ids: Vec<_> = listed
        .iter()
        .map(|entry| entry.workspace_id.as_str())
        .collect();
    assert_eq!(ids, ["newest", "archived", "older"]);
    assert_eq!(listed[0].action, WorkspaceRecoveryAction::Unarchive);
    assert_eq!(listed[1].action, WorkspaceRecoveryAction::Restore);
    assert_eq!(listed[1].branch.as_deref(), Some("feature"));
    assert_eq!(listed[1].project_name, "Repo");

    let first = service.list_archived(1).expect("list");
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].workspace_id, "newest");
}

#[test]
fn archived_listing_rpc_bounds_the_limit_and_serializes_entries() {
    let (service, _, _, recovery) = service();
    recovery
        .directories
        .lock()
        .expect("directories")
        .insert("/repo".to_owned());
    let listed = crate::worktrees::rpc::workspace_recovery::execute(
        &service,
        "workspace.recovery.list.request",
        serde_json::json!({}),
    )
    .expect("list");
    assert_eq!(
        listed.value["entries"],
        serde_json::json!([{
            "workspaceId":"archived","workspaceName":"archived","projectId":"project",
            "projectName":"Repo","archivedAt":"2026-09-22T11:00:00.000Z",
            "action":"restore","branch":"feature",
        }])
    );
    assert!(listed.event.is_none());
    for limit in [0, 51] {
        assert!(
            crate::worktrees::rpc::workspace_recovery::execute(
                &service,
                "workspace.recovery.list.request",
                serde_json::json!({ "limit": limit }),
            )
            .is_err()
        );
    }
}

fn service() -> (WorkspaceRecovery, Workspaces, Projects, Recovery) {
    let workspaces = Workspaces(
        Arc::new(Mutex::new(vec![
            workspace("wks-one", true),
            workspace("archived", false),
        ])),
        Arc::new(Mutex::new(false)),
    );
    let projects = Projects(Arc::new(Mutex::new(vec![project()])));
    let recovery = Recovery::default();
    let service = WorkspaceRecovery::new(
        Box::new(workspaces.clone()),
        Box::new(projects.clone()),
        Box::new(recovery.clone()),
    );
    (service, workspaces, projects, recovery)
}

fn workspace(id: &str, active: bool) -> PersistedWorkspaceRecord {
    PersistedWorkspaceRecord {
        workspace_id: id.to_owned(),
        project_id: "project".to_owned(),
        cwd: if id == "archived" {
            "/managed/feature/subdir".to_owned()
        } else {
            "/repo".to_owned()
        },
        kind: if id == "archived" {
            PersistedWorkspaceKind::Worktree
        } else {
            PersistedWorkspaceKind::Directory
        },
        display_name: id.to_owned(),
        title: None,
        branch: (id == "archived").then(|| "feature".to_owned()),
        worktree_root: (id == "archived").then(|| "/managed/feature".to_owned()),
        base_branch: (id == "archived").then(|| "main".to_owned()),
        is_paseo_owned_worktree: id == "archived",
        main_repo_root: (id == "archived").then(|| "/repo".to_owned()),
        created_at: "2026-09-22T09:00:00.000Z".to_owned(),
        updated_at: "2026-09-22T10:00:00.000Z".to_owned(),
        archived_at: (!active).then(|| "2026-09-22T11:00:00.000Z".to_owned()),
        auto_archived_change_request_url: None,
        pinned_at: None,
        labels: None,
        auto_name: None,
        untrusted_source: None,
        sandbox: None,
    }
}

fn project() -> PersistedProjectRecord {
    PersistedProjectRecord {
        project_id: "project".to_owned(),
        root_path: "/repo".to_owned(),
        kind: domain::workspace::records::PersistedProjectKind::Git,
        display_name: "Repo".to_owned(),
        project_key: Some("local:repo".to_owned()),
        custom_name: None,
        custom_icon_revision: None,
        created_at: "2026-09-22T09:00:00.000Z".to_owned(),
        updated_at: "2026-09-22T10:00:00.000Z".to_owned(),
        archived_at: Some("2026-09-22T11:00:00.000Z".to_owned()),
    }
}

#[derive(Debug)]
struct Subscription;
impl MutationSubscription for Subscription {}
