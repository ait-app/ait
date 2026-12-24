//! Format-preserving edits of JSON and JSONC MCP configuration, and the `mcpServers` family that
//! most CLIs share.
//!
//! Every edit goes through a concrete syntax tree, so comments, key order, formatting and the
//! fields this module does not know stay as the user wrote them.

use std::collections::{BTreeMap, BTreeSet};
use std::ffi::OsString;
use std::fmt;
use std::path::PathBuf;

use jsonc_parser::ParseOptions;
use jsonc_parser::cst::{CstInputValue, CstObject, CstRootNode};
use provider_core::ports::environment::AgentEnvironment;
use provider_core::ports::native_mcp::{
    McpEdit, McpEntry, McpTransport, McpTransportKind, McpUnreadable, NativeMcp,
};
use serde_json::{Map, Value};

/// A variable of the adapter's private environment, else of the daemon's process.
///
/// # Arguments
/// * `overrides` - Environment the host configured for this adapter's native processes.
/// * `name` - Variable to resolve.
#[must_use]
pub fn variable(overrides: &AgentEnvironment, name: &str) -> Option<OsString> {
    overrides
        .entries()
        .find_map(|(key, value)| (key == name).then(|| OsString::from(value)))
        .or_else(|| std::env::var_os(name))
}

/// The absolute home directory `environment` names, if any.
#[must_use]
pub fn home(environment: &impl Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    directory(environment, "HOME").or_else(|| directory(environment, "USERPROFILE"))
}

/// The absolute directory the variable `name` holds; unset, empty and relative values are none.
#[must_use]
pub fn directory(environment: &impl Fn(&str) -> Option<OsString>, name: &str) -> Option<PathBuf> {
    environment(name)
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
}

/// Whether `value` holds a `${...}`, `{env:...}` or `{file:...}` placeholder.
#[must_use]
pub fn has_placeholder(value: &str) -> bool {
    ["${", "{env:", "{file:"]
        .iter()
        .any(|marker| value.contains(marker))
}

/// Whether `value` is one a CLI that expands `$NAME` or runs `!command` values would rewrite.
#[must_use]
pub fn has_shell_value(value: &str) -> bool {
    value.starts_with('!')
        || value.split('$').skip(1).any(|rest| {
            rest.starts_with(|next: char| next.is_ascii_alphabetic() || "_{(".contains(next))
        })
}

/// How strictly a file is parsed, matching what its CLI accepts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Syntax {
    /// Strict JSON.
    Json,
    /// JSON with comments and trailing commas.
    Jsonc,
}

/// An editable JSON document whose root is an object without duplicate keys.
pub struct JsonDocument {
    root: CstRootNode,
    byte_order_mark: bool,
}

// The document holds credentials, so none of it is printed.
impl fmt::Debug for JsonDocument {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("JsonDocument")
            .finish_non_exhaustive()
    }
}

/// The mark some editors put before the text, which neither parser accepts.
const BYTE_ORDER_MARK: char = '\u{feff}';

impl JsonDocument {
    /// Parse `source`; `None` is a new, empty document.
    ///
    /// # Errors
    /// Returns [`McpUnreadable`] for invalid syntax, a root that is not an object, or duplicate
    /// keys, where editing one occurrence would not change what the CLI reads.
    pub fn parse(source: Option<&str>, syntax: Syntax) -> Result<Self, McpUnreadable> {
        let lenient = syntax == Syntax::Jsonc;
        let options = ParseOptions {
            allow_comments: lenient,
            allow_trailing_commas: lenient,
            allow_loose_object_property_names: false,
            allow_missing_commas: false,
            allow_single_quoted_strings: false,
            allow_hexadecimal_numbers: false,
            allow_unary_plus_numbers: false,
            allow_bare_decimal_point_numbers: false,
            allow_non_finite_numbers: false,
            allow_extended_string_escapes: false,
        };
        let source = source.unwrap_or("{}\n");
        let unmarked = source.strip_prefix(BYTE_ORDER_MARK);
        let byte_order_mark = unmarked.is_some();
        let source = unmarked.unwrap_or(source);
        // The tree parser keeps comments whatever its options say, so check strictness apart.
        if !lenient && serde_json::from_str::<serde::de::IgnoredAny>(source).is_err() {
            return Err(McpUnreadable);
        }
        let root = CstRootNode::parse(source, &options).map_err(|_| McpUnreadable)?;
        let object = root.object_value().ok_or(McpUnreadable)?;
        check_unique(&object)?;
        Ok(Self {
            root,
            byte_order_mark,
        })
    }

    /// The object at `path` below the root, or `None` when a segment is absent.
    ///
    /// # Errors
    /// Returns [`McpUnreadable`] when a segment holds something other than an object.
    pub fn object(&self, path: &[&str]) -> Result<Option<CstObject>, McpUnreadable> {
        let mut object = self.root.object_value().ok_or(McpUnreadable)?;
        for name in path {
            let Some(property) = object.get(name) else {
                return Ok(None);
            };
            object = property
                .value()
                .and_then(|value| value.as_object())
                .ok_or(McpUnreadable)?;
        }
        Ok(Some(object))
    }

    /// The object at `path` below the root, creating absent segments.
    ///
    /// # Errors
    /// Returns [`McpUnreadable`] when a segment holds something other than an object.
    pub fn object_or_create(&self, path: &[&str]) -> Result<CstObject, McpUnreadable> {
        let mut object = self.root.object_value().ok_or(McpUnreadable)?;
        for name in path {
            object = object.object_value_or_create(name).ok_or(McpUnreadable)?;
        }
        Ok(object)
    }

    /// Whether the root string array `key` contains `item`; an absent array contains nothing.
    ///
    /// # Errors
    /// Returns [`McpUnreadable`] when `key` holds anything but an array of strings.
    pub fn list_contains(&self, key: &str, item: &str) -> Result<bool, McpUnreadable> {
        Ok(self.list(key)?.is_some_and(|items| items.contains(item)))
    }

    /// Add `item` to, or remove it from, the root string array `key`.
    ///
    /// # Errors
    /// Returns [`McpUnreadable`] when `key` holds anything but an array of strings.
    pub fn set_listed(&self, key: &str, item: &str, listed: bool) -> Result<(), McpUnreadable> {
        if self.list_contains(key, item)? == listed {
            return Ok(());
        }
        let root = self.root.object_value().ok_or(McpUnreadable)?;
        let array = root.array_value_or_create(key).ok_or(McpUnreadable)?;
        if listed {
            array.append(CstInputValue::String(item.to_owned()));
            return Ok(());
        }
        for element in array.elements() {
            if element
                .as_string_lit()
                .and_then(|text| text.decoded_value().ok())
                .is_some_and(|text| text == item)
            {
                element.remove();
            }
        }
        Ok(())
    }

    fn list(&self, key: &str) -> Result<Option<BTreeSet<String>>, McpUnreadable> {
        let root = self.root.object_value().ok_or(McpUnreadable)?;
        let Some(property) = root.get(key) else {
            return Ok(None);
        };
        let value = property
            .value()
            .and_then(|value| value.to_serde_value())
            .ok_or(McpUnreadable)?;
        serde_json::from_value(value)
            .map(Some)
            .map_err(|_| McpUnreadable)
    }

    /// The edited text.
    #[must_use]
    pub fn render(&self) -> String {
        let text = self.root.to_string();
        if self.byte_order_mark {
            format!("{BYTE_ORDER_MARK}{text}")
        } else {
            text
        }
    }
}

/// Reject duplicate keys anywhere below `object`; the parser already bounds the nesting depth.
fn check_unique(object: &CstObject) -> Result<(), McpUnreadable> {
    let mut names = BTreeSet::new();
    for property in object.properties() {
        let name = property
            .name()
            .and_then(|name| name.decoded_value().ok())
            .ok_or(McpUnreadable)?;
        if !names.insert(name) {
            return Err(McpUnreadable);
        }
        if let Some(child) = property.value().and_then(|value| value.as_object()) {
            check_unique(&child)?;
        }
    }
    Ok(())
}

/// The members of `object` as name and value, in file order.
///
/// # Errors
/// Returns [`McpUnreadable`] when a member cannot be decoded.
pub fn members(object: &CstObject) -> Result<Vec<(String, Value)>, McpUnreadable> {
    object
        .properties()
        .into_iter()
        .map(|property| {
            let name = property.name().and_then(|name| name.decoded_value().ok());
            let value = property.value().and_then(|value| value.to_serde_value());
            name.zip(value).ok_or(McpUnreadable)
        })
        .collect()
}

/// The syntax tree input for `value`, keeping member order.
#[must_use]
pub fn input(value: &Value) -> CstInputValue {
    match value {
        Value::Null => CstInputValue::Null,
        Value::Bool(flag) => CstInputValue::Bool(*flag),
        Value::Number(number) => CstInputValue::Number(number.to_string()),
        Value::String(text) => CstInputValue::String(text.clone()),
        Value::Array(items) => CstInputValue::Array(items.iter().map(input).collect()),
        Value::Object(members) => CstInputValue::Object(
            members
                .iter()
                .map(|(name, value)| (name.clone(), input(value)))
                .collect(),
        ),
    }
}

/// Make the member `name` of `object` equal `desired`, touching only what differs.
pub fn sync_property(object: &CstObject, name: &str, desired: Option<&Value>) {
    let Some(property) = object.get(name) else {
        if let Some(desired) = desired {
            object.append(name, input(desired));
        }
        return;
    };
    let Some(desired) = desired else {
        property.remove();
        return;
    };
    let current = property.value();
    if current
        .as_ref()
        .and_then(jsonc_parser::cst::CstNode::to_serde_value)
        .as_ref()
        == Some(desired)
    {
        return;
    }
    match (current.and_then(|value| value.as_object()), desired) {
        (Some(child), Value::Object(members)) => {
            for stale in child.properties() {
                let keep = stale
                    .name()
                    .and_then(|name| name.decoded_value().ok())
                    .is_some_and(|name| members.contains_key(&name));
                if !keep {
                    stale.remove();
                }
            }
            for (member, value) in members {
                sync_property(&child, member, Some(value));
            }
        }
        _ => property.set_value(input(desired)),
    }
}

/// Like [`sync_property`] for an optional collection: an empty collection that the file already
/// holds is kept, and none is added.
pub fn sync_collection(object: &CstObject, name: &str, desired: &Value) {
    if !is_empty(desired) {
        return sync_property(object, name, Some(desired));
    }
    let keeps_empty = object
        .get(name)
        .and_then(|property| property.value())
        .and_then(|value| value.to_serde_value())
        .is_some_and(|value| is_empty(&value));
    if !keeps_empty {
        sync_property(object, name, None);
    }
}

/// Whether `value` is an empty array or object.
fn is_empty(value: &Value) -> bool {
    value.as_array().is_some_and(Vec::is_empty) || value.as_object().is_some_and(Map::is_empty)
}

/// A string map member, empty when absent; `None` when it is not a map of strings.
#[must_use]
pub fn string_map(value: Option<&Value>) -> Option<BTreeMap<String, String>> {
    value.map_or_else(
        || Some(BTreeMap::new()),
        |value| {
            value
                .as_object()?
                .iter()
                .map(|(name, value)| Some((name.clone(), value.as_str()?.to_owned())))
                .collect()
        },
    )
}

/// A string array member, empty when absent; `None` when it is not an array of strings.
#[must_use]
pub fn string_list(value: Option<&Value>) -> Option<Vec<String>> {
    value.map_or_else(
        || Some(Vec::new()),
        |value| {
            value
                .as_array()?
                .iter()
                .map(|item| item.as_str().map(str::to_owned))
                .collect()
        },
    )
}

/// The JSON object for a string map.
#[must_use]
pub fn object_of(map: &BTreeMap<String, String>) -> Value {
    Value::Object(
        map.iter()
            .map(|(name, value)| (name.clone(), Value::String(value.clone())))
            .collect(),
    )
}

/// How a CLI records that a server is disabled.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DisableFlag {
    /// The CLI has no flag.
    None,
    /// `"enabled": false`.
    Enabled,
    /// `"disabled": true`.
    Disabled,
}

/// When an entry names its `type`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TypeField {
    /// Every new entry, and every remote one.
    Always,
    /// New remote entries.
    Remote,
    /// Never written.
    Never,
}

/// What differs between the CLIs that keep servers in a root `mcpServers` object.
#[derive(Debug, Clone, Copy)]
pub struct ServersFormat {
    /// Connection kinds the CLI supports.
    pub transports: &'static [McpTransportKind],
    /// The CLI's disable flag.
    pub flag: DisableFlag,
    /// Whether entries name their `type`.
    pub type_field: TypeField,
    /// Whether entries can name a working directory.
    pub cwd: bool,
    /// An older spelling of `url`, kept when the entry already uses it.
    pub url_alias: Option<&'static str>,
    /// Entry fields the connection relies on that have no portable form.
    pub native_only: &'static [&'static str],
    /// Entry fields the CLI only accepts on a remote server, dropped when it becomes a process.
    pub remote_only: &'static [&'static str],
    /// Entry fields the CLI only accepts on a process, dropped when it becomes remote.
    pub stdio_only: &'static [&'static str],
    /// Which values the CLI expands or executes before using them.
    pub expands: fn(&str) -> bool,
    /// Whether a blank file means no configuration.
    pub blank_is_empty: bool,
    /// Whether names differing only by `-` and `_` name the same server.
    pub folds_dashes: bool,
}

impl ServersFormat {
    fn url_field(&self, entry: &Map<String, Value>) -> &'static str {
        match self.url_alias {
            Some(alias) if !entry.contains_key("url") && entry.contains_key(alias) => alias,
            Some(_) | None => "url",
        }
    }

    fn transport(&self, entry: &Map<String, Value>) -> Option<McpTransport> {
        let url = entry.get(self.url_field(entry));
        let stdio = match entry.get("type").map(Value::as_str) {
            None if url.is_some() => Some(false),
            None | Some(Some("stdio")) => Some(true),
            Some(Some("http" | "streamable-http" | "sse")) => Some(false),
            Some(_) => None,
        }?;
        if stdio {
            return Some(McpTransport::Stdio {
                command: entry.get("command")?.as_str()?.to_owned(),
                args: string_list(entry.get("args"))?,
                env: string_map(entry.get("env"))?,
                cwd: match entry.get("cwd").filter(|_| self.cwd) {
                    Some(value) => Some(value.as_str()?.to_owned()),
                    None => None,
                },
            });
        }
        Some(McpTransport::Remote {
            sse: entry.get("type").and_then(Value::as_str) == Some("sse"),
            url: url?.as_str()?.to_owned(),
            headers: string_map(entry.get("headers"))?,
        })
    }

    fn entry(&self, name: String, raw: Value) -> Result<McpEntry, McpUnreadable> {
        let entry = raw.as_object().ok_or(McpUnreadable)?;
        let transport = self.transport(entry);
        let portable = !self.native_only.iter().any(|key| entry.contains_key(*key))
            && transport.as_ref().is_some_and(|transport| {
                !transport
                    .values()
                    .any(|value| has_placeholder(value) || (self.expands)(value))
            });
        let enabled = match self.flag {
            DisableFlag::None => None,
            DisableFlag::Enabled => entry.get("enabled").and_then(Value::as_bool),
            DisableFlag::Disabled => entry
                .get("disabled")
                .and_then(Value::as_bool)
                .map(|disabled| !disabled),
        };
        Ok(McpEntry {
            name,
            transport,
            enabled,
            portable,
            raw,
        })
    }

    fn type_name(kind: McpTransportKind) -> &'static str {
        match kind {
            McpTransportKind::Stdio => "stdio",
            McpTransportKind::Http => "http",
            McpTransportKind::Sse => "sse",
        }
    }

    /// The `type` a new entry, or an existing one without it, has to state.
    fn added_type(&self, kind: McpTransportKind, new: bool) -> Option<&'static str> {
        let remote = kind != McpTransportKind::Stdio;
        let needed = kind == McpTransportKind::Sse
            || match self.type_field {
                TypeField::Always => new || remote,
                TypeField::Remote => new && remote,
                TypeField::Never => false,
            };
        needed.then(|| Self::type_name(kind))
    }

    fn new_entry(&self, transport: &McpTransport) -> Value {
        let mut entry = Map::new();
        if let Some(name) = self.added_type(transport.kind(), true) {
            entry.insert("type".to_owned(), name.into());
        }
        let mut insert = |name: &str, value: Value| {
            if !is_empty(&value) {
                entry.insert(name.to_owned(), value);
            }
        };
        match transport {
            McpTransport::Stdio {
                command,
                args,
                env,
                cwd,
            } => {
                insert("command", command.clone().into());
                insert("args", args.clone().into());
                insert("env", object_of(env));
                if let Some(cwd) = cwd.as_ref().filter(|_| self.cwd) {
                    insert("cwd", cwd.clone().into());
                }
            }
            McpTransport::Remote { url, headers, .. } => {
                insert("url", url.clone().into());
                insert("headers", object_of(headers));
            }
        }
        Value::Object(entry)
    }

    fn update(&self, object: &CstObject, transport: &McpTransport) -> Result<(), McpUnreadable> {
        let current: Map<String, Value> = members(object)?.into_iter().collect();
        let kind = transport.kind();
        let was_remote = match current.get("type").and_then(Value::as_str) {
            Some(name) => name != "stdio",
            None => current.contains_key(self.url_field(&current)),
        };
        if was_remote != (kind != McpTransportKind::Stdio) {
            let stale = if was_remote {
                self.remote_only
            } else {
                self.stdio_only
            };
            for name in stale {
                sync_property(object, name, None);
            }
        }
        match current.get("type").map(Value::as_str) {
            Some(name) => {
                let same = name == Some(Self::type_name(kind))
                    || (name == Some("streamable-http") && kind == McpTransportKind::Http);
                if !same {
                    let desired = (self.type_field != TypeField::Never)
                        .then(|| Value::from(Self::type_name(kind)));
                    sync_property(object, "type", desired.as_ref());
                }
            }
            None => {
                if let Some(name) = self.added_type(kind, false) {
                    object.insert(0, "type", input(&name.into()));
                }
            }
        }
        let url_field = self.url_field(&current);
        match transport {
            McpTransport::Stdio {
                command,
                args,
                env,
                cwd,
            } => {
                for stale in ["url", "headers"].into_iter().chain(self.url_alias) {
                    sync_property(object, stale, None);
                }
                sync_property(object, "command", Some(&command.clone().into()));
                sync_collection(object, "args", &args.clone().into());
                sync_collection(object, "env", &object_of(env));
                if self.cwd {
                    sync_property(object, "cwd", cwd.clone().map(Value::from).as_ref());
                }
            }
            McpTransport::Remote { url, headers, .. } => {
                for stale in ["command", "args", "env"]
                    .into_iter()
                    .chain(self.cwd.then_some("cwd"))
                {
                    sync_property(object, stale, None);
                }
                sync_property(object, url_field, Some(&url.clone().into()));
                sync_collection(object, "headers", &object_of(headers));
            }
        }
        Ok(())
    }

    fn set_enabled(&self, object: &CstObject, enabled: bool) {
        let (name, value) = match self.flag {
            DisableFlag::None => return,
            DisableFlag::Enabled => ("enabled", enabled),
            DisableFlag::Disabled => ("disabled", !enabled),
        };
        // Enabling is the default, so it only rewrites a flag the entry already states.
        if !enabled || object.get(name).is_some() {
            sync_property(object, name, Some(&value.into()));
        }
    }
}

/// One `mcpServers` configuration file.
#[derive(Debug)]
pub struct JsonServers {
    format: ServersFormat,
    file: PathBuf,
    installed: Vec<PathBuf>,
}

/// The root member holding the servers.
const SERVERS: &str = "mcpServers";

impl JsonServers {
    /// The servers of `file`; the CLI counts as installed when any of `installed` exists.
    #[must_use]
    pub fn new(format: ServersFormat, file: PathBuf, installed: Vec<PathBuf>) -> Self {
        Self {
            format,
            file,
            installed,
        }
    }

    /// Parse one file's contents with this format's rules.
    ///
    /// # Errors
    /// Returns [`McpUnreadable`] for malformed contents.
    pub fn document(&self, source: Option<&str>) -> Result<JsonDocument, McpUnreadable> {
        let blank = |text: &str| text.trim_start_matches(BYTE_ORDER_MARK).trim().is_empty();
        let source = source.filter(|text| !(self.format.blank_is_empty && blank(text)));
        JsonDocument::parse(source, Syntax::Json)
    }
}

impl NativeMcp for JsonServers {
    fn installed(&self) -> bool {
        self.installed.iter().any(|path| path.exists())
    }

    fn files(&self) -> Vec<PathBuf> {
        vec![self.file.clone()]
    }

    fn transports(&self) -> &'static [McpTransportKind] {
        self.format.transports
    }

    fn supports_cwd(&self) -> bool {
        self.format.cwd
    }

    fn accepts_new_name(&self, name: &str, existing: &[&str]) -> bool {
        !self.format.folds_dashes || {
            let folded = name.replace('-', "_");
            existing
                .iter()
                .all(|other| *other == name || other.replace('-', "_") != folded)
        }
    }

    fn disables_by_removal(&self) -> bool {
        self.format.flag == DisableFlag::None
    }

    fn rewrites(&self, value: &str) -> bool {
        (self.format.expands)(value)
    }

    fn entries(&self, source: Option<&str>) -> Result<Vec<McpEntry>, McpUnreadable> {
        let Some(servers) = self.document(source)?.object(&[SERVERS])? else {
            return Ok(Vec::new());
        };
        members(&servers)?
            .into_iter()
            .map(|(name, raw)| self.format.entry(name, raw))
            .collect()
    }

    fn edit(
        &self,
        source: Option<&str>,
        name: &str,
        edit: McpEdit<'_>,
    ) -> Result<String, McpUnreadable> {
        self.entries(source)?;
        let document = self.document(source)?;
        let existing = match document.object(&[SERVERS])? {
            Some(servers) => servers.get(name),
            None => None,
        };
        let object = existing
            .as_ref()
            .and_then(jsonc_parser::cst::CstObjectProp::value)
            .and_then(|value| value.as_object());
        match edit {
            McpEdit::Upsert(transport) => {
                if let Some(object) = object {
                    self.format.update(&object, transport)?;
                } else {
                    let entry = self.format.new_entry(transport);
                    let servers = document.object_or_create(&[SERVERS])?;
                    sync_property(&servers, name, Some(&entry));
                }
            }
            McpEdit::SetEnabled(enabled) => {
                if let Some(object) = object {
                    self.format.set_enabled(&object, enabled);
                }
            }
            McpEdit::Remove => {
                if let Some(property) = existing {
                    property.remove();
                }
            }
            McpEdit::Restore(raw) => {
                sync_property(&document.object_or_create(&[SERVERS])?, name, Some(raw));
            }
        }
        Ok(document.render())
    }
}

#[cfg(test)]
mod tests;
