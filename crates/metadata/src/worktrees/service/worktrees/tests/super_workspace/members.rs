//! Adding a project to a super workspace and removing one from it.

use super::*;
use crate::worktrees::service::worktrees::members::{MemberEdit, setup_in_progress};

/// Stores behind a service holding the super workspace `wks_super` over `/repo`.
struct Fixture {
    projects: Projects,
    workspaces: Workspaces,
    managed: Managed,
    service: Worktrees,
}

impl Fixture {
    fn new(project_ids: &[&str]) -> Self {
        let (projects, workspaces, managed) =
            (projects(), Workspaces::default(), Managed::default());
        let service = service(&projects, &workspaces, &managed);
        service
            .create_super(&creation(project_ids), "created")
            .unwrap();
        Self {
            projects,
            workspaces,
            managed,
            service,
        }
    }

    fn edit(&self) -> MemberEdit {
        self.service.begin_member_edit("wks_super").unwrap()
    }

    fn add(&self, project_id: &str) -> Result<PersistedWorkspaceRecord, WorktreesError> {
        self.service.add_member(&self.edit(), project_id, "edited")
    }

    fn remove(&self, project_id: &str) -> Result<PersistedWorkspaceRecord, WorktreesError> {
        self.service
            .remove_member(&self.edit(), project_id, "edited")
    }

    fn stored(&self) -> PersistedWorkspaceRecord {
        self.workspaces.get("wks_super").unwrap().unwrap()
    }

    fn member_names(&self) -> Vec<String> {
        names(&self.stored())
    }
}

fn names(workspace: &PersistedWorkspaceRecord) -> Vec<String> {
    workspace
        .super_workspace
        .iter()
        .flat_map(|recorded| &recorded.members)
        .map(|member| member.name.clone())
        .collect()
}

fn slot(name: &str) -> SuperWorkspaceSlot {
    SuperWorkspaceSlot {
        directory: DIRECTORY.to_owned(),
        name: name.to_owned(),
    }
}

#[track_caller]
fn assert_refused<T: std::fmt::Debug>(result: Result<T, WorktreesError>, message: &str) {
    let error = result.unwrap_err();
    assert_eq!(error.code(), "invalid_request", "{error}");
    assert!(error.to_string().contains(message), "{error}");
}

#[test]
fn an_added_project_is_checked_out_beside_the_others_on_a_new_branch_of_the_same_name() {
    let fixture = Fixture::new(&["prj_elsewhere"]);
    let updated = fixture.add("prj_app").unwrap();

    assert_eq!(
        updated.super_workspace.as_ref().unwrap().members,
        [
            member(
                "prj_elsewhere",
                "elsewhere",
                "/managed/brave-otter/elsewhere",
                "/elsewhere"
            ),
            member("prj_app", "repo", "/managed/brave-otter/repo/app", "/repo"),
        ]
    );
    assert_eq!(updated.updated_at, "edited");
    assert_eq!(fixture.stored(), updated);
    let state = fixture.managed.state.lock().unwrap();
    assert_eq!(
        state.members.last().unwrap(),
        &(
            ManagedWorktreeCreate {
                cwd: "/repo/app".to_owned(),
                slug: "brave-otter".to_owned(),
                mode: WorktreeCreateMode::BranchOff {
                    base_ref: None,
                    branch_name: "brave-otter".to_owned(),
                },
            },
            slot("repo")
        )
    );
    assert!(state.removed_members.is_empty() && state.discarded.is_empty());
}

#[test]
fn an_added_project_continues_the_branch_its_repository_already_has() {
    let fixture = Fixture::new(&["prj_repo"]);
    fixture.managed.state.lock().unwrap().local_branches =
        vec![("/elsewhere".to_owned(), "brave-otter".to_owned())];
    let updated = fixture.add("prj_elsewhere").unwrap();
    assert_eq!(names(&updated), ["repo", "elsewhere"]);
    assert_eq!(
        fixture
            .managed
            .state
            .lock()
            .unwrap()
            .members
            .last()
            .unwrap()
            .0
            .mode,
        WorktreeCreateMode::Continue {
            branch_name: "brave-otter".to_owned()
        }
    );
}

#[test]
fn an_added_project_takes_a_directory_name_no_member_has() {
    let fixture = Fixture::new(&["prj_nested"]);
    let updated = fixture.add("prj_other_nested").unwrap();
    assert_eq!(names(&updated), ["nested", "nested-2"]);
}

#[test]
fn a_project_that_cannot_join_is_refused_before_git() {
    let fixture = Fixture::new(&["prj_repo"]);
    let super_project = fixture.stored().project_id;
    assert_refused(fixture.add("prj_repo"), "already in this workspace");
    assert_refused(fixture.add("prj_app"), "same Git repository as repo");
    assert_refused(fixture.add(&super_project), "cannot be a member");
    for (project_id, code) in [
        ("prj_missing", "unknown_project"),
        ("prj_archived", "archived_project"),
        ("prj_plain", "not_git_repository"),
    ] {
        assert_eq!(
            fixture.add(project_id).unwrap_err().code(),
            code,
            "{project_id}"
        );
    }

    fixture
        .workspaces
        .update("wks_super", &|workspace| {
            let mut workspace = workspace.clone();
            let recorded = workspace.super_workspace.as_mut().unwrap();
            recorded.members = (0..16)
                .map(|index| {
                    member(
                        &format!("prj_{index}"),
                        &format!("repo-{index}"),
                        &format!("{DIRECTORY}/repo-{index}"),
                        &format!("/repositories/{index}"),
                    )
                })
                .collect();
            workspace
        })
        .unwrap();
    assert_refused(fixture.add("prj_elsewhere"), "at most 16 projects");
    // Only the member of the creation was ever checked out.
    assert_eq!(fixture.managed.state.lock().unwrap().members.len(), 1);
}

#[test]
fn a_checkout_that_fails_adds_no_member() {
    let fixture = Fixture::new(&["prj_repo"]);
    let before = fixture.stored();
    fixture.managed.state.lock().unwrap().fail_member = Some("elsewhere".to_owned());
    let error = fixture.add("prj_elsewhere").unwrap_err();
    assert_eq!(error.code(), "unknown", "{error}");
    assert_eq!(fixture.stored(), before);
}

#[test]
fn a_member_that_cannot_be_recorded_leaves_no_checkout_and_no_branch_of_its_own() {
    let fixture = Fixture::new(&["prj_repo"]);
    let removed = (slot("elsewhere"), "/elsewhere".to_owned());
    let branch = ("/elsewhere".to_owned(), "brave-otter".to_owned());

    *fixture.workspaces.fail_upsert.lock().unwrap() = true;
    let error = fixture.add("prj_elsewhere").unwrap_err();
    assert_eq!(error.code(), "registry_io", "{error}");
    {
        let mut state = fixture.managed.state.lock().unwrap();
        assert_eq!(state.removed_members, std::slice::from_ref(&removed));
        assert_eq!(state.discarded, std::slice::from_ref(&branch));
        // The next attempt finds a branch that was there before it.
        state.local_branches.push(branch.clone());
    }
    fixture.add("prj_elsewhere").unwrap_err();
    {
        let mut state = fixture.managed.state.lock().unwrap();
        assert_eq!(state.removed_members, [removed.clone(), removed.clone()]);
        assert_eq!(state.discarded, [branch]);
        state.fail_remove = true;
    }
    let error = fixture.add("prj_elsewhere").unwrap_err();
    assert!(
        matches!(&error, WorktreesError::Rollback { cause, .. } if **cause == WorktreesError::Registry),
        "{error}"
    );
    assert_eq!(fixture.member_names(), ["repo"]);
}

#[test]
fn a_workspace_archived_during_the_checkout_gains_no_member() {
    let fixture = Fixture::new(&["prj_repo"]);
    *fixture.workspaces.archive_first.lock().unwrap() = true;
    let error = fixture.add("prj_elsewhere").unwrap_err();
    assert_eq!(error.code(), "unknown_workspace", "{error}");
    assert_eq!(fixture.member_names(), ["repo"]);
    let state = fixture.managed.state.lock().unwrap();
    assert_eq!(state.removed_members.len(), 1);
    assert_eq!(state.discarded.len(), 1);
}

#[test]
fn a_listener_failure_keeps_a_member_change_that_was_stored() {
    let fixture = Fixture::new(&["prj_repo"]);
    *fixture.workspaces.fail_observer.lock().unwrap() = true;
    let added = fixture.add("prj_elsewhere").unwrap();
    assert_eq!(names(&added), ["repo", "elsewhere"]);
    assert!(
        fixture
            .managed
            .state
            .lock()
            .unwrap()
            .removed_members
            .is_empty()
    );
    let removed = fixture.remove("prj_elsewhere").unwrap();
    assert_eq!(names(&removed), ["repo"]);
    assert_eq!(fixture.stored(), removed);
}

#[test]
fn a_removed_project_loses_its_checkout_and_keeps_its_branch() {
    let fixture = Fixture::new(&["prj_repo", "prj_elsewhere"]);
    // Teardown sees the member that leaves, and no other.
    let teardown = fixture
        .service
        .removable_member(&fixture.edit(), "prj_repo")
        .unwrap();
    assert_eq!(names(&teardown), ["repo"]);
    assert_eq!(fixture.member_names(), ["repo", "elsewhere"]);

    let updated = fixture.remove("prj_repo").unwrap();
    assert_eq!(names(&updated), ["elsewhere"]);
    assert_eq!(updated.updated_at, "edited");
    assert_eq!(fixture.stored(), updated);
    let state = fixture.managed.state.lock().unwrap();
    assert_eq!(state.removed_members, [(slot("repo"), "/repo".to_owned())]);
    assert!(state.discarded.is_empty() && state.removed_super.is_empty());
}

#[test]
fn a_project_that_must_stay_is_not_removed() {
    let fixture = Fixture::new(&["prj_repo", "prj_elsewhere"]);
    assert_refused(fixture.remove("prj_app"), "is not in this workspace");

    // The member checkout, or a directory in it, opened as a Workspace of its own.
    let member_root = format!("{DIRECTORY}/repo");
    fixture.workspaces.records.lock().unwrap().push(workspace(
        "wks_member",
        &format!("{member_root}/app"),
        &member_root,
        "prj_repo",
    ));
    assert_refused(fixture.remove("prj_repo"), "archive that workspace first");
    assert!(
        fixture
            .managed
            .state
            .lock()
            .unwrap()
            .removed_members
            .is_empty()
    );
    // It holds no other member, and none once archived.
    fixture.remove("prj_elsewhere").unwrap();
    fixture.add("prj_elsewhere").unwrap();
    fixture
        .workspaces
        .archive(
            "wks_member",
            "archived",
            &WorkspaceArchiveContext::default(),
        )
        .unwrap();
    fixture.remove("prj_repo").unwrap();

    assert_refused(
        fixture.remove("prj_elsewhere"),
        "archive the workspace instead",
    );
    assert_eq!(fixture.member_names(), ["elsewhere"]);
}

#[test]
fn a_checkout_that_cannot_be_removed_stays_a_member() {
    let fixture = Fixture::new(&["prj_repo", "prj_elsewhere"]);
    let before = fixture.stored();
    fixture.managed.state.lock().unwrap().fail_remove = true;
    let error = fixture.remove("prj_repo").unwrap_err();
    assert_eq!(error.code(), "unknown", "{error}");
    assert_eq!(fixture.stored(), before);
}

#[test]
fn only_an_active_super_workspace_is_edited_and_by_one_request_at_a_time() {
    let fixture = Fixture::new(&["prj_repo"]);
    fixture.workspaces.records.lock().unwrap().push(workspace(
        "wks_plain",
        "/repo",
        "/repo",
        "prj_repo",
    ));
    assert_refused(
        fixture.service.begin_member_edit("wks_plain"),
        "not a super workspace",
    );
    let unknown = |id: &str| {
        let error = fixture.service.begin_member_edit(id).unwrap_err();
        assert_eq!(error.code(), "unknown_workspace", "{error}");
    };
    unknown("wks_missing");

    let edit = fixture.edit();
    assert_eq!(edit.workspace_id(), "wks_super");
    assert_refused(
        fixture.service.begin_member_edit("wks_super"),
        "already being changed",
    );
    drop(edit);
    drop(fixture.edit());

    assert_eq!(setup_in_progress().code(), "invalid_request");
    fixture
        .service
        .archive(&archive_workspace("wks_super"), "archived")
        .unwrap();
    unknown("wks_super");
    // The host has no super workspace left, and so no Project for them.
    let project = fixture.stored().project_id;
    assert!(
        fixture
            .projects
            .get(&project)
            .unwrap()
            .unwrap()
            .is_archived()
    );
}
