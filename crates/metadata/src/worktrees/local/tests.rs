use std::fs;

use tempfile::TempDir;

use super::*;

const LARGE: usize = 1 << 20;

fn directory() -> TempDir {
    tempfile::tempdir().unwrap()
}

fn measure(path: &Path) -> Result<DirectoryUsage, MeterError> {
    LocalDirectoryMeter::default().measure(path, &CancellationToken::new())
}

fn bytes(path: &Path) -> u64 {
    let usage = measure(path).unwrap();
    assert!(!usage.truncated);
    usage.bytes
}

/// Write `size` incompressible-looking bytes so no filesystem stores the file sparsely.
fn write(path: &Path, size: usize) {
    let content: Vec<u8> = (0..size)
        .map(|index| u8::try_from(index % 251).unwrap() | 1)
        .collect();
    let mut file = fs::File::create(path).unwrap();
    std::io::Write::write_all(&mut file, &content).unwrap();
    // Allocation can be delayed until the data reaches the disk.
    file.sync_all().unwrap();
}

#[test]
fn nested_files_add_to_every_directory_above_them() {
    let root = directory();
    let nested = root.path().join("a/b");
    fs::create_dir_all(&nested).unwrap();
    let empty = bytes(root.path());

    write(&root.path().join("top"), LARGE);
    write(&nested.join("deep"), 2 * LARGE);

    let large = u64::try_from(LARGE).unwrap();
    assert!(bytes(root.path()) >= empty + 3 * large);
    let below = bytes(&root.path().join("a"));
    assert!(below >= 2 * large && below < 3 * large, "{below}");
}

#[cfg(unix)]
#[test]
fn usage_is_the_allocated_blocks_of_files_and_directories() {
    let root = directory();
    let child = root.path().join("child");
    fs::create_dir(&child).unwrap();
    write(&child.join("small"), 1);

    let blocks: u64 = [root.path(), &child, &child.join("small")]
        .into_iter()
        .map(|path| fs::symlink_metadata(path).unwrap().blocks())
        .sum();

    assert_eq!(bytes(root.path()), blocks * 512);
}

#[cfg(unix)]
#[test]
fn a_hard_linked_file_is_counted_once_per_measured_directory() {
    let root = directory();
    let [first, second] = ["first", "second"].map(|name| root.path().join(name));
    fs::create_dir(&first).unwrap();
    fs::create_dir(&second).unwrap();
    write(&first.join("file"), LARGE);
    let once = bytes(root.path());

    fs::hard_link(first.join("file"), second.join("link")).unwrap();

    let large = u64::try_from(LARGE).unwrap();
    assert!(bytes(root.path()) < once + large);
    assert!(bytes(&first) >= large);
    assert!(bytes(&second) >= large);
}

#[cfg(unix)]
#[test]
fn links_below_the_directory_are_not_followed_but_the_directory_may_be_one() {
    let outside = directory();
    write(&outside.path().join("large"), LARGE);
    let root = directory();
    let linked = root.path().join("linked");
    std::os::unix::fs::symlink(outside.path(), &linked).unwrap();
    std::os::unix::fs::symlink(root.path(), root.path().join("cycle")).unwrap();

    assert!(bytes(root.path()) < u64::try_from(LARGE).unwrap());
    assert_eq!(bytes(&linked), bytes(outside.path()));
}

#[test]
fn an_absent_path_and_a_file_are_missing() {
    let root = directory();
    let file = root.path().join("file");
    write(&file, 1);

    for path in [root.path().join("absent"), file.join("below"), file] {
        assert_eq!(measure(&path), Err(MeterError::Missing), "{path:?}");
    }
}

#[test]
fn only_an_unreadable_measured_directory_fails() {
    assert_eq!(
        unavailable(&ErrorKind::PermissionDenied.into()),
        MeterError::Unreadable
    );
    assert_eq!(
        unavailable(&ErrorKind::NotFound.into()),
        MeterError::Missing
    );
}

#[cfg(unix)]
#[test]
fn an_unreadable_subdirectory_is_left_out() {
    use std::os::unix::fs::PermissionsExt as _;

    let root = directory();
    let closed = root.path().join("closed");
    fs::create_dir(&closed).unwrap();
    write(&closed.join("hidden"), LARGE);
    write(&root.path().join("visible"), LARGE);
    fs::set_permissions(&closed, fs::Permissions::from_mode(0o000)).unwrap();
    // A privileged user reads the directory regardless of its mode.
    let privileged = fs::read_dir(&closed).is_ok();

    let measured = measure(root.path());
    let alone = measure(&closed);
    fs::set_permissions(&closed, fs::Permissions::from_mode(0o700)).unwrap();

    let large = u64::try_from(LARGE).unwrap();
    let usage = measured.unwrap();
    assert!(usage.bytes >= large);
    if !privileged {
        assert!(usage.bytes < 2 * large);
        assert_eq!(alone, Err(MeterError::Unreadable));
    }
}

#[test]
fn a_walk_stops_at_its_entry_budget_with_a_lower_bound() {
    let root = directory();
    for name in ["a", "b", "c"] {
        write(&root.path().join(name), LARGE);
    }
    let budget = |entry_budget| {
        LocalDirectoryMeter {
            entry_budget,
            layerfs: None,
        }
        .measure(root.path(), &CancellationToken::new())
        .expect("measure")
    };

    let (partial, exact) = (budget(2), budget(3));

    assert!(partial.truncated);
    assert!(!exact.truncated);
    assert!(partial.bytes < exact.bytes);
    assert_eq!(exact.bytes, bytes(root.path()));
}

#[test]
fn a_cancelled_walk_has_no_measurement() {
    let root = directory();
    write(&root.path().join("file"), 1);
    let cancellation = CancellationToken::new();
    cancellation.cancel();

    assert_eq!(
        LocalDirectoryMeter::default().measure(root.path(), &cancellation),
        Err(MeterError::Stopped)
    );
}

#[derive(Debug)]
struct FakeLayerFs {
    usage: Result<
        Option<domain::workspace::worktrees::LayerFsWorkspaceUsage>,
        domain::workspace::worktrees::WorktreeError,
    >,
}

impl LayerFsStorage for FakeLayerFs {
    fn workspace_usage(
        &self,
        _path: &Path,
    ) -> Result<
        Option<domain::workspace::worktrees::LayerFsWorkspaceUsage>,
        domain::workspace::worktrees::WorktreeError,
    > {
        self.usage.clone()
    }

    fn stores(
        &self,
    ) -> Result<
        Vec<domain::workspace::worktrees::LayerFsStoreUsage>,
        domain::workspace::worktrees::WorktreeError,
    > {
        Ok(Vec::new())
    }

    fn compact(
        &self,
        _store: Option<&str>,
    ) -> Result<
        Vec<domain::workspace::worktrees::LayerFsCompactOutcome>,
        domain::workspace::worktrees::WorktreeError,
    > {
        Ok(Vec::new())
    }

    fn doctor(
        &self,
        _store: Option<&str>,
    ) -> Result<
        Vec<domain::workspace::worktrees::LayerFsDoctorOutcome>,
        domain::workspace::worktrees::WorktreeError,
    > {
        Ok(Vec::new())
    }
}

#[test]
fn layerfs_usage_bypasses_directory_walk_and_records_store_id() {
    let meter = LocalDirectoryMeter::default().with_layerfs(Arc::new(FakeLayerFs {
        usage: Ok(Some(domain::workspace::worktrees::LayerFsWorkspaceUsage {
            store: "repo-store-1".to_owned(),
            logical_bytes: 987_654_321,
            file_count: 12_345,
            dirty: false,
        })),
    }));
    let usage = meter
        .measure(
            Path::new("/nonexistent/layerfs/mount"),
            &CancellationToken::new(),
        )
        .expect("layerfs usage bypasses filesystem walk");
    assert_eq!(
        usage,
        DirectoryUsage {
            bytes: 987_654_321,
            truncated: false,
            layerfs_store: Some("repo-store-1".to_owned()),
        }
    );
}

#[test]
fn layerfs_none_or_error_falls_back_to_directory_walk() {
    let root = directory();
    write(&root.path().join("data"), LARGE);
    let expected = bytes(root.path());

    for usage in [
        Ok(None),
        Err(domain::workspace::worktrees::WorktreeError::Io(
            "layerfs failed".to_owned(),
        )),
    ] {
        let meter = LocalDirectoryMeter::default().with_layerfs(Arc::new(FakeLayerFs { usage }));
        let measured = meter
            .measure(root.path(), &CancellationToken::new())
            .expect("fallback walk succeeds");
        assert_eq!(measured.bytes, expected);
        assert_eq!(measured.layerfs_store, None);
    }
}
