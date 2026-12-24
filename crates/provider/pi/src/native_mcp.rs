//! Pi's user-level MCP servers: `mcpServers` in its agent directory's `mcp.json`.

use std::ffi::OsString;
use std::path::PathBuf;

use provider_core::ports::native_mcp::McpTransportKind;
use provider_native::mcp_json::{
    DisableFlag, JsonServers, ServersFormat, TypeField, has_shell_value, home,
};

const FORMAT: ServersFormat = ServersFormat {
    transports: &[McpTransportKind::Stdio, McpTransportKind::Http],
    flag: DisableFlag::Enabled,
    type_field: TypeField::Remote,
    cwd: true,
    url_alias: None,
    native_only: &[],
    remote_only: &["oauth", "auth"],
    stdio_only: &[],
    expands: has_shell_value,
    blank_is_empty: false,
    folds_dashes: true,
};

/// The servers Pi reads under `environment`: `mcp.json` in `$PI_CODING_AGENT_DIR`, else
/// `~/.pi/agent`. Returns `None` without a home directory.
#[must_use]
pub fn native_mcp(environment: impl Fn(&str) -> Option<OsString>) -> Option<JsonServers> {
    let home = home(&environment)?;
    let agent = environment("PI_CODING_AGENT_DIR")
        .map(PathBuf::from)
        .map(|path| match path.strip_prefix("~") {
            Ok(relative) => home.join(relative),
            Err(_) => path,
        })
        .filter(|path| path.is_absolute())
        .unwrap_or_else(|| home.join(".pi/agent"));
    Some(JsonServers::new(
        FORMAT,
        agent.join("mcp.json"),
        vec![agent],
    ))
}

#[cfg(test)]
mod tests;
