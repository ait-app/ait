//! Bounded, demand-driven cache of Workspace Git and Forge presentation facts.

use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use domain::workspace::runtime::{WorkspaceForgeSnapshot, WorkspaceRuntimeSnapshot};
use model::workspace::runtime::WorkspaceRuntimeSource;

use crate::forge::ports::{ForgeRuntime, PullRequestStatusRead};
use crate::git::ports::summary::{CheckoutIdentity, SummaryRuntime};
use crate::git::service::git_fetch::changes::CheckoutChanges;

mod forge;
mod reads;
mod status;
mod watch;

const CACHE_CAPACITY: usize = 1024;
const READ_CONCURRENCY: usize = 2;
/// Unwatched local checkouts refresh quickly while they change and back off while idle.
const GIT_REFRESH: Refresh = Refresh {
    base: Duration::from_secs(2),
    max: Duration::from_secs(30),
};
/// Watched checkouts refresh after file events; polling only guards against missed events.
const WATCHED_GIT_REFRESH: Refresh = Refresh {
    base: GIT_REFRESH.base,
    max: Duration::from_secs(300),
};
/// Forge reads use the network, so idle pull requests are polled least often.
const FORGE_REFRESH: Refresh = Refresh {
    base: Duration::from_secs(30),
    max: Duration::from_secs(120),
};

/// Checkout facts shared across directory clones and physical client connections.
///
/// Reads return immediately. Only directories requested by a live list/update reader refresh;
/// Git and Forge have separate admission limits, so a slow remote cannot block local facts.
#[derive(Debug, Clone)]
pub struct WorkspaceRuntime {
    inner: Arc<Inner>,
}

/// One checkout observation and the optional lease for later GitHub invalidations.
#[derive(Debug)]
pub struct FollowStatus {
    /// Current status using the checkout PR response schema.
    pub status: serde_json::Value,
    /// Each new value marks the earliest read that can reflect the latest event.
    /// Dropping the receiver releases this checkout's interest in the listener.
    pub changes: Option<tokio::sync::watch::Receiver<Instant>>,
}

#[derive(Debug)]
struct Inner {
    git: Box<dyn SummaryRuntime>,
    forge: Box<dyn ForgeRuntime + Sync>,
    cache: Mutex<BTreeMap<PathBuf, Entry>>,
    git_reads: Arc<AtomicUsize>,
    forge_reads: Arc<AtomicUsize>,
    git_jobs: Mutex<VecDeque<reads::Job>>,
    forge_jobs: Mutex<VecDeque<reads::Job>>,
    git_refresh: Refresh,
    watched_git_refresh: Refresh,
    forge_refresh: Refresh,
    changes: Option<model::changes::Changes>,
    checkout_changes: Option<CheckoutChanges>,
    #[cfg(target_os = "macos")]
    watch: watch::Watch,
}

impl Inner {
    /// Git refresh policy for `entry`, relaxed once file events cover it.
    fn git_refresh(&self, entry: &Entry) -> Refresh {
        if entry.watched {
            self.watched_git_refresh
        } else {
            self.git_refresh
        }
    }
}

/// Exponential refresh backoff: each read that leaves the cached value unchanged doubles the
/// interval from `base` up to `max`, and any change returns it to `base`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Refresh {
    base: Duration,
    max: Duration,
}

impl Refresh {
    fn interval(self, unchanged: u32) -> Duration {
        self.base
            .saturating_mul(2_u32.saturating_pow(unchanged))
            .min(self.max)
    }
}

#[derive(Debug)]
struct Entry {
    /// The directory as its latest reader spelled it, which is how clients address it.
    requested: String,
    value: WorkspaceRuntimeSnapshot,
    head: Option<String>,
    /// Base branch of the latest Git read. Checkout status reports it, the published Git facts
    /// do not.
    base_ref: Option<String>,
    /// Commit of the current branch on `origin` in the latest Git read, which a push or a fetch
    /// moves.
    tracking_head: Option<String>,
    /// A foreground RPC can discover a new identity before the next Git summary arrives.
    forge_identity: CheckoutIdentity,
    /// Only the current read may commit. Queued work and panel loads can share it.
    flight: Option<status::Flight>,
    /// Time and full result of the latest success, independent of the background schedule.
    pull_request: Option<(Instant, Arc<PullRequestStatusRead>)>,
    /// A Forge read of this entry has completed, so a read that differs is a change.
    forge_seen: bool,
    git_read: ReadState,
    forge_read: ReadState,
    accessed_at: Instant,
    /// Watched paths learned from the latest Git read.
    roots: Option<watch::WatchRoots>,
    /// File events currently cover every root.
    watched: bool,
}

#[derive(Debug, Default)]
struct ReadState {
    /// An event supersedes reads started before it, even if they finished afterwards.
    started_at: Option<Instant>,
    completed_at: Option<Instant>,
    running: bool,
    /// Consecutive completed reads that left the cached value unchanged.
    unchanged: u32,
    /// News arrived since the latest read started: a file event for a Git read, a moved
    /// tracking ref for a Forge read.
    dirty: bool,
}

impl ReadState {
    /// Whether a read should start: never read, idle past its backoff, or dirty past `base`.
    fn due(&self, refresh: Refresh) -> bool {
        !self.running
            && self.completed_at.is_none_or(|last| {
                let elapsed = last.elapsed();
                elapsed >= refresh.interval(self.unchanged)
                    || (self.dirty && elapsed >= refresh.base)
            })
    }

    /// Admit a read; events arriving while it runs mark the state dirty again.
    fn start(&mut self) {
        self.started_at = Some(Instant::now());
        self.running = true;
        self.dirty = false;
    }

    /// Release an admitted read that never ran, keeping it due for the next reader.
    fn abandon(&mut self) {
        self.running = false;
        self.dirty = true;
    }

    /// Expect news the backoff would sit out: the next read is due once the base interval has
    /// passed since the latest one, and the reads after it back off from the base again.
    fn hasten(&mut self) {
        self.dirty = true;
        self.unchanged = 0;
    }

    /// Record a completed read; `changed` resets the backoff, otherwise it grows.
    fn finish(&mut self, changed: bool) {
        self.running = false;
        self.completed_at = Some(Instant::now());
        self.unchanged = if changed {
            0
        } else {
            self.unchanged.saturating_add(1)
        };
    }
}

#[derive(Debug)]
struct Permit(Arc<AtomicUsize>);

impl Permit {
    fn acquire(reads: &Arc<AtomicUsize>) -> Option<Self> {
        reads
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |count| {
                (count < READ_CONCURRENCY).then_some(count + 1)
            })
            .ok()
            .map(|_| Self(reads.clone()))
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

impl WorkspaceRuntime {
    /// Compose cached observations over the Git summary and Forge ports.
    ///
    /// `git` supplies bounded checkout reads; `forge` reads the current pull request. The
    /// composition root chooses the adapters, normally the same ones explicit Git/PR requests
    /// use. No reads start until a Workspace directory snapshot requests a checkout.
    #[must_use]
    pub fn new(git: Box<dyn SummaryRuntime>, forge: Box<dyn ForgeRuntime + Sync>) -> Self {
        Self {
            inner: Arc::new(Inner {
                git,
                forge,
                cache: Mutex::default(),
                git_reads: Arc::default(),
                forge_reads: Arc::default(),
                git_jobs: Mutex::default(),
                forge_jobs: Mutex::default(),
                git_refresh: GIT_REFRESH,
                watched_git_refresh: WATCHED_GIT_REFRESH,
                forge_refresh: FORGE_REFRESH,
                changes: None,
                checkout_changes: None,
                #[cfg(target_os = "macos")]
                watch: watch::Watch::default(),
            }),
        }
    }

    /// Wake Workspace directory observers when a background read completes.
    ///
    /// # Panics
    /// Panics if the runtime has already been cloned before composition completes.
    #[must_use]
    pub fn with_changes(mut self, changes: model::changes::Changes) -> Self {
        Arc::get_mut(&mut self.inner)
            .expect("new Workspace runtime has one owner")
            .changes = Some(changes);
        self
    }

    /// Report checkouts whose Git facts or pull request changed to the checkout status
    /// publisher, so the Git controls of connected clients follow the cache.
    ///
    /// # Panics
    /// Panics if the runtime has already been cloned before composition completes.
    #[must_use]
    pub fn with_checkout_changes(mut self, changes: CheckoutChanges) -> Self {
        Arc::get_mut(&mut self.inner)
            .expect("new Workspace runtime has one owner")
            .checkout_changes = Some(changes);
        self
    }
}

impl Entry {
    fn git_matches_forge(&self) -> bool {
        let git = self.value.git.as_ref();
        self.forge_identity.head == self.head
            && self.forge_identity.branch.as_ref() == git.and_then(|g| g.current_branch.as_ref())
            && self.forge_identity.remote.as_ref() == git.and_then(|g| g.remote_url.as_ref())
    }

    fn set_forge_identity(&mut self, identity: CheckoutIdentity) {
        if self.forge_identity != identity {
            self.forge_identity = identity;
            self.flight = None;
            self.forge_read = ReadState::default();
            self.pull_request = None;
            self.value.forge = None;
        }
    }

    fn start_forge(&mut self) -> status::Flight {
        self.forge_read.start();
        let flight = status::Flight::default();
        self.flight = Some(flight.clone());
        flight
    }
}

impl WorkspaceRuntime {
    /// Admit both directory and panel readers to the same bounded cache. No I/O in `visit`.
    fn with_entry<T>(
        &self,
        cwd: &Path,
        requested: &str,
        visit: impl FnOnce(&mut Entry) -> T,
    ) -> Option<T> {
        let mut cache = self
            .inner
            .cache
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut evicted = false;
        if !cache.contains_key(cwd) && cache.len() >= CACHE_CAPACITY {
            let oldest = cache
                .iter()
                .filter(|(_, entry)| !entry.git_read.running && !entry.forge_read.running)
                .min_by_key(|(_, entry)| entry.accessed_at)
                .map(|(cwd, _)| cwd.clone())?;
            evicted = cache
                .remove(&oldest)
                .is_some_and(|entry| entry.roots.is_some());
        }
        let entry = cache.entry(cwd.to_path_buf()).or_insert_with(|| Entry {
            requested: requested.to_owned(),
            value: WorkspaceRuntimeSnapshot::default(),
            head: None,
            base_ref: None,
            tracking_head: None,
            forge_identity: CheckoutIdentity::default(),
            flight: None,
            pull_request: None,
            forge_seen: false,
            git_read: ReadState::default(),
            forge_read: ReadState::default(),
            accessed_at: Instant::now(),
            roots: None,
            watched: false,
        });
        entry.accessed_at = Instant::now();
        let result = visit(entry);
        drop(cache);
        if evicted {
            watch::sync(&self.inner);
        }
        Some(result)
    }
}

impl WorkspaceRuntimeSource for WorkspaceRuntime {
    fn snapshot(&self, requested: &str) -> WorkspaceRuntimeSnapshot {
        let cwd = std::fs::canonicalize(requested).unwrap_or_else(|_| PathBuf::from(requested));
        let admitted = self.with_entry(&cwd, requested, |entry| {
            if entry.requested != requested {
                requested.clone_into(&mut entry.requested);
            }
            let git_due = entry.git_read.due(self.inner.git_refresh(entry));
            if git_due {
                entry.git_read.start();
            }
            // Never pair a new panel result with the previous branch in the directory.
            let mut snapshot = entry.value.clone();
            let mut flight = None;
            if !entry.git_matches_forge() {
                snapshot.forge = None;
            } else if entry.forge_identity.remote.is_some() {
                if entry.forge_read.due(self.inner.forge_refresh) {
                    flight = Some(entry.start_forge());
                }
            } else if entry.git_read.completed_at.is_some() {
                snapshot.forge = Some(WorkspaceForgeSnapshot::default());
            }
            (snapshot, git_due, flight)
        });
        let Some((snapshot, git_due, flight)) = admitted else {
            return WorkspaceRuntimeSnapshot::default();
        };
        if git_due {
            reads::enqueue(&self.inner, reads::Job::Git(cwd.clone()));
        }
        if let Some(flight) = flight {
            reads::enqueue(&self.inner, reads::Job::Forge(cwd, flight));
        }
        snapshot
    }
}

#[cfg(test)]
mod tests;
