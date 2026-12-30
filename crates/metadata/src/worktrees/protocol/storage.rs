//! Workspace storage request, snapshot, compaction, and health-check shapes.

use domain::workspace::worktrees::{
    LayerFsCompactOutcome, LayerFsDoctorOutcome, LayerFsStoreUsage,
};
use serde::{Deserialize, Serialize};

/// `workspace.storage.get.request` and `workspace.storage.scan.request` parameters: none.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct StorageRequest {}

/// `workspace.storage.compact.request` and `workspace.storage.doctor.request` parameters.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct StoreMaintenanceRequest {
    /// Optional `LayerFS` Store identifier; when omitted, every Store in the home is processed.
    #[serde(default)]
    pub(crate) store: Option<String>,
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
    /// Disk space allocated below `path`, or logical size for a `LayerFS` workspace; present only
    /// when measured.
    pub(crate) bytes: Option<u64>,
    /// Whether `bytes` is a lower bound because the walk reached its entry budget.
    pub(crate) truncated: bool,
    /// Backing `LayerFS` Store identifier when measured via `LayerFS`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) layerfs_store: Option<String>,
}

/// Physical and deduplicated usage of one `LayerFS` Store managed by this host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LayerFsStoreEntry {
    /// Store identifier.
    pub(crate) store: String,
    /// Physical bytes occupied on disk by the Store database and packs.
    pub(crate) physical_bytes: u64,
    /// Logical bytes across live roots in the Store.
    pub(crate) logical_bytes: u64,
    /// Deduplicated and compressed stored pack bytes.
    pub(crate) stored_bytes: u64,
    /// Reclaimable bytes reported by the Store.
    pub(crate) reusable_bytes: u64,
    /// Number of currently mounted workspaces backed by this Store.
    pub(crate) mounted_workspaces: usize,
    /// Whether removed branches or reclaimable space await compaction.
    pub(crate) needs_compact: bool,
}

impl From<LayerFsStoreUsage> for LayerFsStoreEntry {
    fn from(usage: LayerFsStoreUsage) -> Self {
        Self {
            store: usage.store,
            physical_bytes: usage.physical_bytes,
            logical_bytes: usage.logical_bytes,
            stored_bytes: usage.stored_bytes,
            reusable_bytes: usage.reusable_bytes,
            mounted_workspaces: usage.mounted_workspaces,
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
    /// Deduplicated usage summaries of `LayerFS` Stores managed by this host.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) layerfs_stores: Vec<LayerFsStoreEntry>,
}

/// Outcome of compacting one `LayerFS` Store.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompactOutcomeEntry {
    /// Store identifier.
    pub(crate) store: String,
    /// Bytes freed as reported by `LayerFS`.
    pub(crate) freed_bytes: u64,
    /// Physical Store size before compaction.
    pub(crate) physical_bytes_before: u64,
    /// Physical Store size after compaction.
    pub(crate) physical_bytes_after: u64,
    /// Number of busy workspaces that prevented unmounting (`0` when compacted).
    pub(crate) busy_workspaces: usize,
}

impl From<LayerFsCompactOutcome> for CompactOutcomeEntry {
    fn from(outcome: LayerFsCompactOutcome) -> Self {
        Self {
            store: outcome.store,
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
    /// Compaction result for each matched Store.
    pub(crate) outcomes: Vec<CompactOutcomeEntry>,
    /// Updated `LayerFS` Store usage summaries after compaction.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) layerfs_stores: Vec<LayerFsStoreEntry>,
}

/// Outcome of checking one `LayerFS` Store with `store doctor`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DoctorOutcomeEntry {
    /// Store identifier.
    pub(crate) store: String,
    /// Whether the Store passed all health checks.
    pub(crate) ok: bool,
    /// Optional diagnostic summary when reported by `LayerFS`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) message: Option<String>,
}

impl From<LayerFsDoctorOutcome> for DoctorOutcomeEntry {
    fn from(outcome: LayerFsDoctorOutcome) -> Self {
        Self {
            store: outcome.store,
            ok: outcome.ok,
            message: outcome.message,
        }
    }
}

/// Response of `workspace.storage.doctor.request`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DoctorResponse {
    /// Health-check result for each matched Store.
    pub(crate) outcomes: Vec<DoctorOutcomeEntry>,
}
