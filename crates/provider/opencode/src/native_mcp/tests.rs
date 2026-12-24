use std::fs;

use provider::mcp_servers::service::McpServers;
use serde_json::json;

use super::*;

const V1: &str = r#"{
  // providers
  "theme": "x",
  "mcp": {
    "local": {
      "type": "local",
      "command": ["run", "a"], // binary
      "environment": { "K": "v" },
      "timeout": 9000,
    },
    "remote": { "type": "remote", "url": "https://x.test", "oauth": {} },
  },
}
"#;

const V2: &str = r#"{
  "mcp": {
    "timeout": { "startup": 1 },
    "servers": {
      // native
      "nested": { "type": "local", "command": ["new"] }
    },
    "flat": { "type": "local", "command": ["old"] },
    "nested": { "type": "local", "command": ["shadowed"] }
  }
}
"#;

fn opencode() -> OpenCodeServers {
    OpenCodeServers {
        directory: PathBuf::from("/nonexistent"),
    }
}

fn entries(source: &str) -> Vec<McpEntry> {
    opencode().entries(Some(source)).unwrap()
}

fn entry(source: &str, name: &str) -> McpEntry {
    entries(source)
        .into_iter()
        .find(|entry| entry.name == name)
        .unwrap()
}

fn edit(source: Option<&str>, name: &str, edit: McpEdit<'_>) -> String {
    opencode().edit(source, name, edit).unwrap()
}

#[test]
fn the_directory_follows_the_xdg_configuration_home() {
    let lookup = |name: &str| (name == "XDG_CONFIG_HOME").then(|| "/xdg".into());
    assert_eq!(
        native_mcp(lookup).unwrap().files(),
        [PathBuf::from("/xdg/opencode/opencode.json")]
    );
    assert!(native_mcp(|_| None).is_none());
}

#[test]
fn flat_entries_are_edited_in_place_with_comments() {
    let transport = entry(V1, "local").transport.unwrap();
    assert_eq!(edit(Some(V1), "local", McpEdit::Upsert(&transport)), V1);

    let disabled = edit(Some(V1), "local", McpEdit::SetEnabled(false));
    assert_eq!(entry(&disabled, "local").enabled, Some(false));
    for kept in ["// providers", "// binary", "\"timeout\": 9000"] {
        assert!(disabled.contains(kept), "{disabled}");
    }
    let removed = edit(Some(V1), "local", McpEdit::Remove);
    assert_eq!(entries(&removed).len(), 1);
    assert!(removed.contains("// providers"));

    let added = edit(Some(V1), "new", McpEdit::Upsert(&transport));
    assert_eq!(entry(&added, "new").transport, Some(transport));
    assert!(!added.contains("\"servers\""));
}

#[test]
fn version_two_keeps_servers_nested_and_skips_reserved_keys() {
    let names: Vec<_> = entries(V2).into_iter().map(|entry| entry.name).collect();
    assert_eq!(names, ["flat", "nested"]);
    let McpTransport::Stdio { command, .. } = entry(V2, "nested").transport.unwrap() else {
        panic!("local entry");
    };
    assert_eq!(command, "new");

    let disabled = edit(Some(V2), "nested", McpEdit::SetEnabled(false));
    assert_eq!(entry(&disabled, "nested").enabled, Some(false));
    assert!(disabled.contains("\"disabled\": true") && disabled.contains("// native"));
    let enabled = edit(Some(&disabled), "nested", McpEdit::SetEnabled(true));
    assert_eq!(entry(&enabled, "nested").enabled, Some(true));

    // Removing drops the shadowed flat declaration as well.
    let removed = edit(Some(V2), "nested", McpEdit::Remove);
    assert_eq!(entries(&removed).len(), 1);

    let transport = entry(V2, "flat").transport.unwrap();
    let added = edit(Some(V2), "new", McpEdit::Upsert(&transport));
    let value: Value = {
        let document = JsonDocument::parse(Some(&added), Syntax::Jsonc).unwrap();
        let servers = document.object(&[MCP, NESTED]).unwrap().unwrap();
        Value::Object(members(&servers).unwrap().into_iter().collect())
    };
    assert_eq!(value["new"]["command"], json!(["old"]));
}

#[test]
fn unexpected_shapes_and_placeholders_are_detected() {
    for source in ["{broken", "{\"mcp\": []}", "{\"mcp\": {\"a\": 1}}"] {
        assert!(opencode().entries(Some(source)).is_err(), "{source}");
    }
    let source = r#"{"mcp":{"a":{"type":"local","command":["x","{env:K}"]},
        "b":{"type":"remote","url":"{file:u}"},"c":{"enabled":false}}}"#;
    assert!(!entry(source, "a").portable);
    assert!(!entry(source, "b").portable);
    assert!(entry(source, "c").transport.is_none());
}

#[test]
fn changes_reach_both_files_that_declare_a_server() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("opencode");
    fs::create_dir(&directory).unwrap();
    let (plain, commented) = (
        directory.join("opencode.json"),
        directory.join("opencode.jsonc"),
    );
    fs::write(
        &plain,
        r#"{"mcp":{"both":{"type":"local","command":["a"],"enabled":false},
            "older":{"type":"local","command":["o"]}}}"#,
    )
    .unwrap();
    fs::write(
        &commented,
        "// mine\n{\"mcp\":{\"servers\":{\"both\":{\"type\":\"local\",\"command\":[\"b\"]}}}}\n",
    )
    .unwrap();
    let mut service = McpServers::new(
        vec![(
            "opencode".to_owned(),
            Box::new(OpenCodeServers {
                directory: directory.clone(),
            }),
        )],
        root.path(),
    );
    let mut call = |operation: &str, params: Value| {
        service
            .execute(&format!("agent.mcp.{operation}.request").into(), params)
            .unwrap()
    };
    let state = |snapshot: &Value| {
        snapshot["servers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|server| server["name"] == "both")
            .map(|server| server["cells"][0]["state"].clone())
    };
    let set = |enabled: bool| json!({"name":"both","provider":"opencode","enabled":enabled});

    let listed = call("list", json!({}));
    assert_eq!(listed["providers"][0]["configPath"], json!(commented));
    assert_eq!(listed["servers"][0]["endpoint"], "b");
    assert_eq!(state(&listed), Some(json!("disabled")));

    assert_eq!(
        state(&call("set_enabled", set(true))),
        Some(json!("enabled"))
    );
    assert_eq!(
        state(&call("set_enabled", set(false))),
        Some(json!("disabled"))
    );
    let read = |path: &PathBuf| fs::read_to_string(path).unwrap();
    assert!(read(&plain).contains("\"enabled\":false"));
    assert!(read(&commented).contains("\"disabled\": true"));

    let save = json!({"name":"fresh","mode":"create","providers":["opencode"],
        "config":{"type":"stdio","command":"f"}});
    call("save", save);
    assert!(read(&commented).contains("fresh"));
    assert!(!read(&plain).contains("fresh"));

    let removed = call("remove", json!({"name":"both"}));
    assert_eq!(state(&removed), None);
    assert!(!read(&plain).contains("both"));
    assert!(!read(&commented).contains("both"));
    assert!(read(&commented).starts_with("// mine\n"));
}
