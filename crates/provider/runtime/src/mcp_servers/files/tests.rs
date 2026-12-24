use std::fs;

use super::*;

#[cfg(unix)]
#[test]
fn replacement_follows_links_and_keeps_the_mode() {
    use std::os::unix::fs::{PermissionsExt, symlink};

    let root = tempfile::tempdir().unwrap();
    let real = root.path().join("real.json");
    let link = root.path().join("link.json");
    fs::write(&real, "old").unwrap();
    fs::set_permissions(&real, fs::Permissions::from_mode(0o640)).unwrap();
    symlink("real.json", &link).unwrap();

    assert!(replace(&link, Some("old"), Some("new")).unwrap());

    assert_eq!(read(&link).unwrap().as_deref(), Some("new"));
    assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
    assert_eq!(
        fs::metadata(&real).unwrap().permissions().mode() & 0o777,
        0o640
    );
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 2);
}

#[cfg(unix)]
#[test]
fn new_files_are_private_and_changed_files_are_not_overwritten() {
    use std::os::unix::fs::PermissionsExt;

    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("nested/config.json");
    assert!(replace(&path, None, Some("first")).unwrap());
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(!replace(&path, None, Some("second")).unwrap());
    assert!(!replace(&path, Some("stale"), Some("second")).unwrap());
    assert!(!replace(&path, Some("stale"), None).unwrap());
    assert_eq!(read(&path).unwrap().as_deref(), Some("first"));
    assert!(replace(&path, Some("first"), None).unwrap());
    assert_eq!(read(&path).unwrap(), None);
}

#[test]
fn oversized_and_irregular_files_are_refused() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("big");
    fs::write(&path, vec![b'a'; MAX_BYTES + 1]).unwrap();
    assert!(read(&path).is_err());
    assert!(read(root.path()).is_err());
    let text = "a".repeat(MAX_BYTES + 1);
    assert!(replace(&root.path().join("new"), None, Some(&text)).is_err());
    assert_eq!(read(&root.path().join("new")).unwrap(), None);
}
