//! Daemon data directory stays unreachable from a workspace that contains it.

use super::*;

/// A workspace rooted at the fixture's home, which contains the daemon data directory.
fn home_workspace() -> (tempfile::TempDir, LocalFiles, String, PathBuf) {
    let (temp, files, _) = fixture();
    let data = temp.path().join("data");
    for (path, content) in [
        ("local-api.token", "secret"),
        ("agents/timeline.sqlite3", "timeline"),
        ("workspace-bots/credentials/bot", "credential"),
        ("worktrees/repo/readme.md", "worktree"),
        ("uploads/upload_1/photo.txt", "upload"),
        ("agents/provider-images/picture.png", "image"),
        ("notepads/wks_1/notepad.md", "notes"),
    ] {
        let path = data.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }
    let home = temp.path().to_str().unwrap().to_owned();
    (temp, files, home, data)
}

#[test]
fn reads_writes_and_listings_of_daemon_state_are_refused_from_a_home_workspace() {
    let (_temp, files, home, data) = home_workspace();
    for path in [
        "data/local-api.token",
        "data/agents/timeline.sqlite3",
        "data/workspace-bots/credentials/bot",
        "./workspace/../data/local-api.token",
    ] {
        assert_eq!(
            files.open(&home, path).unwrap_err().0,
            crate::files::local::daemon_state::DENIED
        );
        assert!(matches!(files.version(&home, path), FileVersion::Error(_)));
    }
    let absolute = data.join("local-api.token");
    assert!(files.open(&home, absolute.to_str().unwrap()).is_err());
    assert!(files.list(&home, "data").is_err());
    assert!(files.list(&home, "data/agents").is_err());
    assert!(
        files
            .create(&FileCreate {
                cwd: home.clone(),
                parent_path: "data".to_owned(),
                name: "planted".to_owned(),
                kind: EntryKind::File,
                content: None,
                create_parents: false,
            })
            .is_err()
    );
    assert!(!data.join("planted").exists());
    let names: Vec<_> = files
        .list(&home, ".")
        .unwrap()
        .1
        .into_iter()
        .map(|entry| entry.name)
        .collect();
    assert!(names.contains(&"workspace".to_owned()));
    assert!(!names.contains(&"data".to_owned()));
}

#[test]
fn daemon_state_cannot_be_the_workspace_root() {
    let (_temp, files, _home, data) = home_workspace();
    let cwd = data.to_str().unwrap();
    assert!(files.open(cwd, "local-api.token").is_err());
    assert!(files.list(cwd, ".").is_err());
    let agents = data.join("agents");
    assert!(
        files
            .open(agents.to_str().unwrap(), "timeline.sqlite3")
            .is_err()
    );
}

#[test]
fn worktrees_and_uploads_inside_the_data_directory_stay_reachable() {
    let (_temp, files, home, data) = home_workspace();
    assert_eq!(
        read(&files, &home, "data/worktrees/repo/readme.md").1,
        b"worktree"
    );
    assert_eq!(
        read(&files, &home, "data/uploads/upload_1/photo.txt").1,
        b"upload"
    );
    let worktree = data.join("worktrees/repo");
    let worktree = worktree.to_str().unwrap();
    assert_eq!(read(&files, worktree, "readme.md").1, b"worktree");
    assert_eq!(files.list(worktree, ".").unwrap().1.len(), 1);
}

#[test]
fn provider_images_inside_the_data_directory_stay_readable() {
    let (_temp, files, home, data) = home_workspace();
    let picture = data.join("agents/provider-images/picture.png");
    // Clients read a timeline picture by its absolute host path from the filesystem root.
    let (info, content) = read(&files, "/", picture.to_str().unwrap());
    assert_eq!(info.kind, FileKind::Image);
    assert_eq!(content, b"image");
    assert_eq!(
        read(&files, &home, "data/agents/provider-images/picture.png").1,
        b"image"
    );
    // The rest of `agents/` holds the timeline and stays refused.
    assert!(files.open(&home, "data/agents/timeline.sqlite3").is_err());
    assert!(files.list(&home, "data/agents").is_err());
}

#[test]
fn a_workspace_notepad_inside_the_data_directory_is_read_and_edited_from_its_own_folder() {
    let (_temp, files, _home, data) = home_workspace();
    // The Notepad tab uses the notepad's folder as `cwd` and names the file inside it.
    let folder = data.join("notepads/wks_1");
    let cwd = folder.to_str().unwrap();
    let (info, content) = read(&files, cwd, "notepad.md");
    assert_eq!(content, b"notes");
    assert!(matches!(
        files
            .write(&edit(cwd, "notepad.md", &info, "edited"))
            .unwrap(),
        FileWritten::Written(_)
    ));
    assert_eq!(fs::read(folder.join("notepad.md")).unwrap(), b"edited");
    assert!(matches!(
        files.version(cwd, "notepad.md"),
        FileVersion::Ready(_)
    ));
}

#[test]
fn search_never_suggests_daemon_state() {
    let (_temp, files, home, _data) = home_workspace();
    for query in ["local-api", "timeline", "data/local-api.token"] {
        let found = files
            .search(&FileSearch {
                cwd: Some(home.clone()),
                query: query.to_owned(),
                include_files: true,
                include_directories: true,
                suffix: false,
                limit: 30,
            })
            .unwrap();
        assert!(found.is_empty(), "{query}: {found:?}");
    }
}

#[test]
fn folders_containing_daemon_state_cannot_be_deleted_renamed_or_duplicated() {
    let (temp, _files, _home, _data) = home_workspace();
    let files = LocalFiles::new(temp.path().to_owned(), &temp.path().join("nest/data"));
    fs::create_dir_all(temp.path().join("nest/data")).unwrap();
    let home = temp.path().to_str().unwrap();
    assert!(
        files
            .delete(home, "nest")
            .unwrap_err()
            .0
            .contains("daemon state")
    );
    assert!(
        files
            .rename(home, "nest", "moved")
            .unwrap_err()
            .0
            .contains("daemon state")
    );
    assert!(
        files
            .duplicate(home, "nest")
            .unwrap_err()
            .0
            .contains("daemon state")
    );
    assert!(temp.path().join("nest/data").is_dir());
}

#[cfg(unix)]
#[test]
fn symlinks_into_daemon_state_are_refused() {
    let (temp, files, home, data) = home_workspace();
    let workspace = temp.path().join("workspace");
    std::os::unix::fs::symlink(data.join("local-api.token"), workspace.join("token")).unwrap();
    std::os::unix::fs::symlink(&data, workspace.join("state")).unwrap();
    let cwd = workspace.to_str().unwrap();
    assert!(files.open(cwd, "token").is_err());
    assert!(files.open(cwd, "state/local-api.token").is_err());
    assert!(files.list(cwd, "state").is_err());
    assert!(files.open(&home, "workspace/token").is_err());
}
