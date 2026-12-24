//! Antigravity's user-level MCP servers: `~/.gemini/config/mcp_config.json`.

use std::ffi::OsString;

use provider_core::ports::native_mcp::McpTransportKind;
use provider_native::mcp_json::{DisableFlag, JsonServers, ServersFormat, TypeField, home};

const FORMAT: ServersFormat = ServersFormat {
    transports: &[McpTransportKind::Stdio, McpTransportKind::Http],
    flag: DisableFlag::Disabled,
    type_field: TypeField::Never,
    cwd: false,
    // Older releases spelled the address `serverUrl`.
    url_alias: Some("serverUrl"),
    native_only: &[],
    remote_only: &["authProviderType", "oauth"],
    stdio_only: &[],
    expands: |value| value.contains("${"),
    // `agy` creates an empty file on first start.
    blank_is_empty: true,
    folds_dashes: false,
};

/// The servers Antigravity reads for the home directory `environment` names, or `None` without
/// one.
#[must_use]
pub fn native_mcp(environment: impl Fn(&str) -> Option<OsString>) -> Option<JsonServers> {
    let gemini = home(&environment)?.join(".gemini");
    let config = gemini.join("config");
    Some(JsonServers::new(
        FORMAT,
        config.join("mcp_config.json"),
        // `~/.gemini` alone may belong to Gemini CLI.
        vec![gemini.join("antigravity-cli"), config],
    ))
}

#[cfg(test)]
mod tests;
