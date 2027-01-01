use super::{AgentClient, SessionEvents, Value, json, watch};
use super::{Arc, BTreeMap, CancellationToken, Duration, ErrorCode, Instant, Semaphore};
use super::{Cache, Catalog, Entry, Snapshot, discover, disk, response, scope};

#[derive(Clone, Copy)]
pub(super) struct Scope<'a> {
    pub(super) key: &'a Option<String>,
    pub(super) cwd: &'a str,
    pub(super) providers: &'a [String],
    pub(super) refresh: bool,
    /// Keep any discovered entry however old. Clients poll snapshots while discovery runs,
    /// so an age-based rediscovery there would restart work that is merely slow elsewhere;
    /// staleness is refreshed explicitly instead.
    pub(super) reuse: bool,
    /// Answer with what an entry already holds. Its rediscovery still starts by age, but only
    /// an entry with no answer yet (`loading`) is waited for or reported as busy.
    pub(super) known: bool,
}

/// One Provider in one directory scope, with what its discovery needs.
#[derive(Clone)]
struct Target {
    key: Option<String>,
    provider: String,
    cwd: String,
    client: Arc<dyn AgentClient>,
    limit: Arc<Semaphore>,
}

struct Load {
    target: Target,
    cancellation: CancellationToken,
    generation: u64,
    completion: watch::Sender<bool>,
    _pending: tokio::sync::OwnedSemaphorePermit,
    queued: Instant,
}

/// Discoveries [`Catalog::start`] joined or began that the caller waits for, and whether the
/// pending bound skipped any of them.
pub(super) struct Started {
    pub(super) waits: Vec<watch::Receiver<bool>>,
    /// Some awaited discovery could not start; its entry keeps its current value until a
    /// later read.
    pub(super) busy: bool,
}

impl Catalog {
    pub(super) fn start(
        &self,
        clients: &BTreeMap<String, Arc<dyn AgentClient>>,
        events: &SessionEvents,
        scope: Scope<'_>,
    ) -> Result<Started, ErrorCode> {
        let mut cache = self.cache.lock().map_err(|_| ErrorCode::AgentIo)?;
        prepare(&mut cache, scope.key.as_ref(), clients, &self.cancellation);
        let mut waits = Vec::with_capacity(scope.providers.len());
        let mut busy = false;
        for provider in scope.providers {
            let limit = cache
                .limits
                .entry(provider.clone())
                .or_insert_with(|| Arc::new(Semaphore::new(4)))
                .clone();
            cache.generation += 1;
            let generation = cache.generation;
            let snapshot = cache
                .snapshots
                .get_mut(scope.key)
                .ok_or(ErrorCode::AgentIo)?;
            let entry = snapshot
                .entries
                .get_mut(provider)
                .ok_or(ErrorCode::UnsupportedCapability)?;
            let answered = scope.known && entry.value["status"] != "loading";
            if let Some(wait) = &entry.loading {
                entry.refresh_again |= scope.refresh;
                if !answered {
                    waits.push(wait.clone());
                }
                continue;
            }
            if !scope.refresh
                && entry
                    .fetched
                    .is_some_and(|at| scope.reuse || at.elapsed() < Duration::from_secs(60))
            {
                continue;
            }
            let target = Target {
                key: scope.key.clone(),
                provider: provider.clone(),
                cwd: scope.cwd.to_owned(),
                client: clients
                    .get(provider)
                    .ok_or(ErrorCode::UnsupportedCapability)?
                    .clone(),
                limit,
            };
            let wait = self.launch(snapshot, target, generation, events);
            if !answered {
                busy |= wait.is_none();
                waits.extend(wait);
            }
        }
        Ok(Started { waits, busy })
    }

    /// Start discovering `target` in its scope's `snapshot`; `None` when the pending bound is
    /// full or the snapshot does not hold the Provider.
    fn launch(
        &self,
        snapshot: &mut Snapshot,
        target: Target,
        generation: u64,
        events: &SessionEvents,
    ) -> Option<watch::Receiver<bool>> {
        let entry = snapshot.entries.get_mut(&target.provider)?;
        let pending = self.pending.clone().try_acquire_owned().ok()?;
        let (completion, wait) = watch::channel(false);
        entry.loading = Some(wait.clone());
        entry.generation = generation;
        snapshot.revision = generation;
        let load = Load {
            target,
            cancellation: snapshot.cancellation.child_token(),
            generation,
            completion,
            _pending: pending,
            queued: Instant::now(),
        };
        let catalog = self.clone();
        let events = events.clone();
        self.tasks.spawn(async move {
            run(catalog, load, events).await;
        });
        Some(wait)
    }

    /// Rediscover a Provider just found `available` in every scope that still reports it as
    /// unavailable. Availability belongs to the host, not to a directory, and snapshot reads
    /// never look again, so those scopes would miss a newly installed Provider until restart.
    /// A discovery `error` can be the directory's own and stays.
    fn spread_availability(&self, available: &Target, events: &SessionEvents) {
        let Ok(mut cache) = self.cache.lock() else {
            return;
        };
        let cache = &mut *cache;
        for (key, snapshot) in &mut cache.snapshots {
            let Some(entry) = snapshot.entries.get_mut(&available.provider) else {
                continue;
            };
            if entry.loading.is_some() || entry.value["status"] != "unavailable" {
                continue;
            }
            // When the pending bound is full, the scope's next read starts the discovery.
            entry.fetched = None;
            let Ok(cwd) = scope::discovery_cwd(key.as_deref()) else {
                continue;
            };
            let target = Target {
                key: key.clone(),
                cwd: cwd.into_owned(),
                ..available.clone()
            };
            cache.generation += 1;
            self.launch(snapshot, target, cache.generation, events);
        }
    }
}

fn prepare(
    cache: &mut Cache,
    key: Option<&String>,
    clients: &BTreeMap<String, Arc<dyn AgentClient>>,
    cancellation: &CancellationToken,
) {
    let key = key.cloned();
    if cache.snapshots.len() >= 16 && !cache.snapshots.contains_key(&key) {
        let oldest = cache
            .snapshots
            .iter()
            .min_by_key(|(_, snapshot)| snapshot.fetched)
            .map(|(key, _)| key.clone());
        if let Some(oldest) = oldest.and_then(|key| cache.snapshots.remove(&key)) {
            oldest.cancellation.cancel();
        }
    }
    if cache.snapshots.contains_key(&key) {
        return;
    }
    let entries = clients
        .iter()
        .map(|(provider, client)| {
            // This scope's own saved entry is the closest guess, then what another scope
            // discovered in this process, then the home scope's saved entry.
            let entry = disk::entry(cache.saved.get(&key), provider)
                .or_else(|| seed(&cache.snapshots, provider))
                .or_else(|| disk::entry(cache.saved.get(&None), provider))
                .map_or_else(
                    || initial(provider, client.as_ref()),
                    |value| borrowed(value, client.as_ref()),
                );
            (provider.clone(), entry)
        })
        .collect();
    let snapshot = Snapshot {
        entries,
        fetched: Instant::now(),
        cancellation: cancellation.child_token(),
        epoch: cache.epoch.clone(),
        revision: cache.generation,
    };
    cache.snapshots.insert(key, snapshot);
}

/// Borrow the home scope's discovered entry for `provider`, else the freshest one another
/// scope discovered, so a new scope answers with known models while it discovers its own.
fn seed<'a>(
    snapshots: &'a BTreeMap<Option<String>, Snapshot>,
    provider: &str,
) -> Option<&'a Value> {
    let (_, source) = snapshots
        .get(&None)
        .and_then(|home| discovered(home, provider))
        .or_else(|| {
            snapshots
                .values()
                .filter_map(|snapshot| discovered(snapshot, provider))
                .max_by_key(|(at, _)| *at)
        })?;
    Some(&source.value)
}

/// An entry that answers with `value` but is never marked fetched: the caller always starts
/// the scope's own discovery, and single-Provider queries wait for it.
///
/// Static adapter capabilities come from the running `client`, so an entry loaded from a disk
/// cache written by an older daemon immediately advertises the current binary's capabilities.
fn borrowed(value: &Value, client: &dyn AgentClient) -> Entry {
    let mut value = value.clone();
    if let Some(object) = value.as_object_mut() {
        object.insert(
            "supportsSessionImport".to_owned(),
            json!(client.supports_session_import()),
        );
        object.insert(
            "supportsSessionPreview".to_owned(),
            json!(client.supports_session_preview()),
        );
        object.insert(
            "supportsPromptSuggestions".to_owned(),
            json!(client.supports_prompt_suggestions()),
        );
        object.insert(
            "supportsLaunchCommand".to_owned(),
            json!(client.supports_launch_command()),
        );
        object.insert("botSession".to_owned(), json!(client.bot_session_support()));
    }
    Entry {
        value,
        features: Vec::new(),
        fetched: None,
        generation: 0,
        loading: None,
        refresh_again: false,
    }
}

/// The entry `snapshot` discovered for `provider`, with the time it was discovered.
/// Only a ready entry is lent: a failure in one scope says nothing about another.
fn discovered<'a>(snapshot: &'a Snapshot, provider: &str) -> Option<(Instant, &'a Entry)> {
    let entry = snapshot.entries.get(provider)?;
    entry
        .fetched
        .filter(|_| entry.value["status"] == "ready")
        .map(|at| (at, entry))
}

fn initial(provider: &str, client: &dyn AgentClient) -> Entry {
    Entry {
        value: json!({"provider":provider,"status":"loading","enabled":true,
            "source":"builtin","models":[],"modes":[],"botSession":client.bot_session_support(),
            "supportsPromptSuggestions":client.supports_prompt_suggestions(),
            "supportsLaunchCommand":client.supports_launch_command(),
            "fetchedAt":chrono::Utc::now().to_rfc3339()}),
        features: Vec::new(),
        fetched: None,
        generation: 0,
        loading: None,
        refresh_again: false,
    }
}

async fn run(catalog: Catalog, load: Load, events: SessionEvents) {
    let target = &load.target;
    let mut queued = load.queued;
    loop {
        let probe = async {
            let _provider = target.limit.acquire().await;
            let _global = catalog.budget.acquire().await;
            let queue_ms = queued.elapsed().as_millis();
            let started = Instant::now();
            // Only native work counts toward the deadline: a probe that waited behind other
            // scopes' discoveries has not failed.
            let result = tokio::time::timeout(
                target.client.discovery_timeout(),
                discover(target.client.as_ref(), &target.cwd),
            )
            .await;
            tracing::debug!(
                provider = target.provider,
                class = "catalog",
                queue_ms,
                native_ms = started.elapsed().as_millis(),
                active = 16 - catalog.budget.available_permits(),
                "provider.discovery.completed"
            );
            result
        };
        let result = tokio::select! {
            () = load.cancellation.cancelled() => break,
            result = probe => result,
        };
        let result = result.unwrap_or_else(|_| failure(&target.provider, target.client.as_ref()));
        let Some(Committed {
            snapshot,
            again,
            ready,
            save,
        }) = commit(&catalog, &load, result)
        else {
            break;
        };
        if let (Some(store), Some((sequence, bytes))) = (catalog.store.clone(), save) {
            let written = tokio::task::spawn_blocking(move || store.write(sequence, &bytes))
                .await
                .map_err(std::io::Error::other)
                .and_then(|written| written);
            if let Err(error) = written {
                tracing::warn!(%error, "provider.catalog.cache_write_failed");
            }
        }
        let _ = response(
            &snapshot,
            &events,
            super::Query::RefreshSnapshot,
            super::ReplyScope {
                key: target.key.clone(),
                selected: None,
                if_none_match: None,
                refresh: true,
            },
        );
        if ready {
            catalog.spread_availability(target, &events);
        }
        if !again {
            break;
        }
        queued = Instant::now();
    }
    load.completion.send_replace(true);
}

struct Committed {
    snapshot: Snapshot,
    again: bool,
    ready: bool,
    /// The catalog file's new contents and their sequence, when a ready entry changed them.
    save: Option<(u64, Vec<u8>)>,
}

fn commit(catalog: &Catalog, load: &Load, mut result: Entry) -> Option<Committed> {
    let mut cache = catalog.cache.lock().ok()?;
    cache.generation += 1;
    let revision = cache.generation;
    let snapshot = cache.snapshots.get_mut(&load.target.key)?;
    let current = snapshot.entries.get(&load.target.provider)?;
    if current.generation != load.generation || load.cancellation.is_cancelled() {
        return None;
    }
    let again = current.refresh_again;
    result.generation = load.generation;
    if again {
        result.loading.clone_from(&current.loading);
    }
    // Only a ready entry is saved: a failure keeps the last usable models on disk.
    let saved = (result.value["status"] == "ready").then(|| result.value.clone());
    snapshot
        .entries
        .insert(load.target.provider.clone(), result);
    snapshot.fetched = Instant::now();
    snapshot.revision = revision;
    let snapshot = snapshot.clone();
    let ready = saved.is_some();
    let save = match (catalog.store.is_some(), saved) {
        (true, Some(value)) => save(&mut cache, load, value),
        _ => None,
    };
    Some(Committed {
        snapshot,
        again,
        ready,
        save,
    })
}

/// Record a ready entry and encode the catalog file, unless it already held that content
/// (discovery time aside); the refreshed save time then reaches disk with the next change.
fn save(cache: &mut Cache, load: &Load, value: Value) -> Option<(u64, Vec<u8>)> {
    let unchanged = disk::entry(cache.saved.get(&load.target.key), &load.target.provider)
        .is_some_and(|saved| {
            let mut saved = saved.clone();
            saved["fetchedAt"] = value["fetchedAt"].clone();
            saved == value
        });
    disk::remember(
        &mut cache.saved,
        load.target.key.clone(),
        &load.target.provider,
        value,
    );
    if unchanged {
        return None;
    }
    cache.saves += 1;
    match disk::encode(&cache.saved) {
        Ok(bytes) => Some((cache.saves, bytes)),
        Err(error) => {
            tracing::warn!(%error, "provider.catalog.cache_encode_failed");
            None
        }
    }
}

fn failure(provider: &str, client: &dyn AgentClient) -> Entry {
    let mut entry = initial(provider, client);
    entry.value["status"] = Value::String("error".to_owned());
    entry.value["error"] = Value::String("Provider discovery timed out".to_owned());
    entry.fetched = Some(Instant::now());
    entry
}
