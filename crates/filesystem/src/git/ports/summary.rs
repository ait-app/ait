//! Blocking reads behind the Workspace runtime cache: sidebar Git facts and the commit identity
//! that keys pull request observations.

use std::path::{Path, PathBuf};

use domain::workspace::runtime::WorkspaceGitSnapshot;

use super::checkout::CheckoutRuntimeError;

/// Git facts identifying the current pull request observation, shared with sidebar reads.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct CheckoutIdentity {
    pub(crate) head: Option<String>,
    pub(crate) branch: Option<String>,
    pub(crate) remote: Option<String>,
}

/// Checkout presentation facts and commit identity used to invalidate Forge observations.
#[derive(Debug, Default, Clone)]
pub struct GitSummary {
    /// Latest Git facts, absent for a non-Git directory.
    pub(crate) git: Option<WorkspaceGitSnapshot>,
    /// Current commit, absent for an unborn checkout.
    pub(crate) head: Option<String>,
    /// Branch the counts are measured against, as checkout status reports it.
    pub(crate) base_ref: Option<String>,
    /// Commit of the current branch on `origin` as last pushed or fetched, absent when `origin`
    /// has no such branch. It moves without a configured upstream, which the counts need.
    pub(crate) tracking_head: Option<String>,
    /// Git directories whose changes can alter these facts, absent for a non-Git directory.
    pub(crate) git_dirs: Option<GitDirs>,
}

/// Canonical top level and Git directories of one checkout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitDirs {
    /// Top level of the work tree, which status covers even when `cwd` is a subdirectory.
    pub(crate) work_tree: PathBuf,
    /// Per-worktree directory holding `HEAD` and the index.
    pub(crate) git_dir: PathBuf,
    /// Directory shared by all worktrees, holding refs and configuration.
    pub(crate) common_dir: PathBuf,
}

/// Blocking Git reads for the Workspace runtime cache.
pub trait SummaryRuntime: std::fmt::Debug + Send + Sync {
    /// Read Git status and bounded sidebar statistics for `cwd` without constructing diff hunks.
    /// Non-Git directories return an empty summary; unavailable statistics preserve Git status.
    ///
    /// # Errors
    /// Returns invalid-directory, Git-command, or bounded-output failures from status/identity reads.
    fn sidebar_summary(&self, cwd: &str) -> Result<GitSummary, CheckoutRuntimeError>;

    /// Resolve `cwd` before reusing an observation, even if the file watcher hasn't fired.
    ///
    /// # Errors
    /// Returns failures reading local Git references or remotes.
    fn identity(&self, cwd: &Path) -> Result<CheckoutIdentity, CheckoutRuntimeError>;
}
