//! The Project of the super workspaces is listed only while one of them is active.

use super::*;

fn super_project(projects: &Projects) -> PersistedProjectRecord {
    let recorded: Vec<PersistedProjectRecord> = projects
        .list()
        .unwrap()
        .into_iter()
        .filter(|project| project.project_key.as_deref() == Some(SUPER_WORKSPACE_PROJECT_KEY))
        .collect();
    let [project] = recorded.as_slice() else {
        panic!("one super workspace project expected: {recorded:?}");
    };
    project.clone()
}

fn second(project_ids: &[&str]) -> SuperWorkspaceCreation {
    SuperWorkspaceCreation {
        workspace_id: Some("wks_second".to_owned()),
        worktree_slug: Some("calm-heron".to_owned()),
        ..creation(project_ids)
    }
}

#[test]
fn the_project_leaves_with_its_last_workspace_and_returns_as_the_same_record() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    let service = service(&projects, &workspaces, &managed);
    let created = service
        .create_super(&creation(&["prj_repo"]), "created")
        .unwrap()
        .project;
    service
        .create_super(&second(&["prj_elsewhere"]), "created")
        .unwrap();
    // The owner's name for it survives the time it is archived.
    projects
        .update(&created.project_id, &|project| PersistedProjectRecord {
            custom_name: Some("Trains".to_owned()),
            ..project.clone()
        })
        .unwrap();

    service
        .archive(&archive_workspace("wks_super"), "first")
        .unwrap();
    assert!(!super_project(&projects).is_archived());
    service
        .archive(&archive_workspace("wks_second"), "second")
        .unwrap();
    assert_eq!(
        super_project(&projects).archived_at.as_deref(),
        Some("second")
    );
    assert!(!projects.get("prj_repo").unwrap().unwrap().is_archived());

    let returned = service
        .create_super(
            &SuperWorkspaceCreation {
                workspace_id: Some("wks_third".to_owned()),
                ..creation(&["prj_repo"])
            },
            "returned",
        )
        .unwrap();
    assert_eq!(returned.project.project_id, created.project_id);
    assert_eq!(returned.workspace.project_id, created.project_id);
    assert_eq!(returned.project.custom_name.as_deref(), Some("Trains"));
    assert_eq!(super_project(&projects), returned.project);
    assert!(!returned.project.is_archived());
}

#[test]
fn a_failed_creation_leaves_no_empty_project() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    let service = service(&projects, &workspaces, &managed);
    *workspaces.fail_upsert.lock().unwrap() = true;
    service
        .create_super(&creation(&["prj_repo"]), "failed")
        .unwrap_err();
    assert!(super_project(&projects).is_archived());
}

#[test]
fn an_empty_project_left_by_an_earlier_version_is_archived_at_startup() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    let service = service(&projects, &workspaces, &managed);
    // Nothing to do on a host that never had one.
    let before = projects.list().unwrap();
    service.archive_empty_super_project("started");
    assert_eq!(projects.list().unwrap(), before);

    service
        .create_super(&creation(&["prj_repo"]), "created")
        .unwrap();
    service.archive_empty_super_project("started");
    assert!(!super_project(&projects).is_archived());

    // The Workspace was archived without this check.
    workspaces
        .archive("wks_super", "archived", &WorkspaceArchiveContext::default())
        .unwrap();
    service.archive_empty_super_project("started");
    assert_eq!(
        super_project(&projects).archived_at.as_deref(),
        Some("started")
    );
}

#[test]
fn reopening_an_archived_super_workspace_brings_its_project_back() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    let service = service(&projects, &workspaces, &managed);
    let created = service
        .create_super(&creation(&["prj_repo"]), "created")
        .unwrap();
    service
        .archive(&archive_workspace("wks_super"), "archived")
        .unwrap();
    assert!(super_project(&projects).is_archived());

    let adapter = WorkspaceWorktrees::new(Arc::new(Mutex::new(service)));
    let reopened = adapter.reopen_super("wks_super", "reopened").unwrap();
    assert_eq!(reopened.workspace, created.workspace);
    assert_eq!(reopened.project.project_id, created.project.project_id);
    assert!(!super_project(&projects).is_archived());

    workspaces
        .records
        .lock()
        .unwrap()
        .push(workspace("wks_plain", "/repo", "/repo", "prj_repo"));
    for (id, code) in [
        ("wks_missing", "unknown_workspace"),
        ("wks_plain", "invalid_request"),
    ] {
        assert_eq!(adapter.reopen_super(id, "later").unwrap_err().code, code);
    }
}
