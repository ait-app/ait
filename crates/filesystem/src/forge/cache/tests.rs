use super::*;
use std::os::unix::fs::PermissionsExt;

#[test]
fn isolated_private_snapshots_survive_restart_and_expire_under_both_budgets() {
    let dir = tempfile::tempdir().unwrap();
    let params = json!({"prNumber":7,"headSha":"abc","baseSha":"def"});
    let first = key("github.com/alex/acme/app", "diff", &params);
    let cache = Cache::open(dir.path()).unwrap();
    cache.store(&first, &json!({"files":[1]})).unwrap();
    assert_eq!(
        fs::metadata(&cache.root).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert_eq!(
        fs::metadata(cache.file(&first))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    let cache = Cache::open(dir.path()).unwrap();
    assert_eq!(cache.read(&first).unwrap()["files"][0], 1);
    assert!(
        cache
            .read(&key("github.com/other/acme/app", "diff", &params))
            .is_none()
    );
    assert!(
        cache
            .read(&key(
                "github.com/alex/acme/app",
                "diff",
                &json!({"prNumber":7,"headSha":"other","baseSha":"def"})
            ))
            .is_none()
    );
    cache.store("second", &json!({"files":[2]})).unwrap();
    cache.trim(SystemTime::now(), MAX_BYTES, 1).unwrap();
    assert_eq!(fs::read_dir(&cache.root).unwrap().count(), 1);
    cache.trim(SystemTime::now(), 1, MAX_ENTRIES).unwrap();
    assert_eq!(fs::read_dir(&cache.root).unwrap().count(), 0);
    cache.store("last", &json!({"details":"private"})).unwrap();
    cache
        .trim(
            SystemTime::now() + MAX_AGE + Duration::from_secs(1),
            MAX_BYTES,
            MAX_ENTRIES,
        )
        .unwrap();
    assert!(cache.read("last").is_none());
}
