use super::*;

#[test]
fn move_aside_frees_the_checkout_path_and_purge_empties_the_trash() {
    let root = tempfile::tempdir().expect("managed root");
    let checkout = root.path().join("repository-hash").join("feature");
    std::fs::create_dir_all(checkout.join("node_modules/package")).expect("checkout");
    std::fs::write(checkout.join("node_modules/package/index.js"), "x").expect("file");

    let trashed = move_aside(root.path(), &checkout).expect("move checkout aside");

    assert!(!checkout.exists());
    assert!(trashed.join("node_modules/package/index.js").is_file());
    assert!(trashed.starts_with(root.path().join(TRASH_DIRECTORY)));
    purge(root.path());
    assert!(!trashed.exists());
    assert!(root.path().join(TRASH_DIRECTORY).is_dir());
}

#[test]
fn move_aside_declines_an_absent_checkout() {
    let root = tempfile::tempdir().expect("managed root");

    assert_eq!(move_aside(root.path(), &root.path().join("missing")), None);
}

#[test]
fn purge_without_a_trash_directory_does_nothing() {
    let root = tempfile::tempdir().expect("managed root");

    purge(root.path());

    assert!(!root.path().join(TRASH_DIRECTORY).exists());
}

#[test]
fn mountinfo_parser_detects_exact_and_nested_mounts_without_false_prefix_matches() {
    let sample =
        b"55 95 0:56 / /worktrees/super/repo\\040a rw,noatime shared:170 - fuse layerfs rw\n\
                   56 95 0:57 / /worktrees/a\\134b rw - fuse layerfs rw\n";
    let mounts = parse_mountinfo_paths(sample);
    assert_eq!(
        mounts,
        vec![
            PathBuf::from("/worktrees/super/repo a"),
            PathBuf::from(r"/worktrees/a\b"),
        ]
    );
    assert!(path_has_mount(Path::new("/worktrees/super"), &mounts));
    assert!(path_has_mount(
        Path::new("/worktrees/super/repo a"),
        &mounts
    ));
    assert!(!path_has_mount(Path::new("/worktrees/sup"), &mounts));
    assert!(!path_has_mount(
        Path::new("/worktrees/super/repo b"),
        &mounts
    ));
}
