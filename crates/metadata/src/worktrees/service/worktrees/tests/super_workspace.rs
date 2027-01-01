use domain::workspace::identity::SUPER_WORKSPACE_PROJECT_KEY;
use domain::workspace::records::{PendingWorkspaceName, SuperWorkspaceMember};
use domain::workspace::worktrees::SuperWorkspaceCreation;
use model::workspace::worktrees::WorktreeProvisioning;

use super::*;
use crate::worktrees::service::worktrees::provisioning::WorkspaceWorktrees;

mod members;
mod project;

const DIRECTORY: &str = "/managed/brave-otter";

/// Projects in three repositories, one outside Git and one archived.
fn projects() -> Projects {
    let rooted = |id: &str, root: &str| PersistedProjectRecord {
        root_path: root.to_owned(),
        display_name: basename(root),
        ..project(id)
    };
    let projects = Projects::default();
    projects.0.lock().unwrap().extend([
        rooted("prj_repo", "/repo"),
        rooted("prj_app", "/repo/app"),
        rooted("prj_elsewhere", "/elsewhere"),
        rooted("prj_nested", "/repo/nested"),
        rooted("prj_other_nested", "/plain/nested"),
        rooted("prj_plain", "/plain"),
        PersistedProjectRecord {
            archived_at: Some("2026-01-02T00:00:00.000Z".to_owned()),
            ..rooted("prj_archived", "/elsewhere")
        },
    ]);
    projects
}

fn creation(project_ids: &[&str]) -> SuperWorkspaceCreation {
    SuperWorkspaceCreation {
        project_ids: project_ids.iter().map(|id| (*id).to_owned()).collect(),
        workspace_id: Some("wks_super".to_owned()),
        title: None,
        worktree_slug: Some("brave-otter".to_owned()),
        first_agent_prompt: None,
        expects_initial_agent: false,
    }
}

fn member(project_id: &str, name: &str, cwd: &str, repo_root: &str) -> SuperWorkspaceMember {
    SuperWorkspaceMember {
        project_id: project_id.to_owned(),
        name: name.to_owned(),
        worktree_root: format!("{DIRECTORY}/{name}"),
        cwd: cwd.to_owned(),
        main_repo_root: repo_root.to_owned(),
        branch: "brave-otter".to_owned(),
        base_branch: Some("refs/heads/main".to_owned()),
    }
}

fn owned_directory() -> OwnedSuperWorkspace {
    OwnedSuperWorkspace {
        directory: DIRECTORY.to_owned(),
        repo_roots: vec!["/repo".to_owned(), "/elsewhere".to_owned()],
    }
}

fn archive_workspace(id: &str) -> ArchiveWorktree {
    ArchiveWorktree {
        workspace_id: Some(id.to_owned()),
        worktree_path: None,
        ..archive_input(ArchiveScope::Workspace)
    }
}

#[test]
fn creation_places_one_member_per_project_under_the_super_project() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    let service = service(&projects, &workspaces, &managed);
    let created = service
        .create_super(
            &SuperWorkspaceCreation {
                first_agent_prompt: Some("  Fix the login flow\nand more".to_owned()),
                expects_initial_agent: true,
                ..creation(&["prj_app", "prj_elsewhere"])
            },
            "2026-03-01T00:00:00.000Z",
        )
        .unwrap();

    assert_eq!(
        created.project.project_key.as_deref(),
        Some(SUPER_WORKSPACE_PROJECT_KEY)
    );
    assert_eq!(created.project.kind, PersistedProjectKind::NonGit);
    assert_eq!(created.project.display_name, "Super Workspaces");
    assert_eq!(created.project.root_path, "/managed/.super-workspaces");
    let workspace = created.workspace;
    assert_eq!(workspace.workspace_id, "wks_super");
    assert_eq!(workspace.project_id, created.project.project_id);
    assert_eq!(workspace.cwd, DIRECTORY);
    assert_eq!(workspace.kind, PersistedWorkspaceKind::Directory);
    assert_eq!(workspace.display_name, "brave-otter");
    assert_eq!(workspace.title.as_deref(), Some("Fix the login flow"));
    assert_eq!(
        workspace.auto_name,
        Some(PendingWorkspaceName {
            placeholder_branch: None
        })
    );
    assert_eq!(
        (&workspace.branch, &workspace.worktree_root),
        (&None, &None)
    );
    assert!(!workspace.is_managed_worktree);
    // The member keeps the project's place inside its repository as its own directory.
    assert_eq!(
        workspace.super_workspace.as_ref().unwrap().members,
        [
            member("prj_app", "repo", "/managed/brave-otter/repo/app", "/repo"),
            member(
                "prj_elsewhere",
                "elsewhere",
                "/managed/brave-otter/elsewhere",
                "/elsewhere"
            ),
        ]
    );
    assert_eq!(workspaces.get("wks_super").unwrap(), Some(workspace));
    assert_eq!(
        workspaces
            .contexts
            .lock()
            .unwrap()
            .iter()
            .map(|context| context.expects_initial_agent)
            .collect::<Vec<_>>(),
        [Some(true)]
    );
    let state = managed.state.lock().unwrap();
    assert_eq!(state.super_directories, ["brave-otter"]);
    assert_eq!(state.super_repositories, [["/repo", "/elsewhere"]]);
    assert!(state.members.iter().all(|(input, slot)| {
        slot.directory == DIRECTORY
            && input.slug == "brave-otter"
            && input.mode
                == WorktreeCreateMode::BranchOff {
                    base_ref: None,
                    branch_name: "brave-otter".to_owned(),
                }
    }));
    assert!(state.created_inputs.is_empty() && state.removed_super.is_empty());
}

#[test]
fn every_super_workspace_shares_the_one_super_project() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    let service = service(&projects, &workspaces, &managed);
    let first = service
        .create_super(&creation(&["prj_repo"]), "first")
        .unwrap();
    let second = service
        .create_super(
            &SuperWorkspaceCreation {
                workspace_id: None,
                title: Some("  Release train ".to_owned()),
                worktree_slug: None,
                ..creation(&["prj_elsewhere"])
            },
            "second",
        )
        .unwrap();
    assert_eq!(first.project, second.project);
    assert_ne!(first.workspace.workspace_id, second.workspace.workspace_id);
    assert_eq!(second.workspace.title.as_deref(), Some("Release train"));
    assert_eq!(second.workspace.auto_name, None);
    // A generated name is a worktree name, which always has the hyphen a directory needs.
    let name = managed.state.lock().unwrap().super_directories[1].clone();
    assert!(name.starts_with("worktree-") && name.len() > "worktree-".len());
}

#[test]
fn names_keep_a_hyphen_in_the_directory_and_tell_equal_repository_names_apart() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    let service = service(&projects, &workspaces, &managed);
    let created = service
        .create_super(
            &SuperWorkspaceCreation {
                worktree_slug: Some("Feature".to_owned()),
                ..creation(&["prj_nested", "prj_other_nested"])
            },
            "created",
        )
        .unwrap();
    assert_eq!(created.workspace.cwd, "/managed/super-feature");
    let members = created.workspace.super_workspace.unwrap().members;
    assert_eq!(
        members
            .iter()
            .map(|member| (member.name.as_str(), member.branch.as_str()))
            .collect::<Vec<_>>(),
        [("nested", "super-feature"), ("nested-2", "super-feature")]
    );
}

#[test]
fn a_name_that_is_a_branch_somewhere_moves_the_directory_and_every_branch_together() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    // An earlier workspace of this name was archived: its branches stayed behind.
    managed.state.lock().unwrap().taken_branches = vec!["brave-otter".to_owned()];
    let service = service(&projects, &workspaces, &managed);
    let workspace = service
        .create_super(&creation(&["prj_repo", "prj_elsewhere"]), "created")
        .unwrap()
        .workspace;
    assert_eq!(workspace.cwd, "/managed/brave-otter-1");
    assert_eq!(workspace.display_name, "brave-otter-1");
    assert_eq!(
        workspace
            .super_workspace
            .unwrap()
            .members
            .iter()
            .map(|member| member.branch.as_str())
            .collect::<Vec<_>>(),
        ["brave-otter-1", "brave-otter-1"]
    );
    let state = managed.state.lock().unwrap();
    assert!(state.members.iter().all(|(input, _)| {
        input.mode
            == WorktreeCreateMode::BranchOff {
                base_ref: None,
                branch_name: "brave-otter-1".to_owned(),
            }
    }));
}

#[test]
fn a_bad_selection_is_refused_before_anything_is_created() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    workspaces
        .records
        .lock()
        .unwrap()
        .push(workspace("wks_taken", "/repo", "/repo", "prj_repo"));
    let service = service(&projects, &workspaces, &managed);
    let super_project = service
        .create_super(&creation(&["prj_repo"]), "created")
        .unwrap()
        .project
        .project_id;
    let many = (0..17).map(|_| "prj_repo").collect::<Vec<_>>();
    let refused = |input: SuperWorkspaceCreation| {
        let error = service.create_super(&input, "refused").unwrap_err();
        assert_eq!(
            managed.state.lock().unwrap().super_directories,
            ["brave-otter"]
        );
        error
    };
    let fresh = |project_ids: &[&str]| SuperWorkspaceCreation {
        workspace_id: None,
        ..creation(project_ids)
    };
    for (input, message) in [
        (fresh(&[]), "at least one project"),
        (fresh(&many), "at most 16 projects"),
        (fresh(&["prj_repo", "prj_repo"]), "selected twice"),
        (fresh(&["prj_repo", "prj_app"]), "same Git repository"),
        (fresh(&[&super_project]), "cannot be a member"),
        (
            SuperWorkspaceCreation {
                workspace_id: Some("wks_taken".to_owned()),
                ..creation(&["prj_repo"])
            },
            "workspaceId already exists",
        ),
    ] {
        let error = refused(input);
        assert!(
            matches!(&error, WorktreesError::Worktree(WorktreeError::Invalid(text)) if text.contains(message)),
            "{error}"
        );
    }
    assert_eq!(
        refused(fresh(&["prj_missing"])),
        WorktreesError::UnknownProject("prj_missing".to_owned())
    );
    assert_eq!(
        refused(fresh(&["prj_archived"])),
        WorktreesError::ArchivedProject("prj_archived".to_owned())
    );
    assert_eq!(
        refused(fresh(&["prj_repo", "prj_plain"])).kind(),
        WorktreeFailureKind::NotGitRepository
    );
}

#[test]
fn a_failed_creation_removes_the_directory_and_registers_nothing() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    let service = service(&projects, &workspaces, &managed);
    let input = creation(&["prj_repo", "prj_elsewhere"]);

    managed.state.lock().unwrap().fail_member = Some("elsewhere".to_owned());
    assert_eq!(
        service.create_super(&input, "created").unwrap_err(),
        WorktreesError::Worktree(WorktreeError::Io("member denied".to_owned()))
    );
    managed.state.lock().unwrap().fail_member = None;
    *workspaces.fail_upsert.lock().unwrap() = true;
    assert_eq!(
        service.create_super(&input, "created").unwrap_err(),
        WorktreesError::Registry
    );
    assert_eq!(
        managed.state.lock().unwrap().removed_super,
        [owned_directory(), owned_directory()]
    );
    assert!(workspaces.records.lock().unwrap().is_empty());
    // Each attempt takes back the branches of the members it had created, and no others.
    let branch = |repo_root: &str| (repo_root.to_owned(), "brave-otter".to_owned());
    assert_eq!(
        managed.state.lock().unwrap().discarded,
        [branch("/repo"), branch("/repo"), branch("/elsewhere")]
    );

    managed.state.lock().unwrap().fail_remove = true;
    let error = service.create_super(&input, "created").unwrap_err();
    assert!(
        matches!(&error, WorktreesError::Rollback { cause, .. } if **cause == WorktreesError::Registry),
        "{error}"
    );
    // A checkout that could not be removed keeps its branch.
    assert_eq!(managed.state.lock().unwrap().discarded.len(), 3);
}

#[test]
fn a_listener_failure_after_the_record_is_stored_keeps_the_workspace() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    *workspaces.fail_observer.lock().unwrap() = true;
    let service = service(&projects, &workspaces, &managed);
    let created = service
        .create_super(&creation(&["prj_repo"]), "created")
        .unwrap();
    assert_eq!(
        workspaces.get("wks_super").unwrap(),
        Some(created.workspace)
    );
    let state = managed.state.lock().unwrap();
    assert!(state.removed_super.is_empty() && state.discarded.is_empty());
}

#[test]
fn provisioning_reports_the_wire_error_codes() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    let adapter = WorkspaceWorktrees::new(Arc::new(Mutex::new(service(
        &projects,
        &workspaces,
        &managed,
    ))));
    for (project_ids, code) in [
        (vec!["prj_missing"], "unknown_project"),
        (vec!["prj_archived"], "archived_project"),
        (vec!["prj_plain"], "not_git_repository"),
        (vec!["prj_repo", "prj_app"], "invalid_request"),
        (vec![], "invalid_request"),
    ] {
        let error = adapter
            .create_super(&creation(&project_ids), "created")
            .unwrap_err();
        assert_eq!(error.code, code, "{}", error.message);
    }
    let created = adapter
        .create_super(&creation(&["prj_repo"]), "created")
        .unwrap();
    assert_eq!(created.workspace.cwd, DIRECTORY);
    assert_eq!(
        created.project.project_key.as_deref(),
        Some(SUPER_WORKSPACE_PROJECT_KEY)
    );
}

#[test]
fn archiving_a_super_workspace_selects_it_for_teardown_and_removes_its_directory() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    let service = service(&projects, &workspaces, &managed);
    service
        .create_super(&creation(&["prj_repo", "prj_elsewhere"]), "created")
        .unwrap();

    let pending = service
        .begin_archive(&archive_workspace("wks_super"), "archived")
        .unwrap();
    assert_eq!(pending.workspace_ids, ["wks_super"]);
    let target = service.teardown_workspace(&pending).unwrap().unwrap();
    assert_eq!(target.workspace_id, "wks_super");
    assert!(target.is_archived() && target.super_workspace.is_some());
    service.finish_archive(pending).unwrap();
    let state = managed.state.lock().unwrap();
    assert_eq!(state.removed_super, [owned_directory()]);
    assert!(state.removed.is_empty());
}

#[test]
fn merged_member_keeps_the_live_super_workspace_intact() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    let service = service(&projects, &workspaces, &managed);
    service
        .create_super(&creation(&["prj_repo", "prj_elsewhere"]), "created")
        .unwrap();
    let root = format!("{DIRECTORY}/repo");
    let mut member = workspace("wks_member", &root, &root, "prj_repo");
    let github = member.github.get_or_insert_default();
    github.archive_url = Some("pr".into());
    github.archive_at = Some(300_000);
    workspaces.records.lock().unwrap().push(member);

    let due = chrono::DateTime::from_timestamp_millis(300_000).unwrap();
    let pending = service
        .begin_merged_archive("wks_member", "pr", due)
        .unwrap();
    assert_eq!(service.teardown_workspace(&pending).unwrap(), None);
    service.finish_archive(pending).unwrap();
    assert!(workspaces.get("wks_member").unwrap().unwrap().is_archived());
    assert!(!workspaces.get("wks_super").unwrap().unwrap().is_archived());
    let state = managed.state.lock().unwrap();
    assert!(state.removed.is_empty() && state.removed_super.is_empty());
}

#[test]
fn a_workspace_inside_the_directory_retains_it_until_the_last_one_is_archived() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    let service = service(&projects, &workspaces, &managed);
    service
        .create_super(&creation(&["prj_repo", "prj_elsewhere"]), "created")
        .unwrap();
    // The member checkout opened as a Workspace of its own.
    let member_root = format!("{DIRECTORY}/repo");
    workspaces.records.lock().unwrap().push(workspace(
        "wks_member",
        &member_root,
        &member_root,
        "prj_repo",
    ));

    // One member never leaves a live super workspace, by either archive scope.
    let worktree_scope = ArchiveWorktree {
        worktree_path: Some(member_root.clone()),
        ..archive_input(ArchiveScope::Worktree)
    };
    assert_eq!(
        service
            .begin_archive(&worktree_scope, "refused")
            .unwrap_err(),
        WorktreesError::Worktree(WorktreeError::Invalid(MEMBER_OF_SUPER_WORKSPACE.to_owned()))
    );
    assert!(!workspaces.get("wks_member").unwrap().unwrap().is_archived());
    let pending = service
        .begin_archive(&archive_workspace("wks_member"), "archived")
        .unwrap();
    assert_eq!(service.teardown_workspace(&pending).unwrap(), None);
    service.finish_archive(pending).unwrap();
    assert!(managed.state.lock().unwrap().removed_super.is_empty());

    // Reopened, the member Workspace now outlives the super workspace and retains the directory.
    workspaces
        .update("wks_member", &|workspace| PersistedWorkspaceRecord {
            archived_at: None,
            ..workspace.clone()
        })
        .unwrap();
    let pending = service
        .begin_archive(&archive_workspace("wks_super"), "archived")
        .unwrap();
    assert_eq!(service.teardown_workspace(&pending).unwrap(), None);
    service.finish_archive(pending).unwrap();
    assert!(managed.state.lock().unwrap().removed_super.is_empty());

    // The last Workspace inside takes the whole directory with it, members' teardown included.
    let pending = service
        .begin_archive(&archive_workspace("wks_member"), "archived")
        .unwrap();
    let target = service.teardown_workspace(&pending).unwrap().unwrap();
    assert_eq!(target.workspace_id, "wks_super");
    service.finish_archive(pending).unwrap();
    let state = managed.state.lock().unwrap();
    assert_eq!(state.removed_super, [owned_directory()]);
    assert!(state.removed.is_empty());
}

#[test]
fn the_super_project_owns_no_ordinary_worktree() {
    let (projects, workspaces, managed) = (projects(), Workspaces::default(), Managed::default());
    let service = service(&projects, &workspaces, &managed);
    let super_project = service
        .create_super(&creation(&["prj_repo"]), "created")
        .unwrap()
        .project
        .project_id;
    assert_eq!(
        service
            .create(&create_input(Some(&super_project)), "created")
            .unwrap_err(),
        WorktreesError::Worktree(WorktreeError::Invalid(
            SUPER_PROJECT_HOLDS_SUPER_WORKSPACES.to_owned()
        ))
    );
    assert!(managed.state.lock().unwrap().created_inputs.is_empty());

    // `git init` in the super workspace directory makes it a repository of its own: a
    // worktree of it, created without naming a project, starts a project for that repository.
    {
        let mut state = managed.state.lock().unwrap();
        DIRECTORY.clone_into(&mut state.create_result.source_cwd);
        DIRECTORY.clone_into(&mut state.create_result.repo_root);
    }
    let created = service
        .create(
            &CreateWorktree {
                linked_work: None,
                cwd: DIRECTORY.to_owned(),
                ..create_input(None)
            },
            "later",
        )
        .unwrap();
    assert_ne!(created.project.project_id, super_project);
    assert_eq!(created.project.root_path, DIRECTORY);
    let kept = projects.get(&super_project).unwrap().unwrap();
    assert_eq!(kept.kind, PersistedProjectKind::NonGit);
}
