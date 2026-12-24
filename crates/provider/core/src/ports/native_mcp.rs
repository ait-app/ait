//! Reading and editing the MCP servers in a CLI's own user-level configuration.
//!
//! An adapter only translates text: it says which files its CLI reads and turns the contents of
//! one of them into entries or into edited contents. The runtime owns every file access, so size
//! bounds, atomic replacement and concurrent-change handling exist once.

use std::collections::BTreeMap;
use std::fmt;
use std::path::PathBuf;

use serde_json::Value;

/// Connection kind of an MCP server.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpTransportKind {
    /// A local process spoken to over its standard streams.
    Stdio,
    /// Streamable HTTP.
    Http,
    /// The older HTTP server-sent events transport.
    Sse,
}

/// The portable connection fields of one server. `Debug` never prints a value.
#[derive(Clone, PartialEq, Eq)]
pub enum McpTransport {
    /// Launch a local process.
    Stdio {
        /// Program to run.
        command: String,
        /// Arguments passed to the program.
        args: Vec<String>,
        /// Extra environment variables.
        env: BTreeMap<String, String>,
        /// Working directory, for CLIs that have one.
        cwd: Option<String>,
    },
    /// Connect to a server over the network.
    Remote {
        /// Whether the server speaks SSE instead of streamable HTTP.
        sse: bool,
        /// Server address.
        url: String,
        /// Extra request headers.
        headers: BTreeMap<String, String>,
    },
}

impl McpTransport {
    /// The connection kind.
    #[must_use]
    pub fn kind(&self) -> McpTransportKind {
        match self {
            Self::Stdio { .. } => McpTransportKind::Stdio,
            Self::Remote { sse: false, .. } => McpTransportKind::Http,
            Self::Remote { sse: true, .. } => McpTransportKind::Sse,
        }
    }

    /// Every configured string that a CLI might expand, excluding variable and header names.
    pub fn values(&self) -> impl Iterator<Item = &str> {
        let (head, args, map, cwd) = match self {
            Self::Stdio {
                command,
                args,
                env,
                cwd,
            } => (command, args.as_slice(), env, cwd.as_deref()),
            Self::Remote { url, headers, .. } => (url, &[][..], headers, None),
        };
        std::iter::once(head.as_str())
            .chain(args.iter().map(String::as_str))
            .chain(map.values().map(String::as_str))
            .chain(cwd)
    }
}

impl fmt::Debug for McpTransport {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("McpTransport")
            .field("kind", &self.kind())
            .finish_non_exhaustive()
    }
}

/// One server as a single configuration file declares it. `Debug` prints only the name.
#[derive(Clone, PartialEq)]
pub struct McpEntry {
    /// Name under which the CLI knows the server.
    pub name: String,
    /// Connection fields, or `None` when this adapter does not understand the entry.
    pub transport: Option<McpTransport>,
    /// The explicit enabled state the file declares, or `None` when it declares none.
    pub enabled: Option<bool>,
    /// Whether the portable fields are all the entry relies on to connect.
    pub portable: bool,
    /// The entry verbatim, for CLIs that can only disable a server by removing it.
    pub raw: Value,
}

impl fmt::Debug for McpEntry {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("McpEntry")
            .field("name", &self.name)
            .finish_non_exhaustive()
    }
}

/// One change to the entry of one name.
#[derive(Clone, Copy)]
pub enum McpEdit<'a> {
    /// Write the portable fields, keeping every other field and the enabled state of an existing
    /// entry. A new entry is enabled.
    Upsert(&'a McpTransport),
    /// Set the CLI's own enabled state of an existing entry.
    SetEnabled(bool),
    /// Delete the entry.
    Remove,
    /// Write back an entry previously returned as [`McpEntry::raw`].
    Restore(&'a Value),
}

/// The file is not the shape the adapter understands, so it must not be written.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("MCP configuration has an unexpected shape")]
pub struct McpUnreadable;

/// The user-level MCP configuration of one CLI.
pub trait NativeMcp: fmt::Debug + Send + Sync {
    /// Whether the CLI is present; nothing is ever created for one that is not.
    fn installed(&self) -> bool;

    /// The configuration files the CLI reads, in increasing precedence and never empty. Files that
    /// do not exist are allowed; new entries are written to the last one.
    fn files(&self) -> Vec<PathBuf>;

    /// Connection kinds the CLI supports.
    fn transports(&self) -> &'static [McpTransportKind];

    /// Whether an entry can name the working directory of its process.
    fn supports_cwd(&self) -> bool {
        false
    }

    /// Whether the CLI would accept a new server called `name` next to the `existing` ones.
    /// The host's own name rules are applied separately.
    fn accepts_new_name(&self, _name: &str, _existing: &[&str]) -> bool {
        true
    }

    /// Whether the CLI has no per-server disable flag, so the host disables a server by removing
    /// its entry and keeping it aside.
    fn disables_by_removal(&self) -> bool {
        false
    }

    /// Whether the CLI would expand or execute `value` instead of passing it on as written. A
    /// definition is only written to CLIs that agree on this for each of its values.
    fn rewrites(&self, value: &str) -> bool;

    /// The servers declared by one file; `source` is `None` when it does not exist.
    ///
    /// # Errors
    /// Returns [`McpUnreadable`] for malformed or unexpectedly shaped contents.
    fn entries(&self, source: Option<&str>) -> Result<Vec<McpEntry>, McpUnreadable>;

    /// The contents of one file after applying `edit` to the server `name`, changing nothing else.
    /// Editing an entry the file does not have changes nothing, except for `Upsert` and `Restore`.
    ///
    /// # Errors
    /// Returns [`McpUnreadable`] for malformed or unexpectedly shaped contents.
    fn edit(
        &self,
        source: Option<&str>,
        name: &str,
        edit: McpEdit<'_>,
    ) -> Result<String, McpUnreadable>;
}

#[cfg(test)]
mod tests;
