//! Filesystem adapter that measures directories without modifying them.

#[cfg(unix)]
use std::collections::HashSet;
use std::fs::Metadata;
use std::io::ErrorKind;
#[cfg(unix)]
use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use model::workspace::worktrees::SharedWorkspaceStorage;
use tokio_util::sync::CancellationToken;

use crate::worktrees::ports::storage::{DirectoryMeter, DirectoryUsage, MeterError};

/// Entries one walk visits before it reports a lower bound.
const ENTRY_BUDGET: usize = 4_000_000;
/// Entries visited between two looks at the cancellation token.
const CANCELLATION_INTERVAL: usize = 256;
/// Unit of `st_blocks`, independent of the filesystem's own block size.
#[cfg(unix)]
const BLOCK_BYTES: u64 = 512;

/// Directory walk that stays on one filesystem and never follows symbolic links.
///
/// When configured with a shared storage adapter, workspaces backed by a shared pool report their
/// logical size from that adapter instead of being walked.
#[derive(Debug)]
pub struct LocalDirectoryMeter {
    entry_budget: usize,
    shared_storage: Option<Arc<dyn SharedWorkspaceStorage>>,
}

impl Default for LocalDirectoryMeter {
    fn default() -> Self {
        Self {
            entry_budget: ENTRY_BUDGET,
            shared_storage: None,
        }
    }
}

impl LocalDirectoryMeter {
    /// Attach a shared storage adapter so workspaces backed by a shared pool are not walked.
    #[must_use]
    pub fn with_shared_storage(mut self, shared_storage: Arc<dyn SharedWorkspaceStorage>) -> Self {
        self.shared_storage = Some(shared_storage);
        self
    }
}

impl DirectoryMeter for LocalDirectoryMeter {
    fn measure(
        &self,
        path: &Path,
        cancellation: &CancellationToken,
    ) -> Result<DirectoryUsage, MeterError> {
        if cancellation.is_cancelled() {
            return Err(MeterError::Stopped);
        }
        if let Some(shared_storage) = &self.shared_storage {
            match shared_storage.workspace_usage(path) {
                Ok(Some(usage)) => {
                    return Ok(DirectoryUsage {
                        bytes: usage.logical_bytes,
                        truncated: false,
                        shared_pool: Some(usage.pool),
                    });
                }
                Ok(None) => {}
                Err(error) => {
                    tracing::warn!(
                        path = %path.display(),
                        %error,
                        "shared storage usage failed; falling back to directory walk"
                    );
                }
            }
            if cancellation.is_cancelled() {
                return Err(MeterError::Stopped);
            }
        }
        // The Workspace path itself may be a link to its directory; links below it are not
        // followed.
        let root = std::fs::metadata(path).map_err(|error| unavailable(&error))?;
        if !root.is_dir() {
            return Err(MeterError::Missing);
        }
        let mut listing = std::fs::read_dir(path).map_err(|error| unavailable(&error))?;
        let mut volume = Volume::new(&root);
        let mut usage = DirectoryUsage {
            bytes: volume.allocated(&root).unwrap_or_default(),
            truncated: false,
            shared_pool: None,
        };
        let mut pending: Vec<PathBuf> = Vec::new();
        let mut visited = 0_usize;
        loop {
            for entry in listing.flatten() {
                if visited.is_multiple_of(CANCELLATION_INTERVAL) && cancellation.is_cancelled() {
                    return Err(MeterError::Stopped);
                }
                if visited == self.entry_budget {
                    usage.truncated = true;
                    return Ok(usage);
                }
                visited += 1;
                let Ok(metadata) = entry.metadata() else {
                    continue;
                };
                let Some(bytes) = volume.allocated(&metadata) else {
                    continue;
                };
                usage.bytes = usage.bytes.saturating_add(bytes);
                if metadata.is_dir() {
                    pending.push(entry.path());
                }
            }
            listing = loop {
                let Some(directory) = pending.pop() else {
                    return Ok(usage);
                };
                if let Ok(listing) = std::fs::read_dir(directory) {
                    break listing;
                }
            };
        }
    }
}

/// Classify a failure to open the measured directory itself.
fn unavailable(error: &std::io::Error) -> MeterError {
    match error.kind() {
        ErrorKind::NotFound | ErrorKind::NotADirectory => MeterError::Missing,
        _ => MeterError::Unreadable,
    }
}

/// The filesystem a walk stays on, with the hard-linked files it has already counted.
#[cfg(unix)]
struct Volume {
    device: u64,
    linked: HashSet<u64>,
}

#[cfg(unix)]
impl Volume {
    fn new(root: &Metadata) -> Self {
        Self {
            device: root.dev(),
            linked: HashSet::new(),
        }
    }

    /// Bytes `metadata` adds to the measurement: none for a file already counted through
    /// another link, and `None` for an entry of another filesystem.
    fn allocated(&mut self, metadata: &Metadata) -> Option<u64> {
        if metadata.dev() != self.device {
            return None;
        }
        // Every subdirectory links to its parent, so a directory's link count says nothing.
        if metadata.nlink() > 1 && !metadata.is_dir() && !self.linked.insert(metadata.ino()) {
            return Some(0);
        }
        Some(metadata.blocks().saturating_mul(BLOCK_BYTES))
    }
}

/// Platforms without allocation, device and link counts in the standard library.
#[cfg(not(unix))]
struct Volume;

#[cfg(not(unix))]
impl Volume {
    fn new(_root: &Metadata) -> Self {
        Self
    }

    /// Length of the file; directories have none.
    #[allow(clippy::unnecessary_wraps, clippy::unused_self)]
    fn allocated(&mut self, metadata: &Metadata) -> Option<u64> {
        Some(if metadata.is_dir() { 0 } else { metadata.len() })
    }
}

#[cfg(test)]
mod tests;
