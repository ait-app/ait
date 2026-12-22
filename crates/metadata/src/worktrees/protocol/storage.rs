//! Workspace storage request and snapshot shapes.

use serde::{Deserialize, Serialize};

/// `workspace.storage.get.request` and `workspace.storage.scan.request` parameters: none.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct StorageRequest {}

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
    /// Disk space allocated below `path`; present only when measured.
    pub(crate) bytes: Option<u64>,
    /// Whether `bytes` is a lower bound because the walk reached its entry budget.
    pub(crate) truncated: bool,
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
}
