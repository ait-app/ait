use serde_json::{Value, json};

use super::*;

#[test]
fn records_read_pinned_inputs_and_write_the_current_ownership_key() {
    let fixtures: Value =
        serde_json::from_str(include_str!("../../../tests/fixtures/paseo-registry.json")).unwrap();
    for case in fixtures["cases"].as_array().unwrap() {
        let result = match case["schema"].as_str().unwrap() {
            "PersistedProjectRecord" => {
                serde_json::from_value::<PersistedProjectRecord>(case["input"].clone())
                    .and_then(serde_json::to_value)
            }
            "PersistedWorkspaceRecord" => {
                serde_json::from_value::<PersistedWorkspaceRecord>(case["input"].clone())
                    .and_then(serde_json::to_value)
            }
            schema => panic!("unexpected fixture schema {schema}"),
        };
        assert_eq!(
            result.is_ok(),
            case["valid"].as_bool().unwrap(),
            "{}: {result:?}",
            case["name"]
        );
        if let Ok(output) = result {
            let mut expected = case["output"].clone();
            if let Some(owner) = expected
                .as_object_mut()
                .unwrap()
                .remove("isPaseoOwnedWorktree")
            {
                expected["isManagedWorktree"] = owner;
            }
            assert_eq!(output, expected, "{}", case["name"]);
        }
    }
}

#[test]
fn explicit_names_override_derived_names_even_when_empty() {
    let mut project: PersistedProjectRecord = serde_json::from_value(json!({
        "projectId":"prj_one","rootPath":"/repo","kind":"git","displayName":"repo",
        "createdAt":"opaque","updatedAt":"opaque","archivedAt":null
    }))
    .unwrap();
    assert_eq!(project.display_name(), "repo");
    project.custom_name = Some(String::new());
    assert_eq!(project.display_name(), "");
    let mut workspace: PersistedWorkspaceRecord = serde_json::from_value(json!({
        "workspaceId":"wks_one","projectId":"prj_one","cwd":"/repo","kind":"local_checkout",
        "displayName":"main","createdAt":"opaque","updatedAt":"opaque","archivedAt":null
    }))
    .unwrap();
    assert_eq!(workspace.display_name(), "main");
    workspace.title = Some("Title".to_owned());
    assert_eq!(workspace.display_name(), "Title");
    workspace.title = Some(String::new());
    assert_eq!(workspace.display_name(), "");
}

#[test]
fn only_nonempty_archive_timestamps_mark_records_archived() {
    let mut project: PersistedProjectRecord = serde_json::from_value(json!({
        "projectId":"prj_one","rootPath":"/repo","kind":"git","displayName":"repo",
        "createdAt":"opaque","updatedAt":"opaque","archivedAt":null
    }))
    .unwrap();
    let mut workspace: PersistedWorkspaceRecord = serde_json::from_value(json!({
        "workspaceId":"wks_one","projectId":"prj_one","cwd":"/repo","kind":"local_checkout",
        "displayName":"main","createdAt":"opaque","updatedAt":"opaque","archivedAt":null
    }))
    .unwrap();
    for (archived_at, archived) in [(None, false), (Some(""), false), (Some("then"), true)] {
        project.archived_at = archived_at.map(str::to_owned);
        workspace.archived_at = archived_at.map(str::to_owned);
        assert_eq!(project.is_archived(), archived);
        assert_eq!(workspace.is_archived(), archived);
    }
}

#[test]
fn sandbox_level_is_optional_for_legacy_records_and_round_trips_when_present() {
    let legacy = json!({"workspaceId":"wks_1","projectId":"prj_1","cwd":"/wt","kind":"worktree",
        "displayName":"feature","createdAt":"c","updatedAt":"u","archivedAt":null});

    let record: PersistedWorkspaceRecord = serde_json::from_value(legacy.clone()).unwrap();
    assert_eq!(record.sandbox, None);
    assert!(
        serde_json::to_value(&record)
            .unwrap()
            .get("sandbox")
            .is_none()
    );

    let mut sandboxed = legacy;
    sandboxed["sandbox"] = json!("worktree_writes");
    let record: PersistedWorkspaceRecord = serde_json::from_value(sandboxed).unwrap();
    assert_eq!(
        record.sandbox,
        Some(crate::workspace::sandbox::WorkspaceSandbox::WorktreeWrites)
    );
    assert_eq!(
        serde_json::to_value(&record).unwrap()["sandbox"],
        "worktree_writes"
    );

    let mut unknown = serde_json::to_value(&record).unwrap();
    unknown["sandbox"] = json!("network_off");
    assert!(serde_json::from_value::<PersistedWorkspaceRecord>(unknown).is_err());
}

#[test]
fn read_only_level_is_stored_outside_the_sandbox_key_older_daemons_reject() {
    let mut stored = json!({"workspaceId":"wks_1","projectId":"prj_1","cwd":"/repo",
        "kind":"local_checkout","displayName":"main","createdAt":"c","updatedAt":"u",
        "archivedAt":null,"readOnly":true});

    let record: PersistedWorkspaceRecord = serde_json::from_value(stored.clone()).unwrap();
    assert_eq!(
        record.sandbox,
        Some(crate::workspace::sandbox::WorkspaceSandbox::ReadOnly)
    );
    let wire = serde_json::to_value(&record).unwrap();
    assert_eq!(wire["readOnly"], true);
    assert!(wire.get("sandbox").is_none());

    stored["readOnly"] = json!(false);
    let record: PersistedWorkspaceRecord = serde_json::from_value(stored).unwrap();
    assert_eq!(record.sandbox, None);
    assert!(
        serde_json::to_value(&record)
            .unwrap()
            .get("readOnly")
            .is_none()
    );
}

#[test]
fn super_workspace_members_are_optional_for_other_records_and_round_trip_when_present() {
    let plain = json!({"workspaceId":"wks_1","projectId":"prj_1","cwd":"/managed/brave-otter",
        "kind":"directory","displayName":"brave-otter","createdAt":"c","updatedAt":"u",
        "archivedAt":null});

    let record: PersistedWorkspaceRecord = serde_json::from_value(plain.clone()).unwrap();
    assert_eq!(record.super_workspace, None);
    assert!(
        serde_json::to_value(&record)
            .unwrap()
            .get("superWorkspace")
            .is_none()
    );

    let mut stored = plain;
    stored["superWorkspace"] = json!({"members":[{"projectId":"prj_app","name":"app",
        "worktreeRoot":"/managed/brave-otter/app","cwd":"/managed/brave-otter/app/web",
        "mainRepoRoot":"/code/app","branch":"brave-otter"}]});
    let record: PersistedWorkspaceRecord = serde_json::from_value(stored.clone()).unwrap();
    assert_eq!(
        record.super_workspace,
        Some(SuperWorkspace {
            members: vec![SuperWorkspaceMember {
                project_id: "prj_app".to_owned(),
                name: "app".to_owned(),
                worktree_root: "/managed/brave-otter/app".to_owned(),
                cwd: "/managed/brave-otter/app/web".to_owned(),
                main_repo_root: "/code/app".to_owned(),
                branch: "brave-otter".to_owned(),
                base_branch: None,
            }],
        })
    );
    let mut written = serde_json::to_value(&record).unwrap();
    assert_eq!(
        written["superWorkspace"]["members"][0]["baseBranch"],
        json!(null)
    );
    written["superWorkspace"]["members"][0]
        .as_object_mut()
        .unwrap()
        .remove("baseBranch");
    assert_eq!(written["superWorkspace"], stored["superWorkspace"]);

    // A member without its checkout cannot be archived safely, so the record is refused.
    stored["superWorkspace"]["members"][0]
        .as_object_mut()
        .unwrap()
        .remove("worktreeRoot");
    assert!(serde_json::from_value::<PersistedWorkspaceRecord>(stored).is_err());
}

#[test]
fn existing_managed_worktrees_keep_ownership_when_saved_and_reopened() {
    let mut input = json!({
        "workspaceId":"wks_1", "projectId":"prj_1", "cwd":"/managed/w", "kind":"worktree",
        "displayName":"w", "createdAt":"c", "updatedAt":"u", "archivedAt":null,
        "isPaseoOwnedWorktree":true, "worktreeRoot":"/managed/w", "mainRepoRoot":"/repo"
    });
    let original: PersistedWorkspaceRecord = serde_json::from_value(input.clone()).unwrap();
    assert!(original.is_managed_worktree);
    let saved = serde_json::to_value(&original).unwrap();
    assert_eq!(saved["isManagedWorktree"], true);
    assert!(saved.get("isPaseoOwnedWorktree").is_none());
    assert_eq!(
        serde_json::from_value::<PersistedWorkspaceRecord>(saved).unwrap(),
        original
    );

    // Conflicting ownership must fail the load, never silently authorize deleting a worktree.
    input["isManagedWorktree"] = Value::Bool(false);
    assert!(serde_json::from_value::<PersistedWorkspaceRecord>(input).is_err());
}
