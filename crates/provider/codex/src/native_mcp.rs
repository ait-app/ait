//! Codex's user-level MCP servers: `[mcp_servers.<name>]` in `config.toml`.
//!
//! Edits go through `toml_edit`, so comments, ordering and unknown fields stay as written.

use std::borrow::Cow;
use std::ffi::OsString;
use std::path::PathBuf;

use provider_core::ports::native_mcp::{
    McpEdit, McpEntry, McpTransport, McpTransportKind, McpUnreadable, NativeMcp,
};
use provider_native::mcp_json::{
    directory, has_placeholder, home, object_of, string_list, string_map,
};
use serde_json::{Map, Value};
use toml_edit::{Array, DocumentMut, InlineTable, Item, Table, TableLike};

mod remove;

/// The root table holding the servers.
const SERVERS: &str = "mcp_servers";
/// Fields that fetch credentials from the environment, which no portable field expresses.
const NATIVE_ONLY: [&str; 4] = [
    "bearer_token",
    "bearer_token_env_var",
    "env_http_headers",
    "env_vars",
];

/// Keys `codex` 0.177 rejects the whole file for, or that mean nothing, next to `command`.
const REMOTE_ONLY: [&str; 9] = [
    "url",
    "bearer_token",
    "bearer_token_env_var",
    "env_http_headers",
    "http_headers",
    "oauth",
    "oauth_resource",
    "auth",
    "scopes",
];
/// The same for keys next to `url`.
const STDIO_ONLY: [&str; 5] = ["command", "args", "env", "env_vars", "cwd"];
const BYTE_ORDER_MARK: char = '\u{feff}';

/// The servers of one Codex home.
#[derive(Debug)]
pub struct CodexServers {
    home: PathBuf,
}

/// The servers Codex reads under `environment`: `config.toml` in `$CODEX_HOME`, else `~/.codex`.
/// Returns `None` without a home directory.
#[must_use]
pub fn native_mcp(environment: impl Fn(&str) -> Option<OsString>) -> Option<CodexServers> {
    let home = directory(&environment, "CODEX_HOME")
        .or_else(|| home(&environment).map(|home| home.join(".codex")))?;
    Some(CodexServers { home })
}

/// Every server entry as JSON, rejecting a `mcp_servers` that is not a table of tables.
fn servers(source: Option<&str>) -> Result<Map<String, Value>, McpUnreadable> {
    let mut root: Map<String, Value> =
        toml::from_str(source.unwrap_or_default()).map_err(|_| McpUnreadable)?;
    let Some(servers) = root.remove(SERVERS) else {
        return Ok(Map::new());
    };
    match servers {
        Value::Object(servers) if servers.values().all(Value::is_object) => Ok(servers),
        _ => Err(McpUnreadable),
    }
}

fn transport(entry: &Map<String, Value>) -> Option<McpTransport> {
    match (entry.get("command"), entry.get("url")) {
        (Some(command), None) => Some(McpTransport::Stdio {
            command: command.as_str()?.to_owned(),
            args: string_list(entry.get("args"))?,
            env: string_map(entry.get("env"))?,
            cwd: match entry.get("cwd") {
                Some(cwd) => Some(cwd.as_str()?.to_owned()),
                None => None,
            },
        }),
        (None, Some(url)) => Some(McpTransport::Remote {
            sse: false,
            url: url.as_str()?.to_owned(),
            headers: string_map(entry.get("http_headers"))?,
        }),
        (Some(_), Some(_)) | (None, None) => None,
    }
}

fn entry(name: String, raw: Value) -> McpEntry {
    let empty = Map::new();
    let fields = raw.as_object().unwrap_or(&empty);
    let transport = transport(fields);
    let portable = !NATIVE_ONLY.iter().any(|key| fields.contains_key(*key))
        && transport
            .as_ref()
            .is_some_and(|transport| !transport.values().any(has_placeholder));
    McpEntry {
        name,
        enabled: fields.get("enabled").and_then(Value::as_bool),
        transport,
        portable,
        raw,
    }
}

/// `text` as a TOML string. One that spans lines is escaped: `toml_edit` would write its line
/// breaks as they are, and restoring the file's own line endings would then change the value.
fn toml_string(text: &str) -> toml_edit::Value {
    if text.contains('\n') {
        // A JSON string is a basic TOML string, except that TOML also escapes DEL.
        let escaped = Value::from(text).to_string().replace('\u{7f}', "\\u007F");
        if let Ok(value) = escaped.parse() {
            return value;
        }
    }
    text.into()
}

/// The TOML value of a string, boolean, string array or string map.
fn toml_value(value: &Value) -> Option<toml_edit::Value> {
    match value {
        Value::String(text) => Some(toml_string(text)),
        Value::Bool(flag) => Some((*flag).into()),
        Value::Array(items) => Some(toml_edit::Value::Array(
            items.iter().filter_map(toml_value).collect::<Array>(),
        )),
        Value::Object(members) => Some(toml_edit::Value::InlineTable(
            members
                .iter()
                .filter_map(|(name, value)| Some((name.as_str(), toml_value(value)?)))
                .collect::<InlineTable>(),
        )),
        Value::Null | Value::Number(_) => None,
    }
}

/// Write `value` under `key`, keeping the comments around an existing value.
fn replace(table: &mut dyn TableLike, key: &str, mut value: toml_edit::Value) {
    match table.get_mut(key) {
        Some(Item::Value(current)) => {
            *value.decor_mut() = current.decor().clone();
            *current = value;
        }
        Some(item) => *item = Item::Value(value),
        None => {
            table.insert(key, Item::Value(value));
        }
    }
}

/// Make `key` equal `desired`, touching only what differs. `current` is its value as JSON.
fn sync(table: &mut dyn TableLike, key: &str, current: Option<&Value>, desired: Option<&Value>) {
    let is_empty = |value: &Value| {
        value.as_array().is_some_and(Vec::is_empty) || value.as_object().is_some_and(Map::is_empty)
    };
    // An empty collection is never added, and one the user wrote is kept.
    let desired = desired.filter(|desired| !is_empty(desired) || current.is_some_and(is_empty));
    if current == desired {
        return;
    }
    let Some(desired) = desired else {
        table.remove(key);
        return;
    };
    if let (Some(Value::Object(current)), Value::Object(desired), Some(child)) = (
        current,
        desired,
        table.get_mut(key).and_then(Item::as_table_like_mut),
    ) {
        for name in current.keys().filter(|name| !desired.contains_key(*name)) {
            child.remove(name);
        }
        for (name, value) in desired {
            if current.get(name) != Some(value)
                && let Some(value) = toml_value(value)
            {
                replace(child, name, value);
            }
        }
        return;
    }
    if let Some(value) = toml_value(desired) {
        replace(table, key, value);
    }
}

/// The portable fields of `transport`, with `None` for those the entry must not have.
fn fields(transport: &McpTransport) -> [(&'static str, Option<Value>); 6] {
    let (command, args, env, cwd, url, headers) = match transport {
        McpTransport::Stdio {
            command,
            args,
            env,
            cwd,
        } => (
            Some(command.clone().into()),
            Some(args.clone().into()),
            Some(object_of(env)),
            cwd.clone().map(Value::from),
            None,
            None,
        ),
        McpTransport::Remote { url, headers, .. } => (
            None,
            None,
            None,
            None,
            Some(url.clone().into()),
            Some(object_of(headers)),
        ),
    };
    [
        ("command", command),
        ("args", args),
        ("env", env),
        ("cwd", cwd),
        ("url", url),
        ("http_headers", headers),
    ]
}

fn upsert(
    document: &mut DocumentMut,
    current: Option<&Value>,
    name: &str,
    transport: &McpTransport,
) -> Result<(), McpUnreadable> {
    if !document.contains_key(SERVERS) {
        let mut table = Table::new();
        table.set_implicit(true);
        document.insert(SERVERS, Item::Table(table));
    }
    let item = document.get_mut(SERVERS).ok_or(McpUnreadable)?;
    let inline = item.is_inline_table();
    let servers = item.as_table_like_mut().ok_or(McpUnreadable)?;
    if let Some(existing) = servers.get_mut(name) {
        let table = existing.as_table_like_mut().ok_or(McpUnreadable)?;
        let was_stdio = table.contains_key("command");
        if was_stdio != (transport.kind() == McpTransportKind::Stdio) {
            let stale: &[&str] = if was_stdio { &STDIO_ONLY } else { &REMOTE_ONLY };
            for key in stale {
                table.remove(key);
            }
        }
        for (key, desired) in fields(transport) {
            sync(
                table,
                key,
                current.and_then(|current| current.get(key)),
                desired.as_ref(),
            );
        }
        return Ok(());
    }
    let mut table = Table::new();
    for (key, desired) in fields(transport) {
        sync(&mut table, key, None, desired.as_ref());
    }
    let item = if inline {
        Item::Value(toml_edit::Value::InlineTable(table.into_inline_table()))
    } else {
        Item::Table(table)
    };
    servers.insert(name, item);
    Ok(())
}

/// The text without its byte order mark and with `\n` endings, and whether it had each of them.
/// Mixed endings are left alone, as converting them could change strings that span lines.
fn normalize(source: &str) -> (Cow<'_, str>, bool, bool) {
    let unmarked = source.strip_prefix(BYTE_ORDER_MARK);
    let text = unmarked.unwrap_or(source);
    let windows = text.contains('\n') && text.matches("\r\n").count() == text.matches('\n').count();
    let text = if windows {
        Cow::Owned(text.replace("\r\n", "\n"))
    } else {
        Cow::Borrowed(text)
    };
    (text, unmarked.is_some(), windows)
}

impl NativeMcp for CodexServers {
    fn installed(&self) -> bool {
        self.home.is_dir()
    }

    fn files(&self) -> Vec<PathBuf> {
        vec![self.home.join("config.toml")]
    }

    fn transports(&self) -> &'static [McpTransportKind] {
        &[McpTransportKind::Stdio, McpTransportKind::Http]
    }

    fn supports_cwd(&self) -> bool {
        true
    }

    fn rewrites(&self, _value: &str) -> bool {
        false
    }

    fn entries(&self, source: Option<&str>) -> Result<Vec<McpEntry>, McpUnreadable> {
        let source = source.map(|source| normalize(source).0);
        Ok(servers(source.as_deref())?
            .into_iter()
            .map(|(name, raw)| entry(name, raw))
            .collect())
    }

    fn edit(
        &self,
        source: Option<&str>,
        name: &str,
        edit: McpEdit<'_>,
    ) -> Result<String, McpUnreadable> {
        let (source, byte_order_mark, windows) = normalize(source.unwrap_or_default());
        let current = servers(Some(&source))?.remove(name);
        let mut document: DocumentMut = source.parse().map_err(|_| McpUnreadable)?;
        let entry = |document: &mut DocumentMut, change: &dyn Fn(&mut dyn TableLike)| {
            if let Some(table) = document
                .get_mut(SERVERS)
                .and_then(Item::as_table_like_mut)
                .and_then(|servers| servers.get_mut(name))
                .and_then(Item::as_table_like_mut)
            {
                change(table);
            }
        };
        match edit {
            McpEdit::Upsert(transport) => {
                upsert(&mut document, current.as_ref(), name, transport)?;
            }
            McpEdit::SetEnabled(enabled) => entry(&mut document, &|table| {
                // Enabling is the default, so it only rewrites a flag the entry already states.
                if !enabled || table.contains_key("enabled") {
                    replace(table, "enabled", enabled.into());
                }
            }),
            McpEdit::Remove => remove::remove(&mut document, name),
            // Codex has a disable flag, so the host never sets an entry aside.
            McpEdit::Restore(_) => {}
        }
        let mut text = document.to_string();
        if windows {
            text = text.replace('\n', "\r\n");
        }
        if byte_order_mark {
            text.insert(0, BYTE_ORDER_MARK);
        }
        Ok(text)
    }
}

#[cfg(test)]
mod tests;
