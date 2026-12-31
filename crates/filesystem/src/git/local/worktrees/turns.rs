//! Saved states of a `LayerFS` worktree: checkpoints at the ends of a turn, the changes between
//! two of them, going back to one, and starting another worktree from one.

use std::path::{Path, PathBuf};
use std::time::Duration;

use domain::workspace::worktrees::{
    CreatedManagedWorktree, ManagedWorktreeFork, OwnedWorktree, WorktreeError,
};
use model::workspace::git::{TurnCheckpoint, TurnFileChange};
use model::workspace::worktrees::ManagedWorktrees;

use super::{
    LocalManagedWorktrees, available_path, create_private_directory, layerfs, linked_git_dir,
    path_text, record_base, unique_branch, validate_branch, validate_slug, within,
};
use crate::support::checkout_base;

/// `backend` of every checkpoint made here.
const BACKEND: &str = "layerfs";
/// How long the ends of a turn wait for another call that has the repository, such as the
/// periodic upkeep. An input must not wait longer for a feature it does not depend on.
const TURN_WAIT: Duration = Duration::from_secs(5);
/// Longest commit identity accepted from a client.
const MAX_COMMIT_LENGTH: usize = 128;
/// Refusal for a workspace without turn file checkpoints.
const NO_CHECKPOINTS: &str = "This workspace does not support turn file checkpoints";
/// User-facing message when an open file or process blocks remounting the workspace.
const WORKSPACE_BUSY: &str = "A program is still using the folder of this workspace. Close its \
    terminals and stop its scripts, then try again";
/// Prefix emitted by `git-layerfs` when the underlying backend refuses a command.
const REFUSAL_PREFIX: &str = "layerfs refused (";

/// The managed worktree around one Agent directory, which `LayerFS` may or may not hold.
#[derive(Debug)]
pub(in crate::git::local) struct TurnWorktree {
    layerfs: layerfs::LayerFs,
    root: PathBuf,
    /// Agent directory below `root`; empty for the root itself.
    relative: PathBuf,
}

impl TurnWorktree {
    /// Root of the worktree.
    pub(in crate::git::local) fn root(&self) -> &Path {
        &self.root
    }

    /// Save the files now, or return `None` when `LayerFS` does not hold this worktree.
    ///
    /// # Errors
    /// Returns an unmounted worktree, one that is in use by a longer call, and `LayerFS`
    /// failures.
    pub(in crate::git::local) fn checkpoint(
        &self,
    ) -> Result<Option<TurnCheckpoint>, WorktreeError> {
        Ok(self
            .layerfs
            .checkpoint(&self.root)?
            .map(|commit| TurnCheckpoint {
                backend: BACKEND,
                commit,
            }))
    }

    /// Net changes between two checkpoints with paths relative to the worktree root, ordered by
    /// path and without changes outside the Agent directory.
    ///
    /// # Errors
    /// Returns unknown commits and `LayerFS` failures.
    pub(in crate::git::local) fn diff(
        &self,
        (from, to): (&TurnCheckpoint, &TurnCheckpoint),
        patch_budget: usize,
    ) -> Result<Vec<TurnFileChange>, WorktreeError> {
        let mut changes =
            self.layerfs
                .diff(&self.root, (&from.commit, &to.commit), patch_budget)?;
        changes.retain(|change| Path::new(&change.path).starts_with(&self.relative));
        changes.sort_by(|left, right| left.path.cmp(&right.path));
        Ok(changes)
    }

    /// Make the paths of [`Self::diff`] relative to the Agent directory.
    pub(in crate::git::local) fn relative_to_agent(&self, changes: &mut [TurnFileChange]) {
        for change in changes {
            let relative = Path::new(&change.path)
                .strip_prefix(&self.relative)
                .ok()
                .and_then(Path::to_str)
                .map(str::to_owned);
            if let Some(relative) = relative {
                change.path = relative;
            }
        }
    }
}

impl LocalManagedWorktrees {
    /// The managed worktree containing the existing directory `cwd`, for checkpoints of turns.
    ///
    /// # Returns
    /// `None` outside the managed root, and on a host that never made a `LayerFS` worktree, so
    /// that such a host pays nothing.
    pub(in crate::git::local) fn turn_worktree(&self, cwd: &Path) -> Option<TurnWorktree> {
        let layerfs = layerfs::LayerFs::with_wait(
            &self.root,
            self.layerfs_program.as_deref(),
            Some(TURN_WAIT),
        );
        if !layerfs.is_used() {
            return None;
        }
        let root = self.owned_root(cwd.to_str()?).ok()?;
        let relative = cwd.strip_prefix(&root).ok()?.to_path_buf();
        Some(TurnWorktree {
            layerfs,
            root,
            relative,
        })
    }

    pub(super) fn rewind_worktree(
        &self,
        worktree: &OwnedWorktree,
        commit: &str,
    ) -> Result<(), WorktreeError> {
        validate_commit(commit)?;
        let root = self.owned_root(&worktree.path)?;
        let layerfs = self.layerfs();
        if !layerfs.is_used() {
            return Err(no_checkpoints());
        }
        // The library goes on when it cannot save the files it is about to replace.
        if layerfs
            .checkpoint(&root)
            .map_err(sanitize_turn_error)?
            .is_none()
        {
            return Err(no_checkpoints());
        }
        layerfs
            .rewind(&root, commit)
            .map(drop)
            .map_err(sanitize_turn_error)
    }

    pub(super) fn fork_worktree(
        &self,
        input: &ManagedWorktreeFork,
    ) -> Result<CreatedManagedWorktree, WorktreeError> {
        validate_commit(&input.commit)?;
        validate_slug(&input.slug)?;
        let source_root = self.owned_root(&input.cwd)?;
        let layerfs = self.layerfs();
        if !layerfs.is_used()
            || layerfs
                .checkpoint(&source_root)
                .map_err(sanitize_turn_error)?
                .is_none()
        {
            return Err(no_checkpoints());
        }
        let repository = Self::repository(&input.cwd)?;
        validate_branch(&repository.repo_root, &input.branch_name)?;
        let branch = unique_branch(&repository.repo_root, &input.branch_name);
        let project_root = self.project_root(&repository.repo_root);
        create_private_directory(&project_root)?;
        let target = available_path(&project_root.join(&input.slug))?;
        // The new branch starts at the source's current Git commit. The files are those of the
        // checkpoint, so commits made after it show as changes to undo.
        layerfs
            .fork_at(
                &source_root,
                &target,
                &input.commit,
                &["-b", &branch, "--no-track", "HEAD"],
            )
            .map_err(sanitize_turn_error)?;
        let finish = || {
            let worktree_path = target
                .canonicalize()
                .map_err(|error| WorktreeError::Io(error.to_string()))?;
            let workspace_cwd = within(&worktree_path, &repository.relative_cwd);
            if !workspace_cwd.is_dir() {
                return Err(WorktreeError::Invalid(format!(
                    "Selected project directory is missing from the checkpoint: {}",
                    repository.relative_cwd.display()
                )));
            }
            let base_branch = linked_git_dir(&source_root)
                .and_then(|git_dir| checkout_base::read(&git_dir).ok().flatten());
            if let Some(base) = &base_branch {
                record_base(&worktree_path, Some(base))?;
            }
            Ok(CreatedManagedWorktree {
                repo_root: path_text(&repository.repo_root)?,
                source_cwd: path_text(&repository.source_cwd)?,
                workspace_cwd: path_text(&workspace_cwd)?,
                worktree_path: path_text(&worktree_path)?,
                branch_name: branch.clone(),
                comparison_base_ref: base_branch.clone(),
                base_branch,
                remote_url: repository.remote_url.clone(),
            })
        };
        finish().inspect_err(|_| {
            let removed = layerfs.remove(Some(&repository.repo_root), &target);
            let branch_removed = path_text(&repository.repo_root)
                .and_then(|repo_root| self.discard_branch(&repo_root, &branch));
            if let Err(error) = removed.map(drop).and(branch_removed) {
                tracing::warn!(%error, "could not take back a forked layerfs worktree");
            }
        })
    }
}

/// Accept only what `LayerFS` prints as a commit, so that a client's text is never an option or
/// a revision expression of the program.
fn validate_commit(commit: &str) -> Result<(), WorktreeError> {
    if commit.is_empty()
        || commit.len() > MAX_COMMIT_LENGTH
        || !commit.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(WorktreeError::Invalid("Invalid checkpoint".to_owned()));
    }
    Ok(())
}

fn no_checkpoints() -> WorktreeError {
    WorktreeError::Invalid(NO_CHECKPOINTS.to_owned())
}

/// Turn low-level backend errors into user-facing messages without leaking implementation names.
fn sanitize_turn_error(error: WorktreeError) -> WorktreeError {
    match error {
        WorktreeError::Io(message) if message.contains("(Busy)") => {
            WorktreeError::Io(WORKSPACE_BUSY.to_owned())
        }
        WorktreeError::Io(message) => WorktreeError::Io(strip_refusal_prefix(message)),
        error => error,
    }
}

/// Strip a `layerfs refused (<kind>): ` prefix so only the clean reason reaches the client.
fn strip_refusal_prefix(message: String) -> String {
    let Some(start) = message.find(REFUSAL_PREFIX) else {
        return message;
    };
    let after_prefix = &message[start + REFUSAL_PREFIX.len()..];
    let Some(close_paren) = after_prefix.find(')') else {
        return message;
    };
    let rest = after_prefix[close_paren + 1..].trim_start_matches([':', ' ']);
    let before = message[..start].trim_end_matches([':', ' ']);
    match (before.is_empty(), rest.is_empty()) {
        (true, false) => rest.to_owned(),
        (false, false) => format!("{before}: {rest}"),
        (false, true) => before.to_owned(),
        (true, true) => "Turn checkpoint operation was refused".to_owned(),
    }
}

#[cfg(test)]
mod tests;
