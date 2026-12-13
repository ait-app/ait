use std::sync::atomic::{AtomicBool, Ordering};

use domain::agent_runtime::AgentPersistenceHandle;
use provider_core::ports::agent_session::{
    AgentClient, AgentResumePurpose, AgentSession, AgentSessionError, AgentSessionSpec,
};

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
    assert_eq!(selected["alpha"].alias, "ait-alpha");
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
async fn connection_replacement_stores_exactly_the_plugin_id_it_declares() {
    let dir = tempfile::tempdir().unwrap();
    let store = inventory(dir.path());
    let scope = json!({"mode":"manual","projectIds":[]});
    let mut install = save("docs", &scope);
    install["pluginId"] = json!("docs");
    let id = request(&store, install).await["servers"][0]["id"].clone();
    let overrides = json!({(id.as_str().unwrap()):true}).to_string();
    // Rotate the credential keeping the marker, switch catalog entries, drop the marker, add it.
    for (rotation, declared) in [Some("docs"), Some("docs-v2"), None, Some("docs")]
        .into_iter()
        .enumerate()
    {
        let token = format!("private-token-{rotation}");
        let mut replacement = save("docs", &scope);
        replacement["id"] = id.clone();
        replacement["config"]["headers"]["Authorization"] = json!(token);
        if let Some(plugin) = declared {
            replacement["pluginId"] = json!(plugin);
        }
        let replaced = request(&store, replacement).await;
        assert_eq!(replaced["servers"][0]["pluginId"].as_str(), declared);
        assert_eq!(
            store.select("p", "codex", Some(&overrides))["docs"].config["headers"]["Authorization"],
            token
        );
        let reopened = inventory(dir.path());
        assert_eq!(request(&reopened, json!({"action":"list"})).await, replaced);
    }
}

#[tokio::test]
async fn invalid_taken_or_unaccompanied_plugin_ids_leave_inventory_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let store = inventory(dir.path());
    let scope = json!({"mode":"manual","projectIds":[]});
    let mut install = save("first", &scope);
    install["pluginId"] = json!("docs");
    request(&store, install).await;
    let saved = request(&store, save("second", &scope)).await;
    let mut attempt = save("third", &scope);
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
    let servers = &saved["servers"];
    let update = |index: usize, plugin: &str| {
        let mut update = save(servers[index]["name"].as_str().unwrap(), &scope);
        update["id"] = servers[index]["id"].clone();
        update["pluginId"] = json!(plugin);
        update
    };
    let unaccompanied = |mut operation: Value| {
        operation.as_object_mut().unwrap().remove("config");
        operation
    };
    // An update cannot take another entry's marker, and no save declares one, not even the
    // entry's own, without a connection.
    attempt["pluginId"] = json!("other");
    for operation in [
        update(1, "docs"),
        unaccompanied(update(0, "docs")),
        unaccompanied(update(1, "other")),
        unaccompanied(attempt),
    ] {
        assert_eq!(
            store.execute(json!({"operation":operation})).await,
            Err(INVALID)
        );
    }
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
    let saved = request(&store, save(&name, &json!({"mode":"all","projectIds":[]}))).await;
    let id = saved["servers"][0]["id"].as_str().unwrap();
    let selected = store.select("p", "codex", None);
    let alias = &selected[&name].alias;
    assert_eq!(alias, &format!("ait-{}-{}", &name[..19], &id[..8]));
    let reopened = inventory(dir.path());
    assert_eq!(&reopened.select("p", "codex", None)[&name].alias, alias);
}

#[test]
fn native_names_fit_32_bytes_and_truncated_names_differ_by_id() {
    let first = Uuid::from_u128(0x0123_4567_89ab_4cde_8f01_2345_6789_abcd);
    let second = Uuid::from_u128(0xfedc_ba98_7654_4321_8fed_cba9_8765_4321);
    let longest_whole = "w".repeat(28);
    let prefix = "chrome-devtools-mcp";
    let long = [
        format!("{prefix}-performance"),
        format!("{prefix}_network-1"),
    ];
    let aliases = [
        (alias("docs", first), "ait-docs".to_owned()),
        (alias(&longest_whole, first), format!("ait-{longest_whole}")),
        (alias(&long[0], first), format!("ait-{prefix}-01234567")),
        (alias(&long[1], second), format!("ait-{prefix}-fedcba98")),
    ];
    for (actual, expected) in &aliases {
        assert_eq!(actual, expected);
        assert!(actual.len() <= 32, "{actual}");
    }
    assert_ne!(aliases[2].0, aliases[3].0);
}

/// Fake adapter that adds Host servers only on the transports it declares.
#[derive(Debug, Clone)]
struct Adapter {
    id: &'static str,
    transports: Transports,
}

/// Session MCP transports an [`Adapter`] declares for Host servers.
#[derive(Debug, Clone, Copy)]
enum Transports {
    /// Restricted to the daemon's own server.
    DaemonOnly,
    /// Streamable HTTP only.
    Http,
    /// Streamable HTTP and stdio.
    HttpAndStdio,
}

#[async_trait::async_trait]
impl AgentClient for Adapter {
    fn supports_managed_mcp(&self, stdio: bool) -> bool {
        match self.transports {
            Transports::DaemonOnly => false,
            Transports::Http => !stdio,
            Transports::HttpAndStdio => true,
        }
    }

    fn provider(&self) -> &'static str {
        self.id
    }

    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        Ok(true)
    }

    async fn create_session(
        &self,
        _spec: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    async fn resume_session(
        &self,
        _handle: &AgentPersistenceHandle,
        _spec: &AgentSessionSpec,
        _purpose: AgentResumePurpose,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }
}

#[tokio::test]
async fn sessions_receive_only_the_transports_their_adapter_can_add() {
    let dir = tempfile::tempdir().unwrap();
    let mut providers = Providers::empty(dir.path());
    for (id, transports) in [
        ("all", Transports::HttpAndStdio),
        ("http", Transports::Http),
        ("daemon-only", Transports::DaemonOnly),
    ] {
        providers = providers.with(|_| Adapter { id, transports });
    }
    let store = Inventory::open(dir.path(), Arc::new(Native::default()), &providers).unwrap();
    let scope = json!({"mode":"all","projectIds":[]});
    let mut local = save("local", &scope);
    local["config"] = json!({"type":"stdio","command":"node"});
    request(&store, local).await;
    request(&store, save("remote", &scope)).await;
    for (provider, expected) in [
        ("all", vec!["local", "remote"]),
        ("http", vec!["remote"]),
        ("daemon-only", vec![]),
        ("unregistered", vec![]),
    ] {
        let selected: Vec<_> = store.select("p", provider, None).into_keys().collect();
        assert_eq!(selected, expected, "{provider}");
    }
}
