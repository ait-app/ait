//! What every CLI currently configures, read fresh for each request.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use provider_core::ports::native_mcp::{McpEdit, McpEntry, McpTransport, NativeMcp};
use serde_json::Value;

use super::files;

/// Server names longer than this cannot be created.
const MAX_NAME: usize = 64;
/// The host's own session server, which a user configuration must not claim.
const RESERVED_NAME: &str = "ait";

/// Entries set aside per provider id and server name.
pub(super) type Parked = BTreeMap<String, BTreeMap<String, Value>>;

/// One CLI whose configuration is managed.
#[derive(Debug)]
pub(super) struct Source {
    pub(super) id: String,
    pub(super) native: Box<dyn NativeMcp>,
}

/// Whether a CLI's configuration can be managed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Status {
    Ready,
    Missing,
    Unreadable,
}

/// One configuration file as it was read.
pub(super) struct FileState {
    pub(super) path: PathBuf,
    pub(super) contents: Option<String>,
    pub(super) names: BTreeSet<String>,
}

/// The effective definition one CLI holds under a name.
pub(super) struct Held {
    pub(super) transport: Option<McpTransport>,
    pub(super) enabled: bool,
    pub(super) portable: bool,
    pub(super) raw: Value,
    /// The entry is set aside by the host rather than present in the CLI's file.
    pub(super) parked: bool,
}

/// The state of one CLI.
pub(super) struct Provider {
    pub(super) status: Status,
    pub(super) files: Vec<FileState>,
    pub(super) servers: BTreeMap<String, Held>,
}

/// Whether `name` may be given to an entry that does not exist yet.
pub(super) fn valid_new_name(name: &str) -> bool {
    name != RESERVED_NAME
        && (1..=MAX_NAME).contains(&name.len())
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

/// The first holder that has a connection, preferring enabled ones.
pub(super) fn preferred<'a>(
    holders: impl Iterator<Item = (usize, &'a Held)>,
) -> Option<(usize, &'a Held)> {
    holders.min_by_key(|(_, held)| (held.transport.is_none(), !held.enabled))
}

/// The state of every CLI, in provider order, with the host's set-aside entries.
pub(super) struct Inventory<'a> {
    pub(super) sources: &'a [Source],
    pub(super) providers: Vec<Provider>,
    /// `None` when the host's own file cannot be understood and so must not be written.
    pub(super) parked: Option<Parked>,
    pub(super) parked_contents: Option<String>,
}

impl<'a> Inventory<'a> {
    /// Read every CLI; one that fails is reported without hiding the others.
    pub(super) fn load(sources: &'a [Source], parked_path: &Path) -> Self {
        let (parked, parked_contents) = match files::read(parked_path) {
            Ok(None) => (Some(Parked::new()), None),
            Ok(Some(text)) => (serde_json::from_str(&text).ok(), Some(text)),
            Err(_) => (None, None),
        };
        let providers = sources
            .iter()
            .map(|source| Provider::load(source, parked.as_ref()))
            .collect();
        Self {
            sources,
            providers,
            parked,
            parked_contents,
        }
    }

    pub(super) fn index(&self, id: &str) -> Option<usize> {
        self.sources.iter().position(|source| source.id == id)
    }

    /// Every configured or set-aside name.
    pub(super) fn names(&self) -> BTreeSet<&str> {
        self.providers
            .iter()
            .flat_map(|provider| provider.servers.keys().map(String::as_str))
            .collect()
    }

    /// The definitions of `name`, in provider order.
    pub(super) fn holders<'b>(&'b self, name: &'b str) -> impl Iterator<Item = (usize, &'b Held)> {
        self.providers
            .iter()
            .enumerate()
            .filter_map(move |(index, provider)| Some((index, provider.servers.get(name)?)))
    }

    /// Whether the CLI at `target` could be given a copy of `held` called `name`.
    pub(super) fn can_copy(&self, held: &Held, name: &str, target: usize) -> bool {
        let native = &self.sources[target].native;
        let Some(transport) = held.transport.as_ref().filter(|_| held.portable) else {
            return false;
        };
        let has_cwd = matches!(transport, McpTransport::Stdio { cwd: Some(_), .. });
        // A holder that expands a value means something else by it than one that does not.
        let rewritten = transport.values().any(|value| {
            native.rewrites(value)
                || self
                    .holders(name)
                    .any(|(index, _)| self.sources[index].native.rewrites(value))
        });
        !rewritten
            && native.transports().contains(&transport.kind())
            && (!has_cwd || native.supports_cwd())
            && self.accepts_new_name(name, target)
    }

    /// Whether `transport` may be written to `targets` as `name`: they and `source`, where it was
    /// read, take every value the same way, or every target already holds the value.
    pub(super) fn agree(
        &self,
        name: &str,
        transport: &McpTransport,
        targets: &[usize],
        source: Option<usize>,
    ) -> bool {
        let holds = |index: usize, value: &str| {
            self.providers[index]
                .servers
                .get(name)
                .and_then(|held| held.transport.as_ref())
                .is_some_and(|transport| transport.values().any(|held| held == value))
        };
        transport.values().all(|value| {
            if targets.iter().all(|index| holds(*index, value)) {
                return true;
            }
            let mut rewrites = targets
                .iter()
                .copied()
                .chain(source)
                .map(|index| self.sources[index].native.rewrites(value));
            let first = rewrites.next();
            rewrites.all(|other| Some(other) == first)
        })
    }

    /// The definition of `name` that stands for it: an enabled one with a connection if any.
    pub(super) fn shown<'b>(&'b self, name: &'b str) -> Option<&'b Held> {
        preferred(self.holders(name)).map(|(_, held)| held)
    }

    /// Whether a new entry called `name` may be created at `target`.
    pub(super) fn accepts_new_name(&self, name: &str, target: usize) -> bool {
        let existing: Vec<_> = self.providers[target]
            .servers
            .keys()
            .map(String::as_str)
            .collect();
        valid_new_name(name)
            && self.sources[target]
                .native
                .accepts_new_name(name, &existing)
    }
}

impl Provider {
    fn load(source: &Source, parked: Option<&Parked>) -> Self {
        let empty = |status| Self {
            status,
            files: Vec::new(),
            servers: BTreeMap::new(),
        };
        if !source.native.installed() {
            return empty(Status::Missing);
        }
        let mut provider = empty(Status::Ready);
        for path in source.native.files() {
            let Ok(contents) = files::read(&path) else {
                return empty(Status::Unreadable);
            };
            let Ok(entries) = source.native.entries(contents.as_deref()) else {
                return empty(Status::Unreadable);
            };
            let names = entries.iter().map(|entry| entry.name.clone()).collect();
            for entry in entries {
                provider.merge(entry);
            }
            provider.files.push(FileState {
                path,
                contents,
                names,
            });
        }
        if source.native.disables_by_removal() {
            let Some(parked) = parked else {
                return empty(Status::Unreadable);
            };
            for (name, raw) in parked.get(&source.id).into_iter().flatten() {
                // A native entry of the same name wins over the set-aside one.
                if !provider.servers.contains_key(name)
                    && let Some(held) = decode(source.native.as_ref(), name, raw)
                {
                    provider.servers.insert(name.clone(), held);
                }
            }
        }
        provider
    }

    /// Layer one file's declaration over those of the files read before it.
    fn merge(&mut self, entry: McpEntry) {
        match self.servers.get_mut(&entry.name) {
            Some(held) => {
                held.enabled = entry.enabled.unwrap_or(held.enabled);
                if entry.transport.is_some() {
                    held.transport = entry.transport;
                    held.portable = entry.portable;
                    held.raw = entry.raw;
                }
            }
            None => {
                self.servers.insert(
                    entry.name,
                    Held {
                        transport: entry.transport,
                        enabled: entry.enabled.unwrap_or(true),
                        portable: entry.portable,
                        raw: entry.raw,
                        parked: false,
                    },
                );
            }
        }
    }
}

/// Read a set-aside entry through the adapter's own dialect.
fn decode(native: &dyn NativeMcp, name: &str, raw: &Value) -> Option<Held> {
    let document = native.edit(None, name, McpEdit::Restore(raw)).ok()?;
    let entry = native
        .entries(Some(&document))
        .ok()?
        .into_iter()
        .find(|entry| entry.name == name)?;
    Some(Held {
        transport: entry.transport,
        enabled: false,
        portable: entry.portable,
        raw: entry.raw,
        parked: true,
    })
}
