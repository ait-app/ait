//! A minimal `mcpServers` dialect standing in for the adapters' own, which have their own tests.

use std::path::PathBuf;

use provider_core::ports::native_mcp::{
    McpEdit, McpEntry, McpTransport, McpTransportKind, McpUnreadable, NativeMcp,
};
use serde_json::{Map, Value, json};

/// Whether the test CLI can disable a server itself.
#[derive(Debug, Clone, Copy)]
pub(super) struct Format {
    by_removal: bool,
}

/// A CLI with an `enabled` flag and working directories.
pub(super) const FLAGGED: Format = Format { by_removal: false };
/// A CLI without a disable flag.
pub(super) const PARKING: Format = Format { by_removal: true };

#[derive(Debug)]
pub(super) struct TestServers {
    format: Format,
    file: PathBuf,
    directory: PathBuf,
}

impl TestServers {
    pub(super) fn new(format: Format, file: PathBuf, directory: PathBuf) -> Self {
        Self {
            format,
            file,
            directory,
        }
    }
}

fn document(source: Option<&str>) -> Result<Value, McpUnreadable> {
    let document: Value =
        serde_json::from_str(source.unwrap_or("{}")).map_err(|_| McpUnreadable)?;
    let shaped = document.is_object() && document.get("mcpServers").is_none_or(Value::is_object);
    shaped.then_some(document).ok_or(McpUnreadable)
}

fn strings(value: &Value) -> impl Iterator<Item = (String, String)> {
    value
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(name, value)| Some((name.clone(), value.as_str()?.to_owned())))
}

fn transport(entry: &Value) -> Option<McpTransport> {
    if let Some(url) = entry["url"].as_str() {
        return Some(McpTransport::Remote {
            sse: entry["type"] == "sse",
            url: url.to_owned(),
            headers: strings(&entry["headers"]).collect(),
        });
    }
    Some(McpTransport::Stdio {
        command: entry["command"].as_str()?.to_owned(),
        args: entry["args"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|arg| Some(arg.as_str()?.to_owned()))
            .collect(),
        env: strings(&entry["env"]).collect(),
        cwd: entry["cwd"].as_str().map(str::to_owned),
    })
}

fn write(entry: &mut Map<String, Value>, transport: &McpTransport) {
    for field in ["type", "command", "args", "env", "cwd", "url", "headers"] {
        entry.remove(field);
    }
    match transport {
        McpTransport::Stdio {
            command,
            args,
            env,
            cwd,
        } => {
            entry.insert("command".to_owned(), json!(command));
            if !args.is_empty() {
                entry.insert("args".to_owned(), json!(args));
            }
            if !env.is_empty() {
                entry.insert("env".to_owned(), json!(env));
            }
            if let Some(cwd) = cwd {
                entry.insert("cwd".to_owned(), json!(cwd));
            }
        }
        McpTransport::Remote { url, headers, .. } => {
            entry.insert("type".to_owned(), json!("http"));
            entry.insert("url".to_owned(), json!(url));
            if !headers.is_empty() {
                entry.insert("headers".to_owned(), json!(headers));
            }
        }
    }
}

impl NativeMcp for TestServers {
    fn installed(&self) -> bool {
        self.directory.exists()
    }

    fn files(&self) -> Vec<PathBuf> {
        vec![self.file.clone()]
    }

    fn transports(&self) -> &'static [McpTransportKind] {
        &[McpTransportKind::Stdio, McpTransportKind::Http]
    }

    fn supports_cwd(&self) -> bool {
        !self.format.by_removal
    }

    fn disables_by_removal(&self) -> bool {
        self.format.by_removal
    }

    fn rewrites(&self, value: &str) -> bool {
        value.contains("${")
    }

    fn entries(&self, source: Option<&str>) -> Result<Vec<McpEntry>, McpUnreadable> {
        Ok(document(source)?["mcpServers"]
            .as_object()
            .into_iter()
            .flatten()
            .map(|(name, raw)| {
                let transport = transport(raw);
                let portable = raw.get("helper").is_none()
                    && transport
                        .as_ref()
                        .is_some_and(|t| !t.values().any(|value| value.contains("${")));
                McpEntry {
                    name: name.clone(),
                    transport,
                    enabled: raw["enabled"].as_bool(),
                    portable,
                    raw: raw.clone(),
                }
            })
            .collect())
    }

    fn edit(
        &self,
        source: Option<&str>,
        name: &str,
        edit: McpEdit<'_>,
    ) -> Result<String, McpUnreadable> {
        let mut document = document(source)?;
        let servers = document
            .as_object_mut()
            .and_then(|root| {
                root.entry("mcpServers")
                    .or_insert_with(|| json!({}))
                    .as_object_mut()
            })
            .ok_or(McpUnreadable)?;
        match edit {
            McpEdit::Upsert(transport) => {
                let entry = servers.entry(name).or_insert_with(|| json!({}));
                write(entry.as_object_mut().ok_or(McpUnreadable)?, transport);
            }
            McpEdit::SetEnabled(enabled) => {
                if let Some(entry) = servers.get_mut(name) {
                    entry["enabled"] = json!(enabled);
                }
            }
            McpEdit::Remove => {
                servers.remove(name);
            }
            McpEdit::Restore(raw) => {
                servers.insert(name.to_owned(), raw.clone());
            }
        }
        Ok(document.to_string())
    }
}
