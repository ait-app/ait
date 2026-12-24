use std::ffi::OsString;
use std::path::PathBuf;

use provider_core::ports::native_mcp::{McpEdit, NativeMcp};

use super::*;

#[test]
fn the_data_directory_variables_take_precedence_in_order() {
    let lookup = |name: &str| match name {
        "MAVIS_DATA_DIR" => Some(OsString::from("/mavis")),
        "HOME" => Some(OsString::from("/home/u")),
        _ => None,
    };
    assert_eq!(
        native_mcp(lookup).unwrap().files(),
        [PathBuf::from("/mavis/mcp.json")]
    );
    let servers = native_mcp(|name| (name == "HOME").then(|| "/home/u".into())).unwrap();
    assert_eq!(
        servers.files(),
        [PathBuf::from("/home/u/.minimax/mcp.json")]
    );
}

#[test]
fn disabling_uses_the_enabled_flag() {
    let servers = native_mcp(|name| (name == "HOME").then(|| "/home/u".into())).unwrap();
    let source = r#"{"mcpServers":{"a":{"command":"x"}}}"#;
    let edited = servers
        .edit(Some(source), "a", McpEdit::SetEnabled(false))
        .unwrap();
    assert_eq!(
        servers.entries(Some(&edited)).unwrap()[0].enabled,
        Some(false)
    );
}
