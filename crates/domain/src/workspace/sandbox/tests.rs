use std::path::{Path, PathBuf};

use super::*;

fn record(
    sandbox: Option<WorkspaceSandbox>,
    worktree_root: Option<&str>,
) -> PersistedWorkspaceRecord {
    let mut record: PersistedWorkspaceRecord = serde_json::from_value(serde_json::json!({
        "workspaceId": "wks_0123456789abcdef",
        "projectId": "prj_1",
        "cwd": "/repo/worktrees/feature/sub",
        "kind": "worktree",
        "displayName": "feature",
        "worktreeRoot": worktree_root,
        "createdAt": "2026-01-01T00:00:00Z",
        "updatedAt": "2026-01-01T00:00:00Z",
        "archivedAt": null,
    }))
    .expect("valid workspace record");
    record.sandbox = sandbox;
    record
}

#[test]
fn sandbox_level_uses_snake_case_wire_value() {
    assert_eq!(
        serde_json::to_value(WorkspaceSandbox::WorktreeWrites).expect("serializable"),
        "worktree_writes"
    );
    assert_eq!(
        serde_json::to_value(WorkspaceSandbox::ReadOnly).expect("serializable"),
        "read_only"
    );
}

#[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
struct Holder {
    id: u8,
    #[serde(flatten, with = "split")]
    sandbox: Option<WorkspaceSandbox>,
}

#[test]
fn split_encoding_keeps_read_only_out_of_the_sandbox_key() {
    for (level, wire) in [
        (None, serde_json::json!({"id":1})),
        (
            Some(WorkspaceSandbox::WorktreeWrites),
            serde_json::json!({"id":1,"sandbox":"worktree_writes"}),
        ),
        (
            Some(WorkspaceSandbox::ReadOnly),
            serde_json::json!({"id":1,"readOnly":true}),
        ),
    ] {
        let holder = Holder {
            id: 1,
            sandbox: level,
        };

        assert_eq!(serde_json::to_value(&holder).expect("serializable"), wire);
        assert_eq!(
            serde_json::from_value::<Holder>(wire).expect("deserializable"),
            holder
        );
    }
}

#[test]
fn split_decoding_prefers_the_stricter_level_and_rejects_unknown_ones() {
    let decode = |wire| serde_json::from_value::<Holder>(wire).map(|holder| holder.sandbox);

    assert_eq!(
        decode(serde_json::json!({"id":1,"sandbox":"worktree_writes","readOnly":true}))
            .expect("deserializable"),
        Some(WorkspaceSandbox::ReadOnly)
    );
    assert_eq!(
        decode(serde_json::json!({"id":1,"sandbox":null,"readOnly":false,"other":2}))
            .expect("deserializable"),
        None
    );
    assert!(decode(serde_json::json!({"id":1,"sandbox":"read_only"})).is_err());
    assert!(decode(serde_json::json!({"id":1,"sandbox":"network_off"})).is_err());
}

#[test]
fn unsandboxed_workspace_needs_no_confinement() {
    assert_eq!(
        WriteConfinement::for_workspace(&record(None, Some("/repo/worktrees/feature"))),
        None
    );
}

#[test]
fn confinement_prefers_recorded_worktree_root() {
    let workspace = record(
        Some(WorkspaceSandbox::WorktreeWrites),
        Some("/repo/worktrees/feature"),
    );

    let confinement = WriteConfinement::for_workspace(&workspace).expect("sandboxed");

    assert_eq!(confinement.level(), WorkspaceSandbox::WorktreeWrites);
    assert_eq!(confinement.root(), Path::new("/repo/worktrees/feature"));
}

#[test]
fn read_only_confinement_seals_the_recorded_checkout_root() {
    let workspace = record(Some(WorkspaceSandbox::ReadOnly), Some("/repo"));

    let confinement = WriteConfinement::for_workspace(&workspace).expect("sandboxed");

    assert_eq!(confinement.level(), WorkspaceSandbox::ReadOnly);
    assert_eq!(confinement.root(), Path::new("/repo"));
}

#[test]
fn confinement_falls_back_to_selected_directory() {
    let workspace = record(Some(WorkspaceSandbox::WorktreeWrites), None);

    let confinement = WriteConfinement::for_workspace(&workspace).expect("sandboxed");

    assert_eq!(confinement.root(), Path::new("/repo/worktrees/feature/sub"));
}

#[test]
fn linked_worktree_policy_allows_common_dir_and_protects_executable_git_state() {
    let policy = WritePolicy::worktree(
        Path::new("/wt"),
        Path::new("/repo/.git/worktrees/wt"),
        Path::new("/repo/.git"),
    );

    assert_eq!(
        policy.trees(),
        [PathBuf::from("/wt"), PathBuf::from("/repo/.git")]
    );
    assert_eq!(
        policy.protected(),
        [
            PathBuf::from("/wt/.git"),
            PathBuf::from("/repo/.git/config"),
            PathBuf::from("/repo/.git/hooks"),
            PathBuf::from("/repo/.git/config.worktree"),
            PathBuf::from("/repo/.git/worktrees"),
            PathBuf::from("/repo/.git/modules"),
            PathBuf::from("/repo/.git/worktrees/wt/config.worktree"),
            PathBuf::from("/repo/.git/worktrees/wt/commondir"),
        ]
    );
    assert_eq!(
        policy.reopened(),
        [PathBuf::from("/repo/.git/worktrees/wt")]
    );
    assert_eq!(
        policy.reprotected().collect::<Vec<_>>(),
        [
            Path::new("/repo/.git/worktrees/wt/config.worktree"),
            Path::new("/repo/.git/worktrees/wt/commondir"),
        ]
    );
    assert!(policy.prefixes().is_empty());
}

#[test]
fn main_checkout_protects_other_worktrees_without_reopening() {
    let policy = WritePolicy::worktree(
        Path::new("/repo"),
        Path::new("/repo/.git"),
        Path::new("/repo/.git"),
    );

    assert_eq!(
        policy.trees(),
        [PathBuf::from("/repo"), PathBuf::from("/repo/.git")]
    );
    assert_eq!(
        policy.protected(),
        [
            PathBuf::from("/repo/.git"),
            PathBuf::from("/repo/.git/config"),
            PathBuf::from("/repo/.git/hooks"),
            PathBuf::from("/repo/.git/config.worktree"),
            PathBuf::from("/repo/.git/worktrees"),
            PathBuf::from("/repo/.git/modules"),
            PathBuf::from("/repo/.git/commondir"),
        ]
    );
    assert!(policy.reopened().is_empty());
    assert_eq!(policy.reprotected().count(), 0);
}

#[test]
fn separate_git_dir_is_allowed_alongside_common_dir() {
    let policy = WritePolicy::worktree(
        Path::new("/wt"),
        Path::new("/elsewhere/wt.git"),
        Path::new("/repo/.git"),
    );

    assert_eq!(
        policy.trees(),
        [
            PathBuf::from("/wt"),
            PathBuf::from("/repo/.git"),
            PathBuf::from("/elsewhere/wt.git"),
        ]
    );
    assert!(policy.reopened().is_empty());
}

#[test]
fn added_locations_are_reported_in_insertion_order() {
    let mut policy = WritePolicy::default();

    policy.allow_tree(PathBuf::from("/state"));
    policy.allow_prefix(PathBuf::from("/home/.state.json"));
    policy.protect(PathBuf::from("/state/config.toml"));

    assert_eq!(policy.trees(), [PathBuf::from("/state")]);
    assert_eq!(policy.prefixes(), [PathBuf::from("/home/.state.json")]);
    assert_eq!(policy.protected(), [PathBuf::from("/state/config.toml")]);
}

#[test]
fn read_only_policy_allows_nothing_and_protects_its_root() {
    let policy = WritePolicy::read_only(Path::new("/repo"));

    assert!(policy.trees().is_empty());
    assert!(policy.prefixes().is_empty());
    assert_eq!(policy.protected(), [PathBuf::from("/repo")]);
    assert!(policy.reopened().is_empty());
    assert!(policy.reopened_prefixes().is_empty());
}

#[test]
fn read_only_policy_reopens_only_allowances_strictly_inside_its_root() {
    let mut policy = WritePolicy::read_only(Path::new("/home/me"));

    policy.protect(PathBuf::from("/home/me/.state/settings.json"));
    policy.allow_tree(PathBuf::from("/home/me/.state"));
    policy.allow_prefix(PathBuf::from("/home/me/.state.json"));
    policy.allow_tree(PathBuf::from("/tmp/session"));
    policy.allow_prefix(PathBuf::from("/tmp/session.json"));
    policy.allow_tree(PathBuf::from("/home/me"));

    assert_eq!(
        policy.trees(),
        [
            PathBuf::from("/home/me/.state"),
            PathBuf::from("/tmp/session"),
            PathBuf::from("/home/me"),
        ]
    );
    assert_eq!(policy.reopened(), [PathBuf::from("/home/me/.state")]);
    assert_eq!(
        policy.reopened_prefixes(),
        [PathBuf::from("/home/me/.state.json")]
    );
    assert_eq!(
        policy.reprotected().collect::<Vec<_>>(),
        [Path::new("/home/me/.state/settings.json")]
    );
}

#[test]
fn worktree_policy_never_reopens_added_locations() {
    let mut policy = WritePolicy::worktree(
        Path::new("/repo"),
        Path::new("/repo/.git"),
        Path::new("/repo/.git"),
    );

    policy.allow_tree(PathBuf::from("/repo/.git/hooks/state"));
    policy.allow_prefix(PathBuf::from("/repo/.git/config.json"));

    assert!(policy.reopened().is_empty());
    assert!(policy.reopened_prefixes().is_empty());
}

#[test]
fn hiding_daemon_state_keeps_revealed_trees_inside_it_readable() {
    let workspace = record(
        Some(WorkspaceSandbox::WorktreeWrites),
        Some("/data/worktrees/wt"),
    );
    let confinement = WriteConfinement::for_workspace(&workspace)
        .expect("sandboxed")
        .hiding_daemon_state(PathBuf::from("/home/me/.ait"));
    assert_eq!(confinement.daemon_state(), Some(Path::new("/home/me/.ait")));

    let mut policy = WritePolicy::worktree(
        Path::new("/data/worktrees/wt"),
        Path::new("/data/worktrees/wt/.git"),
        Path::new("/data/worktrees/wt/.git"),
    );
    policy.hide(PathBuf::from("/data"));
    for content in DAEMON_USER_CONTENT {
        policy.reveal_tree(PathBuf::from("/data").join(content));
    }
    policy.reveal_file(PathBuf::from("/data/readable.json"));

    assert_eq!(policy.hidden(), [PathBuf::from("/data")]);
    let readable: Vec<_> = policy.readable_trees().collect();
    for content in DAEMON_USER_CONTENT {
        assert!(
            readable.contains(&Path::new("/data").join(content).as_path()),
            "{content}"
        );
    }
    assert!(readable.contains(&Path::new("/data/worktrees/wt")));
    assert_eq!(
        policy.readable_files(),
        [PathBuf::from("/data/readable.json")]
    );
}

#[test]
fn an_isolated_directory_opens_only_its_own_copy() {
    let mut workspace = record(
        Some(WorkspaceSandbox::WorktreeWrites),
        Some("/data/worktrees/copy"),
    );
    let of_worktree = WriteConfinement::for_workspace(&workspace).expect("sandboxed");
    assert!(!of_worktree.is_isolated_directory());
    workspace.kind = crate::workspace::records::PersistedWorkspaceKind::Directory;
    workspace.is_managed_worktree = true;
    workspace.main_repo_root = Some("/notes".to_owned());

    let confinement = WriteConfinement::for_workspace(&workspace).expect("sandboxed");
    let policy = WritePolicy::isolated_directory(confinement.root());

    assert!(confinement.is_isolated_directory());
    assert_eq!(policy.trees(), [PathBuf::from("/data/worktrees/copy")]);
    assert_eq!(
        policy.protected(),
        [PathBuf::from("/data/worktrees/copy/.git")]
    );
    assert!(policy.reopened().is_empty());
}
