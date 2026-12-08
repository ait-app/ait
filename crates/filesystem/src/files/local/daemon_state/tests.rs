use super::*;

#[test]
fn protects_state_but_not_user_content_or_siblings() {
    let state = DaemonState::new(Path::new("/home/user/.ait"));
    for path in [
        "/home/user/.ait",
        "/home/user/.ait/local-api.token",
        "/home/user/.ait/agents/timeline.sqlite3",
        "/home/user/.ait/workspace-bots/credentials/bot",
        "/home/user/.ait/worktrees-old/file",
        "/home/user/.ait/agents",
        "/home/user/.ait/agents/provider-images-old/picture.png",
        "/home/user/.ait/notepads-old/wks_1/notepad.md",
    ] {
        assert!(state.protects(Path::new(path)), "{path}");
    }
    for path in [
        "/home/user",
        "/home/user/.ait-other/file",
        "/home/user/.ait/worktrees",
        "/home/user/.ait/worktrees/repo/src/main.rs",
        "/home/user/.ait/uploads/upload_1/photo.png",
        "/home/user/.ait/agents/provider-images/picture.png",
        "/home/user/.ait/notepads/wks_1/notepad.md",
    ] {
        assert!(!state.protects(Path::new(path)), "{path}");
    }
}

#[test]
fn tree_guard_refuses_only_ancestors_of_the_data_directory() {
    let state = DaemonState::new(Path::new("/home/user/.ait"));
    for path in ["/", "/home", "/home/user", "/home/user/.ait"] {
        assert_eq!(
            state.guard_tree(Path::new(path), "delete").unwrap_err().0,
            "Cannot delete a folder that contains daemon state"
        );
    }
    for path in ["/home/user/project", "/home/user/.ait/worktrees/repo"] {
        assert!(state.guard_tree(Path::new(path), "delete").is_ok());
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
