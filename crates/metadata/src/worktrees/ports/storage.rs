//! Disk usage measurement contract of the Workspace storage scan.

use std::fmt::Debug;
use std::path::Path;

use tokio_util::sync::CancellationToken;

/// Disk space taken by one directory with everything in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectoryUsage {
    /// Bytes allocated on disk, file lengths where the platform reports no allocation, or logical
    /// bytes when measured through shared storage.
    pub bytes: u64,
    /// Whether the walk stopped at its entry budget, which makes `bytes` a lower bound.
    pub truncated: bool,
    /// Backing shared pool identifier when measured through shared storage instead of a walk.
    pub shared_pool: Option<String>,
}

/// Why a directory has no measurement.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum MeterError {
    /// The path does not exist or is not a directory.
    #[error("directory does not exist")]
    Missing,
    /// The directory itself cannot be read.
    #[error("directory cannot be read")]
    Unreadable,
    /// The walk was cancelled before it finished.
    #[error("directory measurement was cancelled")]
    Stopped,
}

/// Blocking adapter that measures directories, called only from the scan's own threads.
pub trait DirectoryMeter: Debug + Send + Sync {
    /// Measure the directory at `path` without modifying it.
    ///
    /// Entries below `path` that cannot be read are left out of the measurement.
    ///
    /// # Arguments
    /// * `path` - Directory to measure.
    /// * `cancellation` - Stops the walk early once cancelled.
    ///
    /// # Errors
    /// Returns [`MeterError`] when `path` is missing or unreadable, or the walk was cancelled.
    fn measure(
        &self,
        path: &Path,
        cancellation: &CancellationToken,
    ) -> Result<DirectoryUsage, MeterError>;
}
