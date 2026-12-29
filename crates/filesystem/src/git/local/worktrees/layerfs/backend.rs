//! Adapter from the `git-layerfs` library to Ait's worktree port.

use std::path::{Path, PathBuf};

use domain::workspace::worktrees::WorktreeError;
use git_layerfs::{Error, Settings, Worktrees};

/// Environment variable naming the `layerfs` program, for tests and bundles.
const PROGRAM_ENV: &str = "AIT_LAYERFS_PROGRAM";
/// Environment variable forwarded as `LAYERFS_BUILD`, for a `LayerFS` that was not installed.
const BUILD_ENV: &str = "AIT_LAYERFS_BUILD";

/// The `LayerFS` worktrees below one managed root.
#[derive(Debug)]
pub(in crate::git::local::worktrees) struct LayerFs(Worktrees);

impl LayerFs {
    /// Use the data below `worktrees_root`, with `program` or else the `layerfs` on `PATH`.
    pub(in crate::git::local::worktrees) fn new(
        worktrees_root: &Path,
        program: Option<&Path>,
    ) -> Self {
        let from_env = |name| {
            std::env::var_os(name)
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
        };
        let mut settings = Settings::new(worktrees_root.join(".layerfs"));
        if let Some(program) = program.map(PathBuf::from).or_else(|| from_env(PROGRAM_ENV)) {
            settings.program = program;
        }
        settings.build = from_env(BUILD_ENV);
        Self(Worktrees::new(settings))
    }

    /// Report whether a worktree was ever created with this backend.
    pub(in crate::git::local::worktrees) fn is_used(&self) -> bool {
        self.0.is_used()
    }

    /// Create and mount a worktree at `target`, with the options and commit of `git worktree add`.
    pub(in crate::git::local::worktrees) fn add(
        &self,
        repo_root: &Path,
        target: &Path,
        arguments: &[String],
    ) -> Result<(), WorktreeError> {
        self.0
            .add(repo_root, target, arguments)
            .map_err(|error| worktree_error(&error))
    }

    /// Report whether the files of the worktree at `target` are in `LayerFS`, mounted or not.
    ///
    /// # Errors
    /// Returns an error when that cannot be told, so the caller does not delete a plain folder.
    pub(in crate::git::local::worktrees) fn owns(
        &self,
        repo_root: Option<&Path>,
        target: &Path,
    ) -> Result<bool, WorktreeError> {
        self.0
            .has(repo_root, target)
            .map_err(|error| worktree_error(&error))
    }

    /// Unmount and delete the worktree at `target`, with changes that Git does not have.
    ///
    /// Waits up to a minute for a remount or a checkpoint that uses the same repository.
    ///
    /// # Returns
    /// `false` when `target` is not a worktree of this backend.
    pub(in crate::git::local::worktrees) fn remove(
        &self,
        repo_root: Option<&Path>,
        target: &Path,
    ) -> Result<bool, WorktreeError> {
        self.0
            .remove(repo_root, target, true)
            .map_err(|error| worktree_error(&error))
    }

    /// Unregister worktrees whose folder is gone, including plain Git ones.
    pub(in crate::git::local::worktrees) fn prune(
        &self,
        repo_root: &Path,
    ) -> Result<(), WorktreeError> {
        self.0
            .prune(repo_root)
            .map_err(|error| worktree_error(&error))
    }

    /// Mount every worktree that is not mounted.
    pub(in crate::git::local::worktrees) fn mount_all(&self) -> Result<(), WorktreeError> {
        self.0.mount_all().map_err(|error| worktree_error(&error))
    }

    /// Make the folders of unmounted worktrees read-only until they are mounted.
    pub(in crate::git::local::worktrees) fn protect_unmounted(&self) -> Result<(), WorktreeError> {
        self.0
            .protect_unmounted()
            .map_err(|error| worktree_error(&error))
    }

    /// Save every worktree's files, remount those that lost their daemon, and free unused space.
    pub(in crate::git::local::worktrees) fn maintain(&self) -> Result<(), WorktreeError> {
        self.0.maintain().map_err(|error| worktree_error(&error))
    }
}

/// Report whether anything is mounted at `path` or below it.
pub(super) fn contains_mount(path: &Path) -> Result<bool, WorktreeError> {
    git_layerfs::contains_mount(path).map_err(|error| worktree_error(&error))
}

fn worktree_error(error: &Error) -> WorktreeError {
    WorktreeError::Io(error.to_string())
}
