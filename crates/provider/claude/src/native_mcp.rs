//! Claude Code's user-level MCP servers: `mcpServers` in `.claude.json`.
//!
//! Claude Code has no flag that disables a user-level server, so the host removes the entry and
//! keeps it aside.

use std::ffi::OsString;

use provider_core::ports::native_mcp::McpTransportKind;
use provider_native::mcp_json::{
    DisableFlag, JsonServers, ServersFormat, TypeField, directory, home,
};

const FORMAT: ServersFormat = ServersFormat {
    transports: &[
        McpTransportKind::Stdio,
        McpTransportKind::Http,
        McpTransportKind::Sse,
    ],
    flag: DisableFlag::None,
    type_field: TypeField::Always,
    cwd: false,
    url_alias: None,
    // A command that produces headers cannot be expressed for another CLI.
    native_only: &["headersHelper"],
    remote_only: &["headersHelper", "oauth"],
    stdio_only: &[],
    expands: |value| value.contains("${"),
    blank_is_empty: false,
    folds_dashes: false,
};

/// The servers Claude Code reads under `environment`: `$CLAUDE_CONFIG_DIR/.claude.json`, else
/// `~/.claude.json`. Returns `None` without a home directory.
#[must_use]
pub fn native_mcp(environment: impl Fn(&str) -> Option<OsString>) -> Option<JsonServers> {
    let home = home(&environment);
    let (file, config) = if let Some(config) = directory(&environment, "CLAUDE_CONFIG_DIR") {
        (config.join(".claude.json"), config)
    } else {
        let home = home?;
        (home.join(".claude.json"), home.join(".claude"))
    };
    Some(JsonServers::new(FORMAT, file.clone(), vec![config, file]))
}

#[cfg(test)]
mod tests;
