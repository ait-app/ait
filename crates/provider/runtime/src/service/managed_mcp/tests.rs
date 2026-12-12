use std::sync::atomic::{AtomicBool, Ordering};

use super::*;

#[derive(Default, Debug)]
struct Native(AtomicBool);

#[async_trait::async_trait]
impl Host for Native {
    fn scan(&self) -> (Vec<Candidate>, Vec<String>) {
        let candidates = ["alpha", "beta", "ait"].into_iter().map(|name| Candidate {
            source: "cli".to_owned(),
            name: name.into(),
            config: json!({
                "type":"stdio", "command":"node", "args":["private-arg"],
                "env":{"ACCESS": if self.0.load(Ordering::SeqCst) {"changed"} else {"private-value"}}
            }),
        }).collect();
        (candidates, vec![])
    }

    fn endpoint(&self, config: &Value) -> Option<String> {
        match config["type"].as_str()? {
            "http" => Some("example.test".into()),
            "stdio" => Some("node".into()),
            _ => None,
        }
    }

    fn executable(&self, command: &str) -> Option<String> {
        (command == "node").then(|| "/bin/node".to_owned())
    }

    async fn test(&self, config: &Value) -> Result<usize, &'static str> {
        assert_eq!(config["command"], "/bin/node");
        Ok(7)
    }
}

pub(crate) fn inventory(data: &Path) -> Arc<Inventory> {
    open(data, Arc::new(Native::default()))
}

fn open(data: &Path, host: Arc<Native>) -> Arc<Inventory> {
    let providers = Providers::empty(data);
    let mut inventory = Inventory::open(data, host, &providers).unwrap();
    let settings = Arc::get_mut(&mut inventory).unwrap();
    settings.http.push("codex".to_owned());
    settings.stdio.push("codex".to_owned());
    inventory
}

pub(crate) async fn request(store: &Arc<Inventory>, operation: Value) -> Value {
    let result = store.execute(json!({"operation":operation})).await.unwrap();
    assert!(!result.to_string().contains("private-"));
    result
}

pub(crate) fn save(name: &str, scope: &Value) -> Value {
    json!({"action":"save","name":name,"scope":scope, "config":{
        "type":"http","url":"https://example.test/private-path?token=private-query",
        "headers":{"Authorization":"private-token"}
    }})
}

#[tokio::test]
async fn import_rescans_and_refuses_changed_or_conflicting_batches_without_partial_writes() {
    let dir = tempfile::tempdir().unwrap();
    let native = Arc::new(Native::default());
    let store = open(dir.path(), native.clone());
    let scan = request(&store, json!({"action":"scan"})).await;
    let items = scan["candidates"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["secretKeys"], json!(["ACCESS"]));
    assert_eq!(scan["issues"].as_array().unwrap().len(), 1);
    let import = json!({"operation":{"action":"import","keys":[items[0]["key"], items[1]["key"]],
        "scope":{"mode":"manual","projectIds":[]}}});
    native.0.store(true, Ordering::SeqCst);
    assert_eq!(store.execute(import.clone()).await, Err(INVALID));
    assert!(!store.file.exists());
    native.0.store(false, Ordering::SeqCst);
    let scope = json!({"mode":"all","projectIds":[]});
    let saved = request(&store, save("BETA", &scope)).await;
    assert_eq!(store.execute(import).await, Err(INVALID));
    let result = request(&store, json!({"action":"scan"})).await;
    assert_eq!(result["servers"], saved["servers"]);
    assert_eq!(result["candidates"][1]["conflict"], true);
    let imported = request(
        &store,
        json!({"action":"import","keys":[items[0]["key"]],
        "scope":{"mode":"manual","projectIds":[]}}),
    )
    .await;
    let id = &imported["servers"][1]["id"];
    let test = request(&store, json!({"action":"test","id":id})).await;
    assert_eq!(test["toolCount"], 7);
    assert!(!store.select("p", "codex", None).contains_key("alpha"));
    let overrides = json!({(id.as_str().unwrap()):true}).to_string();
    let selected = store.select("p", "codex", Some(&overrides));
    assert_eq!(selected["alpha"].config["env"]["ACCESS"], "private-value");
    assert_eq!(selected["alpha"].config["command"], "/bin/node");
    assert!(selected["alpha"].alias.starts_with("ait-alpha-"));
    assert!(
        store
            .select("p", "unsupported", Some(&overrides))
            .is_empty()
    );
}

#[tokio::test]
async fn project_scope_and_edits_keep_private_transport_across_restart() {
    let dir = tempfile::tempdir().unwrap();
    let store = inventory(dir.path());
    let scope = json!({"mode":"only","projectIds":["p"]});
    for name in ["ait", "AIT", "cua-driver", "a__b", "a b", ""] {
        assert_eq!(
            store.execute(json!({"operation":save(name,&scope)})).await,
            Err(INVALID)
        );
    }
    let saved = request(&store, save("docs", &scope)).await;
    let id = &saved["servers"][0]["id"];
    assert_eq!(saved["servers"][0]["secretKeys"], json!(["Authorization"]));
    assert!(store.select("q", "codex", None).is_empty());
    assert!(store.select("p", "codex", Some("bad data")).is_empty());
    assert_eq!(
        store.select("p", "codex", None)["docs"].config["headers"]["Authorization"],
        "private-token"
    );
    let overrides = json!({(id.as_str().unwrap()):false}).to_string();
    assert!(store.select("p", "codex", Some(&overrides)).is_empty());
    let updated = request(
        &store,
        json!({"action":"save","id":id,"name":"guide",
        "scope":{"mode":"all","projectIds":["p"]}}),
    )
    .await;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            store.file.metadata().unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    let reopened = inventory(dir.path());
    assert_eq!(request(&reopened, json!({"action":"list"})).await, updated);
    assert!(reopened.select("p", "codex", None).is_empty());
    assert_eq!(
        reopened.select("q", "codex", None)["guide"].config["headers"]["Authorization"],
        "private-token"
    );
    assert_eq!(
        request(&reopened, json!({"action":"remove","id":id})).await["servers"],
        json!([])
    );
    assert!(inventory(dir.path()).select("q", "codex", None).is_empty());
}

#[tokio::test]
async fn catalog_association_survives_restart_and_renaming_until_transport_replacement() {
    let dir = tempfile::tempdir().unwrap();
    let scope = json!({"mode":"manual","projectIds":[]});
    let mut install = save("docs", &scope);
    install["pluginId"] = json!("docs-v2");
    let saved = request(&inventory(dir.path()), install.clone()).await;
    let server = &saved["servers"][0];
    assert_eq!(server["pluginId"], "docs-v2");

    let store = inventory(dir.path());
    assert_eq!(request(&store, json!({"action":"list"})).await, saved);
    assert!(store.select("p", "codex", None).is_empty());
    let renamed = request(
        &store,
        json!({"action":"save", "id":server["id"], "name":"renamed",
            "scope":{"mode":"only","projectIds":["p"]}}),
    )
    .await;
    assert_eq!(renamed["servers"][0]["pluginId"], "docs-v2");
    assert_eq!(
        store.select("p", "codex", None)["renamed"].config,
        install["config"]
    );

    let mut replacement = save("renamed", &scope);
    replacement["id"] = server["id"].clone();
    replacement["config"] = json!({"type":"stdio","command":"node"});
    let custom = request(&store, replacement).await;
    assert!(custom["servers"][0].get("pluginId").is_none());
    assert!(
        !std::fs::read_to_string(&store.file)
            .unwrap()
            .contains("pluginId")
    );
    let reopened = inventory(dir.path());
    assert_eq!(request(&reopened, json!({"action":"list"})).await, custom);
    assert_eq!(
        request(&reopened, install).await["servers"][1]["pluginId"],
        "docs-v2"
    );
}

#[tokio::test]
async fn invalid_duplicate_or_reassigned_plugin_ids_leave_inventory_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let store = inventory(dir.path());
    let scope = json!({"mode":"manual","projectIds":[]});
    let mut install = save("first", &scope);
    install["pluginId"] = json!("docs");
    let saved = request(&store, install).await;
    let mut attempt = save("second", &scope);
    for id in [
        json!("docs"),
        json!(""),
        json!("two--parts"),
        json!("_"),
        json!("end-"),
        json!("-start"),
        json!("UPPER"),
        json!("文"),
        json!("a".repeat(65)),
        Value::Null,
    ] {
        attempt["pluginId"] = id;
        assert_eq!(
            store.execute(json!({"operation":attempt})).await,
            Err(INVALID)
        );
    }
    attempt["pluginId"] = json!("different");
    attempt["id"] = saved["servers"][0]["id"].clone();
    assert_eq!(
        store.execute(json!({"operation":attempt})).await,
        Err(INVALID)
    );
    attempt.as_object_mut().unwrap().remove("config");
    assert_eq!(
        store.execute(json!({"operation":attempt})).await,
        Err(INVALID)
    );
    attempt.as_object_mut().unwrap().remove("id");
    assert_eq!(
        store.execute(json!({"operation":attempt})).await,
        Err(INVALID)
    );
    assert_eq!(request(&store, json!({"action":"list"})).await, saved);
}

#[tokio::test]
async fn concurrent_mutations_cannot_overwrite_each_other_and_invalid_files_are_preserved() {
    let dir = tempfile::tempdir().unwrap();
    let store = inventory(dir.path());
    let scope = json!({"mode":"all","projectIds":[]});
    tokio::join!(
        request(&store, save("a", &scope)),
        request(&store, save("b", &scope))
    );
    assert_eq!(store.select("p", "codex", None).len(), 2);
    std::fs::write(&store.file, b"broken").unwrap();
    assert!(
        Inventory::open(
            dir.path(),
            Arc::new(Native::default()),
            &Providers::empty(dir.path())
        )
        .is_err()
    );
    assert_eq!(std::fs::read(&store.file).unwrap(), b"broken");
}

#[tokio::test]
async fn native_name_is_stable_bounded_and_distinct_from_user_configuration() {
    let dir = tempfile::tempdir().unwrap();
    let store = inventory(dir.path());
    let name = "a".repeat(64);
    request(&store, save(&name, &json!({"mode":"all","projectIds":[]}))).await;
    let selected = store.select("p", "codex", None);
    let alias = &selected[&name].alias;
    assert_eq!(alias.len(), 32);
    let reopened = inventory(dir.path());
    assert_eq!(&reopened.select("p", "codex", None)[&name].alias, alias);
}
