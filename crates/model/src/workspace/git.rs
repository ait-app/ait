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

/// Blocking factory shared by all execution lanes of a host.
pub trait TurnChangeObserver: Debug + Send + Sync {
    /// Observe the working tree at `cwd`, returning no baseline when unavailable.
    fn begin(&self, cwd: &str) -> Option<Box<dyn TurnBaseline>>;
}

/// A private working tree observation held only while one input runs.
pub trait TurnBaseline: Debug + Send + Sync {
    /// Compare against the current tree. None means unavailable or ambiguous,
    /// while an empty list proves there was no net change. May block.
    fn finish(self: Box<Self>) -> Option<Vec<TurnFileChange>>;
}
