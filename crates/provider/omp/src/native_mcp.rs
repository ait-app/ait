//! Oh My Pi's user-level MCP servers: `mcpServers` in its agent directory's `mcp.json`, plus the
//! `disabledServers` and `enabledServers` name lists that override each entry's own flag.

use std::path::PathBuf;

use provider_core::ports::native_mcp::{
    McpEdit, McpEntry, McpTransportKind, McpUnreadable, NativeMcp,
};
use provider_native::mcp_json::{
    DisableFlag, JsonDocument, JsonServers, ServersFormat, Syntax, TypeField, has_shell_value,
};

const FORMAT: ServersFormat = ServersFormat {
    transports: &[
        McpTransportKind::Stdio,
        McpTransportKind::Http,
        McpTransportKind::Sse,
    ],
    flag: DisableFlag::Enabled,
    type_field: TypeField::Remote,
    cwd: true,
    url_alias: None,
    native_only: &[],
    remote_only: &["oauth", "auth"],
    stdio_only: &[],
    expands: has_shell_value,
    blank_is_empty: false,
    folds_dashes: false,
};

const DISABLED: &str = "disabledServers";
const ENABLED: &str = "enabledServers";

/// The servers of one agent directory.
#[derive(Debug)]
pub struct OmpServers {
    servers: JsonServers,
}

impl OmpServers {
    /// The `mcp.json` of the agent directory `agent`.
    #[must_use]
    pub fn new(agent: PathBuf) -> Self {
        Self {
            servers: JsonServers::new(FORMAT, agent.join("mcp.json"), vec![agent]),
        }
    }
}

impl NativeMcp for OmpServers {
    fn installed(&self) -> bool {
        self.servers.installed()
    }

    fn files(&self) -> Vec<PathBuf> {
        self.servers.files()
    }

    fn transports(&self) -> &'static [McpTransportKind] {
        self.servers.transports()
    }

    fn supports_cwd(&self) -> bool {
        self.servers.supports_cwd()
    }

    fn rewrites(&self, value: &str) -> bool {
        self.servers.rewrites(value)
    }

    fn entries(&self, source: Option<&str>) -> Result<Vec<McpEntry>, McpUnreadable> {
        let mut entries = self.servers.entries(source)?;
        let document = self.servers.document(source)?;
        for entry in &mut entries {
            if document.list_contains(DISABLED, &entry.name)? {
                entry.enabled = Some(false);
            } else if document.list_contains(ENABLED, &entry.name)? {
                entry.enabled = Some(true);
            }
        }
        Ok(entries)
    }

    fn edit(
        &self,
        source: Option<&str>,
        name: &str,
        edit: McpEdit<'_>,
    ) -> Result<String, McpUnreadable> {
        let existed = self.entries(source)?.iter().any(|entry| entry.name == name);
        let edited = self.servers.edit(source, name, edit)?;
        let document = JsonDocument::parse(Some(&edited), Syntax::Json)?;
        let disabled = match edit {
            McpEdit::SetEnabled(enabled) if existed => Some(!enabled),
            McpEdit::Remove if existed => Some(false),
            // A new entry must not inherit a stale listing.
            McpEdit::Upsert(_) | McpEdit::Restore(_) if !existed => Some(false),
            McpEdit::Upsert(_) | McpEdit::Restore(_) | McpEdit::SetEnabled(_) | McpEdit::Remove => {
                None
            }
        };
        if let Some(disabled) = disabled {
            document.set_listed(DISABLED, name, disabled)?;
            document.set_listed(ENABLED, name, false)?;
        }
        Ok(document.render())
    }
}

#[cfg(test)]
mod tests;
