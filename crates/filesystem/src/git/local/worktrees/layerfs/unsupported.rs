//! Stand-in where `LayerFS` does not run: no worktree is ever its own, and creating one fails.

use std::path::Path;

use domain::workspace::worktrees::WorktreeError;

#[derive(Debug)]
pub(in crate::git::local::worktrees) struct LayerFs;

#[expect(
    clippy::unused_self,
    clippy::unnecessary_wraps,
    reason = "same interface as the backend for Linux and macOS"
)]
impl LayerFs {
    pub(in crate::git::local::worktrees) fn new(_root: &Path, _program: Option<&Path>) -> Self {
        Self
    }

    pub(in crate::git::local::worktrees) fn is_used(&self) -> bool {
        false
    }

    pub(in crate::git::local::worktrees) fn add(
        &self,
        _repo_root: &Path,
        _target: &Path,
        _arguments: &[String],
    ) -> Result<(), WorktreeError> {
        Err(WorktreeError::Invalid(
            "LayerFS worktrees require Linux or macOS".to_owned(),
        ))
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

    pub(in crate::git::local::worktrees) fn maintain(&self) -> Result<(), WorktreeError> {
        Ok(())
    }
}

#[expect(
    clippy::unnecessary_wraps,
    reason = "same interface as the backend for Linux and macOS"
)]
pub(super) fn contains_mount(_path: &Path) -> Result<bool, WorktreeError> {
    Ok(false)
}
