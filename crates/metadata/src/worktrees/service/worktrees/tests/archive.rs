use super::*;

#[test]
fn archive_rpc_keeps_cleanup_failure_inline_and_a_retry_can_finish() {
    use crate::worktrees::rpc::worktrees::execute;
    let managed = Managed::default();
    let mut service = service(&Projects::default(), &Workspaces::default(), &managed);
    managed.state.lock().unwrap().fail_remove = true;
    let params = serde_json::json!({"worktreePath":"/managed/hash/topic","scope":"worktree"});
    let failed = execute(
        &mut service,
        &"workspace.worktree.archive.request".into(),
        params.clone(),
    )
    .unwrap();
    assert_eq!(failed.value["success"], false);
    assert!(
        failed.value["error"]["message"]
            .as_str()
            .unwrap()
            .contains("cleanup denied")
    );
    assert!(failed.event.is_none());
    managed.state.lock().unwrap().fail_remove = false;
    let retried = execute(
        &mut service,
        &"workspace.worktree.archive.request".into(),
        params,
    )
    .unwrap();
    assert_eq!(retried.value["success"], true);
    assert!(retried.value["error"].is_null());
    assert!(matches!(
        execute(&mut service, &"unknown".into(), serde_json::json!({})),
        Err(crate::support::error::ErrorCode::MethodNotFound)
    ));
}

#[test]
fn archive_resolves_legacy_selectors_and_rejects_incomplete_or_missing_targets() {
    for (slug, branch, root) in [
        (Some("topic"), None, Some("/repo")),
        (None, Some("topic"), Some("/repo")),
    ] {
        let managed = Managed::default();
        let service = service(&Projects::default(), &Workspaces::default(), &managed);
        let input = ArchiveWorktree {
            worktree_path: None,
            worktree_slug: slug.map(str::to_owned),
            branch_name: branch.map(str::to_owned),
            repo_root: root.map(str::to_owned),
            ..archive_input(ArchiveScope::Worktree)
        };
        service.archive(&input, "archived").unwrap();
        assert_eq!(
            managed.state.lock().unwrap().removed,
            ["/managed/hash/topic"]
        );
    }
    for (slug, branch, root, workspace_id) in [
        (Some("topic"), None, None, None),
        (None, Some("missing"), Some("/repo"), None),
        (None, None, None, Some("missing")),
        (None, None, None, None),
    ] {
        let managed = Managed::default();
        let service = service(&Projects::default(), &Workspaces::default(), &managed);
        let input = ArchiveWorktree {
            worktree_path: None,
            worktree_slug: slug.map(str::to_owned),
            branch_name: branch.map(str::to_owned),
            repo_root: root.map(str::to_owned),
            workspace_id: workspace_id.map(str::to_owned),
            scope: ArchiveScope::Worktree,
        };
        assert!(service.archive(&input, "archived").is_err());
        assert!(managed.state.lock().unwrap().removed.is_empty());
    }
}

#[test]
fn failed_registration_reports_failed_rollback_and_keeps_the_original_cause() {
    let managed = Managed::default();
    managed.state.lock().unwrap().fail_remove = true;
    let workspaces = Workspaces::default();
    *workspaces.fail_upsert.lock().unwrap() = true;
    let service = service(&Projects::default(), &workspaces, &managed);
    let error = service.create(&create_input(None), "now").unwrap_err();
    assert_eq!(error.kind(), WorktreeFailureKind::Other);
    let WorktreesError::Rollback { cause, rollback } = error else {
        panic!("rollback failure was lost")
    };
    assert_eq!(*cause, WorktreesError::Registry);
    assert_eq!(rollback, WorktreeError::Io("cleanup denied".into()));
}

#[derive(Debug, Clone, Default)]
struct Cleanup {
    failed: Arc<std::sync::atomic::AtomicBool>,
    calls: Arc<Mutex<Vec<Vec<String>>>>,
}

impl WorktreeArchiveCleanup for Cleanup {
    fn close_workspaces(&self, ids: &[String]) -> Result<(), WorktreeError> {
        self.calls.lock().unwrap().push(ids.to_vec());
        if self.failed.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(WorktreeError::Io("cleanup failed".into()));
        }
        Ok(())
    }
}

#[test]
fn archive_cleanup_failure_retains_checkout_and_retries_the_archived_workspace() {
    let workspaces = Workspaces::default();
    workspaces.records.lock().unwrap().push(workspace(
        "one",
        "/managed/hash/topic",
        "/managed/hash/topic",
        "prj",
    ));
    let managed = Managed::default();
    let mut service = service(&Projects::default(), &workspaces, &managed);
    let cleanup = Cleanup::default();
    service.set_archive_cleanup(Box::new(cleanup.clone()));
    cleanup
        .failed
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let input = archive_input(ArchiveScope::Worktree);
    assert!(service.archive(&input, "archived").is_err());
    assert!(managed.state.lock().unwrap().removed.is_empty());
    cleanup
        .failed
        .store(false, std::sync::atomic::Ordering::SeqCst);
    service.archive(&input, "retried").unwrap();
    assert_eq!(managed.state.lock().unwrap().removed.len(), 1);
    assert_eq!(
        *cleanup.calls.lock().unwrap(),
        vec![vec!["one"], vec!["one"]]
    );
}

#[test]
fn merged_archive_rechecks_deadline_and_keeps_the_checkout_until_host_cleanup() {
    let workspaces = Workspaces::default();
    let mut record = workspace("one", "/managed/hash/topic", "/managed/hash/topic", "prj");
    let github = record.github.get_or_insert_default();
    github.archive_at = Some(300_000);
    github.archive_url = Some("pr".into());
    workspaces.records.lock().unwrap().push(record);
    let managed = Managed::default();
    let mut service = service(&Projects::default(), &workspaces, &managed);
    let cleanup = Cleanup::default();
    service.set_archive_cleanup(Box::new(cleanup.clone()));
    let due = chrono::DateTime::from_timestamp_millis(300_000).unwrap();
    assert!(
        service
            .begin_merged_archive("one", "pr", due - chrono::Duration::milliseconds(1))
            .is_err()
    );
    assert!(service.begin_merged_archive("one", "other", due).is_err());
    assert!(!workspaces.get("one").unwrap().unwrap().is_archived());
    let pending = service.begin_merged_archive("one", "pr", due).unwrap();
    assert_eq!(pending.workspace_ids, ["one"]);
    let target = service.teardown_workspace(&pending).unwrap().unwrap();
    assert_eq!(target.workspace_id, "one");
    assert!(target.is_archived());
    assert!(managed.state.lock().unwrap().removed.is_empty());
    service.finish_archive(pending).unwrap();
    assert_eq!(*cleanup.calls.lock().unwrap(), vec![vec!["one"]]);
    assert_eq!(managed.state.lock().unwrap().removed.len(), 1);
}

#[test]
fn merged_archive_skips_cancelled_and_restored_workspaces() {
    let workspaces = Workspaces::default();
    let mut record = workspace("one", "/managed/hash/topic", "/managed/hash/topic", "prj");
    let github = record.github.get_or_insert_default();
    github.archive_at = Some(1);
    github.archive_url = Some("pr".into());
    record.auto_archived_change_request_url = Some("pr".into());
    workspaces.records.lock().unwrap().push(record);
    let managed = Managed::default();
    let service = service(&Projects::default(), &workspaces, &managed);
    let now = chrono::DateTime::from_timestamp_millis(2).unwrap();
    assert!(service.begin_merged_archive("one", "pr", now).is_err());
    {
        let mut records = workspaces.records.lock().unwrap();
        records[0].github = None;
        records[0].auto_archived_change_request_url = None;
    }
    assert!(service.begin_merged_archive("one", "pr", now).is_err());
    assert!(!workspaces.get("one").unwrap().unwrap().is_archived());
    assert!(managed.state.lock().unwrap().removed.is_empty());
}

#[test]
fn prepared_archive_retains_checkout_until_resource_cleanup_and_retries_archived_ids() {
    let workspaces = Workspaces::default();
    workspaces.records.lock().unwrap().push(workspace(
        "one",
        "/managed/hash/topic",
        "/managed/hash/topic",
        "prj",
    ));
    let managed = Managed::default();
    let service = service(&Projects::default(), &workspaces, &managed);
    let input = ArchiveWorktree {
        workspace_id: Some("one".into()),
        worktree_path: None,
        ..archive_input(ArchiveScope::Workspace)
    };
    let pending = service.begin_archive(&input, "archived").unwrap();
    assert_eq!(pending.workspace_ids, ["one"]);
    assert!(
        workspaces
            .get("one")
            .unwrap()
            .unwrap()
            .archived_at
            .is_some()
    );
    assert!(managed.state.lock().unwrap().removed.is_empty());
    // A host cleanup failure leaves an archived record and the original checkout for retry.
    drop(pending);
    let retried = service.begin_archive(&input, "retried").unwrap();
    assert_eq!(retried.workspace_ids, ["one"]);
    assert!(
        service
            .finish_archive(retried)
            .unwrap()
            .workspace_ids
            .is_empty()
    );
    assert_eq!(managed.state.lock().unwrap().removed.len(), 1);
}

#[test]
fn a_new_reference_during_worktree_wide_archive_prevents_checkout_removal() {
    let workspaces = Workspaces::default();
    workspaces.records.lock().unwrap().push(workspace(
        "one",
        "/managed/hash/topic",
        "/managed/hash/topic",
        "prj",
    ));
    let managed = Managed::default();
    let service = service(&Projects::default(), &workspaces, &managed);
    let input = archive_input(ArchiveScope::Worktree);
    let pending = service.begin_archive(&input, "archived").unwrap();
    workspaces.records.lock().unwrap().push(workspace(
        "new",
        "/managed/hash/topic",
        "/managed/hash/topic",
        "prj",
    ));
    assert!(service.finish_archive(pending).is_err());
    assert!(managed.state.lock().unwrap().removed.is_empty());
    let pending = service.begin_archive(&input, "retried").unwrap();
    assert_eq!(pending.workspace_ids, ["one", "new"]);
    service.finish_archive(pending).unwrap();
    assert_eq!(managed.state.lock().unwrap().removed.len(), 1);
}

#[test]
fn teardown_targets_the_creating_workspace_only_when_the_checkout_will_be_removed() {
    let workspaces = Workspaces::default();
    let mut attached = workspace(
        "attached",
        "/managed/hash/topic",
        "/managed/hash/topic",
        "prj",
    );
    attached.kind = PersistedWorkspaceKind::Directory;
    attached.created_at = "2025-01-01T00:00:00.000Z".to_owned();
    workspaces.records.lock().unwrap().extend([
        attached,
        workspace(
            "creator",
            "/managed/hash/topic",
            "/managed/hash/topic",
            "prj",
        ),
    ]);
    let managed = Managed::default();
    let service = service(&Projects::default(), &workspaces, &managed);
    let one = ArchiveWorktree {
        workspace_id: Some("attached".into()),
        worktree_path: None,
        ..archive_input(ArchiveScope::Workspace)
    };
    let pending = service.begin_archive(&one, "archived").unwrap();
    assert_eq!(service.teardown_workspace(&pending).unwrap(), None);
    service.finish_archive(pending).unwrap();
    assert!(managed.state.lock().unwrap().removed.is_empty());

    let pending = service
        .begin_archive(&archive_input(ArchiveScope::Worktree), "archived")
        .unwrap();
    let target = service.teardown_workspace(&pending).unwrap().unwrap();
    assert_eq!(target.workspace_id, "creator");
    assert!(target.is_archived());
    service.finish_archive(pending).unwrap();
    assert_eq!(managed.state.lock().unwrap().removed.len(), 1);
}

#[test]
fn teardown_never_runs_for_a_checkout_that_still_awaits_setup_approval() {
    let workspaces = Workspaces::default();
    let mut creator = workspace(
        "creator",
        "/managed/hash/topic",
        "/managed/hash/topic",
        "prj",
    );
    creator.untrusted_source = Some(
        domain::workspace::records::UntrustedWorkspaceSource::ChangeRequest {
            forge: "github".to_owned(),
            number: 7,
            head_repository: "fork/app".to_owned(),
        },
    );
    let mut attached = workspace(
        "attached",
        "/managed/hash/topic",
        "/managed/hash/topic",
        "prj",
    );
    attached.kind = PersistedWorkspaceKind::Directory;
    attached.created_at = "2026-02-01T00:00:00.000Z".to_owned();
    workspaces
        .records
        .lock()
        .unwrap()
        .extend([creator, attached]);
    let managed = Managed::default();
    let service = service(&Projects::default(), &workspaces, &managed);
    let archive = |id: &str| ArchiveWorktree {
        workspace_id: Some(id.into()),
        worktree_path: None,
        ..archive_input(ArchiveScope::Workspace)
    };

    let pending = service.begin_archive(&archive("creator"), "first").unwrap();
    assert_eq!(service.teardown_workspace(&pending).unwrap(), None);
    service.finish_archive(pending).unwrap();
    // The trusted Workspace archived last would otherwise run the fork's teardown.
    let pending = service
        .begin_archive(&archive("attached"), "second")
        .unwrap();
    assert!(pending.ownership.is_some());
    assert_eq!(service.teardown_workspace(&pending).unwrap(), None);
    service.finish_archive(pending).unwrap();
    assert_eq!(managed.state.lock().unwrap().removed.len(), 1);
}
