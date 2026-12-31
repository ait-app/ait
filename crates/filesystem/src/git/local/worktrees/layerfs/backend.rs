//! Adapter from the `git-layerfs` library to Ait's worktree port.

use std::path::{Path, PathBuf};
use std::time::Duration;

use domain::workspace::worktrees::{
    AppliedDirectory, SharedStorageCompactOutcome, SharedStorageDoctorOutcome,
    SharedStoragePoolUsage, SharedWorkspaceUsage, WorktreeError,
};
use git_layerfs::{Error, FileChange, FileChangeKind, Settings, Worktrees};
use model::workspace::git::TurnFileChange;

use super::CopiedDirectory;

/// Environment variable naming the `layerfs` program, for tests and bundles.
const PROGRAM_ENV: &str = "AIT_LAYERFS_PROGRAM";
/// Environment variable forwarded as `LAYERFS_BUILD`, for a `LayerFS` that was not installed.
const BUILD_ENV: &str = "AIT_LAYERFS_BUILD";

/// The `LayerFS` worktrees below one managed root.
#[derive(Debug)]
pub(in crate::git::local) struct LayerFs(Worktrees);

impl LayerFs {
    /// Use the data below `worktrees_root`, with `program` or else the `layerfs` on `PATH`.
    pub(in crate::git::local) fn new(worktrees_root: &Path, program: Option<&Path>) -> Self {
        Self::with_wait(worktrees_root, program, None)
    }

    /// Use the data below `worktrees_root`, with `program` or else the `layerfs` on `PATH`.
    /// `wait` limits how long a call waits for another one that has the same repository;
    /// `None` keeps the library's minute.
    pub(in crate::git::local::worktrees) fn with_wait(
        worktrees_root: &Path,
        program: Option<&Path>,
        wait: Option<Duration>,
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
        if let Some(wait) = wait {
            settings.wait = wait;
        }
        Self(Worktrees::new(settings))
    }

    /// Report whether a worktree was ever created with this backend.
    pub(in crate::git::local) fn is_used(&self) -> bool {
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

    /// Copy the files of the directory `source` into `LayerFS` and mount the copy at `target`.
    ///
    /// Copies of one `source` share the storage of equal files.
    pub(in crate::git::local::worktrees) fn add_directory(
        &self,
        source: &Path,
        target: &Path,
    ) -> Result<(), WorktreeError> {
        self.0
            .add_directory(source, target)
            .map(|_| ())
            .map_err(|error| worktree_error(&error))
    }

    /// Return the copy of a directory that is or contains `path`, mounted or not.
    pub(in crate::git::local::worktrees) fn directory(
        &self,
        path: &Path,
    ) -> Result<Option<CopiedDirectory>, WorktreeError> {
        self.0
            .directory(path)
            .map(|found| {
                found.map(|info| CopiedDirectory {
                    source: info.source,
                    root: info.path,
                })
            })
            .map_err(|error| worktree_error(&error))
    }

    /// Write the changes made in the copy that contains `path` to its original directory.
    ///
    /// Unless `force` is set, a file that also changed there is a conflict, and with any conflict
    /// nothing is written.
    pub(in crate::git::local::worktrees) fn apply_directory(
        &self,
        path: &Path,
        force: bool,
    ) -> Result<AppliedDirectory, WorktreeError> {
        self.0
            .apply_directory(path, force)
            .map(|outcome| AppliedDirectory {
                written: outcome.written,
                deleted: outcome.deleted,
                conflicts: outcome.conflicts,
            })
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

    /// Save every worktree's files, remount those that lost their daemon, promote quiescent build
    /// caches into shared repository bases while excluding `busy_roots`, and free unused space.
    pub(in crate::git::local::worktrees) fn maintain_idle(
        &self,
        busy_roots: &[PathBuf],
    ) -> Result<(), WorktreeError> {
        self.0
            .maintain_idle(busy_roots)
            .map_err(|error| worktree_error(&error))
    }

    /// Return logical usage and backing Store for the `LayerFS` workspace matching or containing
    /// `path`, or `Ok(None)` when `path` is not managed by this home.
    pub(in crate::git::local::worktrees) fn usage(
        &self,
        path: &Path,
    ) -> Result<Option<SharedWorkspaceUsage>, WorktreeError> {
        self.0
            .usage(path)
            .map(|usage| {
                usage.map(|item| SharedWorkspaceUsage {
                    pool: item.store,
                    logical_bytes: item.logical_bytes,
                    file_count: item.file_count,
                    dirty: item.dirty,
                })
            })
            .map_err(|error| worktree_error(&error))
    }

    /// Lightweight probe of whether the `LayerFS` workspace containing `path` has uncommitted
    /// overlay edits since its last `LayerFS` commit.
    #[cfg_attr(
        not(target_os = "linux"),
        allow(dead_code, reason = "Linux polling fast-path only")
    )]
    pub(in crate::git::local) fn is_dirty(
        &self,
        path: &Path,
    ) -> Result<Option<bool>, WorktreeError> {
        self.0
            .is_dirty(path)
            .map_err(|error| worktree_error(&error))
    }

    /// Summarize physical disk usage, logical size, stored bytes, and reclaimable space for every
    /// `LayerFS` Store in this home.
    pub(in crate::git::local::worktrees) fn pools(
        &self,
    ) -> Result<Vec<SharedStoragePoolUsage>, WorktreeError> {
        self.0
            .stores()
            .map(|stores| {
                stores
                    .into_iter()
                    .map(|item| SharedStoragePoolUsage {
                        pool: item.store,
                        physical_bytes: item.physical_bytes,
                        logical_bytes: item.logical_bytes,
                        stored_bytes: item.stored_bytes,
                        reusable_bytes: item.reusable_bytes,
                        active_workspaces: item.mounted_workspaces,
                        needs_compact: item.needs_compact,
                    })
                    .collect()
            })
            .map_err(|error| worktree_error(&error))
    }

    /// Safely checkpoint, unmount idle workspaces, compact the Store `pool` (or all Stores when
    /// `None`), and remount every workspace afterwards.
    pub(in crate::git::local::worktrees) fn compact(
        &self,
        pool: Option<&str>,
    ) -> Result<Vec<SharedStorageCompactOutcome>, WorktreeError> {
        self.0
            .compact(pool)
            .map(|outcomes| {
                outcomes
                    .into_iter()
                    .map(|item| SharedStorageCompactOutcome {
                        pool: item.store,
                        freed_bytes: item.freed_bytes,
                        physical_bytes_before: item.physical_bytes_before,
                        physical_bytes_after: item.physical_bytes_after,
                        busy_workspaces: item.busy_workspaces,
                    })
                    .collect()
            })
            .map_err(|error| maintenance_error(&error))
    }

    /// Run `store doctor` on the Store `pool` (or all Stores when `None`).
    pub(in crate::git::local::worktrees) fn doctor(
        &self,
        pool: Option<&str>,
    ) -> Result<Vec<SharedStorageDoctorOutcome>, WorktreeError> {
        self.0
            .doctor(pool)
            .map(|outcomes| {
                outcomes
                    .into_iter()
                    .map(|item| {
                        if !item.ok {
                            tracing::warn!(
                                store = item.store,
                                message = item.message,
                                "LayerFS Store failed its health check"
                            );
                        }
                        SharedStorageDoctorOutcome {
                            message: item
                                .message
                                .and_then(|message| user_message(&message, Some(&item.store))),
                            ok: item.ok,
                            pool: item.store,
                        }
                    })
                    .collect()
            })
            .map_err(|error| maintenance_error(&error))
    }

    /// Save the files of the mounted worktree containing `path`.
    ///
    /// # Returns
    /// The `LayerFS` commit, or `None` when `path` is not in a worktree of this backend.
    pub(in crate::git::local::worktrees) fn checkpoint(
        &self,
        path: &Path,
    ) -> Result<Option<String>, WorktreeError> {
        self.0
            .checkpoint(path)
            .map(|saved| saved.map(|checkpoint| checkpoint.commit))
            .map_err(|error| worktree_error(&error))
    }

    /// Net changes between two commits of the worktree containing `path`, relative to its root,
    /// with at most `patch_budget` bytes of patches.
    pub(in crate::git::local::worktrees) fn diff(
        &self,
        path: &Path,
        (from, to): (&str, &str),
        patch_budget: usize,
    ) -> Result<Vec<TurnFileChange>, WorktreeError> {
        self.0
            .diff(path, from, to, patch_budget)
            .map(|changes| changes.into_iter().map(turn_change).collect())
            .map_err(|error| worktree_error(&error))
    }

    /// Remount the worktree containing `path` with the files of `commit`.
    ///
    /// Nothing may use the mount meanwhile. The replaced files stay in the Store.
    pub(in crate::git::local::worktrees) fn rewind(
        &self,
        path: &Path,
        commit: &str,
    ) -> Result<String, WorktreeError> {
        self.0
            .rewind(path, commit)
            .map(|checkpoint| checkpoint.commit)
            .map_err(|error| worktree_error(&error))
    }

    /// Create and mount a worktree at `target` with the files that the one at `source` had at
    /// `commit`, with the options and commit of `git worktree add`.
    pub(in crate::git::local::worktrees) fn fork_at(
        &self,
        source: &Path,
        target: &Path,
        commit: &str,
        arguments: &[&str],
    ) -> Result<(), WorktreeError> {
        self.0
            .fork_at(source, target, commit, arguments)
            .map_err(|error| worktree_error(&error))
    }
}

fn turn_change(change: FileChange) -> TurnFileChange {
    TurnFileChange {
        path: change.path,
        added: change.kind == FileChangeKind::Added,
        deleted: change.kind == FileChangeKind::Deleted,
        additions: change.additions,
        deletions: change.deletions,
        patch: change.patch,
    }
}

/// Report whether anything is mounted at `path` or below it.
pub(super) fn contains_mount(path: &Path) -> Result<bool, WorktreeError> {
    git_layerfs::contains_mount(path).map_err(|error| worktree_error(&error))
}

fn worktree_error(error: &Error) -> WorktreeError {
    WorktreeError::Io(error.to_string())
}

/// Log a failure of `compact` or `doctor` and return it without the details of the backend.
fn maintenance_error(error: &Error) -> WorktreeError {
    tracing::warn!(%error, "LayerFS Store maintenance failed");
    WorktreeError::Io(
        user_message(&error.to_string(), None)
            .unwrap_or_else(|| "the storage backend failed; see the daemon log".to_owned()),
    )
}

/// The part of a `LayerFS` message that a user may see.
///
/// The product does not name the backend, its Stores or their identifiers. The library's
/// `layerfs refused (<kind>): ` prefix is removed, and a message that still names one of them is
/// withheld. Callers log the original.
///
/// # Arguments
/// * `message` - Message of the library or of the `layerfs` program.
/// * `store` - Identifier of the Store the message is about, when known.
///
/// # Returns
/// `None` when nothing is left to show.
pub(super) fn user_message(message: &str, store: Option<&str>) -> Option<String> {
    let text = message
        .strip_prefix("layerfs refused (")
        .and_then(|rest| rest.split_once("): "))
        .map_or(message, |(_, text)| text)
        .trim();
    let lowercase = text.to_ascii_lowercase();
    let names_backend = lowercase.contains("layerfs")
        || lowercase
            .split(|character: char| !character.is_ascii_alphanumeric())
            .any(|word| word.starts_with("store") && word != "stored")
        || store.is_some_and(|store| text.contains(store));
    (!names_backend && !text.is_empty()).then(|| text.to_owned())
}
