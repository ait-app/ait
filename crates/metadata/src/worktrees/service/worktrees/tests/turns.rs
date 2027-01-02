//! Rewinding a Workspace to a checkpoint, and forking one from it.

use domain::workspace::records::{SuperWorkspace, UntrustedWorkspaceSource, WorkspaceGithub};

use super::super::turns::ForkWorkspace;
use super::*;

const ROOT: &str = "/managed/hash/topic";

/// Services with the Workspace `source` in `/managed/hash/topic/app` of an active Project.
fn fixture() -> (Workspaces, Managed, Worktrees) {
    let projects = Projects::default();
    projects.upsert(&project("prj")).expect("project");
    let workspaces = Workspaces::default();
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);
    add(&workspaces, "source", |_| {});
    (workspaces, managed, service)
}

fn add(workspaces: &Workspaces, id: &str, change: impl FnOnce(&mut PersistedWorkspaceRecord)) {
    let mut record = workspace(id, "/managed/hash/topic/app", ROOT, "prj");
    change(&mut record);
    workspaces.records.lock().expect("workspaces").push(record);
}

fn fork(branch_name: Option<&str>, title: Option<&str>) -> ForkWorkspace {
    ForkWorkspace {
        source_workspace_id: "source".to_owned(),
        commit: "c0ffee".to_owned(),
        branch_name: branch_name.map(str::to_owned),
        title: title.map(str::to_owned),
    }
}

#[test]
fn a_rewind_names_every_active_workspace_of_the_checkout() {
    let (workspaces, managed, service) = fixture();
    add(&workspaces, "sibling", |record| {
        ROOT.clone_into(&mut record.cwd);
    });
    add(&workspaces, "directory", |record| {
        record.kind = PersistedWorkspaceKind::LocalCheckout;
        record.worktree_root = None;
    });
    add(&workspaces, "archived", |record| {
        record.archived_at = Some("2026-01-02T00:00:00.000Z".to_owned());
    });
    add(&workspaces, "elsewhere", |record| {
        "/managed/hash/other".clone_into(&mut record.cwd);
        record.worktree_root = None;
    });
    add(&workspaces, "parent", |record| {
        "/managed/hash".clone_into(&mut record.cwd);
        record.worktree_root = None;
    });
    add(&workspaces, "super", |record| {
        "/managed/hash".clone_into(&mut record.cwd);
        record.worktree_root = None;
        record.super_workspace = Some(SuperWorkspace {
            members: Vec::new(),
        });
    });

    let target = service.rewind_target("source").expect("target");
    assert_eq!(
        target.workspace_ids,
        ["source", "sibling", "directory", "super"]
    );
    service.rewind(&target, "c0ffee").expect("rewind");
    assert_eq!(
        managed.state.lock().expect("managed").rewound,
        [(ROOT.to_owned(), "c0ffee".to_owned())]
    );

    // Its Agents would not be paused.
    add(&workspaces, "late", |_| {});
    let error = service.rewind(&target, "c0ffee").expect_err("changed");
    assert_eq!(error.code(), "invalid_request");
    assert_eq!(managed.state.lock().expect("managed").rewound.len(), 1);
}

#[test]
fn workspaces_without_a_checkout_of_their_own_to_write_are_refused() {
    let (workspaces, managed, service) = fixture();
    let archived = |record: &mut PersistedWorkspaceRecord| {
        record.archived_at = Some("2026-01-02T00:00:00.000Z".to_owned());
    };
    add(&workspaces, "archived", archived);
    add(&workspaces, "read-only", |record| {
        record.sandbox = Some(WorkspaceSandbox::ReadOnly);
    });
    add(&workspaces, "super", |record| {
        record.super_workspace = Some(SuperWorkspace {
            members: Vec::new(),
        });
    });
    add(&workspaces, "outside", |record| {
        "/repo/app".clone_into(&mut record.cwd);
        record.worktree_root = None;
    });
    for (id, code) in [
        ("missing", "unknown_workspace"),
        ("archived", "unknown_workspace"),
        ("read-only", "invalid_request"),
        ("super", "invalid_request"),
        ("outside", "not_allowed"),
    ] {
        let error = service.rewind_target(id).expect_err(id);
        assert_eq!(error.code(), code, "{id}");
        let mut input = fork(None, None);
        id.clone_into(&mut input.source_workspace_id);
        let error = service.fork(&input, "created").expect_err(id);
        assert_eq!(error.code(), code, "{id}");
    }
    let state = managed.state.lock().expect("managed");
    assert!(state.forked.is_empty() && state.rewound.is_empty());
}

#[test]
fn a_fork_joins_the_project_and_keeps_the_limits_of_its_source() {
    let (workspaces, managed, service) = fixture();
    let untrusted = UntrustedWorkspaceSource::ChangeRequest {
        forge: "github".to_owned(),
        number: 7,
        head_repository: "stranger/repo".to_owned(),
    };
    {
        let mut records = workspaces.records.lock().expect("workspaces");
        let source = &mut records[0];
        source.sandbox = Some(WorkspaceSandbox::WorktreeWrites);
        source.untrusted_source = Some(untrusted.clone());
        source.github = Some(WorkspaceGithub {
            archive_url: Some("https://github.com/acme/app/pull/7".to_owned()),
            archive_at: Some(123),
            ..Default::default()
        });
    }

    let created = service
        .fork(&fork(None, None), "created")
        .expect("fork")
        .workspace;

    assert_eq!(created.project_id, "prj");
    assert_eq!(created.sandbox, Some(WorkspaceSandbox::WorktreeWrites));
    assert_eq!(created.untrusted_source, Some(untrusted));
    assert!(created.github.is_none());
    assert_eq!(created.branch.as_deref(), Some("topic-fork"));
    assert!(created.is_managed_worktree);
    let named = created.auto_name.expect("named after its first prompt");
    assert_eq!(named.placeholder_branch.as_deref(), Some("topic-fork"));

    let chosen = service
        .fork(&fork(Some(" Try/Other "), Some("Second try")), "created")
        .expect("fork")
        .workspace;
    assert_eq!(chosen.title.as_deref(), Some("Second try"));
    assert_eq!(chosen.auto_name, None);
    let state = managed.state.lock().expect("managed");
    let inputs: Vec<_> = state
        .forked
        .iter()
        .map(|input| {
            (
                &*input.cwd,
                &*input.commit,
                &*input.branch_name,
                &*input.slug,
            )
        })
        .collect();
    assert_eq!(
        inputs,
        [
            (
                "/managed/hash/topic/app",
                "c0ffee",
                "topic-fork",
                "topic-fork"
            ),
            (
                "/managed/hash/topic/app",
                "c0ffee",
                "Try/Other",
                "try-other"
            ),
        ]
    );
}

#[test]
fn an_unregistered_fork_leaves_neither_checkout_nor_branch() {
    let (workspaces, managed, service) = fixture();
    *workspaces.fail_upsert.lock().expect("fail flag") = true;

    let error = service
        .fork(&fork(None, None), "created")
        .expect_err("registry failure");

    assert_eq!(error, WorktreesError::Registry);
    let state = managed.state.lock().expect("managed");
    assert_eq!(state.removed, [ROOT]);
    assert_eq!(
        state.discarded,
        [("/repo".to_owned(), "topic-fork".to_owned())]
    );
}
