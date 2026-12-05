use serde_json::json;

use super::*;

#[test]
fn remember_evicts_the_scope_saved_longest_ago() {
    let mut scopes = Scopes::new();
    for index in 0..=SCOPES {
        let key = Some(format!("/scope/{index}"));
        remember(&mut scopes, key.clone(), "codex", json!({"index":index}));
        scopes.get_mut(&key).unwrap().saved_at = i64::try_from(index).unwrap();
    }

    remember(&mut scopes, None, "codex", json!({"home":true}));

    assert_eq!(scopes.len(), SCOPES);
    assert!(!scopes.contains_key(&Some("/scope/0".to_owned())));
    assert!(!scopes.contains_key(&Some("/scope/1".to_owned())));
    assert_eq!(
        entry(scopes.get(&None), "codex"),
        Some(&json!({"home":true}))
    );
}

#[test]
fn written_scopes_load_back_and_other_versions_are_ignored() {
    let data = tempfile::tempdir().unwrap();
    let path = data.path().join("nested/catalog.json");
    let store = Store::new(path.clone());
    let mut scopes = Scopes::new();
    remember(
        &mut scopes,
        Some("/work".to_owned()),
        "codex",
        json!({"models":[1]}),
    );

    store.write(1, &encode(&scopes).unwrap()).unwrap();
    let loaded = store.load();
    std::fs::write(&path, br#"{"version":2,"scopes":[]}"#).unwrap();
    let other_version = store.load();
    std::fs::write(&path, b"not json").unwrap();
    let unreadable = store.load();

    assert_eq!(
        entry(loaded.get(&Some("/work".to_owned())), "codex"),
        Some(&json!({"models":[1]}))
    );
    assert!(other_version.is_empty());
    assert!(unreadable.is_empty());
    assert!(
        Store::new(data.path().join("missing.json"))
            .load()
            .is_empty()
    );
}

#[test]
fn an_older_write_never_replaces_a_newer_one() {
    let data = tempfile::tempdir().unwrap();
    let path = data.path().join("catalog.json");
    let store = Store::new(path.clone());

    store.write(2, b"newer").unwrap();
    store.write(1, b"older").unwrap();

    assert_eq!(std::fs::read(path).unwrap(), b"newer");
}
