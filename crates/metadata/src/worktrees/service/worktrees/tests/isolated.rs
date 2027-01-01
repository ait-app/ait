use domain::workspace::sandbox::WorkspaceSandbox;

use super::*;

pub(super) fn plain_project(id: &str, root: &str) -> PersistedProjectRecord {
    let mut plain = project(id);
    root.clone_into(&mut plain.root_path);
    plain.kind = PersistedProjectKind::NonGit;
    plain
}

/// A request for the directory `cwd` that names no branch, as clients send it outside Git.
pub(super) fn directory_input(project_id: Option<&str>, cwd: &str) -> CreateWorktree {
    CreateWorktree {
        cwd: cwd.to_owned(),
        ref_name: None,
        ..create_input(project_id)
    }
}

#[test]
fn a_directory_outside_git_gets_an_isolated_copy_that_keeps_the_selected_offset() {
    let projects = Projects::default();
    projects.upsert(&plain_project("plain", "/plain")).unwrap();
    let workspaces = Workspaces::default();
    let managed = Managed::default();
    let mut input = directory_input(Some("plain"), "/plain/docs/guide");
    input.sandbox = Some(WorkspaceSandbox::WorktreeWrites);

    let created = service(&projects, &workspaces, &managed)
        .create(&input, "created")
        .unwrap();

    let workspace = created.workspace;
    assert!(workspace.is_isolated_directory());
    assert_eq!(workspace.kind, PersistedWorkspaceKind::Directory);
    assert_eq!(workspace.cwd, "/managed/copy/topic/docs/guide");
    assert_eq!(
        workspace.worktree_root.as_deref(),
        Some("/managed/copy/topic")
    );
    assert_eq!(workspace.main_repo_root.as_deref(), Some("/plain"));
    assert_eq!(workspace.display_name, "topic");
    assert_eq!((workspace.branch, workspace.base_branch), (None, None));
    assert_eq!(workspace.sandbox, Some(WorkspaceSandbox::WorktreeWrites));
    assert_eq!(
        workspace.auto_name.and_then(|name| name.placeholder_branch),
        None
    );
    // The Project stays outside Git, unlike one that gets a Git worktree.
    assert_eq!(
        projects.get("plain").unwrap().unwrap().kind,
        PersistedProjectKind::NonGit
    );
    let state = managed.state.lock().unwrap();
    assert_eq!(
        state.isolated,
        [IsolatedDirectoryCreate {
            source: "/plain".to_owned(),
            cwd: "/plain/docs/guide".to_owned(),
            slug: "topic".to_owned(),
        }]
    );
    assert!(state.created_inputs.is_empty());
}

#[test]
fn without_a_project_the_innermost_plain_one_or_a_new_one_owns_the_copy() {
    let projects = Projects::default();
    for (id, root) in [("outer", "/plain"), ("inner", "/plain/docs")] {
        projects.upsert(&plain_project(id, root)).unwrap();
    }
    let mut archived = plain_project("archived", "/plain/docs/guide");
    archived.archived_at = Some("archived".to_owned());
    projects.upsert(&archived).unwrap();
    let managed = Managed::default();
    let service = service(&projects, &Workspaces::default(), &managed);

    let inner = service
        .create(&directory_input(None, "/plain/docs/guide"), "created")
        .unwrap();
    assert_eq!(inner.project.project_id, "inner");
    assert_eq!(
        inner.workspace.main_repo_root.as_deref(),
        Some("/plain/docs")
    );
    assert_eq!(inner.workspace.cwd, "/managed/copy/topic/guide");

    let new = service
        .create(&directory_input(None, "/notes"), "created")
        .unwrap();
    assert_eq!(new.project.root_path, "/notes");
    assert_eq!(new.project.kind, PersistedProjectKind::NonGit);
    assert_eq!(new.workspace.cwd, "/managed/copy/topic");
}

#[test]
fn a_copy_of_a_copy_is_made_from_the_original_directory() {
    let projects = Projects::default();
    projects.upsert(&plain_project("plain", "/plain")).unwrap();
    let managed = Managed::default();
    let service = service(&projects, &Workspaces::default(), &managed);
    let first = service
        .create(&directory_input(Some("plain"), "/plain/docs"), "created")
        .unwrap();
    let mut input = directory_input(Some("plain"), &first.workspace.cwd);
    input.worktree_slug = Some("second".to_owned());

    let second = service.create(&input, "created").unwrap();

    assert_eq!(second.workspace.cwd, "/managed/copy/second/docs");
    assert_eq!(second.workspace.main_repo_root.as_deref(), Some("/plain"));
}

#[test]
fn a_directory_outside_git_refuses_branches_and_hosts_that_cannot_copy_it() {
    let projects = Projects::default();
    projects.upsert(&plain_project("plain", "/plain")).unwrap();
    let workspaces = Workspaces::default();
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);
    let plain = || directory_input(Some("plain"), "/plain");
    let named = || Some("main".to_owned());
    for input in [
        CreateWorktree {
            ref_name: named(),
            ..plain()
        },
        CreateWorktree {
            base_branch: named(),
            ..plain()
        },
        CreateWorktree {
            branch_name: named(),
            ..plain()
        },
        CreateWorktree {
            linked_work: Some(domain::workspace::records::LinkedWork {
                kind: domain::workspace::records::WorkKind::Issue,
                number: 7_u64.try_into().expect("nonzero issue number"),
                title: "Fix".to_owned(),
                url: "https://github.com/acme/app/issues/7".to_owned(),
                fixes: true,
            }),
            ..plain()
        },
        CreateWorktree {
            action: CreateAction::Checkout,
            ..plain()
        },
    ] {
        assert_eq!(
            service.create(&input, "created"),
            Err(WorktreeError::NotGitRepository.into())
        );
    }

    managed.state.lock().unwrap().isolation_unavailable = true;
    let error = service.create(&plain(), "created").unwrap_err();
    assert_eq!(error.code(), "not_git_repository");
    assert!(
        error
            .to_string()
            .contains("not supported by this host's worktree setting"),
        "{error}"
    );
    assert!(workspaces.list().unwrap().is_empty());
}

#[test]
fn a_copy_that_cannot_be_registered_is_removed() {
    let projects = Projects::default();
    projects.upsert(&plain_project("plain", "/plain")).unwrap();
    let workspaces = Workspaces::default();
    *workspaces.fail_upsert.lock().unwrap() = true;
    let managed = Managed::default();

    let refused = service(&projects, &workspaces, &managed)
        .create(&directory_input(Some("plain"), "/plain"), "created");

    assert_eq!(refused, Err(WorktreesError::Registry));
    assert_eq!(managed.removals(), ["/managed/copy/topic"]);
}

#[test]
fn archiving_removes_the_copy_with_its_last_workspace_and_never_the_original() {
    let projects = Projects::default();
    projects.upsert(&plain_project("plain", "/plain")).unwrap();
    let workspaces = Workspaces::default();
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);
    let isolated = service
        .create(&directory_input(Some("plain"), "/plain/docs"), "created")
        .unwrap()
        .workspace;
    // Another Workspace opened on a directory of the copy.
    let mut opened = isolated.clone();
    opened.workspace_id = "opened".to_owned();
    opened.cwd = "/managed/copy/topic/notes".to_owned();
    let mut original = workspace("original", "/plain", "", "plain");
    original.kind = PersistedWorkspaceKind::Directory;
    original.worktree_root = None;
    original.main_repo_root = None;
    original.is_managed_worktree = false;
    // A repository inside the copy, whose record does not say that the copy would be deleted.
    let mut nested = original.clone();
    nested.workspace_id = "nested".to_owned();
    nested.cwd = "/managed/copy/topic/library".to_owned();
    nested.kind = PersistedWorkspaceKind::LocalCheckout;
    for record in [&opened, &original, &nested] {
        workspaces
            .upsert(record, WorkspaceMutationContext::default())
            .unwrap();
    }
    let archive = |workspace: &PersistedWorkspaceRecord| {
        service
            .archive(
                &ArchiveWorktree {
                    workspace_id: Some(workspace.workspace_id.clone()),
                    worktree_path: Some(workspace.cwd.clone()),
                    ..archive_input(ArchiveScope::Workspace)
                },
                "archived",
            )
            .unwrap();
    };
    let records = workspaces.list().unwrap();
    let reclaims = |workspace| archive_removed_directory(&managed, &records, workspace);
    assert_eq!(reclaims(&isolated).as_deref(), Some("/managed/copy/topic"));
    assert_eq!(reclaims(&original), None);
    assert_eq!(reclaims(&nested), None);
    let owned = workspace_ownership(&managed, &isolated).unwrap();
    assert_eq!(owned.repo_root, None, "the original is no repository");

    for workspace in [&original, &nested, &isolated] {
        archive(workspace);
    }
    assert!(managed.removals().is_empty());
    archive(&opened);
    assert_eq!(managed.removals(), ["/managed/copy/topic"]);
}

#[test]
fn changes_are_applied_only_for_an_active_writable_isolated_directory() {
    let projects = Projects::default();
    projects.upsert(&plain_project("plain", "/plain")).unwrap();
    let workspaces = Workspaces::default();
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);
    let isolated = service
        .create(&directory_input(Some("plain"), "/plain/docs"), "created")
        .unwrap()
        .workspace;
    let outcome = AppliedDirectory {
        written: 0,
        deleted: 0,
        conflicts: vec!["docs/a.md".to_owned()],
    };
    managed.state.lock().unwrap().apply_result = outcome.clone();
    let id = isolated.workspace_id.as_str();
    assert_eq!(service.apply_directory(id, false), Ok(outcome.clone()));
    assert_eq!(service.apply_directory(id, true), Ok(outcome));
    let calls = [false, true].map(|force| ("/managed/copy/topic".to_owned(), force));
    assert_eq!(managed.state.lock().unwrap().applied, calls);

    let worktree = workspace(
        "worktree",
        "/managed/hash/topic",
        "/managed/hash/topic",
        "plain",
    );
    let mut read_only = isolated.clone();
    read_only.workspace_id = "read-only".to_owned();
    read_only.sandbox = Some(WorkspaceSandbox::ReadOnly);
    let mut archived = isolated;
    archived.workspace_id = "archived".to_owned();
    archived.archived_at = Some("archived".to_owned());
    for (record, code) in [
        (worktree, "invalid_request"),
        (read_only, "invalid_request"),
        (archived, "unknown_workspace"),
    ] {
        workspaces
            .upsert(&record, WorkspaceMutationContext::default())
            .unwrap();
        let refused = service
            .apply_directory(&record.workspace_id, true)
            .unwrap_err();
        assert_eq!(refused.code(), code, "{}", record.workspace_id);
    }
    assert_eq!(
        service.apply_directory("missing", true).unwrap_err().code(),
        "unknown_workspace"
    );
    assert_eq!(managed.state.lock().unwrap().applied.len(), 2);
}
