use super::*;

const UNSAVED: UnsavedChanges = UnsavedChanges {
    uncommitted_files: 2,
    unpushed_commits: 1,
};

fn single_workspace_service(managed: &Managed) -> (Workspaces, Worktrees) {
    let workspaces = Workspaces::default();
    workspaces.records.lock().unwrap().push(workspace(
        "one",
        "/managed/hash/topic",
        "/managed/hash/topic",
        "prj",
    ));
    let service = service(&Projects::default(), &workspaces, managed);
    (workspaces, service)
}

#[test]
fn unsaved_work_keeps_the_checkout_and_archives_the_record() {
    let managed = Managed::default();
    managed.state.lock().unwrap().unsaved = Ok(UNSAVED);
    let (workspaces, service) = single_workspace_service(&managed);

    let archived = service
        .archive(&archive_input(ArchiveScope::Worktree), "archived")
        .unwrap();

    assert_eq!(
        archived.retained_checkout(),
        Some(&RetainedCheckout::Unsaved(UNSAVED))
    );
    assert_eq!(archived.workspace_ids, ["one"]);
    assert!(managed.state.lock().unwrap().removed.is_empty());
    assert!(workspaces.records.lock().unwrap()[0].is_archived());
}

#[test]
fn confirmed_discard_removes_a_checkout_with_unsaved_work() {
    let managed = Managed::default();
    managed.state.lock().unwrap().unsaved = Ok(UNSAVED);
    let (_workspaces, service) = single_workspace_service(&managed);
    let input = ArchiveWorktree {
        discard_unsaved: true,
        ..archive_input(ArchiveScope::Worktree)
    };

    let archived = service.archive(&input, "archived").unwrap();

    assert_eq!(archived.retained_checkout(), None);
    assert_eq!(
        managed.state.lock().unwrap().removed,
        ["/managed/hash/topic"]
    );
}

#[test]
fn a_checkout_that_cannot_be_inspected_stays_on_disk() {
    let managed = Managed::default();
    managed.state.lock().unwrap().unsaved = Err(WorktreeError::Io("status failed".into()));
    let (_workspaces, service) = single_workspace_service(&managed);

    let archived = service
        .archive(&archive_input(ArchiveScope::Worktree), "archived")
        .unwrap();

    assert_eq!(
        archived.retained_checkout(),
        Some(&RetainedCheckout::Uninspected("status failed".to_owned()))
    );
    assert!(managed.state.lock().unwrap().removed.is_empty());
}

#[test]
fn unsaved_work_skips_teardown_of_the_kept_checkout() {
    let managed = Managed::default();
    let (_workspaces, service) = single_workspace_service(&managed);
    let pending = service
        .begin_archive(&archive_input(ArchiveScope::Worktree), "archived")
        .unwrap();
    managed.state.lock().unwrap().unsaved = Ok(UNSAVED);

    let teardown = service.teardown_workspace(&pending).unwrap();
    let archived = service.finish_archive(pending).unwrap();

    assert_eq!(teardown, None);
    assert!(archived.retained_checkout().is_some());
    assert!(managed.state.lock().unwrap().removed.is_empty());
}

#[test]
fn archive_rpc_reports_the_kept_checkout_and_accepts_a_confirmed_discard() {
    use crate::worktrees::rpc::worktrees::execute;
    let managed = Managed::default();
    managed.state.lock().unwrap().unsaved = Ok(UNSAVED);
    let (_workspaces, mut service) = single_workspace_service(&managed);
    let request = serde_json::json!({"worktreePath":"/managed/hash/topic","scope":"worktree"});

    let kept = execute(&mut service, "workspace.worktree.archive.request", request).unwrap();

    assert_eq!(kept.value["success"], true);
    assert_eq!(
        kept.value["retainedCheckout"],
        serde_json::json!({"uncommittedFiles":2,"unpushedCommits":1,"inspectionError":null})
    );
    assert!(managed.state.lock().unwrap().removed.is_empty());

    let discard = serde_json::json!({
        "worktreePath":"/managed/hash/topic",
        "scope":"worktree",
        "discardUnsaved":true
    });
    let removed = execute(&mut service, "workspace.worktree.archive.request", discard).unwrap();

    assert_eq!(removed.value["success"], true);
    assert!(removed.value.get("retainedCheckout").is_none());
    assert_eq!(
        managed.state.lock().unwrap().removed,
        ["/managed/hash/topic"]
    );
}
