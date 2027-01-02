//! Independent, bounded Provider discovery and scope-aware snapshots.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use domain::session::protocol::SessionEventKind;
use model::ErrorCode;
use model::rpc::decode;
use model::session::SessionEvents;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::{Semaphore, watch};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

use crate::protocol::provider::{ListRequest, RefreshRequest, SnapshotRequest};
use provider_core::ports::agent_session::{AgentClient, AgentSessionError};
use provider_core::ports::catalog::{CatalogPresentation, DefaultMode};
use provider_core::protocol::provider::Details;

mod disk;
mod draft;
mod loading;
pub(super) mod scope;

#[derive(Debug, Clone)]
struct Entry {
    value: Value,
    features: Vec<Value>,
    fetched: Option<Instant>,
    generation: u64,
    loading: Option<watch::Receiver<bool>>,
    refresh_again: bool,
}

#[derive(Debug, Clone)]
struct Snapshot {
    entries: BTreeMap<String, Entry>,
    fetched: Instant,
    cancellation: CancellationToken,
    epoch: String,
    revision: u64,
}

#[derive(Debug)]
struct Cache {
    snapshots: BTreeMap<Option<String>, Snapshot>,
    limits: BTreeMap<String, Arc<Semaphore>>,
    generation: u64,
    epoch: String,
    /// Last ready entries by scope, loaded from and written back to the catalog file.
    saved: disk::Scopes,
    /// Sequence of the latest encoding of `saved`, so an older write never replaces a newer one.
    saves: u64,
}

impl Default for Cache {
    fn default() -> Self {
        Self {
            snapshots: BTreeMap::new(),
            limits: BTreeMap::new(),
            generation: 0,
            epoch: uuid::Uuid::new_v4().to_string(),
            saved: disk::Scopes::new(),
            saves: 0,
        }
    }
}

/// Shared discovery owner. Native probes never occupy an Agent command lane.
#[derive(Debug, Clone)]
pub(crate) struct Catalog {
    cache: Arc<Mutex<Cache>>,
    budget: Arc<Semaphore>,
    pending: Arc<Semaphore>,
    cancellation: CancellationToken,
    tasks: TaskTracker,
    store: Option<Arc<disk::Store>>,
}

impl Default for Catalog {
    fn default() -> Self {
        Self {
            cache: Arc::default(),
            budget: Arc::new(Semaphore::new(16)),
            pending: Arc::new(Semaphore::new(64)),
            cancellation: CancellationToken::new(),
            tasks: TaskTracker::new(),
            store: None,
        }
    }
}

impl Catalog {
    /// A catalog that starts from the ready entries saved in the file at `path` and saves
    /// every later ready discovery there, so a restarted daemon answers with known models.
    ///
    /// # Arguments
    ///
    /// * `path` - The catalog file; it need not exist yet.
    ///
    /// # Returns
    ///
    /// The catalog; an unreadable file is logged and treated as empty.
    pub(crate) fn persistent(path: std::path::PathBuf) -> Self {
        let store = disk::Store::new(path);
        let cache = Cache {
            saved: store.load(),
            ..Cache::default()
        };
        Self {
            cache: Arc::new(Mutex::new(cache)),
            store: Some(Arc::new(store)),
            ..Self::default()
        }
    }

    /// Model connections are host-wide. A write makes this provider stale in every
    /// workspace, including any discovery that started before the write completed.
    pub(crate) fn connections_changed(&self, provider: &str) {
        let Ok(mut cache) = self.cache.lock() else {
            return;
        };
        for snapshot in cache.snapshots.values_mut() {
            if let Some(entry) = snapshot.entries.get_mut(provider) {
                entry.fetched = None;
                entry.refresh_again = entry.loading.is_some();
            }
        }
    }

    /// Run the catalog request named `method` and wait for discovery when it requires a
    /// snapshot; tests and adapter suites drive the catalog by its wire names.
    /// # Errors
    /// Rejects unknown methods, invalid scopes, unsupported providers, shutdown and unavailable
    /// storage.
    #[cfg(any(test, feature = "test-support"))]
    pub(crate) async fn execute(
        &self,
        clients: &BTreeMap<String, Arc<dyn AgentClient>>,
        events: &SessionEvents,
        method: &str,
        params: Value,
    ) -> Result<Value, ErrorCode> {
        use super::agent_execution::operation::Operation;

        let query = match Operation::parse(method)? {
            Operation::Available => Query::Available,
            Operation::KnownAvailable => Query::KnownAvailable,
            Operation::Models => Query::Models,
            Operation::Modes => Query::Modes,
            Operation::Features => Query::Features,
            Operation::Snapshot => Query::Snapshot,
            Operation::RefreshSnapshot => Query::RefreshSnapshot,
            _ => return Err(ErrorCode::MethodNotFound),
        };
        self.request(clients, events, query, params, true).await
    }

    /// Read current snapshots immediately; legacy list methods wait only for their discovery.
    /// # Errors
    /// Rejects invalid scopes, unsupported providers, shutdown and unavailable storage.
    pub(crate) async fn read(
        &self,
        clients: &BTreeMap<String, Arc<dyn AgentClient>>,
        events: &SessionEvents,
        query: Query,
        params: Value,
    ) -> Result<Value, ErrorCode> {
        self.request(clients, events, query, params, false).await
    }

    async fn request(
        &self,
        clients: &BTreeMap<String, Arc<dyn AgentClient>>,
        events: &SessionEvents,
        query: Query,
        params: Value,
        wait_snapshot: bool,
    ) -> Result<Value, ErrorCode> {
        if self.cancellation.is_cancelled() {
            return Err(ErrorCode::ServerDraining);
        }
        if query == Query::Features && params.get("draftConfig").is_some() {
            return draft::features(clients, decode(params)?).await;
        }
        let scope = parse(clients, query, params)?;
        let cwd = scope::discovery_cwd(scope.key.as_deref())?;
        let selected: Vec<_> = scope
            .selected
            .clone()
            .unwrap_or_else(|| clients.keys().cloned().collect());
        let started = self.start(
            clients,
            events,
            loading::Scope {
                key: &scope.key,
                cwd: &cwd,
                providers: &selected,
                refresh: scope.refresh,
                reuse: query == Query::Snapshot,
                known: query == Query::KnownAvailable,
            },
        )?;
        let snapshot_method = matches!(query, Query::Snapshot | Query::RefreshSnapshot);
        // A snapshot answers with what the scope holds; only a single-Provider query needs
        // the discovery that the pending bound could not start.
        if started.busy && !snapshot_method {
            return Err(ErrorCode::CatalogBusy);
        }
        if wait_snapshot || !snapshot_method {
            for mut wait in started.waits {
                tokio::select! {
                    () = self.cancellation.cancelled() => return Err(ErrorCode::ServerDraining),
                    _ = wait.wait_for(|done| *done) => {},
                }
            }
        }
        let snapshot = self
            .cache
            .lock()
            .map_err(|_| ErrorCode::AgentIo)?
            .snapshots
            .get(&scope.key)
            .cloned()
            .ok_or(ErrorCode::CatalogBusy)?;
        response(&snapshot, events, query, scope)
    }

    /// Cancel discovery and retain ownership until every accepted task has stopped.
    pub(crate) async fn close(&self) {
        self.cancellation.cancel();
        self.tasks.close();
        self.tasks.wait().await;
    }
}

fn parse(
    clients: &BTreeMap<String, Arc<dyn AgentClient>>,
    query: Query,
    params: Value,
) -> Result<ReplyScope, ErrorCode> {
    let (cwd, selected, if_none_match, refresh) = match query {
        Query::Available | Query::KnownAvailable => {
            crate::rpc::agent_execution::only(&params, &[])?;
            (None, None, None, false)
        }
        Query::Snapshot => {
            let request: SnapshotRequest = decode(params)?;
            (request.cwd, None, request.if_none_match, false)
        }
        Query::RefreshSnapshot => {
            let request: RefreshRequest = decode(params)?;
            (request.cwd, request.providers, None, true)
        }
        Query::Models | Query::Modes | Query::Features => {
            let request: ListRequest = decode(params)?;
            (request.cwd, Some(vec![request.provider]), None, false)
        }
    };
    if selected.as_ref().is_some_and(|providers| {
        providers.len() > 32
            || providers
                .iter()
                .any(|provider| !clients.contains_key(provider))
    }) {
        return Err(ErrorCode::UnsupportedCapability);
    }
    Ok(ReplyScope {
        key: scope::key(cwd.as_deref())?,
        selected,
        if_none_match,
        refresh,
    })
}

async fn discover(client: &dyn AgentClient, cwd: &str) -> Entry {
    // A snapshot refresh is the explicit signal that cached discovery data may be stale.
    client.refresh_discovery_cache(cwd);
    let available = client.is_available().await;
    let (status, error, details) = if matches!(available, Ok(true)) {
        match client.discover(cwd).await {
            Ok(details) => ("ready", None, details),
            Err(error @ AgentSessionError::SignInRequired) => {
                ("error", Some(error.to_string()), Details::default())
            }
            Err(_) => (
                "error",
                Some(guidance(
                    client.discovery_failure().await,
                    "Provider discovery failed",
                )),
                Details::default(),
            ),
        }
    } else if available.is_err() {
        (
            "error",
            Some("Provider availability check failed".to_owned()),
            Details::default(),
        )
    } else {
        (
            "unavailable",
            Some(guidance(
                client.diagnostic().await.ok(),
                "Provider executable is unavailable",
            )),
            Details::default(),
        )
    };
    let mut value = json!({"provider":client.provider(),"status":status,"enabled":true,"source":"builtin",
        "supportsSessionImport":client.supports_session_import(),
        "supportsSessionPreview":client.supports_session_preview(),
        "supportsPromptSuggestions":client.supports_prompt_suggestions(),
        "supportsLaunchCommand":client.supports_launch_command(),
        "botSession":client.bot_session_support(),
        "supportsRealtimeVoice":client.settings(&domain::agent_runtime::StoredAgentConfig::default())["capabilities"]["supportsRealtimeVoice"] == true,
        "models":details.models,"modes":details.modes,"fetchedAt":Utc::now().to_rfc3339()});
    if let Some(presentation) = client.catalog_presentation() {
        present(&mut value, presentation);
    }
    if let Some(error) = error {
        value["error"] = json!(error);
    }
    Entry {
        value,
        features: details.features,
        fetched: Some(Instant::now()),
        generation: 0,
        loading: None,
        refresh_again: false,
    }
}

/// An adapter's own guidance when it is displayable, else the host's `generic` message.
fn guidance(message: Option<String>, generic: &str) -> String {
    message
        .filter(|message| {
            !message.trim().is_empty() && message.len() <= 4096 && !message.contains('\0')
        })
        .unwrap_or_else(|| generic.to_owned())
}

/// Add an adapter's label, description and default mode to its discovered catalog entry.
fn present(entry: &mut Value, presentation: CatalogPresentation) {
    entry["label"] = json!(presentation.label);
    entry["description"] = json!(presentation.description);
    match presentation.default_mode {
        DefaultMode::Omitted => {}
        DefaultMode::Fixed(mode) => entry["defaultModeId"] = json!(mode),
        DefaultMode::Discovered => {
            entry["defaultModeId"] = entry["modes"]
                .as_array()
                .and_then(|modes| modes.iter().find(|mode| mode["isDefault"] == true))
                .map_or(Value::Null, |mode| mode["id"].clone());
        }
    }
}

#[cfg(test)]
mod tests;

/// A catalog read, decoded from its method by the worker's operation table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Query {
    /// `provider.available.list`: availability of every Provider.
    Available,
    /// `internal.provider.availability`: availability from discovered entries, for host status.
    KnownAvailable,
    /// `provider.models.list`: one Provider's selectable models.
    Models,
    /// `provider.modes.list`: one Provider's modes.
    Modes,
    /// `provider.features.list`: one Provider's features, or a draft configuration's.
    Features,
    /// `provider.snapshot.get`: the scope's snapshot, or only its hash when unchanged.
    Snapshot,
    /// `provider.snapshot.refresh`: rediscover and publish the scope's snapshot.
    RefreshSnapshot,
}

struct ReplyScope {
    key: Option<String>,
    selected: Option<Vec<String>>,
    if_none_match: Option<String>,
    refresh: bool,
}

fn response(
    snapshot: &Snapshot,
    events: &SessionEvents,
    query: Query,
    scope: ReplyScope,
) -> Result<Value, ErrorCode> {
    let entries: Vec<_> = snapshot
        .entries
        .values()
        .map(|entry| entry.value.clone())
        .collect();
    let fetched_at = Utc::now().to_rfc3339();
    let field = match query {
        Query::Available | Query::KnownAvailable => {
            let providers: Vec<_> = entries.iter().map(|entry|json!({"provider":entry["provider"],"available":entry["status"]=="ready","error":entry.get("error")})).collect();
            return Ok(json!({"providers":providers,"error":null,"fetchedAt":fetched_at}));
        }
        Query::Snapshot | Query::RefreshSnapshot => {
            return snapshot_payload(snapshot, events, &entries, &fetched_at, scope);
        }
        Query::Models => "models",
        Query::Modes => "modes",
        Query::Features => "features",
    };
    let provider = scope
        .selected
        .as_ref()
        .and_then(|values| values.first())
        .ok_or(ErrorCode::InvalidMessage)?;
    let entry = snapshot
        .entries
        .get(provider)
        .ok_or(ErrorCode::UnsupportedCapability)?;
    let values = match query {
        Query::Features => json!(entry.features),
        Query::Models => json!(
            entry.value[field]
                .as_array()
                .ok_or(ErrorCode::AgentIo)?
                .iter()
                .filter(|model| model.get("isSelectable") != Some(&Value::Bool(false)))
                .collect::<Vec<_>>()
        ),
        Query::Modes
        | Query::Available
        | Query::KnownAvailable
        | Query::Snapshot
        | Query::RefreshSnapshot => entry.value[field].clone(),
    };
    crate::rpc::timeline::bounded(
        json!({"provider":provider,(field):values,"error":entry.value.get("error"),"fetchedAt":entry.value["fetchedAt"]}),
    )
}

/// The scope's whole snapshot, or only its hash when it matches `If-None-Match`; a refresh
/// publishes the snapshot to subscribers and acknowledges the request.
fn snapshot_payload(
    snapshot: &Snapshot,
    events: &SessionEvents,
    entries: &[Value],
    fetched_at: &str,
    scope: ReplyScope,
) -> Result<Value, ErrorCode> {
    let ReplyScope {
        key,
        if_none_match,
        refresh,
        ..
    } = scope;
    let hashable: Vec<_> = entries
        .iter()
        .map(|entry| {
            let mut entry = entry.clone();
            if let Some(object) = entry.as_object_mut() {
                object.remove("fetchedAt");
            }
            entry
        })
        .collect();
    let bytes = serde_json::to_vec(&hashable).map_err(|_| ErrorCode::AgentIo)?;
    let hash = format!("{:x}", Sha256::digest(bytes));
    let refreshing: Vec<_> = snapshot
        .entries
        .iter()
        .filter(|(_, entry)| entry.loading.is_some())
        .map(|(provider, _)| provider.as_str())
        .collect();
    let mut payload = json!({"entries":entries,"snapshotHash":hash,"generatedAt":fetched_at,
        "generation":snapshot.epoch,"revision":snapshot.revision,"refreshing":refreshing});
    if let Some(key) = key {
        payload["cwd"] = json!(key);
    }
    if refresh {
        events.publish(SessionEventKind::ProvidersSnapshot, &payload);
        return Ok(
            json!({"acknowledged":true,"generation":snapshot.epoch,"revision":snapshot.revision}),
        );
    }
    let unchanged = if_none_match.as_deref() == Some(&hash);
    payload["notModified"] = json!(unchanged);
    if unchanged {
        payload["entries"] = json!([]);
    }
    crate::rpc::timeline::bounded(payload)
}
