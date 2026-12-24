use super::*;
use std::os::unix::fs::PermissionsExt;

#[test]
fn initial_view_only_reads_bounded_matching_accounts_and_rebinds_the_checkout() {
    let dir = tempfile::tempdir().unwrap();
    let cache = Cache::open(dir.path()).unwrap();
    let items: Vec<_> = (1..=4)
        .map(|number| json!({"number":number,"url":format!("https://github.com/org/repo/pull/{number}")}))
        .collect();
    let list = json!({"action":"list","kind":"pr","filter":"all"});
    cache
        .store(
            &key("alice", "github.browse", &list),
            &json!({"data":{"items":items,"repository":"fork/repo"}}),
        )
        .unwrap();
    let detail = json!({"action":"detail","kind":"pr","number":1});
    let timeline = json!({"repoOwner":"org","repoName":"repo","prNumber":1});
    cache
        .store(
            &key("alice", "pr.timeline", &timeline),
            &json!({"cwd":"old"}),
        )
        .unwrap();
    cache
        .store(
            &key("alice", "github.browse", &detail),
            &json!({"data":{"number":1}}),
        )
        .unwrap();
    assert!(cache.initial("bob", "here").is_none());
    let initial = cache.initial("alice", "here").unwrap();
    let reviews = initial["reviews"].as_array().unwrap();
    assert_eq!(reviews.len(), 3);
    assert_eq!(reviews[0]["timeline"]["cwd"], "here");
    assert_eq!(reviews[0]["detail"]["data"]["number"], 1);
    assert!(reviews[1]["detail"].is_null());
    cache
        .store(
            &key("alice", "github.browse", &detail),
            &json!({"body":"a".repeat(524_288)}),
        )
        .unwrap();
    assert!(cache.initial("alice", "here").unwrap()["reviews"][0]["detail"].is_null());
}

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
