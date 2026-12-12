//! Read-only import of user-level server definitions from the selected Host.

use std::fs::{self, File};
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use provider::ports::managed_mcp::Candidate;
use secrecy::{ExposeSecret, SecretString};
use serde_json::{Map, Value, json};
use thiserror::Error;

const MAX_BYTES: u64 = 8 * 1024 * 1024;
const MAX_SERVERS: usize = 256;
type Environment<'a> = &'a dyn Fn(&str) -> Option<String>;
type Fields = Map<String, Value>;
type Resolve<'a> = &'a mut dyn FnMut(&str) -> Result<String, Skip>;

/// Eligible definitions and bounded diagnostics without native values or file paths.
#[derive(Default)]
pub(super) struct Scan {
    pub(super) candidates: Vec<Candidate>,
    pub(super) issues: Vec<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Source {
    OpenCode,
    Codex,
    Claude,
}

#[derive(Debug, Error)]
enum Skip {
    #[error("cannot read configuration")]
    Read,
    #[error("invalid configuration")]
    Invalid,
    #[error("configuration exceeds import limits")]
    Limit,
    #[error("server disabled")]
    Disabled,
    #[error("unsupported transport, permissions or options")]
    Unsupported,
    #[error("environment value unavailable")]
    Environment,
}

/// Scan only the daemon user's configuration. Missing files are normal on a fresh Host.
pub(super) fn scan() -> Scan {
    scan_with(std::env::home_dir().as_deref(), &|key| {
        std::env::var(key).ok()
    })
}

fn scan_with(home: Option<&Path>, env: Environment<'_>) -> Scan {
    let Some(home) = home.filter(|path| path.is_absolute()) else {
        return Scan {
            issues: vec!["Home directory unavailable".into()],
            ..Scan::default()
        };
    };
    let mut result = Scan::default();
    // A small source can repeat a long environment variable thousands of times.
    let mut remaining = MAX_BYTES;
    let mut resolve = |key: &str| {
        let value = credential(key, env)?;
        remaining = remaining
            .checked_sub(value.len() as u64)
            .ok_or(Skip::Limit)?;
        Ok(value)
    };
    for (source, label, paths) in locations(home, env) {
        let entries = match definitions(source, &paths) {
            Ok(entries) => entries,
            Err(reason) => {
                result.issues.push(format!("{label}: {reason}"));
                continue;
            }
        };
        for (name, entry) in entries {
            match normalize(source, entry, &mut resolve) {
                Ok(config) => result.candidates.push(Candidate {
                    source: label.into(),
                    name,
                    config,
                }),
                Err(reason) => {
                    let safe = name.len() <= 64
                        && name
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
                    let display = if safe { &name } else { "server" };
                    result.issues.push(format!("{label} / {display}: {reason}"));
                }
            }
        }
    }
    result
}

fn locations(home: &Path, env: Environment<'_>) -> [(Source, &'static str, Vec<PathBuf>); 3] {
    let custom = |key| env(key).filter(|s| !s.is_empty()).map(PathBuf::from);
    let codex = custom("CODEX_HOME").unwrap_or_else(|| home.join(".codex"));
    let claude = custom("CLAUDE_CONFIG_DIR").unwrap_or_else(|| home.to_owned());
    let global = custom("XDG_CONFIG_HOME")
        .unwrap_or_else(|| home.join(".config"))
        .join("opencode");
    let mut opencode = Vec::new();
    for directory in [Some(global), custom("OPENCODE_CONFIG_DIR")]
        .into_iter()
        .flatten()
    {
        opencode.push(directory.join("opencode.json"));
        opencode.push(directory.join("opencode.jsonc"));
    }
    opencode.extend(custom("OPENCODE_CONFIG"));
    [
        (Source::OpenCode, "opencode", opencode),
        (Source::Codex, "codex", vec![codex.join("config.toml")]),
        (Source::Claude, "claude", vec![claude.join(".claude.json")]),
    ]
}

fn read_config(source: Source, path: &Path) -> Result<Option<Value>, Skip> {
    if !path.is_absolute() {
        return Err(Skip::Read);
    }
    match fs::metadata(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Ok(meta) if meta.is_file() && meta.len() <= MAX_BYTES => {}
        Ok(meta) if meta.is_file() => return Err(Skip::Limit),
        _ => return Err(Skip::Read),
    }
    let mut contents = String::new();
    File::open(path)
        .and_then(|file| file.take(MAX_BYTES + 1).read_to_string(&mut contents))
        .map_err(|_| Skip::Read)?;
    if contents.len() as u64 > MAX_BYTES {
        return Err(Skip::Limit);
    }
    let contents = SecretString::from(contents);
    let text = contents.expose_secret().trim_start_matches('\u{feff}');
    let value = match source {
        Source::Codex => toml::from_str(text).map_err(|_| Skip::Invalid)?,
        Source::Claude => serde_json::from_str(text).map_err(|_| Skip::Invalid)?,
        Source::OpenCode => parse_jsonc(text)?,
    };
    Ok(Some(value))
}

// Blank comments and trailing commas only outside strings. Keep whitespace between
// tokens so a comment in an otherwise invalid token cannot silently join its halves.
fn parse_jsonc(text: &str) -> Result<Value, Skip> {
    let mut bytes = text.as_bytes().to_vec();
    let mut quoted = false;
    let mut comma = None;
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'\\' if quoted => index += 1,
            b'"' => {
                quoted = !quoted;
                comma = None;
            }
            _ if quoted => {}
            b'/' if bytes.get(index + 1) == Some(&b'/') => {
                while index < bytes.len() && !matches!(bytes[index], b'\n' | b'\r') {
                    bytes[index] = b' ';
                    index += 1;
                }
            }
            b'/' if bytes.get(index + 1) == Some(&b'*') => {
                let end = bytes[index + 2..]
                    .windows(2)
                    .position(|pair| pair == b"*/")
                    .ok_or(Skip::Invalid)?
                    + index
                    + 4;
                bytes[index..end].fill(b' ');
                index = end - 1;
            }
            b',' => comma = Some(index),
            b'}' | b']' => {
                if let Some(previous) = comma.take() {
                    bytes[previous] = b' ';
                }
            }
            byte if !byte.is_ascii_whitespace() => comma = None,
            _ => {}
        }
        index += 1;
    }
    serde_json::from_slice(&bytes).map_err(|_| Skip::Invalid)
}

fn definitions(source: Source, paths: &[PathBuf]) -> Result<Fields, Skip> {
    let mut entries = Fields::new();
    let mut restricted = Vec::new();
    for path in paths {
        let Some(root) = read_config(source, path)? else {
            continue;
        };
        let Value::Object(mut root) = root else {
            return Err(Skip::Invalid);
        };
        let group = match source {
            Source::Codex => root.remove("mcp_servers"),
            Source::Claude => root.remove("mcpServers"),
            Source::OpenCode => root.remove("mcp").map(|mut mcp| {
                if mcp.get("servers").is_some() {
                    mcp["servers"].take()
                } else {
                    mcp
                }
            }),
        };
        if let Some(group) = group {
            let Value::Object(servers) = group else {
                return Err(Skip::Invalid);
            };
            entries.extend(servers);
            if entries.len() > MAX_SERVERS {
                return Err(Skip::Limit);
            }
        }
        if source == Source::OpenCode {
            collect_restricted(&root, &mut restricted);
            if restricted.len() > 4096 || restricted.iter().any(|rule| rule.len() > 512) {
                return Err(Skip::Limit);
            }
        }
        if let Some(disabled) = root.get("disabledMcpServers").and_then(Value::as_array) {
            for name in disabled.iter().filter_map(Value::as_str) {
                entries.remove(name);
            }
        }
    }
    // OpenCode overrides replace the transport, not the tool rules in another file.
    for (name, entry) in &mut entries {
        let prefix = format!("{}_", name.replace('.', "_"));
        if restricted.iter().any(|rule| {
            let literal = rule.split(['*', '?']).next().unwrap_or_default();
            rule.starts_with(&prefix) || (literal != rule && prefix.starts_with(literal))
        }) {
            *entry = json!({"disabled":true});
        }
    }
    Ok(entries)
}

fn collect_restricted(root: &Fields, restricted: &mut Vec<String>) {
    // The destination does not implement OpenCode's tool-level permission rules.
    for key in ["tools", "permission"] {
        match root.get(key) {
            Some(Value::Object(rules)) => restricted.extend(
                rules
                    .iter()
                    .filter(|(_, effect)| *effect != "allow" && *effect != true)
                    .map(|(pattern, _)| pattern.clone()),
            ),
            Some(effect) if effect != "allow" => restricted.push("*".into()),
            None | Some(_) => {}
        }
    }
    if let Some(rules) = root.get("permissions").and_then(Value::as_array) {
        restricted.extend(
            rules
                .iter()
                .filter(|rule| rule["effect"] != "allow")
                .filter_map(|rule| rule["action"].as_str().map(str::to_owned)),
        );
    }
}

fn normalize(source: Source, entry: Value, resolve: Resolve<'_>) -> Result<Value, Skip> {
    let Value::Object(mut fields) = entry else {
        return Err(Skip::Invalid);
    };
    if fields.remove("enabled").is_some_and(|value| value != true)
        || fields
            .remove("disabled")
            .is_some_and(|value| value != false)
    {
        return Err(Skip::Disabled);
    }
    if fields.remove("oauth").is_some_and(|value| value != false)
        || fields
            .remove("environment_id")
            .is_some_and(|value| value != "local")
        || fields.remove("cwd").is_some_and(|value| value != ".")
    {
        return Err(Skip::Unsupported);
    }
    match source {
        Source::OpenCode => {
            fields.remove("timeout");
            match fields.remove("type").as_ref().and_then(Value::as_str) {
                Some("local") => {
                    let Some(Value::Array(mut command)) = fields.remove("command") else {
                        return Err(Skip::Invalid);
                    };
                    if command.is_empty()
                        || fields.contains_key("args")
                        || fields.contains_key("env")
                    {
                        return Err(Skip::Invalid);
                    }
                    fields.insert("command".into(), command.remove(0));
                    fields.insert("args".into(), Value::Array(command));
                    if let Some(environment) = fields.remove("environment") {
                        fields.insert("env".into(), environment);
                    }
                    fields.insert("type".into(), json!("stdio"));
                }
                Some("remote") => {
                    fields.insert("type".into(), json!("http"));
                }
                _ => return Err(Skip::Unsupported),
            }
        }
        Source::Codex => codex(&mut fields, resolve)?,
        Source::Claude => {
            fields.entry("type").or_insert_with(|| json!("stdio"));
        }
    }
    let keys = match fields.get("type").and_then(Value::as_str) {
        Some("stdio") if fields.get("command").is_some_and(Value::is_string) => {
            &["type", "command", "args", "env"][..]
        }
        Some("http") if fields.get("url").is_some_and(Value::is_string) => {
            &["type", "url", "headers"][..]
        }
        _ => return Err(Skip::Unsupported),
    };
    if fields.keys().any(|key| !keys.contains(&key.as_str())) {
        return Err(Skip::Unsupported);
    }
    if source != Source::Codex {
        for (key, value) in &mut fields {
            expand(value, source, resolve, key == "headers" || key == "env")?;
        }
    }
    Ok(Value::Object(fields))
}

fn credential(name: &str, env: Environment<'_>) -> Result<String, Skip> {
    if name.is_empty()
        || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        || name.to_ascii_uppercase().starts_with("AIT_")
    {
        return Err(Skip::Environment);
    }
    env(name)
        .filter(|value| !value.is_empty())
        .ok_or(Skip::Environment)
}

fn expand(
    value: &mut Value,
    source: Source,
    resolve: Resolve<'_>,
    private: bool,
) -> Result<(), Skip> {
    match value {
        Value::Object(map) => map
            .values_mut()
            .try_for_each(|v| expand(v, source, resolve, private)),
        Value::Array(items) => items
            .iter_mut()
            .try_for_each(|v| expand(v, source, resolve, private)),
        Value::String(text) => {
            if source == Source::Claude {
                // Claude filters credential variables. Do not expand them outside its policy.
                return if text.contains("${") {
                    Err(Skip::Unsupported)
                } else {
                    Ok(())
                };
            }
            if text.contains("{file:") || !private && text.contains("{env:") {
                return Err(Skip::Unsupported);
            }
            let mut rest = text.as_str();
            let mut expanded = String::new();
            while let Some((before, tail)) = rest.split_once("{env:") {
                let (key, after) = tail.split_once('}').ok_or(Skip::Invalid)?;
                expanded.push_str(before);
                expanded.push_str(&resolve(key)?);
                if expanded.len() > 65_536 {
                    return Err(Skip::Limit);
                }
                rest = after;
            }
            if !expanded.is_empty() {
                expanded.push_str(rest);
                *text = expanded;
            }
            Ok(())
        }
        _ => Err(Skip::Invalid),
    }
}

fn codex(fields: &mut Fields, resolve: Resolve<'_>) -> Result<(), Skip> {
    if fields.contains_key("type")
        || fields.contains_key("headers")
        || fields
            .remove("required")
            .is_some_and(|value| value != false)
        || fields
            .remove("disabled_tools")
            .is_some_and(|value| !value.as_array().is_some_and(Vec::is_empty))
    {
        return Err(Skip::Unsupported);
    }
    for key in [
        "startup_timeout_sec",
        "startup_timeout_ms",
        "tool_timeout_sec",
    ] {
        fields.remove(key);
    }
    if fields.contains_key("command") {
        if let Some(names) = fields.remove("env_vars") {
            let target = fields
                .entry("env")
                .or_insert_with(|| json!({}))
                .as_object_mut()
                .ok_or(Skip::Invalid)?;
            for field in names.as_array().ok_or(Skip::Invalid)? {
                let name = match field {
                    Value::String(name) => name.as_str(),
                    Value::Object(_) if field["source"] == "local" => {
                        field["name"].as_str().ok_or(Skip::Invalid)?
                    }
                    _ => return Err(Skip::Unsupported),
                };
                if target
                    .insert(name.into(), Value::String(resolve(name)?))
                    .is_some()
                {
                    return Err(Skip::Invalid);
                }
            }
        }
        fields.insert("type".into(), json!("stdio"));
        return Ok(());
    }
    let mut headers = match fields.remove("http_headers") {
        Some(Value::Object(headers)) => headers,
        None => Fields::new(),
        _ => return Err(Skip::Invalid),
    };
    if let Some(refs) = fields.remove("env_http_headers") {
        for (name, key) in refs.as_object().ok_or(Skip::Invalid)? {
            let value = resolve(key.as_str().ok_or(Skip::Invalid)?)?;
            if headers.insert(name.clone(), Value::String(value)).is_some() {
                return Err(Skip::Invalid);
            }
        }
    }
    if let Some(key) = fields.remove("bearer_token_env_var") {
        if headers
            .keys()
            .any(|name| name.eq_ignore_ascii_case("authorization"))
        {
            return Err(Skip::Invalid);
        }
        let token = SecretString::from(resolve(key.as_str().ok_or(Skip::Invalid)?)?);
        headers.insert(
            "Authorization".into(),
            Value::String(format!("Bearer {}", token.expose_secret())),
        );
    }
    if !headers.is_empty() {
        fields.insert("headers".into(), Value::Object(headers));
    }
    fields.insert("type".into(), json!("http"));
    Ok(())
}

#[cfg(test)]
mod tests;
