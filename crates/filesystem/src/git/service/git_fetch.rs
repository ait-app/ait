//! Repository-wide remote refreshes owned by active workspace directory observations, and
//! local checkout status reads after Agent turns end or the Workspace runtime cache reports a
//! change.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use domain::agent_runtime::registry::AgentRuntimeRegistry;
use domain::session::protocol::SessionEventKind;
use model::Runtime;
use model::session::SessionEvents;
use model::workspace::git::{WorkspaceGitObservation, WorkspaceGitObserver};
use tokio::sync::{Notify, Semaphore};
use tokio::task::JoinHandle;
use tokio::time::MissedTickBehavior;
use tokio_util::sync::CancellationToken;

use crate::git::ports::git_fetch::{GitFetchError, GitFetchRuntime};

pub mod changes;
mod local_status;

const FETCH_INTERVAL: Duration = Duration::from_secs(180);

/// Background remote refresh capability; adapters perform blocking Git work outside the reactor.
#[derive(Debug)]
pub struct GitFetch {
    backend: Arc<dyn GitFetchRuntime>,
    agents: Option<Arc<dyn AgentRuntimeRegistry>>,
    changes: Option<changes::CheckoutChanges>,
}

/// Publishes checkout status snapshots, suppressing any that repeat what was last published for
/// the same path, whichever background read produced it.
#[derive(Debug, Clone)]
struct StatusPublisher {
    events: SessionEvents,
    published: Arc<Mutex<BTreeMap<String, Published>>>,
    reads: Arc<AtomicU64>,
}

/// What clients were last told about one path.
#[derive(Debug, Default)]
struct Published {
    /// The number of the read that produced `status`.
    read: u64,
    status: serde_json::Value,
    pull_request: Option<serde_json::Value>,
}

#[derive(Debug, Default)]
struct Observers {
    paths: RwLock<BTreeMap<u64, BTreeSet<String>>>,
    changed: Notify,
    next_id: AtomicU64,
}

#[derive(Debug)]
struct Source(Arc<Observers>);

#[derive(Debug)]
struct Observation {
    id: u64,
    observers: Arc<Observers>,
}

struct Worker {
    paths: Arc<RwLock<BTreeSet<String>>>,
    cancellation: CancellationToken,
    task: JoinHandle<()>,
}

struct Resources {
    backend: Arc<dyn GitFetchRuntime>,
    runtime: Arc<Runtime>,
    publisher: StatusPublisher,
    jobs: Arc<Semaphore>,
}

impl GitFetch {
    /// Compose a background fetch service with an independently shared Git adapter.
    #[must_use]
    pub fn new(backend: Arc<dyn GitFetchRuntime>) -> Self {
        Self {
            backend,
            agents: None,
            changes: None,
        }
    }

    /// Also read the local status of an Agent's checkout when one of its turns ends, at most
    /// once a minute per checkout, resolving each Agent's directory through `agents`.
    #[must_use]
    pub fn with_agent_turns(mut self, agents: Arc<dyn AgentRuntimeRegistry>) -> Self {
        self.agents = Some(agents);
        self
    }

    /// Also read the local status of each checkout reported through `changes`: at once for a
    /// reported pull request, which is published with it, and otherwise a few seconds after the
    /// read before it at the latest.
    #[must_use]
    pub fn with_checkout_changes(mut self, changes: changes::CheckoutChanges) -> Self {
        self.changes = Some(changes);
        self
    }

    /// Start tracked observation coordination using the process cancellation and event bus.
    /// No repository is fetched until a directory subscription supplies active paths.
    #[must_use]
    pub fn start(
        self,
        runtime: &Arc<Runtime>,
        events: SessionEvents,
    ) -> Arc<dyn WorkspaceGitObserver> {
        let observers = Arc::new(Observers::default());
        let source = Arc::new(Source(observers.clone()));
        // Subscribe before admission so no turn that ends during start-up is missed.
        let sources = local_status::Sources {
            turns: self
                .agents
                .map(|agents| (events.subscribe_committed_attention(), agents)),
            changes: self.changes,
        };
        let publisher = StatusPublisher {
            events,
            published: Arc::default(),
            reads: Arc::default(),
        };
        let admission = runtime
            .admission
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !runtime.cancellation.is_cancelled() {
            if sources.turns.is_some() || sources.changes.is_some() {
                runtime.tasks.spawn(local_status::publish_on_request(
                    sources,
                    self.backend.clone(),
                    publisher.clone(),
                    runtime.cancellation.clone(),
                ));
            }
            runtime.tasks.spawn(coordinate(
                observers,
                self.backend,
                runtime.clone(),
                publisher,
            ));
        }
        drop(admission);
        source
    }
}

impl StatusPublisher {
    /// Number a status read that is about to start. The fetch workers and the local status
    /// task read the same checkouts concurrently, and a read that started earlier must not
    /// publish over a later one.
    fn begin(&self) -> u64 {
        self.reads.fetch_add(1, Ordering::Relaxed) + 1
    }

    /// Publish what read number `read` found for `path`, unless it repeats what was last
    /// published for it.
    ///
    /// `status` is None when the read failed; like a status older than the published one, it
    /// is dropped. `pull_request` is nested as `prStatus` when it differs from the last one
    /// published, over the newest status known; without one, clients keep the last they saw.
    fn publish(
        &self,
        path: String,
        read: u64,
        status: Option<serde_json::Value>,
        pull_request: Option<serde_json::Value>,
    ) {
        let mut published = self
            .published
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let last = published.entry(path).or_default();
        let mut changed = false;
        if let Some(status) = status.filter(|_| read >= last.read) {
            changed = last.status != status;
            last.status = status;
            last.read = read;
        }
        let pull_request = pull_request.filter(|read| last.pull_request.as_ref() != Some(read));
        // Without any status there is nothing to carry a pull request.
        if last.status.is_null() || !(changed || pull_request.is_some()) {
            return;
        }
        let Some(pull_request) = pull_request else {
            self.events
                .publish(SessionEventKind::CheckoutStatus, &last.status);
            return;
        };
        let mut event = last.status.clone();
        if let Some(fields) = event.as_object_mut() {
            fields.insert("prStatus".to_owned(), pull_request.clone());
        }
        self.events
            .publish(SessionEventKind::CheckoutStatus, &event);
        last.pull_request = Some(pull_request);
    }

    /// Forget `path`, so its next snapshot is published even when unchanged.
    fn forget(&self, path: &str) {
        self.published
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(path);
    }
}

/// The status event payload for `path`, or None when its status cannot be read.
fn status_snapshot(backend: &dyn GitFetchRuntime, path: &str) -> Option<serde_json::Value> {
    let status = backend.status(path).ok()?;
    serde_json::to_value(crate::git::rpc::protocol_status(path, Ok(status))).ok()
}

impl WorkspaceGitObserver for Source {
    fn observe(&self) -> Box<dyn WorkspaceGitObservation> {
        Box::new(Observation {
            id: self.0.next_id.fetch_add(1, Ordering::Relaxed),
            observers: self.0.clone(),
        })
    }
}

impl WorkspaceGitObservation for Observation {
    fn set_paths(&mut self, paths: &[String]) {
        let next = paths.iter().cloned().collect();
        let mut observers = self
            .observers
            .paths
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if observers.get(&self.id) != Some(&next) {
            observers.insert(self.id, next);
            self.observers.changed.notify_one();
        }
    }
}

impl Drop for Observation {
    fn drop(&mut self) {
        self.observers
            .paths
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&self.id);
        self.observers.changed.notify_one();
    }
}

fn active_paths(observers: &Observers) -> BTreeSet<String> {
    observers
        .paths
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .values()
        .flatten()
        .cloned()
        .collect()
}

async fn coordinate(
    observers: Arc<Observers>,
    backend: Arc<dyn GitFetchRuntime>,
    runtime: Arc<Runtime>,
    publisher: StatusPublisher,
) {
    let resources = Resources {
        backend: backend.clone(),
        runtime: runtime.clone(),
        publisher,
        jobs: Arc::new(Semaphore::new(2)),
    };
    let mut repositories = BTreeMap::new();
    let mut workers = BTreeMap::<PathBuf, Worker>::new();
    let mut discovery =
        tokio::time::interval_at(tokio::time::Instant::now() + FETCH_INTERVAL, FETCH_INTERVAL);
    discovery.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        let rediscover = tokio::select! {
            biased;
            () = runtime.cancellation.cancelled() => break,
            () = observers.changed.notified() => false,
            _ = discovery.tick() => true,
        };
        let paths = active_paths(&observers);
        if rediscover {
            repositories.clear();
        }
        repositories.retain(|path, _| paths.contains(path));
        let missing: Vec<_> = paths
            .difference(&repositories.keys().cloned().collect())
            .cloned()
            .collect();
        let read_backend = backend.clone();
        let cancellation = runtime.cancellation.clone();
        let resolved = if missing.is_empty() {
            BTreeMap::new()
        } else {
            tokio::task::spawn_blocking(move || {
                missing
                    .into_iter()
                    .take_while(|_| !cancellation.is_cancelled())
                    .map(|path| {
                        let repository = read_backend.repository(&path).unwrap_or_else(|error| {
                            tracing::warn!(%error, "Background Git discovery failed");
                            None
                        });
                        (path, repository)
                    })
                    .collect::<BTreeMap<_, _>>()
            })
            .await
            .unwrap_or_default()
        };
        repositories.extend(resolved);
        if runtime.cancellation.is_cancelled() {
            break;
        }
        // Recheck interest after blocking discovery; a disconnected/archived path must not start.
        let active = active_paths(&observers);
        let mut desired = BTreeMap::<PathBuf, BTreeSet<String>>::new();
        for (path, repository) in &repositories {
            if active.contains(path)
                && let Some(repository) = repository
            {
                desired
                    .entry(repository.clone())
                    .or_default()
                    .insert(path.clone());
            }
        }
        reconcile(&mut workers, desired, &resources).await;
    }
    for worker in workers.into_values() {
        worker.cancellation.cancel();
        let _ = worker.task.await;
    }
}

async fn reconcile(
    workers: &mut BTreeMap<PathBuf, Worker>,
    desired: BTreeMap<PathBuf, BTreeSet<String>>,
    resources: &Resources,
) {
    let removed: Vec<_> = workers
        .keys()
        .filter(|repository| !desired.contains_key(*repository))
        .cloned()
        .collect();
    for repository in removed {
        if let Some(worker) = workers.remove(&repository) {
            worker.cancellation.cancel();
            // Retire the previous worker before the same repository can be re-observed.
            let _ = worker.task.await;
        }
    }
    for (repository, paths) in desired {
        if let Some(worker) = workers.get_mut(&repository) {
            *worker
                .paths
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = paths;
            continue;
        }
        let admission = resources
            .runtime
            .admission
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if resources.runtime.cancellation.is_cancelled() {
            break;
        }
        let paths = Arc::new(RwLock::new(paths));
        let cancellation = resources.runtime.cancellation.child_token();
        let task = resources.runtime.tasks.spawn(fetch_repository(
            paths.clone(),
            resources.backend.clone(),
            cancellation.clone(),
            resources.publisher.clone(),
            resources.jobs.clone(),
        ));
        workers.insert(
            repository,
            Worker {
                paths,
                cancellation,
                task,
            },
        );
        drop(admission);
    }
}

async fn fetch_repository(
    paths: Arc<RwLock<BTreeSet<String>>>,
    backend: Arc<dyn GitFetchRuntime>,
    cancellation: CancellationToken,
    publisher: StatusPublisher,
    jobs: Arc<Semaphore>,
) {
    let mut interval = tokio::time::interval(FETCH_INTERVAL);
    interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut previous = BTreeSet::<String>::new();
    loop {
        tokio::select! {
            biased;
            () = cancellation.cancelled() => break,
            _ = interval.tick() => {},
        }
        let permit = tokio::select! {
            biased;
            () = cancellation.cancelled() => break,
            permit = jobs.clone().acquire_owned() => match permit {
                Ok(permit) => permit,
                Err(_) => break,
            },
        };
        let read_paths = paths.clone();
        let read_backend = backend.clone();
        let read_cancel = cancellation.clone();
        let reads = publisher.clone();
        let snapshots = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            fetch_snapshots(&read_paths, read_backend.as_ref(), &reads, &read_cancel)
        })
        .await;
        if cancellation.is_cancelled() {
            break;
        }
        if let Ok(snapshots) = snapshots {
            // A path that left this worker or failed to read is republished once it returns.
            for path in previous
                .iter()
                .filter(|path| !snapshots.contains_key(path.as_str()))
            {
                publisher.forget(path);
            }
            previous = snapshots.keys().cloned().collect();
            for (path, (read, snapshot)) in snapshots {
                publisher.publish(path, read, Some(snapshot), None);
            }
        }
    }
}

/// Fetch the repository, then read the status of each observed path, numbered by `publisher`.
fn fetch_snapshots(
    paths: &RwLock<BTreeSet<String>>,
    backend: &dyn GitFetchRuntime,
    publisher: &StatusPublisher,
    cancellation: &CancellationToken,
) -> BTreeMap<String, (u64, serde_json::Value)> {
    let cwd = paths
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .first()
        .cloned();
    let Some(cwd) = cwd else {
        return BTreeMap::new();
    };
    if let Err(error) = backend.fetch(&cwd, cancellation) {
        if error == GitFetchError::Cancelled {
            return BTreeMap::new();
        }
        tracing::warn!(%error, "Background Git fetch failed; retrying on the next interval");
    }
    let observed = paths
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    observed
        .into_iter()
        .take_while(|_| !cancellation.is_cancelled())
        .filter_map(|path| {
            let read = publisher.begin();
            status_snapshot(backend, &path).map(|snapshot| (path, (read, snapshot)))
        })
        .collect()
}

#[cfg(test)]
mod tests;
