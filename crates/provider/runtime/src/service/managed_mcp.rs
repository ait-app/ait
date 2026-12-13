//! One private inventory per Host. Selections are resolved once per native session.
//! The RPC only projects summaries, including during discovery and connection tests.

use std::collections::{BTreeMap, BTreeSet};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use model::ErrorCode;
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::Semaphore;
use uuid::Uuid;

use crate::Providers;
use crate::ports::managed_mcp::{Candidate, Host};

const LIMIT: usize = 64;
const MAX_BYTES: usize = 192 * 1024;
const INVALID: ErrorCode = ErrorCode::InvalidMessage;
const IO: ErrorCode = ErrorCode::RegistryIo;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    All,
    Only,
    Manual,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Scope {
    mode: Mode,
    project_ids: BTreeSet<String>,
}

impl Scope {
    fn enabled(&self, project: &str) -> bool {
        match self.mode {
            Mode::All => !self.project_ids.contains(project),
            Mode::Only => self.project_ids.contains(project),
            Mode::Manual => false,
        }
    }

    fn valid(&self) -> bool {
        self.project_ids.len() <= 1024
            && self
                .project_ids
                .iter()
                .all(|id| !id.is_empty() && id.len() <= 256)
    }
}

// Serialize only into the private state file. Neither Debug nor any RPC uses this representation.
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    id: Uuid,
    name: String,
    scope: Scope,
    source: Option<String>,
    // Catalog association for the UI only. Never included in the native launch.
    #[serde(
        rename = "pluginId",
        default,
        deserialize_with = "plugin_id",
        skip_serializing_if = "Option::is_none"
    )]
    plugin_id: Option<String>,
    config: Value,
}

// Missing IDs cover custom servers, imports, and inventories from older versions.
// If present, the ID must be a short kebab-case string, including on disk.
fn plugin_id<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<String>, D::Error> {
    let id = String::deserialize(input)?;
    if id.len() > 64
        || id.split('-').any(|part| {
            part.is_empty()
                || !part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
    {
        return Err(serde::de::Error::custom("invalid plugin ID"));
    }
    Ok(Some(id))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    operation: Operation,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Operation {
    List {},
    Save {
        id: Option<Uuid>,
        #[serde(rename = "pluginId", default, deserialize_with = "plugin_id")]
        plugin_id: Option<String>,
        name: String,
        scope: Scope,
        config: Option<Value>,
    },
    Remove {
        id: Uuid,
    },
    Scan {},
    Import {
        keys: Vec<String>,
        scope: Scope,
    },
    Test {
        id: Uuid,
    },
}

/// A Host's durable server definitions and prepared, session-only launch settings.
pub struct Inventory {
    file: PathBuf,
    host: Arc<dyn Host>,
    http: Vec<String>,
    stdio: Vec<String>,
    salt: SecretString,
    writes: Mutex<()>,
    entries: RwLock<Arc<Vec<Prepared>>>,
    admission: Arc<Semaphore>,
}

impl std::fmt::Debug for Inventory {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Inventory").finish_non_exhaustive()
    }
}

/// One Host-owned private transport. Native names are isolated from inherited user
/// entries because some CLIs recursively merge connections and their credentials.
pub(super) struct Selected {
    pub(super) alias: String,
    pub(super) config: Value,
}

struct Prepared {
    entry: Entry,
    endpoint: String,
    // A missing local program can still be imported but must never break a session.
    program: Option<String>,
}

impl Prepared {
    fn selected(&self) -> Option<Selected> {
        Some(Selected {
            alias: alias(&self.entry.name, self.entry.id),
            config: self.launch()?,
        })
    }

    fn launch(&self) -> Option<Value> {
        let mut config = self.entry.config.clone();
        if config["type"] == "stdio" {
            config["command"] = json!(self.program.as_ref()?);
        }
        Some(config)
    }

    fn providers<'a>(&self, inventory: &'a Inventory) -> &'a [String] {
        if self.entry.config["type"] == "http" {
            &inventory.http
        } else if self.program.is_some() {
            &inventory.stdio
        } else {
            &[]
        }
    }

    fn summary(&self, inventory: &Inventory) -> Value {
        let entry = &self.entry;
        let keys: Vec<_> = ["headers", "env"]
            .iter()
            .filter_map(|field| entry.config[*field].as_object())
            .flat_map(serde_json::Map::keys)
            .collect();
        let mut summary = json!({
            "name":entry.name, "type":entry.config["type"], "endpoint":self.endpoint,
            "secretKeys":keys, "providers":self.providers(inventory)
        });
        if let Some(source) = &entry.source {
            summary["source"] = json!(source);
        }
        summary
    }
}

/// Native session name of the entry `name` with ID `id`, at most 32 bytes long.
///
/// DSH accepts only `[A-Za-z0-9_-]{1,32}` as a server name, and clients reject tool names
/// longer than 64 characters in `mcp__<server>__<tool>`, so a short server name leaves room
/// for the names of its tools.
///
/// # Returns
///
/// `ait-<name>` for a name of at most 28 bytes. A longer name keeps its first 19 bytes,
/// followed by `-` and the first 8 hex digits of `id`. The prefix sets the result apart from
/// the built-in `ait` server and from a user entry named `name`. Names are ASCII and unique
/// per Host ignoring case, so whole names stay distinct and the ID separates truncated ones.
fn alias(name: &str, id: Uuid) -> String {
    if name.len() <= 28 {
        return format!("ait-{name}");
    }
    // `valid_name` admits only ASCII, so any byte offset is a character boundary. The first
    // field of an ID is its first 8 hex digits.
    format!("ait-{}-{:08x}", &name[..19], id.as_fields().0)
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.contains("__")
        && !matches!(name.to_ascii_lowercase().as_str(), "ait" | "cua-driver")
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

impl Inventory {
    /// Open the private file in `data`, using `host` for native I/O and `providers` for
    /// transport support. An absent file means no servers have been added.
    /// # Errors
    /// Returns a safe storage error for an unreadable or malformed existing inventory.
    pub fn open(
        data: &Path,
        host: Arc<dyn Host>,
        providers: &Providers,
    ) -> Result<Arc<Self>, ErrorCode> {
        let mut store = Self {
            file: data.join("managed-mcp.json"),
            host,
            http: providers.managed_mcp_providers(false),
            stdio: providers.managed_mcp_providers(true),
            salt: Uuid::new_v4().to_string().into(),
            writes: Mutex::new(()),
            entries: RwLock::default(),
            admission: Arc::new(Semaphore::new(4)),
        };
        let entries = match std::fs::symlink_metadata(&store.file) {
            Err(error) if error.kind() == ErrorKind::NotFound => Vec::new(),
            Ok(meta) if meta.is_file() && meta.len() <= MAX_BYTES as u64 => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    if meta.permissions().mode() & 0o077 != 0 {
                        return Err(IO);
                    }
                }
                let bytes =
                    SecretString::from(std::fs::read_to_string(&store.file).map_err(|_| IO)?);
                serde_json::from_str(bytes.expose_secret()).map_err(|_| IO)?
            }
            _ => return Err(IO),
        };
        store.entries = RwLock::new(Arc::new(store.prepare(entries).map_err(|_| IO)?));
        Ok(Arc::new(store))
    }

    fn prepare_entry(&self, entry: Entry) -> Result<Prepared, ErrorCode> {
        if !valid_name(&entry.name) || !entry.scope.valid() {
            return Err(INVALID);
        }
        let endpoint = self.host.endpoint(&entry.config).ok_or(INVALID)?;
        let program = entry.config["command"]
            .as_str()
            .and_then(|command| self.host.executable(command))
            .filter(|path| Path::new(path).is_absolute() && path.len() <= 256);
        Ok(Prepared {
            entry,
            endpoint,
            program,
        })
    }

    fn prepare(&self, entries: Vec<Entry>) -> Result<Vec<Prepared>, ErrorCode> {
        if entries.len() > LIMIT {
            return Err(ErrorCode::ResourceExhausted);
        }
        let mut names = BTreeSet::new();
        let mut ids = BTreeSet::new();
        let mut plugins = BTreeSet::new();
        for entry in &entries {
            if !names.insert(entry.name.to_ascii_lowercase())
                || !ids.insert(entry.id)
                || entry
                    .plugin_id
                    .as_ref()
                    .is_some_and(|id| !plugins.insert(id))
            {
                return Err(INVALID);
            }
        }
        entries
            .into_iter()
            .map(|entry| self.prepare_entry(entry))
            .collect()
    }

    fn snapshot(&self) -> Result<Arc<Vec<Prepared>>, ErrorCode> {
        Ok(self.entries.read().map_err(|_| IO)?.clone())
    }

    /// Select for the resolved owning project. The only draft input is an ID-to-toggle map.
    pub(super) fn select(
        &self,
        project: &str,
        provider: &str,
        overrides: Option<&str>,
    ) -> BTreeMap<String, Selected> {
        let Ok(entries) = self.snapshot() else {
            return BTreeMap::new();
        };
        let toggles: BTreeMap<Uuid, bool> = match overrides {
            Some(raw) => {
                let Ok(map) = serde_json::from_str(raw) else {
                    return BTreeMap::new();
                };
                map
            }
            None => BTreeMap::new(),
        };
        entries
            .iter()
            .filter(|server| {
                let entry = &server.entry;
                toggles
                    .get(&entry.id)
                    .copied()
                    .unwrap_or_else(|| entry.scope.enabled(project))
                    && server.providers(self).iter().any(|id| id == provider)
            })
            .filter_map(|server| Some((server.entry.name.clone(), server.selected()?)))
            .collect()
    }

    fn list(&self) -> Result<Value, ErrorCode> {
        let summaries: Vec<_> = self
            .snapshot()?
            .iter()
            .map(|server| {
                let mut summary = server.summary(self);
                summary["id"] = json!(server.entry.id);
                summary["scope"] = json!(server.entry.scope);
                if let Some(id) = &server.entry.plugin_id {
                    summary["pluginId"] = json!(id);
                }
                summary
            })
            .collect();
        Ok(json!({"servers":summaries}))
    }

    /// Execute one owner request. The admission budget covers blocking work even on cancellation.
    pub(crate) async fn execute(self: &Arc<Self>, params: Value) -> Result<Value, ErrorCode> {
        let Request { operation } = model::rpc::decode(params)?;
        let permit = self
            .admission
            .clone()
            .try_acquire_owned()
            .map_err(|_| ErrorCode::ResourceExhausted)?;
        match operation {
            Operation::List {} => self.list(),
            Operation::Test { id } => {
                let entries = self.snapshot()?;
                let server = entries.iter().find(|s| s.entry.id == id).ok_or(INVALID)?;
                let result = match server.launch() {
                    Some(config) => self.host.test(&config).await,
                    None => Err("Command not found on this host"),
                };
                let mut reply = self.list()?;
                match result {
                    Ok(count) => reply["toolCount"] = json!(count),
                    Err(reason) => reply["testError"] = json!(reason),
                }
                Ok(reply)
            }
            action => {
                let store = self.clone();
                tokio::task::spawn_blocking(move || {
                    let _permit = permit;
                    store.blocking(action)
                })
                .await
                .map_err(|_| IO)?
            }
        }
    }

    fn blocking(&self, action: Operation) -> Result<Value, ErrorCode> {
        if matches!(action, Operation::Scan {}) {
            return self.preview();
        }
        let _guard = self.writes.lock().map_err(|_| IO)?;
        let mut next: Vec<Entry> = self.snapshot()?.iter().map(|e| e.entry.clone()).collect();
        match action {
            Operation::Save {
                id: Some(id),
                plugin_id,
                name,
                scope,
                config,
            } => {
                // Only a connection replacement may declare a marker, and it then decides the
                // stored one. Renaming or rescoping keeps the marker.
                if config.is_none() && plugin_id.is_some() {
                    return Err(INVALID);
                }
                let entry = next
                    .iter_mut()
                    .find(|entry| entry.id == id)
                    .ok_or(INVALID)?;
                entry.name = name;
                entry.scope = scope;
                if let Some(config) = config {
                    entry.config = config;
                    entry.source = None;
                    entry.plugin_id = plugin_id;
                }
            }
            Operation::Save {
                id: None,
                plugin_id,
                name,
                scope,
                config,
            } => {
                next.push(Entry {
                    id: Uuid::new_v4(),
                    name,
                    scope,
                    source: None,
                    plugin_id,
                    config: config.ok_or(INVALID)?,
                });
            }
            Operation::Remove { id } => {
                let position = next
                    .iter()
                    .position(|entry| entry.id == id)
                    .ok_or(INVALID)?;
                next.remove(position);
            }
            Operation::Import { keys, scope } => {
                if keys.is_empty() || keys.len() + next.len() > LIMIT {
                    return Err(INVALID);
                }
                let mut selected: BTreeSet<_> = keys.iter().collect();
                if selected.len() != keys.len() {
                    return Err(INVALID);
                }
                for candidate in self.host.scan().0 {
                    if selected.remove(&self.key(&candidate)?) {
                        next.push(imported(candidate, scope.clone()));
                    }
                }
                if !selected.is_empty() {
                    return Err(INVALID);
                }
            }
            Operation::List {} | Operation::Scan {} | Operation::Test { .. } => {
                return Err(INVALID);
            }
        }
        self.commit(next)?;
        self.list()
    }

    fn commit(&self, entries: Vec<Entry>) -> Result<(), ErrorCode> {
        let contents = SecretString::from(serde_json::to_string(&entries).map_err(|_| IO)?);
        if contents.expose_secret().len() > MAX_BYTES {
            return Err(ErrorCode::ResourceExhausted);
        }
        let prepared = self.prepare(entries)?;
        let mut file =
            tempfile::NamedTempFile::new_in(self.file.parent().ok_or(IO)?).map_err(|_| IO)?;
        file.write_all(contents.expose_secret().as_bytes())
            .map_err(|_| IO)?;
        file.as_file().sync_all().map_err(|_| IO)?;
        file.persist(&self.file).map_err(|_| IO)?;
        *self.entries.write().map_err(|_| IO)? = Arc::new(prepared);
        Ok(())
    }

    // Re-read on confirmation. Bind the selection to the exact definition, including secrets,
    // without giving a client an unsalted hash of low-entropy values.
    fn key(&self, candidate: &Candidate) -> Result<String, ErrorCode> {
        let mut hash = Sha256::new();
        hash.update(self.salt.expose_secret());
        hash.update(
            serde_json::to_vec(&(&candidate.source, &candidate.name, &candidate.config))
                .map_err(|_| INVALID)?,
        );
        Ok(format!("{:x}", hash.finalize()))
    }

    fn preview(&self) -> Result<Value, ErrorCode> {
        let (definitions, mut issues) = self.host.scan();
        let entries = self.snapshot()?;
        let mut candidates = Vec::new();
        for candidate in definitions {
            let key = self.key(&candidate)?;
            let source = candidate.source.clone();
            let scope = Scope {
                mode: Mode::Manual,
                project_ids: BTreeSet::new(),
            };
            let Ok(server) = self.prepare_entry(imported(candidate, scope)) else {
                issues.push(format!("{source}: invalid or reserved server definition"));
                continue;
            };
            let mut summary = server.summary(self);
            summary["key"] = json!(key);
            summary["conflict"] = json!(
                entries
                    .iter()
                    .any(|e| { e.entry.name.eq_ignore_ascii_case(&server.entry.name) })
            );
            candidates.push(summary);
        }
        let mut result = self.list()?;
        result["candidates"] = json!(candidates);
        result["issues"] = json!(issues);
        Ok(result)
    }
}

fn imported(candidate: Candidate, scope: Scope) -> Entry {
    Entry {
        id: Uuid::new_v4(),
        name: candidate.name,
        scope,
        source: Some(candidate.source),
        plugin_id: None,
        config: candidate.config,
    }
}

#[cfg(test)]
pub(super) mod tests;
