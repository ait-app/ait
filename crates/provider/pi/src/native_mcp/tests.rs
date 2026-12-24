use std::ffi::OsString;
use std::path::PathBuf;

use provider_core::ports::native_mcp::{McpTransportKind, NativeMcp};

use super::*;

fn servers() -> JsonServers {
    native_mcp(|name| (name == "HOME").then(|| "/home/u".into())).unwrap()
}

#[test]
fn the_agent_directory_override_expands_the_home_shorthand() {
    let lookup = |name: &str| match name {
        "PI_CODING_AGENT_DIR" => Some(OsString::from("~/agent")),
        "HOME" => Some(OsString::from("/home/u")),
        _ => None,
    };
    assert_eq!(
        native_mcp(lookup).unwrap().files(),
        [PathBuf::from("/home/u/agent/mcp.json")]
    );
    assert_eq!(
        servers().files(),
        [PathBuf::from("/home/u/.pi/agent/mcp.json")]
    );
}

#[test]
fn pi_has_no_sse_folds_dashes_and_treats_shell_values_as_native() {
    let servers = servers();
    assert!(!servers.transports().contains(&McpTransportKind::Sse));
    assert!(!servers.accepts_new_name("a_b", &["a-b"]));
    let source = r#"{"mcpServers":{"a":{"command":"x","env":{"K":"$KEY"},"enabled":false}}}"#;
    let entry = &servers.entries(Some(source)).unwrap()[0];
    assert!(!entry.portable);
    assert_eq!(entry.enabled, Some(false));
}
