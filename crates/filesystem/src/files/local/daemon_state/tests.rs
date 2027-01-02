use super::*;

#[test]
fn protects_state_but_not_user_content_or_siblings() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let state = DaemonState::new(&home.join(".ait"));
    for path in [
        ".ait",
        ".ait/local-api.token",
        ".ait/agents/timeline.sqlite3",
        ".ait/workspace-bots/credentials/bot",
        ".ait/worktrees-old/file",
        ".ait/agents",
        ".ait/agents/provider-images-old/picture.png",
        ".ait/notepads-old/wks_1/notepad.md",
    ] {
        assert!(state.protects(&home.join(path)), "{path}");
    }
    for path in [
        "",
        ".ait-other/file",
        ".ait/worktrees",
        ".ait/worktrees/repo/src/main.rs",
        ".ait/uploads/upload_1/photo.png",
        ".ait/agents/provider-images/picture.png",
        ".ait/notepads/wks_1/notepad.md",
    ] {
        assert!(!state.protects(&home.join(path)), "{path}");
    }
}

#[test]
fn tree_guard_refuses_only_ancestors_of_the_data_directory() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let data = home.join(".ait");
    let state = DaemonState::new(&data);
    for path in data.ancestors() {
        assert_eq!(
            state.guard_tree(path, "delete").unwrap_err().0,
            "Cannot delete a folder that contains daemon state"
        );
    }
    for path in ["project", ".ait/worktrees/repo"] {
        assert!(state.guard_tree(&home.join(path), "delete").is_ok());
    }
}

#[cfg(unix)]
#[test]
fn data_directory_reached_through_a_symlink_resolves_to_its_target() {
    let temp = tempfile::tempdir().unwrap();
    let real = temp.path().join("real");
    std::fs::create_dir(&real).unwrap();
    std::os::unix::fs::symlink(&real, temp.path().join("link")).unwrap();
    let state = DaemonState::new(&temp.path().join("link"));
    let canonical = std::fs::canonicalize(&real).unwrap();
    assert!(state.protects(&canonical.join("local-api.token")));
}
