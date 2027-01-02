//! Isolated copies of directories outside Git.

use domain::workspace::worktrees::{AppliedDirectory, IsolatedDirectoryCreate};

use super::*;

fn plain_directory(root: &Path) -> PathBuf {
    let source = root.join("notes");
    std::fs::create_dir_all(source.join("docs")).expect("create source");
    std::fs::write(source.join("docs/a.md"), "a\n").expect("write a");
    std::fs::write(source.join("old.md"), "old\n").expect("write old");
    source.canonicalize().expect("canonical source")
}

fn input(source: &Path, cwd: &Path, slug: &str) -> IsolatedDirectoryCreate {
    IsolatedDirectoryCreate {
        source: source.to_string_lossy().into_owned(),
        cwd: cwd.to_string_lossy().into_owned(),
        slug: slug.to_owned(),
    }
}

fn mocked_adapter(root: &Path) -> LocalManagedWorktrees {
    let mock = write_mock_layerfs(
        root,
        &root.join("layerfs.log"),
        &root.join("fail-mount"),
        &root.join("busy-unmount"),
    );
    layerfs_adapter(root).with_layerfs_program(mock)
}

#[test]
fn a_copy_without_the_selected_directory_is_removed_again() {
    let temp = tempfile::tempdir().expect("tempdir");
    let source = plain_directory(temp.path());
    let adapter = mocked_adapter(temp.path());

    // The mock mounts nothing, so the copy lacks `docs`, as when it vanishes during the copy.
    let error = adapter
        .create_isolated_directory(&input(&source, &source.join("docs"), "offset"))
        .unwrap_err();

    assert!(error.to_string().contains("missing"), "{error}");
    let target = adapter.project_root(&source).join("offset");
    assert!(!target.exists());
    assert_eq!(
        std::fs::read_to_string(source.join("docs/a.md")).expect("source file"),
        "a\n"
    );
    let log = std::fs::read_to_string(temp.path().join("layerfs.log")).expect("log");
    assert!(log.contains("workspace unmount "), "{log}");
}

#[test]
fn a_copy_leads_back_to_its_source_and_its_removal_keeps_the_source() {
    let temp = tempfile::tempdir().expect("tempdir");
    let source = plain_directory(temp.path());
    let adapter = mocked_adapter(temp.path());

    let created = adapter
        .create_isolated_directory(&input(&source, &source, "copy"))
        .expect("create copy");

    assert_eq!(Path::new(&created.source), source);
    assert_eq!(created.workspace_cwd, created.root);
    let origin = |cwd: &str| adapter.isolated_source(cwd).expect("readable records");
    assert_eq!(origin(&created.root), Some(created.source.clone()));
    assert_eq!(
        origin(&format!("{}/docs/new", created.root)).map(PathBuf::from),
        Some(source.join("docs/new"))
    );
    assert_eq!(origin(&created.source), None);

    let moved = temp.path().join("moved");
    std::fs::rename(&source, &moved).expect("move source");
    let error = adapter
        .apply_isolated_directory(&created.root, true)
        .unwrap_err();
    assert!(error.to_string().contains("no longer exists"), "{error}");
    std::fs::rename(&moved, &source).expect("move source back");

    let owned = adapter.owned(&created.root).expect("owned");
    assert_eq!(owned.repo_root, None);
    adapter.remove(&owned).expect("remove copy");
    assert!(!Path::new(&created.root).exists());
    assert_eq!(origin(&created.root), None);
    assert!(source.join("docs/a.md").is_file());
}

#[test]
fn directories_that_cannot_be_copied_are_refused_before_layerfs_runs() {
    let temp = tempfile::tempdir().expect("tempdir");
    let source = plain_directory(temp.path());
    let adapter = mocked_adapter(temp.path());
    let refused = |source: &Path, cwd: &Path, slug: &str| {
        adapter
            .create_isolated_directory(&input(source, cwd, slug))
            .unwrap_err()
    };

    assert!(matches!(
        refused(&source, &source, "Not A Slug"),
        WorktreeError::Invalid(_)
    ));
    assert!(matches!(
        refused(&source.join("docs"), &source, "outside"),
        WorktreeError::Invalid(_)
    ));
    assert!(matches!(
        refused(temp.path(), temp.path(), "around-managed-root"),
        WorktreeError::Invalid(_)
    ));
    assert_eq!(
        refused(&source.join("gone"), &source.join("gone"), "gone"),
        WorktreeError::NotGitRepository
    );
    assert_eq!(
        adapter.apply_isolated_directory(&source.to_string_lossy(), true),
        Err(WorktreeError::NotAllowed)
    );
    let unknown = temp.path().join("worktrees/hash/unknown");
    assert_eq!(
        adapter.apply_isolated_directory(&unknown.to_string_lossy(), true),
        Err(WorktreeError::NotAllowed)
    );
    assert!(!temp.path().join("layerfs.log").exists());

    let plain_worktrees =
        LocalManagedWorktrees::new(temp.path().join("worktrees"), Arc::new(NoChangeRequests));
    assert_eq!(
        plain_worktrees.create_isolated_directory(&input(&source, &source, "copy")),
        Err(WorktreeError::DirectoryIsolationUnavailable)
    );
}

#[test]
fn isolated_copy_failures_strip_backend_refusal_prefix() {
    let temp = tempfile::tempdir().expect("tempdir");
    let source = plain_directory(temp.path());
    std::fs::write(temp.path().join("fail-mount"), "").expect("arm fail-mount");
    let adapter = mocked_adapter(temp.path());

    let error = adapter
        .create_isolated_directory(&input(&source, &source, "refused-copy"))
        .unwrap_err();

    assert_eq!(
        error,
        WorktreeError::Io("simulated mount failure".to_owned())
    );
}

#[test]
#[ignore = "requires official layerfs 2.0.1+ binary via AIT_LAYERFS_PROGRAM (or PATH)"]
fn official_layerfs_applies_changes_unless_the_source_changed_too() {
    let temp = tempfile::tempdir().expect("tempdir");
    let source = plain_directory(temp.path());
    let adapter = layerfs_adapter(temp.path());
    let created = adapter
        .create_isolated_directory(&input(&source, &source.join("docs"), "copy"))
        .expect("create copy");
    let root = PathBuf::from(&created.root);
    assert!(super::super::contains_mount(&root));
    assert_eq!(Path::new(&created.workspace_cwd), root.join("docs"));
    let apply = |force| {
        adapter
            .apply_isolated_directory(&created.root, force)
            .expect("apply")
    };
    assert_eq!(apply(false), AppliedDirectory::default());

    std::fs::write(root.join("docs/a.md"), "changed\n").expect("change file");
    std::fs::write(root.join("docs/b.md"), "b\n").expect("add file");
    std::fs::remove_file(root.join("old.md")).expect("delete file");
    assert_eq!(
        std::fs::read_to_string(source.join("docs/a.md")).expect("untouched source"),
        "a\n"
    );
    std::fs::write(source.join("docs/a.md"), "elsewhere\n").expect("change source");
    assert_eq!(
        apply(false),
        AppliedDirectory {
            written: 0,
            deleted: 0,
            conflicts: vec!["docs/a.md".to_owned()],
        }
    );
    assert!(source.join("old.md").exists(), "a conflict writes nothing");

    assert_eq!(
        apply(true),
        AppliedDirectory {
            written: 2,
            deleted: 1,
            conflicts: Vec::new(),
        }
    );
    assert_eq!(
        std::fs::read_to_string(source.join("docs/a.md")).expect("applied file"),
        "changed\n"
    );
    assert!(source.join("docs/b.md").is_file());
    assert!(!source.join("old.md").exists());
    assert_eq!(apply(false), AppliedDirectory::default());

    adapter
        .remove(&adapter.owned(&created.root).expect("owned"))
        .expect("remove copy");
    assert!(!root.exists());
    assert!(source.join("docs/b.md").is_file());
}

#[test]
#[ignore = "requires official layerfs 2.0.1+ binary via AIT_LAYERFS_PROGRAM (or PATH)"]
fn official_layerfs_applies_repeatedly_and_stays_inside_the_source() {
    let temp = tempfile::tempdir().expect("tempdir");
    let source = plain_directory(temp.path());
    let outside = temp.path().join("outside");
    std::fs::create_dir(&outside).expect("create outside");
    std::os::unix::fs::symlink(&outside, source.join("link")).expect("link outside");
    let adapter = layerfs_adapter(temp.path());
    let copy = |slug| {
        adapter
            .create_isolated_directory(&input(&source, &source, slug))
            .expect("create copy")
            .root
    };
    let apply = |root: &str, force| {
        adapter
            .apply_isolated_directory(root, force)
            .expect("apply")
    };
    let applied = |written, deleted| AppliedDirectory {
        written,
        deleted,
        conflicts: Vec::new(),
    };

    let first = copy("first");
    for name in ["one.md", "two.md"] {
        std::fs::write(Path::new(&first).join(name), name).expect("add file");
        assert_eq!(apply(&first, false), applied(1, 0), "{name}");
        assert!(source.join(name).is_file());
    }

    // Copied after the source changed, so its base is a later version of the source.
    let second = copy("second");
    let root = Path::new(&second);
    std::fs::remove_dir_all(root.join("docs")).expect("remove directory");
    std::fs::write(root.join("docs"), "a file now\n").expect("replace directory");
    std::fs::write(source.join("docs/new.md"), "new\n").expect("add to source");
    assert_eq!(apply(&second, false).conflicts, ["docs"]);
    assert!(source.join("docs/new.md").is_file());
    std::fs::remove_file(source.join("docs/new.md")).expect("undo source change");
    assert_eq!(apply(&second, false).conflicts, [] as [&str; 0]);
    assert!(source.join("docs").is_file());

    std::fs::remove_file(root.join("link")).expect("remove link");
    std::fs::create_dir(root.join("link")).expect("replace link");
    std::fs::write(root.join("link/inside.md"), "inside\n").expect("add below link");
    assert!(!apply(&second, false).conflicts.is_empty());
    assert_eq!(apply(&second, true).conflicts, [] as [&str; 0]);
    assert!(source.join("link/inside.md").is_file());
    assert!(!outside.join("inside.md").exists());

    for root in [&first, &second] {
        adapter
            .remove(&adapter.owned(root).expect("owned"))
            .expect("remove copy");
    }
}
