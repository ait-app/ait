//! Fast removal of a managed checkout: move it aside, then delete it off the request path.
//!
//! Deleting a large checkout (dependency folders, build output) can take minutes. Renaming it
//! into a trash directory on the same volume takes constant time, so an archive returns at once
//! and its path is free for a new or restored worktree; the files go on a background thread.

use std::path::{Path, PathBuf};

use super::create_private_directory;

/// Directory below the managed root that holds checkouts waiting for deletion.
/// Repository directories are base36 hashes, so a dot name never collides with one.
const TRASH_DIRECTORY: &str = ".trash";

/// Move `checkout` into the trash directory of `root`.
///
/// # Returns
/// The checkout's location in the trash, or none when it cannot be renamed there (it is
/// absent, holds an active mount, is on another volume, or is held open on Windows) and must
/// be removed in place.
pub(super) fn move_aside(root: &Path, checkout: &Path) -> Option<PathBuf> {
    if contains_mount(checkout) {
        return None;
    }
    let trash = root.join(TRASH_DIRECTORY);
    create_private_directory(&trash).ok()?;
    let name = checkout.file_name()?.to_string_lossy();
    let target = trash.join(format!("{name}-{}", uuid::Uuid::new_v4().simple()));
    std::fs::rename(checkout, &target).ok()?;
    Some(target)
}

/// Delete a checkout that [`move_aside`] trashed, on its own thread.
/// A failure leaves it in the trash for [`purge`] at the next start.
pub(super) fn delete_in_background(trashed: PathBuf) {
    let spawned = std::thread::Builder::new()
        .name("worktree-trash".to_owned())
        .spawn(move || delete(&trashed));
    if let Err(error) = spawned {
        tracing::warn!(%error, "could not start trashed worktree deletion");
    }
}

/// Delete every checkout left in the trash of `root`, such as one whose deletion a stopped
/// daemon interrupted.
pub(super) fn purge(root: &Path) {
    let Ok(entries) = std::fs::read_dir(root.join(TRASH_DIRECTORY)) else {
        return;
    };
    for entry in entries.flatten() {
        delete(&entry.path());
    }
}

/// Report whether `path` is a mountpoint or contains an active mount beneath it.
///
/// Delegates to the cross-platform mount table inspection in [`super::layerfs`] so a managed
/// worktree or super workspace backed by a mounted filesystem (`LayerFS` FUSE on Linux or
/// loopback `NFSv3` on macOS) is never renamed into `.trash/` or wiped with `remove_dir_all`.
/// An unreadable mount table counts as an active mount.
pub(super) fn contains_mount(path: &Path) -> bool {
    super::layerfs::contains_mount(path)
}

fn delete(trashed: &Path) {
    if contains_mount(trashed) {
        tracing::warn!(
            path = %trashed.display(),
            "refused to delete trashed worktree containing an active mount"
        );
        return;
    }
    match std::fs::remove_dir_all(trashed) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => tracing::warn!(
            path = %trashed.display(),
            %error,
            "could not delete trashed worktree"
        ),
    }
}

#[cfg(test)]
mod tests;
