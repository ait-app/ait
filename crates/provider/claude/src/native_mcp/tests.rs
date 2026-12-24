use std::ffi::OsString;
use std::fs;
use std::path::PathBuf;

use provider::mcp_servers::service::McpServers;

use provider_core::ports::native_mcp::{McpEdit, McpTransport, McpTransportKind, NativeMcp};
use serde_json::json;

use super::*;

#[test]
fn the_file_follows_the_configuration_directory_variable() {
    let lookup = |name: &str| match name {
        "CLAUDE_CONFIG_DIR" => Some(OsString::from("/config")),
        "HOME" => Some(OsString::from("/home/u")),
        _ => None,
    };
    let servers = native_mcp(lookup).unwrap();
    assert_eq!(servers.files(), [PathBuf::from("/config/.claude.json")]);
    assert!(native_mcp(|_| None).is_none());
}

#[test]
fn claude_is_installed_with_either_its_directory_or_its_file() {
    let root = tempfile::tempdir().unwrap();
    let home = root.path().as_os_str().to_owned();
    let servers = native_mcp(|name| (name == "HOME").then(|| home.clone())).unwrap();
    assert!(!servers.installed());
    fs::write(root.path().join(".claude.json"), "{}").unwrap();
    assert!(servers.installed());
    fs::remove_file(root.path().join(".claude.json")).unwrap();
    fs::create_dir(root.path().join(".claude")).unwrap();
    assert!(servers.installed());
}

#[test]
fn claude_has_no_disable_flag_and_names_its_remote_types() {
    let servers = native_mcp(|name| (name == "HOME").then(|| "/home/u".into())).unwrap();
    assert!(servers.disables_by_removal());
    assert!(!servers.supports_cwd());
    assert!(servers.transports().contains(&McpTransportKind::Sse));
    let source = r#"{"mcpServers":{"h":{"type":"http","url":"https://x","headersHelper":"c"}}}"#;
    assert!(!servers.entries(Some(source)).unwrap()[0].portable);
}

#[test]
fn disabling_then_enabling_restores_the_entry_with_its_key_order() {
    let root = tempfile::tempdir().unwrap();
    let home = root.path().as_os_str().to_owned();
    let file = root.path().join(".claude.json");
    let source = r#"{
  "numStartups": 3,
  "mcpServers": {
    "kept": { "command": "k" },
    "web": {"url": "https://x.test", "type": "http", "timeout": 9, "alpha": {"z": 1, "a": 2}}
  },
  "projects": {}
}
"#;
    fs::write(&file, source).unwrap();
    let lookup = |name: &str| (name == "HOME").then(|| home.clone());
    let mut service = McpServers::new(
        vec![("claude".to_owned(), Box::new(native_mcp(lookup).unwrap()))],
        root.path(),
    );
    let mut set = |enabled: bool| {
        let params = json!({"name": "web", "provider": "claude", "enabled": enabled});
        service
            .execute(&"agent.mcp.set_enabled.request".into(), params)
            .unwrap()
    };

    set(false);
    let disabled = fs::read_to_string(&file).unwrap();
    assert!(!disabled.contains("\"web\""));
    assert!(disabled.contains("\"numStartups\": 3") && disabled.contains("\"kept\""));
    set(true);

    let restored: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
    let original: serde_json::Value = serde_json::from_str(source).unwrap();
    assert_eq!(restored.to_string(), original.to_string());
}

#[test]
fn a_headers_helper_is_dropped_when_the_server_becomes_a_process() {
    let servers = native_mcp(|name| (name == "HOME").then(|| "/home/u".into())).unwrap();
    let source = r#"{"mcpServers":{"a":{"type":"http","url":"https://x","headersHelper":"h"}}}"#;
    let edited = servers
        .edit(
            Some(source),
            "a",
            McpEdit::Upsert(&McpTransport::Stdio {
                command: "run".to_owned(),
                args: Vec::new(),
                env: std::collections::BTreeMap::new(),
                cwd: None,
            }),
        )
        .unwrap();
    assert!(!edited.contains("headersHelper"), "{edited}");
}
