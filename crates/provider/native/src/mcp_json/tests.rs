use serde_json::json;

use super::*;

const PLAIN: ServersFormat = ServersFormat {
    transports: &[McpTransportKind::Stdio, McpTransportKind::Http],
    flag: DisableFlag::Enabled,
    type_field: TypeField::Remote,
    cwd: true,
    url_alias: Some("serverUrl"),
    native_only: &["helper"],
    remote_only: &[],
    stdio_only: &[],
    expands: has_placeholder,
    blank_is_empty: false,
    folds_dashes: true,
};

const SOURCE: &str = r#"{
  "theme": "dark",
  "mcpServers": {
    "other": { "command": "keep", "timeout": 5 },
    "target": {
      "command": "old",
      "args": ["a"],
      "env": { "A": "1", "B": "2" },
      "approval": "never"
    }
  },
  "after": [1, 2]
}
"#;

fn servers() -> JsonServers {
    JsonServers::new(PLAIN, PathBuf::from("/nonexistent/mcp.json"), Vec::new())
}

fn entry(source: &str, name: &str) -> McpEntry {
    servers()
        .entries(Some(source))
        .unwrap()
        .into_iter()
        .find(|entry| entry.name == name)
        .unwrap()
}

#[test]
fn upsert_of_the_same_transport_leaves_the_text_untouched() {
    let transport = entry(SOURCE, "target").transport.unwrap();
    let edited = servers()
        .edit(Some(SOURCE), "target", McpEdit::Upsert(&transport))
        .unwrap();
    assert_eq!(edited, SOURCE);
}

#[test]
fn upsert_changes_only_the_fields_that_differ() {
    let transport = McpTransport::Stdio {
        command: "new".to_owned(),
        args: vec!["a".to_owned()],
        env: BTreeMap::from([("B".to_owned(), "3".to_owned())]),
        cwd: None,
    };
    let edited = servers()
        .edit(Some(SOURCE), "target", McpEdit::Upsert(&transport))
        .unwrap();
    let expected = SOURCE
        .replace("\"old\"", "\"new\"")
        .replace("{ \"A\": \"1\", \"B\": \"2\" }", "{ \"B\": \"3\" }");
    assert_eq!(
        serde_json::from_str::<Value>(&edited).unwrap(),
        serde_json::from_str::<Value>(&expected).unwrap()
    );
    assert!(edited.contains(r#""other": { "command": "keep", "timeout": 5 },"#));
    assert!(edited.find("theme").unwrap() < edited.find("after").unwrap());
}

#[test]
fn switching_to_remote_drops_process_fields_and_keeps_native_options() {
    let transport = McpTransport::Remote {
        sse: false,
        url: "https://example.test/mcp".to_owned(),
        headers: BTreeMap::new(),
    };
    let edited = servers()
        .edit(Some(SOURCE), "target", McpEdit::Upsert(&transport))
        .unwrap();
    let value: Value = serde_json::from_str(&edited).unwrap();
    assert_eq!(
        value["mcpServers"]["target"],
        json!({"url": "https://example.test/mcp", "approval": "never"})
    );
}

#[test]
fn the_older_address_spelling_is_kept() {
    let source = r#"{"mcpServers":{"a":{"serverUrl":"https://one.test"}}}"#;
    let mut transport = entry(source, "a").transport.unwrap();
    if let McpTransport::Remote { url, .. } = &mut transport {
        *url = "https://two.test".to_owned();
    }
    let edited = servers()
        .edit(Some(source), "a", McpEdit::Upsert(&transport))
        .unwrap();
    assert_eq!(
        edited,
        r#"{"mcpServers":{"a":{"serverUrl":"https://two.test"}}}"#
    );
}

#[test]
fn disable_enable_and_remove_touch_one_entry() {
    let disabled = servers()
        .edit(Some(SOURCE), "target", McpEdit::SetEnabled(false))
        .unwrap();
    assert_eq!(entry(&disabled, "target").enabled, Some(false));
    assert_eq!(entry(&disabled, "other").enabled, None);
    let enabled = servers()
        .edit(Some(&disabled), "target", McpEdit::SetEnabled(true))
        .unwrap();
    assert_eq!(entry(&enabled, "target").enabled, Some(true));
    let removed = servers()
        .edit(Some(SOURCE), "target", McpEdit::Remove)
        .unwrap();
    assert_eq!(servers().entries(Some(&removed)).unwrap().len(), 1);
    assert!(removed.contains("\"timeout\": 5"));
}

#[test]
fn a_new_file_and_a_new_entry_are_well_formed() {
    let transport = McpTransport::Remote {
        sse: false,
        url: "https://example.test".to_owned(),
        headers: BTreeMap::from([("X".to_owned(), "y".to_owned())]),
    };
    let edited = servers()
        .edit(None, "fresh", McpEdit::Upsert(&transport))
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&edited).unwrap(),
        json!({"mcpServers": {"fresh": {
            "type": "http", "url": "https://example.test", "headers": {"X": "y"}
        }}})
    );
}

#[test]
fn unexpected_shapes_are_never_edited() {
    for source in [
        "",
        "{broken",
        "[]",
        "{\"mcpServers\": []}",
        "{\"mcpServers\": {\"a\": null}}",
        "{\"mcpServers\": {\"a\": {}, \"a\": {}}}",
        "{\"mcpServers\": {}, \"mcpServers\": {}}",
        "// comment\n{}",
        "{\"a\": 1,}",
    ] {
        assert_eq!(
            servers().entries(Some(source)),
            Err(McpUnreadable),
            "{source}"
        );
        assert!(servers().edit(Some(source), "a", McpEdit::Remove).is_err());
    }
}

#[test]
fn unknown_and_dependent_entries_are_reported_as_not_portable() {
    let source = r#"{"mcpServers":{
        "odd": {"type": "websocket", "url": "wss://x"},
        "helped": {"url": "https://x", "helper": "run"},
        "expanded": {"command": "x", "env": {"K": "${HOME}"}},
        "plain": {"command": "x"}
    }}"#;
    assert!(entry(source, "odd").transport.is_none());
    assert!(!entry(source, "helped").portable);
    assert!(!entry(source, "expanded").portable);
    assert!(entry(source, "plain").portable);
}

#[test]
fn dash_folding_and_shell_values_are_detected() {
    let servers = servers();
    assert!(!servers.accepts_new_name("dev_tools", &["dev-tools"]));
    assert!(servers.accepts_new_name("dev-tools", &["dev-tools"]));
    for value in ["$HOME", "a ${B}", "$(id)", "!cat x"] {
        assert!(has_shell_value(value), "{value}");
    }
    assert!(!has_shell_value("cost $5"));
}

#[test]
fn string_lists_keep_other_names_and_reject_other_shapes() {
    let document = JsonDocument::parse(Some(r#"{"off": ["a", "b"]}"#), Syntax::Json).unwrap();
    document.set_listed("off", "a", false).unwrap();
    document.set_listed("off", "c", true).unwrap();
    assert!(!document.list_contains("off", "a").unwrap());
    assert!(document.list_contains("off", "b").unwrap());
    assert!(document.list_contains("off", "c").unwrap());
    let odd = JsonDocument::parse(Some(r#"{"off": "a"}"#), Syntax::Json).unwrap();
    assert_eq!(odd.list_contains("off", "a"), Err(McpUnreadable));
}

#[test]
fn line_endings_and_the_byte_order_mark_survive_edits() {
    let source = "\u{feff}{\r\n  \"mcpServers\": {\r\n    \"a\": {\r\n      \"command\": \"a\"\r\n    }\r\n  }\r\n}\r\n";
    let disabled = servers()
        .edit(Some(source), "a", McpEdit::SetEnabled(false))
        .unwrap();
    assert!(disabled.starts_with('\u{feff}'), "{disabled:?}");
    assert_eq!(
        disabled.matches('\n').count(),
        disabled.matches("\r\n").count()
    );
    assert_eq!(entry(&disabled, "a").enabled, Some(false));
}

#[test]
fn debug_output_omits_the_document() {
    let document = JsonDocument::parse(Some(r#"{"k":"hunter2"}"#), Syntax::Json).unwrap();
    assert!(!format!("{document:?}").contains("hunter2"));
}

#[test]
fn keys_bound_to_the_old_kind_go_when_the_kind_changes() {
    let format = ServersFormat {
        remote_only: &["helper"],
        stdio_only: &["shell"],
        ..PLAIN
    };
    let servers = JsonServers::new(format, PathBuf::from("/x"), Vec::new());
    let source = r#"{"mcpServers":{"a":{"url":"https://x","helper":"h","keep":1}}}"#;
    let stdio = McpTransport::Stdio {
        command: "run".to_owned(),
        args: Vec::new(),
        env: BTreeMap::new(),
        cwd: None,
    };
    let edited = servers
        .edit(Some(source), "a", McpEdit::Upsert(&stdio))
        .unwrap();
    let compact: String = edited.split_whitespace().collect();
    assert_eq!(
        compact,
        r#"{"mcpServers":{"a":{"keep":1,"command":"run"}}}"#
    );
}
