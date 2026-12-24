use std::path::PathBuf;

use provider_core::ports::native_mcp::{McpEdit, McpTransportKind, NativeMcp};

use super::*;

fn servers() -> JsonServers {
    native_mcp(|name| (name == "HOME").then(|| "/home/u".into())).unwrap()
}

#[test]
fn a_blank_file_is_no_configuration_and_entries_carry_no_type() {
    let servers = servers();
    assert_eq!(
        servers.files(),
        [PathBuf::from("/home/u/.gemini/config/mcp_config.json")]
    );
    assert!(!servers.transports().contains(&McpTransportKind::Sse));
    assert!(servers.entries(Some("")).unwrap().is_empty());
    let source = r#"{"mcpServers":{"a":{"serverUrl":"https://x","disabled":true}}}"#;
    let entry = &servers.entries(Some(source)).unwrap()[0];
    assert_eq!(entry.enabled, Some(false));
    let transport = entry.transport.clone().unwrap();
    let written = servers
        .edit(Some(""), "b", McpEdit::Upsert(&transport))
        .unwrap();
    assert!(written.contains("\"url\"") && !written.contains("\"type\""));
    let disabled = servers
        .edit(Some(&written), "b", McpEdit::SetEnabled(false))
        .unwrap();
    assert!(disabled.contains("\"disabled\": true"));
}
