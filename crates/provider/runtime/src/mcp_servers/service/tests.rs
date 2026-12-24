use std::fs;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use model::outbound::{Frame, Outbound};
use model::{Context, Lifecycle, Limits, Payload, Runtime, ServerInfo, VERSION};
use provider_codex::testing::Fixture;
use provider_core::ports::native_mcp::{McpEntry, McpTransportKind, McpUnreadable};
use serde_json::json;

use self::dialect::{FLAGGED, Format, PARKING, TestServers};
use super::*;
use crate::test_support::worker_with_client;

mod dialect;

/// What a [`Scripted`] CLI does while its file is being edited.
#[derive(Debug, Clone, Copy)]
enum Meddle {
    /// The CLI rewrites its own file during the first `n` edits.
    Rewrite(usize),
    /// The file turns into a directory, so writing it fails.
    Break,
}

/// A CLI whose file changes behind the host's back.
#[derive(Debug)]
struct Scripted {
    inner: TestServers,
    file: PathBuf,
    meddle: Meddle,
    edits: Arc<AtomicUsize>,
}

impl NativeMcp for Scripted {
    fn installed(&self) -> bool {
        self.inner.installed()
    }

    fn files(&self) -> Vec<PathBuf> {
        self.inner.files()
    }

    fn transports(&self) -> &'static [McpTransportKind] {
        self.inner.transports()
    }

    fn rewrites(&self, value: &str) -> bool {
        self.inner.rewrites(value)
    }

    fn entries(&self, source: Option<&str>) -> Result<Vec<McpEntry>, McpUnreadable> {
        self.inner.entries(source)
    }

    fn edit(
        &self,
        source: Option<&str>,
        name: &str,
        edit: McpEdit<'_>,
    ) -> Result<String, McpUnreadable> {
        let edited = self.inner.edit(source, name, edit)?;
        let count = self.edits.fetch_add(1, Ordering::SeqCst);
        match self.meddle {
            Meddle::Rewrite(times) if count < times => {
                let changed = source
                    .unwrap()
                    .replacen('{', &format!("{{\"run{count}\": 1,"), 1);
                fs::write(&self.file, changed).unwrap();
            }
            Meddle::Rewrite(_) => {}
            Meddle::Break => {
                fs::remove_file(&self.file).unwrap();
                fs::create_dir(&self.file).unwrap();
            }
        }
        Ok(edited)
    }
}

struct Home {
    root: tempfile::TempDir,
}

impl Home {
    fn new() -> Self {
        Self {
            root: tempfile::tempdir().unwrap(),
        }
    }

    fn file(&self, id: &str) -> PathBuf {
        self.root.path().join(id).join("mcp.json")
    }

    fn servers(&self, id: &str, format: Format) -> TestServers {
        TestServers::new(format, self.file(id), self.root.path().join(id))
    }

    /// A CLI with id `id`, installed when `source` is given.
    fn cli(&self, id: &str, format: Format, source: Option<&str>) -> (String, Box<dyn NativeMcp>) {
        if let Some(source) = source {
            fs::create_dir_all(self.root.path().join(id)).unwrap();
            fs::write(self.file(id), source).unwrap();
        }
        (id.to_owned(), Box::new(self.servers(id, format)))
    }

    fn service(&self, sources: Vec<(String, Box<dyn NativeMcp>)>) -> McpServers {
        McpServers::new(sources, self.root.path())
    }

    fn read(&self, id: &str) -> Value {
        serde_json::from_str(&fs::read_to_string(self.file(id)).unwrap()).unwrap()
    }

    fn parked(&self) -> Value {
        serde_json::from_str(&fs::read_to_string(self.root.path().join(PARKED_FILE)).unwrap())
            .unwrap()
    }
}

fn call(service: &mut McpServers, operation: &str, params: Value) -> Result<Value, ErrorCode> {
    service.execute(
        &Method::from(format!("agent.mcp.{operation}.request")),
        params,
    )
}

fn enable(
    service: &mut McpServers,
    name: &str,
    provider: &str,
    enabled: bool,
) -> Result<Value, ErrorCode> {
    call(
        service,
        "set_enabled",
        json!({"name": name, "provider": provider, "enabled": enabled}),
    )
}

fn states(snapshot: &Value, name: &str) -> Vec<String> {
    snapshot["servers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|server| server["name"] == name)
        .map(|server| {
            server["cells"]
                .as_array()
                .unwrap()
                .iter()
                .map(|cell| cell["state"].as_str().unwrap().to_owned())
                .collect()
        })
        .unwrap_or_default()
}

const SECRET: &str = r#"{"mcpServers": {"web": {
    "type": "http",
    "url": "https://user:hunter2@example.test/mcp?key=hunter2#hunter2",
    "headers": {"Authorization": "hunter2"},
    "timeout": 3
}}}"#;

#[test]
fn a_broken_cli_is_reported_without_hiding_the_others_or_being_written() {
    let home = Home::new();
    let mut service = home.service(vec![
        home.cli("good", FLAGGED, Some(SECRET)),
        home.cli("bad", FLAGGED, Some("{broken")),
        home.cli("none", FLAGGED, None),
    ]);

    let snapshot = call(&mut service, "list", json!({})).unwrap();

    let statuses: Vec<_> = snapshot["providers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|provider| provider["status"].as_str().unwrap())
        .collect();
    assert_eq!(statuses, ["ready", "unreadable", "missing"]);
    assert_eq!(
        snapshot["servers"][0]["endpoint"],
        "https://example.test/mcp"
    );
    assert_eq!(
        snapshot["servers"][0]["secretKeys"],
        json!(["Authorization"])
    );
    assert_eq!(states(&snapshot, "web"), ["enabled"]);
    assert!(!snapshot.to_string().contains("hunter2"));
    assert_eq!(
        enable(&mut service, "web", "bad", true),
        Err(ErrorCode::McpIo)
    );
    assert_eq!(
        enable(&mut service, "web", "none", true),
        Err(ErrorCode::McpUnsupported)
    );
    call(&mut service, "remove", json!({"name": "web"})).unwrap();
    assert_eq!(fs::read_to_string(home.file("bad")).unwrap(), "{broken");
    assert!(!home.root.path().join("none").exists());
}

#[cfg(unix)]
#[test]
fn a_cli_without_a_flag_keeps_the_disabled_definition_aside() {
    use std::os::unix::fs::PermissionsExt;

    let home = Home::new();
    let mut service = home.service(vec![home.cli("park", PARKING, Some(SECRET))]);
    let original = home.read("park")["mcpServers"]["web"].clone();

    let disabled = enable(&mut service, "web", "park", false).unwrap();

    assert_eq!(states(&disabled, "web"), ["disabled"]);
    assert_eq!(home.read("park")["mcpServers"], json!({}));
    assert_eq!(home.parked()["park"]["web"], original);
    let parked = home.root.path().join(PARKED_FILE);
    assert_eq!(
        fs::metadata(parked).unwrap().permissions().mode() & 0o777,
        0o600
    );

    let enabled = enable(&mut service, "web", "park", true).unwrap();

    assert_eq!(states(&enabled, "web"), ["enabled"]);
    assert_eq!(home.read("park")["mcpServers"]["web"], original);
    assert_eq!(home.parked(), json!({}));
}

#[test]
fn saving_a_disabled_parked_entry_keeps_it_disabled_and_remove_forgets_it() {
    let home = Home::new();
    let mut service = home.service(vec![home.cli("park", PARKING, Some(SECRET))]);
    enable(&mut service, "web", "park", false).unwrap();

    let snapshot = call(
        &mut service,
        "save",
        json!({
            "name": "web", "mode": "update", "source": "park", "providers": ["park"],
            "config": {"type": "http", "url": "https://new.test",
                       "headers": {"Authorization": null}}
        }),
    )
    .unwrap();

    assert_eq!(states(&snapshot, "web"), ["disabled"]);
    let entry = &home.parked()["park"]["web"];
    assert_eq!(entry["url"], "https://new.test");
    assert_eq!(entry["headers"]["Authorization"], "hunter2");
    assert_eq!(entry["timeout"], 3);
    assert_eq!(home.read("park")["mcpServers"], json!({}));

    call(&mut service, "remove", json!({"name": "web"})).unwrap();
    assert_eq!(home.parked(), json!({}));
}

#[test]
fn a_native_entry_wins_over_a_parked_one_which_the_next_write_drops() {
    let home = Home::new();
    let mut service = home.service(vec![home.cli("park", PARKING, Some(SECRET))]);
    enable(&mut service, "web", "park", false).unwrap();
    fs::write(
        home.file("park"),
        r#"{"mcpServers":{"web":{"command":"new"}}}"#,
    )
    .unwrap();

    let snapshot = call(&mut service, "list", json!({})).unwrap();
    assert_eq!(states(&snapshot, "web"), ["enabled"]);
    assert_eq!(snapshot["servers"][0]["endpoint"], "new");

    enable(&mut service, "web", "park", true).unwrap();
    assert_eq!(home.parked(), json!({}));
}

#[test]
fn a_broken_parked_file_is_never_overwritten() {
    let home = Home::new();
    fs::write(home.root.path().join(PARKED_FILE), "{broken").unwrap();
    let mut service = home.service(vec![home.cli("park", PARKING, Some(SECRET))]);

    assert_eq!(
        enable(&mut service, "web", "park", false),
        Err(ErrorCode::McpIo)
    );

    assert_eq!(fs::read_to_string(home.file("park")).unwrap(), SECRET);
    assert_eq!(
        fs::read_to_string(home.root.path().join(PARKED_FILE)).unwrap(),
        "{broken"
    );
}

#[test]
fn enabling_an_absent_cell_copies_only_an_agreed_portable_definition() {
    let home = Home::new();
    let mut service = home.service(vec![
        home.cli(
            "a",
            FLAGGED,
            Some(
                r#"{"mcpServers":{
                    "same": {"command": "run", "args": ["x"], "timeout": 1},
                    "differs": {"command": "one"},
                    "helped": {"url": "https://x.test", "helper": "h"},
                    "expanded": {"command": "${X}"},
                    "dir": {"command": "run", "cwd": "/w"},
                    "odd.name": {"command": "run"},
                    "ait": {"command": "run"}
                }}"#,
            ),
        ),
        home.cli(
            "b",
            FLAGGED,
            Some(r#"{"mcpServers":{"differs":{"command":"two"}}}"#),
        ),
        home.cli("c", PARKING, Some("{}")),
    ]);

    let snapshot = call(&mut service, "list", json!({})).unwrap();
    assert_eq!(states(&snapshot, "same"), ["enabled", "absent", "absent"]);
    assert_eq!(
        states(&snapshot, "differs"),
        ["enabled", "enabled", "absent"]
    );
    assert_eq!(
        states(&snapshot, "dir"),
        ["enabled", "absent", "unsupported"]
    );
    for name in ["helped", "expanded", "odd.name", "ait"] {
        assert_eq!(
            states(&snapshot, name),
            ["enabled", "unsupported", "unsupported"],
            "{name}"
        );
        assert_eq!(
            enable(&mut service, name, "b", true),
            Err(ErrorCode::McpUnsupported)
        );
    }
    assert_eq!(snapshot["servers"][2]["name"], "dir");
    assert_eq!(
        enable(&mut service, "differs", "c", true),
        Err(ErrorCode::McpConflict)
    );
    assert_eq!(
        enable(&mut service, "missing", "c", true),
        Err(ErrorCode::McpNotFound)
    );

    enable(&mut service, "same", "b", true).unwrap();
    assert_eq!(
        home.read("b")["mcpServers"]["same"],
        json!({"command": "run", "args": ["x"]})
    );
    // Odd names stay manageable where they already are.
    let disabled = enable(&mut service, "odd.name", "a", false).unwrap();
    assert_eq!(states(&disabled, "odd.name")[0], "disabled");
}

#[test]
fn get_withholds_every_value() {
    let home = Home::new();
    let mut service = home.service(vec![home.cli("a", FLAGGED, Some(SECRET))]);

    let response = call(&mut service, "get", json!({"name": "web"})).unwrap();

    assert_eq!(response["provider"], "a");
    assert_eq!(response["config"]["type"], "http");
    assert_eq!(
        response["config"]["headers"],
        json!({"Authorization": null})
    );
    assert_eq!(
        call(&mut service, "get", json!({"name": "web", "provider": "b"})),
        Err(ErrorCode::McpNotFound)
    );
}

#[test]
fn save_validates_every_target_before_writing_any() {
    let home = Home::new();
    let mut service = home.service(vec![
        home.cli("a", FLAGGED, Some("{}")),
        home.cli("b", FLAGGED, Some("{}")),
    ]);
    let save = |name: &str, mode: &str, config: Value, providers: Value| json!({"name": name, "mode": mode, "config": config, "providers": providers});
    let stdio = json!({"type": "stdio", "command": "run", "env": {"K": "v"}});
    for (params, error) in [
        (
            save("ait", "create", stdio.clone(), json!(["a"])),
            ErrorCode::InvalidMessage,
        ),
        (
            save("a b", "create", stdio.clone(), json!(["a"])),
            ErrorCode::InvalidMessage,
        ),
        (
            save("new", "create", stdio.clone(), json!([])),
            ErrorCode::InvalidMessage,
        ),
        (
            save("new", "create", stdio.clone(), json!(["a", "nope"])),
            ErrorCode::InvalidMessage,
        ),
        (
            save("new", "update", stdio.clone(), json!(["a"])),
            ErrorCode::McpNotFound,
        ),
        (
            save(
                "new",
                "create",
                json!({"type": "sse", "url": "https://x.test"}),
                json!(["a"]),
            ),
            ErrorCode::McpUnsupported,
        ),
        (
            save(
                "new",
                "create",
                json!({"type": "http", "url": "file:///x"}),
                json!(["a"]),
            ),
            ErrorCode::InvalidMessage,
        ),
        (
            save(
                "new",
                "create",
                json!({"type": "stdio", "command": "run", "env": {"K": null}}),
                json!(["a"]),
            ),
            ErrorCode::InvalidMessage,
        ),
    ] {
        assert_eq!(
            call(&mut service, "save", params.clone()),
            Err(error),
            "{params}"
        );
    }
    assert_eq!(fs::read_to_string(home.file("a")).unwrap(), "{}");

    let created = call(
        &mut service,
        "save",
        save("new", "create", stdio.clone(), json!(["a", "b"])),
    )
    .unwrap();
    assert_eq!(states(&created, "new"), ["enabled", "enabled"]);
    assert_eq!(created["servers"][0]["differs"], false);
    assert_eq!(
        call(
            &mut service,
            "save",
            save("new", "create", stdio, json!(["a"]))
        ),
        Err(ErrorCode::McpConflict)
    );

    enable(&mut service, "new", "a", false).unwrap();
    let mut update = save(
        "new",
        "update",
        json!({"type": "stdio", "command": "other", "env": {"K": null}}),
        json!(["a"]),
    );
    update["source"] = json!("b");
    let updated = call(&mut service, "save", update).unwrap();
    assert_eq!(states(&updated, "new"), ["disabled", "enabled"]);
    assert_eq!(updated["servers"][0]["differs"], true);
    assert_eq!(home.read("a")["mcpServers"]["new"]["env"]["K"], "v");
    assert_eq!(home.read("b")["mcpServers"]["new"]["command"], "run");
}

fn scripted(home: &Home, id: &str, meddle: Meddle) -> (String, Box<dyn NativeMcp>) {
    fs::create_dir_all(home.root.path().join(id)).unwrap();
    fs::write(home.file(id), r#"{"mcpServers":{"m":{"command":"run"}}}"#).unwrap();
    let native = Scripted {
        inner: home.servers(id, FLAGGED),
        file: home.file(id),
        meddle,
        edits: Arc::default(),
    };
    (id.to_owned(), Box::new(native))
}

#[test]
fn a_concurrent_rewrite_is_read_again_and_preserved() {
    let home = Home::new();
    let mut service = home.service(vec![scripted(&home, "a", Meddle::Rewrite(1))]);

    enable(&mut service, "m", "a", false).unwrap();

    assert_eq!(home.read("a")["run0"], 1);
    assert_eq!(home.read("a")["mcpServers"]["m"]["enabled"], false);
}

#[test]
fn a_file_that_keeps_changing_fails_with_a_conflict() {
    let home = Home::new();
    let mut service = home.service(vec![scripted(&home, "a", Meddle::Rewrite(usize::MAX))]);

    assert_eq!(
        enable(&mut service, "m", "a", false),
        Err(ErrorCode::McpConflict)
    );

    assert!(home.read("a")["mcpServers"]["m"].get("enabled").is_none());
}

#[test]
fn a_failed_write_restores_the_files_already_written() {
    let home = Home::new();
    let source = r#"{"mcpServers":{"m":{"command":"run"}}}"#;
    let mut service = home.service(vec![
        home.cli("a", FLAGGED, Some(source)),
        scripted(&home, "b", Meddle::Break),
    ]);

    let outcome = call(
        &mut service,
        "save",
        json!({"name": "m", "mode": "update", "providers": ["a", "b"],
               "config": {"type": "stdio", "command": "new"}}),
    );

    assert_eq!(outcome, Err(ErrorCode::McpIo));
    assert_eq!(fs::read_to_string(home.file("a")).unwrap(), source);
}

#[cfg(unix)]
#[test]
fn clis_whose_files_link_to_one_file_are_changed_together() {
    let home = Home::new();
    let source = r#"{"mcpServers":{"m":{"command":"run"}}}"#;
    let a = home.cli("a", FLAGGED, Some(source));
    let b = home.cli("b", FLAGGED, None);
    fs::create_dir_all(home.root.path().join("b")).unwrap();
    std::os::unix::fs::symlink(home.file("a"), home.file("b")).unwrap();
    let mut service = home.service(vec![a, b]);
    let save = json!({"name": "m", "mode": "update", "providers": ["a", "b"],
                      "config": {"type": "stdio", "command": "new"}});

    call(&mut service, "save", save).unwrap();
    assert_eq!(home.read("a")["mcpServers"]["m"]["command"], "new");
    call(&mut service, "remove", json!({"name": "m"})).unwrap();

    assert_eq!(home.read("a")["mcpServers"], json!({}));
    assert!(fs::symlink_metadata(home.file("b")).unwrap().is_symlink());
}

#[test]
fn remove_keeps_the_parked_entry_of_a_cli_that_is_not_ready() {
    let home = Home::new();
    let parked = json!({"broken": {"web": {"command": "a"}}, "gone": {"web": {"command": "b"}}});
    fs::write(home.root.path().join(PARKED_FILE), parked.to_string()).unwrap();
    let mut service = home.service(vec![
        home.cli("ok", FLAGGED, Some(SECRET)),
        home.cli("broken", PARKING, Some("{broken")),
        home.cli("gone", PARKING, None),
    ]);

    call(&mut service, "remove", json!({"name": "web"})).unwrap();

    assert_eq!(home.read("ok")["mcpServers"], json!({}));
    assert_eq!(home.parked(), parked);
}

#[test]
fn an_enabled_holder_describes_a_server_whose_definitions_differ() {
    let home = Home::new();
    let off = r#"{"mcpServers":{"m":{"command":"off","enabled":false}}}"#;
    let on = r#"{"mcpServers":{"m":{"command":"on"}}}"#;
    let mut service = home.service(vec![
        home.cli("a", FLAGGED, Some(off)),
        home.cli("b", FLAGGED, Some(on)),
    ]);

    let snapshot = call(&mut service, "list", json!({})).unwrap();
    assert_eq!(snapshot["servers"][0]["endpoint"], "on");
    let got = call(&mut service, "get", json!({"name": "m"})).unwrap();
    assert_eq!(got["provider"], "b");
}

#[tokio::test]
async fn management_requests_are_answered_through_dispatch() {
    let fixture = Fixture::new();
    let (execution, _) = worker_with_client(
        &fixture,
        model::creation::Creations::default(),
        Box::new(fixture.client()),
    );
    let runtime = Arc::new(Runtime::new(ServerInfo {
        server_id: "server".into(),
        instance_id: "instance".into(),
        version: None,
        listen: "127.0.0.1:0".into(),
        lifecycle: Lifecycle::Ready,
        protocol: VERSION,
        capabilities: Vec::new(),
        implemented_capabilities: Vec::new(),
        features: Vec::new(),
        limits: Limits::default(),
    }));
    let mut state =
        crate::test_support::state(fixture.root.path(), runtime.clone(), execution.clone());
    let home = Home::new();
    let cli = home.cli("a", FLAGGED, Some(SECRET));
    state.mcp_servers = Arc::new(std::sync::Mutex::new(home.service(vec![cli])));
    let (outbound, mut receiver) = Outbound::new();

    crate::dispatch::dispatch(
        Method::from("agent.mcp.list.request"),
        Context {
            request: Payload {
                id: "request".into(),
                params: json!({}),
            },
            runtime,
            outbound,
            actor: model::share::Actor::Owner,
            available_subscriptions: 16,
        },
        &state,
        &mut crate::connection::Connection::new("client"),
    )
    .await
    .unwrap();

    let Frame::Text(message) = receiver.recv().await.unwrap().message else {
        panic!("expected JSON response");
    };
    let response: Value = serde_json::from_str(&message).unwrap();
    assert!(message.contains("\"web\""), "{response}");
    assert!(!message.contains("hunter2"));
    execution.shutdown().await.unwrap();
}
