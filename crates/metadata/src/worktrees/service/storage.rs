//! Disk usage of unarchived Workspace directories, measured in the background on request, plus
//! on-demand shared pool compaction and health checks.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use model::Runtime;
use model::workspace::registry::WorkspaceRegistry;
use model::workspace::worktrees::{ManagedWorktrees, SharedWorkspaceStorage};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use crate::support::time::now_timestamp;
use crate::worktrees::ports::storage::{DirectoryMeter, DirectoryUsage, MeterError};
use crate::worktrees::protocol::storage::{
    CompactResponse, DoctorResponse, EntryStatus, ScanState, SharedPoolEntry, StorageEntry,
    StorageSnapshot,
};
use crate::worktrees::service::worktrees::{archive_removed_directory, same_path};

/// Directories one scan measures at the same time.
const CONCURRENT_WALKS: usize = 4;

/// Failure to start a storage scan or run a shared storage maintenance operation.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub(crate) enum StorageError {
    /// The Workspace registry could not be read.
    #[error("workspace registry operation failed")]
    Registry,
    /// The daemon stopped accepting background work.
    #[error("server is draining")]
    Draining,
    /// Compacting or checking a shared pool failed.
    #[error("storage maintenance failed: {0}")]
    Maintenance(String),
}

/// Workspace storage scan, at most one at a time, with its last result kept in memory.
///
/// It reads the registry and the ownership of each directory through adapters of its own, so
/// neither starting nor running a scan waits for the managed worktree service.
#[derive(Debug)]
pub struct WorkspaceStorage {
    workspaces: Box<dyn WorkspaceRegistry>,
    managed: Box<dyn ManagedWorktrees>,
    meter: Arc<dyn DirectoryMeter>,
    shared_storage: Option<Arc<dyn SharedWorkspaceStorage>>,
    progress: Arc<watch::Sender<Progress>>,
    /// Serializes on-demand shared pool compaction so concurrent requests do not race.
    compaction: Mutex<()>,
}

/// Published scan result and the walkers still working on it.
#[derive(Debug, Default)]
struct Progress {
    snapshot: StorageSnapshot,
    walkers: usize,
}

impl WorkspaceStorage {
    /// Compose the scan from the shared Workspace registry and local adapters.
    ///
    /// # Arguments
    /// * `workspaces` - Registry whose unarchived Workspaces are measured.
    /// * `managed` - Decides which directories an archive deletes.
    /// * `meter` - Measures one directory on a blocking thread.
    #[must_use]
    pub fn new(
        workspaces: Box<dyn WorkspaceRegistry>,
        managed: Box<dyn ManagedWorktrees>,
        meter: Arc<dyn DirectoryMeter>,
    ) -> Self {
        Self {
            workspaces,
            managed,
            meter,
            shared_storage: None,
            progress: Arc::new(watch::Sender::new(Progress::default())),
            compaction: Mutex::new(()),
        }
    }

    /// Attach a shared storage adapter for pool summaries, compaction, and health checks.
    #[must_use]
    pub fn with_shared_storage(mut self, shared_storage: Arc<dyn SharedWorkspaceStorage>) -> Self {
        self.shared_storage = Some(shared_storage);
        self
    }

    /// Copy the running scan, or the last one, without starting anything.
    pub(crate) fn snapshot(&self) -> StorageSnapshot {
        self.progress.borrow().snapshot.clone()
    }

    /// Start a scan unless one is running, and return the running scan.
    ///
    /// The registry is read here; directories are measured on blocking threads tracked by
    /// `runtime`, outside its short-job budget. Must be called inside a Tokio runtime.
    ///
    /// # Errors
    /// Returns [`StorageError::Registry`] when Workspaces cannot be listed and
    /// [`StorageError::Draining`] when `runtime` stopped admitting work.
    pub(crate) fn scan(&self, runtime: &Runtime) -> Result<StorageSnapshot, StorageError> {
        if self.is_scanning() {
            return Ok(self.snapshot());
        }
        let (entries, targets) = self.plan()?;
        let _admission = runtime
            .admission
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if runtime.cancellation.is_cancelled() {
            return Err(StorageError::Draining);
        }
        // Admission orders concurrent requests, so only the first of them starts its plan.
        if !self.is_scanning() {
            self.start(runtime, entries, targets);
        }
        Ok(self.snapshot())
    }

    /// Compact `pool` (or every shared pool when `None`) and refresh the cached pool summaries.
    ///
    /// # Errors
    /// Returns [`StorageError::Maintenance`] when compaction fails.
    pub(crate) fn compact(&self, pool: Option<&str>) -> Result<CompactResponse, StorageError> {
        let _guard = self
            .compaction
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(shared_storage) = &self.shared_storage else {
            return Ok(CompactResponse {
                outcomes: Vec::new(),
                shared_pools: Vec::new(),
            });
        };
        let outcomes = shared_storage
            .compact(pool)
            .map_err(|error| StorageError::Maintenance(error.to_string()))?
            .into_iter()
            .map(Into::into)
            .collect();
        let shared_pools = match shared_storage.pools() {
            Ok(pools) => {
                let entries: Vec<SharedPoolEntry> = pools.into_iter().map(Into::into).collect();
                self.progress.send_modify(|progress| {
                    progress.snapshot.shared_pools.clone_from(&entries);
                });
                entries
            }
            Err(error) => {
                tracing::warn!(
                    %error,
                    "could not refresh shared pool usage after compaction"
                );
                Vec::new()
            }
        };
        Ok(CompactResponse {
            outcomes,
            shared_pools,
        })
    }

    /// Run health checks on `pool` (or every shared pool when `None`).
    ///
    /// # Errors
    /// Returns [`StorageError::Maintenance`] when the pools cannot be listed.
    pub(crate) fn doctor(&self, pool: Option<&str>) -> Result<DoctorResponse, StorageError> {
        let Some(shared_storage) = &self.shared_storage else {
            return Ok(DoctorResponse {
                outcomes: Vec::new(),
            });
        };
        let outcomes = shared_storage
            .doctor(pool)
            .map_err(|error| StorageError::Maintenance(error.to_string()))?
            .into_iter()
            .map(Into::into)
            .collect();
        Ok(DoctorResponse { outcomes })
    }

    fn is_scanning(&self) -> bool {
        self.progress.borrow().snapshot.state == ScanState::Scanning
    }

    /// List what to measure: one pending entry per unarchived Workspace, and each distinct
    /// directory with the entries that report it.
    fn plan(&self) -> Result<(Vec<StorageEntry>, Vec<Target>), StorageError> {
        let records = self.workspaces.list().map_err(|_| StorageError::Registry)?;
        let mut entries: Vec<_> = records
            .iter()
            .filter(|workspace| !workspace.is_archived())
            .map(|workspace| StorageEntry {
                workspace_id: workspace.workspace_id.clone(),
                path: workspace
                    .worktree_root
                    .as_ref()
                    .unwrap_or(&workspace.cwd)
                    .clone(),
                reclaim_path: archive_removed_directory(&*self.managed, &records, workspace),
                status: EntryStatus::Pending,
                bytes: None,
                truncated: false,
                shared_pool: None,
            })
            .collect();
        self.unify_removed_directories(&mut entries);
        let mut targets: Vec<Target> = Vec::with_capacity(entries.len());
        let mut known = HashMap::with_capacity(entries.len());
        for (index, entry) in entries.iter().enumerate() {
            let target = *known.entry(entry.path.as_str()).or_insert_with(|| {
                targets.push(Target {
                    path: entry.path.clone(),
                    entries: Vec::with_capacity(1),
                });
                targets.len() - 1
            });
            targets[target].entries.push(index);
        }
        Ok((entries, targets))
    }

    /// Name each directory an archive deletes with one string throughout `entries`.
    ///
    /// Clients compare paths as text, but records and adapters may spell one directory
    /// differently. The first entry measuring a deleted directory decides: every other entry
    /// measuring it takes that `path`, and every entry deleting it that `reclaim_path`.
    fn unify_removed_directories(&self, entries: &mut [StorageEntry]) {
        let managed = &*self.managed;
        // Ownership spells a directory the same way for every Workspace, so it is the key.
        let mut spellings: HashMap<String, String> = HashMap::with_capacity(entries.len());
        for entry in entries.iter_mut() {
            // A Workspace that never deletes files may still be on another one's worktree.
            let removed = entry
                .reclaim_path
                .clone()
                .or_else(|| managed.owned(&entry.path).ok().map(|owned| owned.path));
            if let Some(removed) = removed
                && same_path(managed, &removed, &entry.path)
            {
                let spelling = spellings
                    .entry(removed)
                    .or_insert_with(|| entry.path.clone());
                entry.path.clone_from(spelling);
            }
        }
        for reclaim_path in entries
            .iter_mut()
            .filter_map(|entry| entry.reclaim_path.as_mut())
        {
            if let Some(spelling) = spellings.get(reclaim_path.as_str()) {
                reclaim_path.clone_from(spelling);
            }
        }
    }

    /// Publish the planned scan and start its walkers; the caller holds `runtime`'s admission.
    fn start(&self, runtime: &Runtime, entries: Vec<StorageEntry>, targets: Vec<Target>) {
        let directory_walkers = targets.len().min(CONCURRENT_WALKS);
        let pool_walker = usize::from(self.shared_storage.is_some());
        let walkers = directory_walkers + pool_walker;
        let mut snapshot = StorageSnapshot {
            state: ScanState::Scanning,
            started_at: Some(now_timestamp()),
            completed_at: None,
            entries,
            shared_pools: Vec::new(),
        };
        if walkers == 0 {
            snapshot.state = ScanState::Complete;
            snapshot.completed_at.clone_from(&snapshot.started_at);
        }
        self.progress.send_replace(Progress { snapshot, walkers });
        let walks = Arc::new(Walks {
            meter: self.meter.clone(),
            progress: self.progress.clone(),
            targets,
            next: AtomicUsize::new(0),
            cancellation: runtime.cancellation.clone(),
        });
        for _ in 0..directory_walkers {
            let walker = Walker(walks.clone());
            runtime.tasks.spawn_blocking(move || walker.run());
        }
        if let Some(shared_storage) = self.shared_storage.clone() {
            let walker = Walker(walks);
            runtime.tasks.spawn_blocking(move || {
                walker.run_shared_pools(&*shared_storage);
            });
        }
    }
}

/// One directory to measure.
#[derive(Debug)]
struct Target {
    path: String,
    /// Indexes of the snapshot entries that report this directory.
    entries: Vec<usize>,
}

/// Work shared by the walkers of one scan.
#[derive(Debug)]
struct Walks {
    meter: Arc<dyn DirectoryMeter>,
    progress: Arc<watch::Sender<Progress>>,
    targets: Vec<Target>,
    /// Index of the next target nobody has taken.
    next: AtomicUsize,
    cancellation: CancellationToken,
}

/// One blocking thread of a scan. Dropping it signs it off, so a panic inside the meter still
/// ends the scan.
struct Walker(Arc<Walks>);

impl Walker {
    /// Measure untaken directories until none is left or the daemon drains.
    fn run(&self) {
        let walks = &self.0;
        while !walks.cancellation.is_cancelled()
            && let Some(target) = walks
                .targets
                .get(walks.next.fetch_add(1, Ordering::Relaxed))
        {
            let measured = walks
                .meter
                .measure(Path::new(&target.path), &walks.cancellation);
            walks.record(target, measured);
        }
    }

    /// Collect the shared pool summaries for this scan unless draining.
    fn run_shared_pools(&self, shared_storage: &dyn SharedWorkspaceStorage) {
        let walks = &self.0;
        if walks.cancellation.is_cancelled() {
            return;
        }
        match shared_storage.pools() {
            Ok(pools) if !walks.cancellation.is_cancelled() => {
                let entries: Vec<SharedPoolEntry> = pools.into_iter().map(Into::into).collect();
                walks.progress.send_modify(|progress| {
                    progress.snapshot.shared_pools = entries;
                });
            }
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(%error, "could not read shared pool summaries during storage scan");
            }
        }
    }
}

impl Walks {
    /// Publish the final status of every entry reporting `target`.
    fn record(&self, target: &Target, measured: Result<DirectoryUsage, MeterError>) {
        let (status, bytes, truncated, shared_pool) = match measured {
            Ok(usage) => (
                EntryStatus::Measured,
                Some(usage.bytes),
                usage.truncated,
                usage.shared_pool,
            ),
            Err(MeterError::Missing) => (EntryStatus::Missing, None, false, None),
            Err(MeterError::Unreadable) => (EntryStatus::Failed, None, false, None),
            Err(MeterError::Stopped) => return,
        };
        self.progress.send_modify(|progress| {
            for index in &target.entries {
                let entry = &mut progress.snapshot.entries[*index];
                entry.status = status;
                entry.bytes = bytes;
                entry.truncated = truncated;
                entry.shared_pool.clone_from(&shared_pool);
            }
        });
    }
}

impl Drop for Walker {
    fn drop(&mut self) {
        let cancelled = self.0.cancellation.is_cancelled();
        self.0.progress.send_modify(|progress| {
            progress.walkers -= 1;
            // A drained scan never completes: its remaining entries were not measured.
            if progress.walkers > 0 || cancelled {
                return;
            }
            let snapshot = &mut progress.snapshot;
            // Only a walker that panicked leaves an entry behind.
            for entry in &mut snapshot.entries {
                if entry.status == EntryStatus::Pending {
                    entry.status = EntryStatus::Failed;
                }
            }
            snapshot.state = ScanState::Complete;
            snapshot.completed_at = Some(now_timestamp());
        });
    }
}

#[cfg(test)]
mod tests;
