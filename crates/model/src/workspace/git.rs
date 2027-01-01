//! Consumer-owned lifetime of Git observations for an active workspace directory.

use std::fmt::Debug;

/// A directory subscription's interest in workspace Git state.
/// Dropping the observation releases all of its paths.
pub trait WorkspaceGitObservation: Debug + Send + Sync {
    /// Replace the currently observed, non-archived workspace directories.
    fn set_paths(&mut self, paths: &[String]);
}

/// Git observation factory implemented by the filesystem capability.
pub trait WorkspaceGitObserver: Debug + Send + Sync {
    /// Create an initially empty observation after the subscription response is admitted.
    fn observe(&self) -> Box<dyn WorkspaceGitObservation>;
}

/// A path's net change between two working tree observations.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnFileChange {
    /// Path relative to the observed directory.
    pub path: String,
    /// Whether the path did not exist at admission.
    pub added: bool,
    /// Whether the path no longer exists at settlement.
    pub deleted: bool,
    /// Insertions reported by Git, zero for binary changes.
    pub additions: u64,
    /// Removals reported by Git, zero for binary changes.
    pub deletions: u64,
    /// Complete unified hunks, omitted for binary, sensitive or oversized patches.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub patch: Option<String>,
}

/// A saved state of a directory's files that the host can return to or start a workspace from.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct TurnCheckpoint {
    /// Storage that holds the files, such as `layerfs`.
    pub backend: &'static str,
    /// Identity of the state in that storage. It is not a Git commit.
    pub commit: String,
}

/// What one turn left behind in the observed directory.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct TurnChanges {
    /// Net file changes; an empty list proves there were none.
    pub files: Vec<TurnFileChange>,
    /// Saved files at settlement, where the directory's storage can save them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checkpoint: Option<TurnCheckpoint>,
}

/// Blocking factory shared by all execution lanes of a host.
pub trait TurnChangeObserver: Debug + Send + Sync {
    /// Observe the working tree at `cwd`, returning no baseline when unavailable.
    fn begin(&self, cwd: &str) -> Option<Box<dyn TurnBaseline>>;

    /// Save the files at `cwd` now, so that a crash of their storage does not lose them. May
    /// block. Does nothing where the storage already keeps every write, which is the default.
    fn checkpoint(&self, _cwd: &str) {}
}

/// A private working tree observation held only while one input runs.
pub trait TurnBaseline: Debug + Send + Sync {
    /// Compare against the current tree. None means unavailable or ambiguous. May block.
    fn finish(self: Box<Self>) -> Option<TurnChanges>;
}
