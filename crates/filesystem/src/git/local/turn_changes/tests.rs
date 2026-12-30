use super::*;

use std::fs;

fn git(root: &Path, args: &[&str]) {
    let output = process::git_command(root)
        .args([
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.org",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn repo() -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    git(dir.path(), &["init", "-q"]);
    fs::write(dir.path().join("a"), "original\n").unwrap();
    git(dir.path(), &["add", "a"]);
    git(dir.path(), &["commit", "-qm", "base"]);
    dir
}

/// A comparable turn outside `LayerFS` that changed nothing.
fn unchanged() -> TurnChanges {
    TurnChanges {
        files: Vec::new(),
        checkpoint: None,
    }
}

#[test]
fn compares_dirty_untracked_and_committed_content_without_touching_the_index() {
    let dir = repo();
    let root = dir.path();
    let observer = GitTurnChanges::default();
    fs::write(root.join("a"), "already staged\n").unwrap();
    git(root, &["add", "a"]);
    fs::write(root.join("a"), "dirty\n").unwrap();
    fs::write(root.join("old file"), "old\n").unwrap();
    let index = || fs::read(root.join(".git/index")).unwrap();
    let initial = index();
    let baseline = observer.begin(root.to_str().unwrap()).unwrap();
    assert_eq!(index(), initial);
    fs::write(root.join("a"), "dirty\nextra\n").unwrap();
    fs::remove_file(root.join("old file")).unwrap();
    git(root, &["commit", "-qam", "during turn"]);
    fs::write(root.join("new file"), "line\n").unwrap();
    let committed = index();

    let files = baseline.finish().unwrap().files;
    assert_eq!(index(), committed);
    assert_eq!(files.len(), 3);
    assert_eq!(
        (&*files[0].path, files[0].additions, files[0].deletions),
        ("a", 1, 0)
    );
    assert!(files[0].patch.as_ref().unwrap().contains("+extra"));
    assert!(files[1].added && files[1].path == "new file");
    assert!(files[2].deleted && files[2].path == "old file");
}

#[test]
fn restored_files_net_to_zero_and_overlapping_turns_have_no_result() {
    let dir = repo();
    let cwd = dir.path().to_str().unwrap();
    let observer = GitTurnChanges::default();
    let baseline = observer.begin(cwd).unwrap();
    fs::write(dir.path().join("a"), "temp").unwrap();
    fs::write(dir.path().join("a"), "original\n").unwrap();
    assert_eq!(baseline.finish(), Some(unchanged()));
    let left = observer.begin(cwd).unwrap();
    let right = observer.begin(cwd).unwrap();
    assert!(left.finish().is_none());
    assert!(right.finish().is_none());
    assert_eq!(observer.begin(cwd).unwrap().finish(), Some(unchanged()));
}

#[test]
fn rejects_inconsistent_stats_and_omits_sensitive_patches() {
    assert!(parse_stats(":a M\0a\x001\t0\tb\0").is_none());
    for path in [
        ".env",
        ".npmrc",
        "sub/.netrc",
        ".docker/config.json",
        "auth.json",
    ] {
        let mut changes = parse_stats(&format!(":a A\0{path}\0-\t-\t{path}\0")).unwrap();
        attach_patches(
            &mut changes,
            &format!("diff --git a/{path} b/{path}\n@@ -0,0 +1 @@\n+text"),
        );
        assert!(changes[0].patch.is_none());
    }
}

#[test]
fn observes_a_first_commit_and_skips_ignored_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let observer = GitTurnChanges::default();
    assert!(observer.begin(root.to_str().unwrap()).is_none());
    git(root, &["init", "-q"]);
    fs::write(root.join(".gitignore"), "ignored\n").unwrap();
    let initial = observer.begin(root.to_str().unwrap()).unwrap();
    fs::write(root.join("ignored"), "temporary").unwrap();
    fs::write(root.join("added"), "one\ntwo").unwrap();
    git(root, &["add", "."]);
    git(root, &["commit", "-qm", "first"]);
    let files = initial.finish().unwrap().files;
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].path, "added");
    assert!(files[0].added);
    assert_eq!(files[0].additions, 2);
}

#[test]
fn oversized_patch_does_not_hide_the_file_or_other_patches() {
    let dir = repo();
    let root = dir.path();
    let observer = GitTurnChanges::default();
    let baseline = observer.begin(root.to_str().unwrap()).unwrap();
    fs::write(root.join("a"), "line\n".repeat(PATCH_BUDGET / 4)).unwrap();
    fs::write(root.join("b"), "short\n").unwrap();
    let files = baseline.finish().unwrap().files;
    assert_eq!(files.len(), 2);
    assert_eq!(files[0].additions, PATCH_BUDGET as u64 / 4);
    assert!(files[0].patch.is_none());
    assert!(files[1].patch.as_deref().unwrap().contains("+short"));
}

#[test]
fn nested_checkouts_do_not_disable_sibling_changes_or_create_shared_indices() {
    let dir = repo();
    let root = dir.path();
    git(root, &["config", "core.splitIndex", "true"]);
    git(root, &["init", "-q", "nested"]);
    fs::write(root.join("nested/other"), "unrelated").unwrap();
    let baseline = GitTurnChanges::default()
        .begin(root.to_str().unwrap())
        .unwrap();
    fs::write(root.join("b"), "new").unwrap();
    let files = baseline.finish().unwrap().files;
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].path, "b");
    assert!(!fs::read_dir(root.join(".git")).unwrap().any(|entry| {
        entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("sharedindex.")
    }));
}

#[cfg(unix)]
#[test]
fn observations_do_not_execute_repository_filters_or_save_filtered_content() {
    let dir = repo();
    let root = dir.path();
    git(
        root,
        &["config", "filter.marker.clean", "touch ran-filter; cat"],
    );
    fs::write(root.join(".gitattributes"), "*.custom filter=marker\n").unwrap();
    let baseline = GitTurnChanges::default()
        .begin(root.to_str().unwrap())
        .unwrap();
    fs::write(root.join("private.custom"), "filtered").unwrap();
    let files = baseline.finish();
    assert!(!root.join("ran-filter").exists());
    assert!(files.is_none());
}
