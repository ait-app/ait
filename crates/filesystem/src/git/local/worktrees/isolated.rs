//! Isolated copies of directories outside Git.

use std::path::{Path, PathBuf};

use domain::workspace::worktrees::{
    AppliedDirectory, CreatedIsolatedDirectory, IsolatedDirectoryCreate, OwnedWorktree,
    WorktreeError,
};
use model::storage::daemon_config::DaemonConfigStore;

use super::{
    LocalManagedWorktrees, available_path, canonical_directory, create_private_directory, layerfs,
    normalized_absolute, path_text, validate_slug, within,
};

/// Report whether [`create`] would accept the directory `cwd` outside Git, given the platform,
/// the configured worktree command and the place of the managed root `root`.
///
/// It does not start `layerfs`: a missing program is reported when a copy is made.
pub(in crate::git::local) fn can_isolate(
    root: &Path,
    config: Option<&dyn DaemonConfigStore>,
    cwd: &Path,
) -> bool {
    if !layerfs::SUPPORTED
        || !super::super::worktree_subcommand(config)
            .is_ok_and(|command| layerfs::is_layerfs_subcommand(command.as_str()))
    {
        return false;
    }
    let (Ok(root), Ok(cwd)) = (normalized_absolute(root), normalized_absolute(cwd)) else {
        return false;
    };
    if cwd.starts_with(&root) {
        // Such a copy leads to its original directory; nothing else there is a source.
        return layerfs::LayerFs::new(&root, None)
            .directory(&cwd)
            .is_ok_and(|found| found.is_some());
    }
    !root.starts_with(&cwd)
}

/// Implement [`model::workspace::worktrees::ManagedWorktrees::isolated_source`].
pub(super) fn source(
    managed: &LocalManagedWorktrees,
    cwd: &str,
) -> Result<Option<String>, WorktreeError> {
    let cwd = normalized_absolute(Path::new(cwd))?;
    if !cwd.starts_with(normalized_absolute(&managed.root)?) {
        return Ok(None);
    }
    let Some(copy) = managed.layerfs().directory(&cwd)? else {
        return Ok(None);
    };
    let relative = cwd
        .strip_prefix(&copy.root)
        .map_err(|_| WorktreeError::NotAllowed)?;
    path_text(&within(&copy.source, relative)).map(Some)
}

/// Implement [`model::workspace::worktrees::ManagedWorktrees::create_isolated_directory`].
pub(super) fn create(
    managed: &LocalManagedWorktrees,
    input: &IsolatedDirectoryCreate,
) -> Result<CreatedIsolatedDirectory, WorktreeError> {
    let command = managed.subcommand()?;
    if !layerfs::SUPPORTED || !layerfs::is_layerfs_subcommand(command.as_str()) {
        return Err(WorktreeError::DirectoryIsolationUnavailable);
    }
    validate_slug(&input.slug)?;
    let source = canonical_directory(&input.source)?;
    let cwd = canonical_directory(&input.cwd)?;
    let relative = cwd.strip_prefix(&source).map_err(|_| {
        WorktreeError::Invalid("Workspace cwd is outside the isolated directory".to_owned())
    })?;
    let managed_root = normalized_absolute(&managed.root)?;
    if managed_root.starts_with(&source) || source.starts_with(&managed_root) {
        return Err(WorktreeError::Invalid(format!(
            "Cannot isolate {}: it contains, or is inside, the directory Ait keeps worktrees in",
            source.display()
        )));
    }

    let project_root = managed.project_root(&source);
    create_private_directory(&managed.root)?;
    create_private_directory(&project_root)?;
    let target = available_path(&project_root.join(&input.slug))?;
    managed
        .layerfs()
        .add_directory(&source, &target)
        .map_err(sanitize_backend_error)?;

    let created = describe(&source, &target, relative);
    if created.is_err() {
        let owned = OwnedWorktree {
            path: path_text(&target)?,
            repo_root: None,
        };
        let _ = managed.remove_worktree(&owned, command.as_str());
    }
    created
}

fn describe(
    source: &Path,
    target: &Path,
    relative: &Path,
) -> Result<CreatedIsolatedDirectory, WorktreeError> {
    let root: PathBuf = target
        .canonicalize()
        .map_err(|error| WorktreeError::Io(error.to_string()))?;
    let workspace_cwd = within(&root, relative);
    if !workspace_cwd.is_dir() {
        return Err(WorktreeError::Invalid(format!(
            "Selected directory is missing from the isolated copy: {}",
            workspace_cwd.display()
        )));
    }
    Ok(CreatedIsolatedDirectory {
        source: path_text(source)?,
        root: path_text(&root)?,
        workspace_cwd: path_text(&workspace_cwd)?,
    })
}

/// Implement [`model::workspace::worktrees::ManagedWorktrees::apply_isolated_directory`].
///
/// It works whatever worktree command is configured now, as removal does.
pub(super) fn apply(
    managed: &LocalManagedWorktrees,
    root: &str,
    force: bool,
) -> Result<AppliedDirectory, WorktreeError> {
    let root = managed.owned_root(root)?;
    let backend = managed.layerfs();
    let copy = backend
        .directory(&root)?
        .filter(|copy| copy.root == root)
        .ok_or(WorktreeError::NotAllowed)?;
    // Writing would make a new directory there with only the changed files.
    if !copy.source.is_dir() {
        return Err(WorktreeError::Invalid(format!(
            "The original directory no longer exists: {}",
            copy.source.display()
        )));
    }
    backend
        .apply_directory(&root, force)
        .map_err(sanitize_backend_error)
}

/// Remove the internal `"layerfs refused (<kind>): "` prefix from backend I/O errors so callers
/// and client UIs see a clean, backend-agnostic reason.
fn sanitize_backend_error(error: WorktreeError) -> WorktreeError {
    match error {
        WorktreeError::Io(message) => {
            let cleaned = strip_refusal_prefix(&message)
                .map(str::to_owned)
                .unwrap_or(message);
            WorktreeError::Io(cleaned)
        }
        other => other,
    }
}

fn strip_refusal_prefix(message: &str) -> Option<&str> {
    let rest = message.strip_prefix("layerfs refused (")?;
    let (_, reason) = rest.split_once("): ")?;
    let reason = reason.trim();
    (!reason.is_empty()).then_some(reason)
}

#[cfg(test)]
mod tests;
