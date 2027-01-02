//! Workspace storage request, snapshot, compaction, and health-check shapes.

use domain::workspace::worktrees::{
    SharedStorageCompactOutcome, SharedStorageDoctorOutcome, SharedStoragePoolUsage,
};
use serde::{Deserialize, Serialize};

/// `workspace.storage.get.request` and `workspace.storage.scan.request` parameters: none.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct StorageRequest {}

/// `workspace.storage.compact.request` and `workspace.storage.doctor.request` parameters.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PoolMaintenanceRequest {
    /// Optional shared pool identifier; when omitted, every pool on this host is processed.
    #[serde(default)]
    pub(crate) pool: Option<String>,
}

/// Phase of the storage scan.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ScanState {
    /// No scan has run since the daemon started.
    #[default]
    Idle,
    /// Directories are being measured.
    Scanning,
    /// Every directory has its final status.
    Complete,
}

/// Measurement status of one Workspace directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum EntryStatus {
    /// Not measured yet by the running scan.
    Pending,
    /// `bytes` holds the measurement.
    Measured,
    /// The path does not exist or is not a directory.
    Missing,
    /// The directory itself cannot be read.
    Failed,
}

/// Disk usage of one Workspace that was unarchived when the scan started.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StorageEntry {
    /// Workspace identity.
    pub(crate) workspace_id: String,
    /// Measured directory.
    pub(crate) path: String,
    /// Directory deleted once no unarchived Workspace references it: `path` itself or one
    /// around it. Absent when archiving never deletes files.
    pub(crate) reclaim_path: Option<String>,
    /// Measurement status.
    pub(crate) status: EntryStatus,
    /// Disk space allocated below `path`, or logical size in a shared pool; present only
    /// when measured.
    pub(crate) bytes: Option<u64>,
    /// Whether `bytes` is a lower bound because the walk reached its entry budget.
    pub(crate) truncated: bool,
    /// Backing shared pool identifier when measured through shared storage.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) shared_pool: Option<String>,
}

/// Physical and deduplicated usage of one shared pool managed by this host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SharedPoolEntry {
    /// Pool identifier.
    pub(crate) pool: String,
    /// Physical bytes occupied on disk by the pool.
    pub(crate) physical_bytes: u64,
    /// Logical bytes of everything the pool holds.
    pub(crate) logical_bytes: u64,
    /// Deduplicated and compressed stored pack bytes.
    pub(crate) stored_bytes: u64,
    /// Reclaimable bytes reported by the pool.
    pub(crate) reusable_bytes: u64,
    /// Number of active workspaces backed by this pool.
    pub(crate) active_workspaces: usize,
    /// Whether removed branches or reclaimable space await compaction.
    pub(crate) needs_compact: bool,
}

impl From<SharedStoragePoolUsage> for SharedPoolEntry {
    fn from(usage: SharedStoragePoolUsage) -> Self {
        Self {
            pool: usage.pool,
            physical_bytes: usage.physical_bytes,
            logical_bytes: usage.logical_bytes,
            stored_bytes: usage.stored_bytes,
            reusable_bytes: usage.reusable_bytes,
            active_workspaces: usage.active_workspaces,
            needs_compact: usage.needs_compact,
        }
    }
}

/// Result of both storage requests: the running scan, or the last one.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StorageSnapshot {
    /// Scan phase.
    pub(crate) state: ScanState,
    /// RFC 3339 time the scan started.
    pub(crate) started_at: Option<String>,
    /// RFC 3339 time the scan finished; absent while it runs.
    pub(crate) completed_at: Option<String>,
    /// One entry per Workspace, in registry order.
    pub(crate) entries: Vec<StorageEntry>,
    /// Deduplicated usage summaries of the shared pools managed by this host.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) shared_pools: Vec<SharedPoolEntry>,
}

/// Outcome of compacting one shared pool.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompactOutcomeEntry {
    /// Pool identifier.
    pub(crate) pool: String,
    /// Bytes freed by compaction.
    pub(crate) freed_bytes: u64,
    /// Physical pool size before compaction.
    pub(crate) physical_bytes_before: u64,
    /// Physical pool size after compaction.
    pub(crate) physical_bytes_after: u64,
    /// Number of busy workspaces that prevented compaction (`0` when compacted).
    pub(crate) busy_workspaces: usize,
}

impl From<SharedStorageCompactOutcome> for CompactOutcomeEntry {
    fn from(outcome: SharedStorageCompactOutcome) -> Self {
        Self {
            pool: outcome.pool,
            freed_bytes: outcome.freed_bytes,
            physical_bytes_before: outcome.physical_bytes_before,
            physical_bytes_after: outcome.physical_bytes_after,
            busy_workspaces: outcome.busy_workspaces,
        }
    }
}

/// Response of `workspace.storage.compact.request`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompactResponse {
    /// Compaction result for each matched pool.
    pub(crate) outcomes: Vec<CompactOutcomeEntry>,
    /// Updated shared pool usage summaries after compaction.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) shared_pools: Vec<SharedPoolEntry>,
}

/// Outcome of checking one shared pool.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DoctorOutcomeEntry {
    /// Pool identifier.
    pub(crate) pool: String,
    /// Whether the pool passed all health checks.
    pub(crate) ok: bool,
    /// Optional diagnostic summary, free of backend details.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) message: Option<String>,
}

impl From<SharedStorageDoctorOutcome> for DoctorOutcomeEntry {
    fn from(outcome: SharedStorageDoctorOutcome) -> Self {
        Self {
            pool: outcome.pool,
            ok: outcome.ok,
            message: outcome.message,
        }
    }
}

/// Response of `workspace.storage.doctor.request`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DoctorResponse {
    /// Health-check result for each matched pool.
    pub(crate) outcomes: Vec<DoctorOutcomeEntry>,
}
