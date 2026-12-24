//! `MiniMax` Code's user-level MCP servers: `mcpServers` in its data directory's `mcp.json`.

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
    flag: DisableFlag::Enabled,
    type_field: TypeField::Remote,
    cwd: false,
    url_alias: None,
    native_only: &[],
    remote_only: &["oauth", "auth"],
    stdio_only: &[],
    expands: |value| value.contains("${"),
    blank_is_empty: false,
    folds_dashes: false,
};

/// The servers `MiniMax` Code reads under `environment`: `mcp.json` in `$MINIMAX_DATA_DIR`,
/// `$MAVIS_DATA_DIR` or `~/.minimax`. Returns `None` without a home directory.
#[must_use]
pub fn native_mcp(environment: impl Fn(&str) -> Option<OsString>) -> Option<JsonServers> {
    let data = directory(&environment, "MINIMAX_DATA_DIR")
        .or_else(|| directory(&environment, "MAVIS_DATA_DIR"))
        .or_else(|| home(&environment).map(|home| home.join(".minimax")))?;
    Some(JsonServers::new(FORMAT, data.join("mcp.json"), vec![data]))
}

#[cfg(test)]
mod tests;
