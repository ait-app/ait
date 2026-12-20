use std::process::Command;
use std::time::Duration;

use super::*;

fn repository() -> tempfile::TempDir {
    let temp = tempfile::tempdir().unwrap();
    let status = Command::new("git")
        .args(["init", "--quiet"])
        .current_dir(temp.path())
        .status()
        .unwrap();
    assert!(status.success());
    temp
}

fn age(path: &Path, by: Duration) {
    let file = std::fs::File::options().write(true).open(path).unwrap();
    file.set_modified(SystemTime::now() - by).unwrap();
}

#[test]
fn patches_follow_request_order_and_reject_invalid_paths() {
    let temp = repository();
    let cwd = temp.path();
    for index in 0..12 {
        std::fs::write(cwd.join(format!("{index}.txt")), format!("file {index}\n")).unwrap();
    }
    let paths = (0..12)
        .map(|index| format!("{index}.txt"))
        .collect::<Vec<_>>();
    let paths = paths.iter().map(String::as_str).collect::<Vec<_>>();
    let patches = UntrackedPatches::default()
        .read(cwd, &paths, false)
        .unwrap();
    for (index, patch) in patches.iter().enumerate() {
        assert!(patch.starts_with(&format!("diff --git a/{index}.txt b/{index}.txt\n")));
        assert!(patch.ends_with(&format!("+file {index}\n")));
    }
    assert!(
        UntrackedPatches::default()
            .read(cwd, &["../x"], false)
            .is_err()
    );
}

#[test]
fn settled_files_are_reused_until_their_metadata_changes() {
    let temp = repository();
    let cwd = temp.path();
    let path = cwd.join("settled.txt");
    std::fs::write(&path, "one\n").unwrap();
    let patches = UntrackedPatches::default();
    let first = patches.read(cwd, &["settled.txt"], false).unwrap();
    let again = patches.read(cwd, &["settled.txt"], false).unwrap();
    assert!(
        !Arc::ptr_eq(&first[0], &again[0]),
        "a fresh file is re-read"
    );

    age(&path, STABLE_AGE * 2);
    let first = patches.read(cwd, &["settled.txt"], false).unwrap();
    let again = patches.read(cwd, &["settled.txt"], false).unwrap();
    assert!(Arc::ptr_eq(&first[0], &again[0]));
    let spaced = patches.read(cwd, &["settled.txt"], true).unwrap();
    assert!(!Arc::ptr_eq(&first[0], &spaced[0]), "options key the cache");

    std::fs::write(&path, "two\n").unwrap();
    age(&path, STABLE_AGE * 2);
    let changed = patches.read(cwd, &["settled.txt"], false).unwrap();
    assert!(changed[0].ends_with("+two\n"));
}
