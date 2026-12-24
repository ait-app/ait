//! `OpenCode`'s global MCP servers, in `opencode.json` and `opencode.jsonc`.
//!
//! `OpenCode` reads both files and merges them, `opencode.jsonc` last. Version 1 keeps a server at
//! `mcp.<name>` with `enabled`; version 2 keeps it at `mcp.servers.<name>` with `disabled` and
//! still loads the flat form.

use std::ffi::OsString;
use std::path::PathBuf;

use jsonc_parser::cst::CstObject;
use provider_core::ports::native_mcp::{
    McpEdit, McpEntry, McpTransport, McpTransportKind, McpUnreadable, NativeMcp,
};
use provider_native::mcp_json::{
    JsonDocument, Syntax, directory, has_placeholder, home, input, members, object_of, string_list,
    string_map, sync_collection, sync_property,
};
use serde_json::{Map, Value};

const MCP: &str = "mcp";
const NESTED: &str = "servers";

/// The servers of one `OpenCode` configuration directory.
#[derive(Debug)]
pub struct OpenCodeServers {
    directory: PathBuf,
}

/// The servers `OpenCode` reads under `environment`, in `$XDG_CONFIG_HOME/opencode`, else
/// `~/.config/opencode`. Returns `None` without a home directory.
#[must_use]
pub fn native_mcp(environment: impl Fn(&str) -> Option<OsString>) -> Option<OpenCodeServers> {
    let config = directory(&environment, "XDG_CONFIG_HOME")
        .or_else(|| home(&environment).map(|home| home.join(".config")))?;
    Some(OpenCodeServers {
        directory: config.join("opencode"),
    })
}

/// Whether the `mcp` member `name` is a version 2 setting rather than a server: `servers` and
/// `timeout` are reserved unless their value is itself a server.
fn reserved(name: &str, value: &Value) -> bool {
    (name == NESTED || name == "timeout")
        && !matches!(value["type"].as_str(), Some("local" | "remote"))
}

fn transport(entry: &Map<String, Value>) -> Option<McpTransport> {
    match entry.get("type")?.as_str()? {
        "local" => {
            let mut command = string_list(Some(entry.get("command")?))?;
            if command.is_empty() {
                return None;
            }
            let args = command.split_off(1);
            Some(McpTransport::Stdio {
                command: command.pop()?,
                args,
                env: string_map(entry.get("environment"))?,
                cwd: None,
            })
        }
        "remote" => Some(McpTransport::Remote {
            sse: false,
            url: entry.get("url")?.as_str()?.to_owned(),
            headers: string_map(entry.get("headers"))?,
        }),
        _ => None,
    }
}

fn entry(name: String, raw: Value, nested: bool) -> Result<McpEntry, McpUnreadable> {
    let fields = raw.as_object().ok_or(McpUnreadable)?;
    let transport = transport(fields);
    let enabled = if nested {
        fields
            .get("disabled")
            .and_then(Value::as_bool)
            .map(|disabled| !disabled)
    } else {
        fields.get("enabled").and_then(Value::as_bool)
    };
    let portable = transport
        .as_ref()
        .is_some_and(|transport| !transport.values().any(has_placeholder));
    Ok(McpEntry {
        name,
        transport,
        enabled,
        portable,
        raw,
    })
}

/// The version 2 `mcp.servers` object, when the file uses that layout.
fn nested(mcp: &CstObject) -> Result<Option<CstObject>, McpUnreadable> {
    let Some(property) = mcp.get(NESTED) else {
        return Ok(None);
    };
    let value = property
        .value()
        .and_then(|value| value.to_serde_value())
        .ok_or(McpUnreadable)?;
    if !reserved(NESTED, &value) {
        return Ok(None);
    }
    property
        .value()
        .and_then(|value| value.as_object())
        .map(Some)
        .ok_or(McpUnreadable)
}

fn child(object: &CstObject, name: &str) -> Option<CstObject> {
    object.get(name)?.value()?.as_object()
}

/// The fields of a server in `OpenCode`'s shape.
fn update(object: &CstObject, transport: &McpTransport) {
    let was = object
        .get("type")
        .and_then(|property| property.value())
        .and_then(|value| value.to_serde_value());
    let was = was.as_ref().and_then(Value::as_str);
    // Each of these is only accepted by the kind that is being left.
    match transport {
        McpTransport::Stdio { .. } if was == Some("remote") => {
            sync_property(object, "oauth", None);
        }
        McpTransport::Remote { .. } if was == Some("local") => sync_property(object, "cwd", None),
        McpTransport::Stdio { .. } | McpTransport::Remote { .. } => {}
    }
    match transport {
        McpTransport::Stdio {
            command, args, env, ..
        } => {
            sync_property(object, "url", None);
            sync_property(object, "headers", None);
            sync_property(object, "type", Some(&"local".into()));
            let command: Vec<_> = std::iter::once(command).chain(args).cloned().collect();
            sync_property(object, "command", Some(&command.into()));
            sync_collection(object, "environment", &object_of(env));
        }
        McpTransport::Remote { url, headers, .. } => {
            sync_property(object, "command", None);
            sync_property(object, "environment", None);
            sync_property(object, "type", Some(&"remote".into()));
            sync_property(object, "url", Some(&url.clone().into()));
            sync_collection(object, "headers", &object_of(headers));
        }
    }
}

fn new_entry(transport: &McpTransport) -> Value {
    let mut entry = Map::new();
    match transport {
        McpTransport::Stdio {
            command, args, env, ..
        } => {
            entry.insert("type".to_owned(), "local".into());
            let command: Vec<_> = std::iter::once(command).chain(args).cloned().collect();
            entry.insert("command".to_owned(), command.into());
            if !env.is_empty() {
                entry.insert("environment".to_owned(), object_of(env));
            }
        }
        McpTransport::Remote { url, headers, .. } => {
            entry.insert("type".to_owned(), "remote".into());
            entry.insert("url".to_owned(), url.clone().into());
            if !headers.is_empty() {
                entry.insert("headers".to_owned(), object_of(headers));
            }
        }
    }
    Value::Object(entry)
}

/// State `enabled` on a version 1 entry as `enabled`, on a version 2 entry as `disabled`.
fn set_enabled(object: &CstObject, enabled: bool, nested: bool) {
    let (name, value) = if nested {
        ("disabled", !enabled)
    } else {
        ("enabled", enabled)
    };
    // Enabling is the default, so it only rewrites a flag the entry already states.
    if !enabled || object.get(name).is_some() {
        sync_property(object, name, Some(&value.into()));
    }
}

impl OpenCodeServers {
    fn apply(document: &JsonDocument, name: &str, edit: McpEdit<'_>) -> Result<(), McpUnreadable> {
        let mcp = document.object(&[MCP])?;
        let servers = match &mcp {
            Some(mcp) => nested(mcp)?,
            None => None,
        };
        let flat = mcp.as_ref().filter(|mcp| {
            mcp.get(name).is_some_and(|property| {
                property
                    .value()
                    .and_then(|value| value.to_serde_value())
                    .is_some_and(|value| !reserved(name, &value))
            })
        });
        let holders = [
            (flat, false),
            (
                servers
                    .as_ref()
                    .filter(|servers| servers.get(name).is_some()),
                true,
            ),
        ];
        match edit {
            McpEdit::Upsert(transport) => {
                let mut held = false;
                for (holder, _) in holders {
                    if let Some(object) = holder.and_then(|holder| child(holder, name)) {
                        update(&object, transport);
                        held = true;
                    }
                }
                if !held {
                    let target = match &servers {
                        Some(servers) => servers.clone(),
                        None => document.object_or_create(&[MCP])?,
                    };
                    target.append(name, input(&new_entry(transport)));
                }
            }
            McpEdit::SetEnabled(enabled) => {
                for (holder, nested) in holders {
                    if let Some(object) = holder.and_then(|holder| child(holder, name)) {
                        set_enabled(&object, enabled, nested);
                    }
                }
            }
            McpEdit::Remove => {
                for (holder, _) in holders {
                    if let Some(property) = holder.and_then(|holder| holder.get(name)) {
                        property.remove();
                    }
                }
            }
            // OpenCode has a disable flag, so the host never sets an entry aside.
            McpEdit::Restore(_) => {}
        }
        Ok(())
    }
}

impl NativeMcp for OpenCodeServers {
    fn installed(&self) -> bool {
        self.directory.is_dir()
    }

    fn files(&self) -> Vec<PathBuf> {
        let mut files: Vec<_> = ["opencode.json", "opencode.jsonc"]
            .map(|name| self.directory.join(name))
            .into_iter()
            .filter(|path| path.symlink_metadata().is_ok())
            .collect();
        if files.is_empty() {
            files.push(self.directory.join("opencode.json"));
        }
        files
    }

    fn transports(&self) -> &'static [McpTransportKind] {
        // A `remote` server does not say whether it speaks SSE.
        &[McpTransportKind::Stdio, McpTransportKind::Http]
    }

    fn accepts_new_name(&self, name: &str, _existing: &[&str]) -> bool {
        name != NESTED && name != "timeout"
    }

    fn rewrites(&self, value: &str) -> bool {
        value.contains("{env:") || value.contains("{file:")
    }

    fn entries(&self, source: Option<&str>) -> Result<Vec<McpEntry>, McpUnreadable> {
        let document = JsonDocument::parse(source, Syntax::Jsonc)?;
        let Some(mcp) = document.object(&[MCP])? else {
            return Ok(Vec::new());
        };
        let mut entries = Vec::new();
        for (name, raw) in members(&mcp)? {
            if !reserved(&name, &raw) {
                entries.push(entry(name, raw, false)?);
            }
        }
        if let Some(servers) = nested(&mcp)? {
            for (name, raw) in members(&servers)? {
                // The version 2 declaration wins over a flat one of the same name.
                entries.retain(|entry| entry.name != name);
                entries.push(entry(name, raw, true)?);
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
        self.entries(source)?;
        let document = JsonDocument::parse(source, Syntax::Jsonc)?;
        Self::apply(&document, name, edit)?;
        Ok(document.render())
    }
}

#[cfg(test)]
mod tests;
