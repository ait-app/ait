use serde_json::json;

use super::*;

fn workspace(kind: PersistedWorkspaceKind) -> PersistedWorkspaceRecord {
    serde_json::from_value(json!({
        "workspaceId":"wks_test", "projectId":"prj_test", "cwd":"/worktrees/feature/nested",
        "kind":kind, "displayName":"feature", "title":"Custom workspace", "createdAt":"created",
        "updatedAt":"updated", "archivedAt":null, "isManagedWorktree":true,
        "worktreeRoot":"/worktrees/feature", "mainRepoRoot":"/main", "labels":["review"]
    }))
    .unwrap()
}

fn project(kind: PersistedProjectKind) -> PersistedProjectRecord {
    serde_json::from_value(json!({
        "projectId":"prj_test", "rootPath":"/main", "kind":kind, "displayName":"main",
        "customName":"Custom project", "customIconRevision":"icon", "projectKey":"remote:host/repo",
        "createdAt":"created", "updatedAt":"updated", "archivedAt":null
    }))
    .unwrap()
}

#[test]
fn follower_receipts_stay_in_storage_and_out_of_workspace_descriptors() {
    let mut record = workspace(PersistedWorkspaceKind::Worktree);
    let github = record.github.get_or_insert_default();
    github.archive_at = Some(10);
    github.delivered.push("failure|pr|head".into());
    github
        .repair_heads
        .entry("pr".into())
        .or_default()
        .insert("head".into());
    let stored = serde_json::to_value(&record).unwrap();
    assert_eq!(stored["github"]["repairHeads"]["pr"], json!(["head"]));
    let public = serde_json::to_value(workspace_descriptor(&record, None)).unwrap();
    assert_eq!(public["github"]["archiveAt"], 10);
    assert!(public["github"].get("delivered").is_none());
    assert!(public["github"].get("repairHeads").is_none());
}

#[test]
fn descriptors_preserve_custom_fields_and_managed_worktree_placement() {
    let project = project(PersistedProjectKind::Git);
    let descriptor = project_descriptor(&project);
    assert_eq!(descriptor.project_display_name, "Custom project");
    assert_eq!(
        descriptor.project_custom_icon_revision.as_deref(),
        Some("icon")
    );
    assert_eq!(descriptor.project_key, project.project_key);
    assert_eq!(descriptor.project_kind, PersistedProjectKind::Git);
    let descriptor =
        workspace_descriptor(&workspace(PersistedWorkspaceKind::Worktree), Some(&project));
    assert_eq!(descriptor.project_display_name, "Custom project");
    assert_eq!(descriptor.name, "Custom workspace");
    assert_eq!(descriptor.worktree_slug.as_deref(), Some("feature"));
    assert_eq!(descriptor.initial_branch.as_deref(), Some("feature"));
    assert_eq!(descriptor.project_root_path, "/main");
    assert_eq!(descriptor.labels, Some(vec!["review".to_owned()]));
    assert_eq!(descriptor.status, WorkspaceStateBucket::Done);
    assert_eq!(descriptor.status_entered_at.as_deref(), Some("created"));
    assert!(descriptor.git_runtime.is_none());
}

#[test]
fn missing_projects_and_unmanaged_directories_keep_existing_fallbacks() {
    for (kind, project_kind) in [
        (
            PersistedWorkspaceKind::Directory,
            PersistedProjectKind::NonGit,
        ),
        (
            PersistedWorkspaceKind::LocalCheckout,
            PersistedProjectKind::Git,
        ),
        (PersistedWorkspaceKind::Worktree, PersistedProjectKind::Git),
    ] {
        let mut workspace = workspace(kind);
        workspace.is_managed_worktree = false;
        workspace.title = None;
        workspace.main_repo_root = None;
        workspace.labels = Some(Vec::new());
        let descriptor = workspace_descriptor(&workspace, None);
        assert_eq!(descriptor.project_display_name, "prj_test");
        assert_eq!(descriptor.project_root_path, workspace.cwd);
        assert_eq!(descriptor.project_kind, project_kind);
        assert_eq!(descriptor.workspace_kind, kind);
        assert_eq!(descriptor.name, "feature");
        assert!(descriptor.worktree_slug.is_none());
        assert!(descriptor.initial_branch.is_none());
        assert!(descriptor.labels.is_none());
    }
    assert_eq!(
        project_descriptor(&project(PersistedProjectKind::NonGit)).project_kind,
        PersistedProjectKind::NonGit
    );
}

#[test]
fn descriptors_expose_the_sandbox_level_only_when_enabled() {
    let mut record = workspace(PersistedWorkspaceKind::Worktree);
    let plain = workspace_descriptor(&record, None);
    assert_eq!(plain.sandbox, None);
    assert!(
        serde_json::to_value(&plain)
            .unwrap()
            .get("sandbox")
            .is_none()
    );

    record.sandbox = Some(crate::workspace::sandbox::WorkspaceSandbox::WorktreeWrites);
    let sandboxed = workspace_descriptor(&record, None);

    let wire = serde_json::to_value(&sandboxed).unwrap();
    assert_eq!(wire["sandbox"], "worktree_writes");
    assert!(wire.get("readOnly").is_none());
    let decoded: WorkspaceDescriptorPayload = serde_json::from_value(wire).unwrap();
    assert_eq!(decoded.sandbox, record.sandbox);
}

#[test]
fn descriptors_flag_read_only_without_a_sandbox_value_older_clients_reject() {
    let mut record = workspace(PersistedWorkspaceKind::LocalCheckout);
    record.sandbox = Some(crate::workspace::sandbox::WorkspaceSandbox::ReadOnly);

    let wire = serde_json::to_value(workspace_descriptor(&record, None)).unwrap();

    assert_eq!(wire["readOnly"], true);
    assert!(wire.get("sandbox").is_none());
    let decoded: WorkspaceDescriptorPayload = serde_json::from_value(wire).unwrap();
    assert_eq!(decoded.sandbox, record.sandbox);
}

#[test]
fn descriptors_list_super_workspace_members_without_their_host_placement() {
    let mut record = workspace(PersistedWorkspaceKind::Directory);
    assert!(
        serde_json::to_value(workspace_descriptor(&record, None))
            .unwrap()
            .get("superWorkspace")
            .is_none()
    );
    record.super_workspace = Some(SuperWorkspace {
        members: vec![crate::workspace::records::SuperWorkspaceMember {
            project_id: "prj_app".to_owned(),
            name: "app".to_owned(),
            worktree_root: "/managed/brave-otter/app".to_owned(),
            cwd: "/managed/brave-otter/app/web".to_owned(),
            main_repo_root: "/code/app".to_owned(),
            branch: "brave-otter".to_owned(),
            base_branch: Some("refs/heads/main".to_owned()),
        }],
    });

    let descriptor = workspace_descriptor(&record, None);
    let wire = serde_json::to_value(&descriptor).unwrap();

    assert_eq!(wire["workspaceKind"], "directory");
    assert_eq!(
        wire["superWorkspace"],
        json!({"members":[{"projectId":"prj_app","name":"app",
            "worktreeRoot":"/managed/brave-otter/app","branch":"brave-otter"}]})
    );
    let decoded: WorkspaceDescriptorPayload = serde_json::from_value(wire).unwrap();
    assert_eq!(decoded.super_workspace, descriptor.super_workspace);
}

#[test]
fn descriptors_name_the_original_of_an_isolated_directory_and_no_branch() {
    let project = project(PersistedProjectKind::NonGit);
    let record = workspace(PersistedWorkspaceKind::Directory);

    let descriptor = workspace_descriptor(&record, Some(&project));
    let wire = serde_json::to_value(&descriptor).unwrap();

    assert_eq!(wire["workspaceKind"], "directory");
    assert_eq!(wire["projectKind"], "non_git");
    assert_eq!(wire["worktreeSlug"], "feature");
    assert_eq!(
        wire["isolatedDirectory"],
        json!({"sourceDirectory": "/main"})
    );
    assert!(wire.get("initialBranch").is_none());
    let decoded: WorkspaceDescriptorPayload = serde_json::from_value(wire).unwrap();
    assert_eq!(decoded.isolated_directory, descriptor.isolated_directory);

    let worktree = workspace(PersistedWorkspaceKind::Worktree);
    assert_eq!(
        workspace_descriptor(&worktree, None).isolated_directory,
        None
    );
}
