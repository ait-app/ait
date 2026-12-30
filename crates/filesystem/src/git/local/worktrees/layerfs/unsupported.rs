//! Stand-in where `LayerFS` does not run: no worktree is ever its own, and creating one fails.

use std::path::{Path, PathBuf};
use std::time::Duration;

use domain::workspace::worktrees::{
    AppliedDirectory, SharedStorageCompactOutcome, SharedStorageDoctorOutcome,
    SharedStoragePoolUsage, SharedWorkspaceUsage, WorktreeError,
};
use model::workspace::git::TurnFileChange;

use super::CopiedDirectory;

#[derive(Debug)]
pub(in crate::git::local) struct LayerFs;

#[expect(
    clippy::unused_self,
    clippy::unnecessary_wraps,
    reason = "same interface as the backend for Linux and macOS"
)]
impl LayerFs {
    pub(in crate::git::local) fn new(_root: &Path, _program: Option<&Path>) -> Self {
        Self
    }

    pub(in crate::git::local::worktrees) fn with_wait(
        _root: &Path,
        _program: Option<&Path>,
        _wait: Option<Duration>,
    ) -> Self {
        Self
    }

    pub(in crate::git::local) fn is_used(&self) -> bool {
        false
    }

    pub(in crate::git::local::worktrees) fn add(
        &self,
        _repo_root: &Path,
        _target: &Path,
        _arguments: &[String],
    ) -> Result<(), WorktreeError> {
        Err(unsupported())
    }

    pub(in crate::git::local::worktrees) fn add_directory(
        &self,
        _source: &Path,
        _target: &Path,
    ) -> Result<(), WorktreeError> {
        Err(WorktreeError::DirectoryIsolationUnavailable)
    }

    pub(in crate::git::local::worktrees) fn directory(
        &self,
        _path: &Path,
    ) -> Result<Option<CopiedDirectory>, WorktreeError> {
        Ok(None)
    }

    pub(in crate::git::local::worktrees) fn apply_directory(
        &self,
        _path: &Path,
        _force: bool,
    ) -> Result<AppliedDirectory, WorktreeError> {
        Err(WorktreeError::DirectoryIsolationUnavailable)
    }

    pub(in crate::git::local::worktrees) fn owns(
        &self,
        _repo_root: Option<&Path>,
        _target: &Path,
    ) -> Result<bool, WorktreeError> {
        Ok(false)
    }

    pub(in crate::git::local::worktrees) fn remove(
        &self,
        _repo_root: Option<&Path>,
        _target: &Path,
    ) -> Result<bool, WorktreeError> {
        Ok(false)
    }

    pub(in crate::git::local::worktrees) fn prune(
        &self,
        _repo_root: &Path,
    ) -> Result<(), WorktreeError> {
        Ok(())
    }

    pub(in crate::git::local::worktrees) fn mount_all(&self) -> Result<(), WorktreeError> {
        Ok(())
    }

    pub(in crate::git::local::worktrees) fn protect_unmounted(&self) -> Result<(), WorktreeError> {
        Ok(())
    }

    pub(in crate::git::local::worktrees) fn maintain_idle(
        &self,
        _busy_roots: &[PathBuf],
    ) -> Result<(), WorktreeError> {
        Ok(())
    }

    pub(in crate::git::local::worktrees) fn usage(
        &self,
        _path: &Path,
    ) -> Result<Option<SharedWorkspaceUsage>, WorktreeError> {
        Ok(None)
    }

    #[allow(dead_code, reason = "Linux polling fast-path only")]
    pub(in crate::git::local) fn is_dirty(
        &self,
        _path: &Path,
    ) -> Result<Option<bool>, WorktreeError> {
        Ok(None)
    }

    pub(in crate::git::local::worktrees) fn pools(
        &self,
    ) -> Result<Vec<SharedStoragePoolUsage>, WorktreeError> {
        Ok(Vec::new())
    }

    pub(in crate::git::local::worktrees) fn compact(
        &self,
        _pool: Option<&str>,
    ) -> Result<Vec<SharedStorageCompactOutcome>, WorktreeError> {
        Ok(Vec::new())
    }

    pub(in crate::git::local::worktrees) fn doctor(
        &self,
        _pool: Option<&str>,
    ) -> Result<Vec<SharedStorageDoctorOutcome>, WorktreeError> {
        Ok(Vec::new())
    }

    pub(in crate::git::local::worktrees) fn checkpoint(
        &self,
        _path: &Path,
    ) -> Result<Option<String>, WorktreeError> {
        Ok(None)
    }

    pub(in crate::git::local::worktrees) fn diff(
        &self,
        _path: &Path,
        _commits: (&str, &str),
        _patch_budget: usize,
    ) -> Result<Vec<TurnFileChange>, WorktreeError> {
        Err(unsupported_checkpoints())
    }

    pub(in crate::git::local::worktrees) fn rewind(
        &self,
        _path: &Path,
        _commit: &str,
    ) -> Result<String, WorktreeError> {
        Err(unsupported_checkpoints())
    }

    pub(in crate::git::local::worktrees) fn fork_at(
        &self,
        _source: &Path,
        _target: &Path,
        _commit: &str,
        _arguments: &[&str],
    ) -> Result<(), WorktreeError> {
        Err(unsupported_checkpoints())
    }
}

fn unsupported() -> WorktreeError {
    WorktreeError::Invalid("LayerFS worktrees require Linux or macOS".to_owned())
}

fn unsupported_checkpoints() -> WorktreeError {
    WorktreeError::Invalid("This host does not support turn file checkpoints".to_owned())
}

#[expect(
    clippy::unnecessary_wraps,
    reason = "same interface as the backend for Linux and macOS"
)]
pub(super) fn contains_mount(_path: &Path) -> Result<bool, WorktreeError> {
    Ok(false)
}
