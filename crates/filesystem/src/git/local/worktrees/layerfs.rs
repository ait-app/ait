//! `LayerFS` managed worktrees through the `git-layerfs` library (Linux and macOS).
//!
//! The library drives the official `layerfs` program (2.0.1 and later). Its data is isolated under
//! `<worktrees_root>/.layerfs`, so Ait never touches worktrees of the user's own `git layerfs`.

#[cfg_attr(
    not(any(target_os = "linux", target_os = "macos")),
    path = "layerfs/unsupported.rs"
)]
mod backend;

use std::path::{Path, PathBuf};

pub(in crate::git::local) use backend::LayerFs;

/// Configured `gitWorktreeSubcommand` value that selects the `LayerFS` backend.
const SUBCOMMAND: &str = "layerfs";

/// Whether `LayerFS` runs on this system. Elsewhere every worktree is a plain Git one.
pub(super) const SUPPORTED: bool = cfg!(any(target_os = "linux", target_os = "macos"));

/// A copy of a directory outside Git that is kept in `LayerFS`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct CopiedDirectory {
    /// Original directory.
    pub(super) source: PathBuf,
    /// Mountpoint of the copy.
    pub(super) root: PathBuf,
}

/// Report whether `subcommand` selects the `LayerFS` worktree backend.
pub(crate) fn is_layerfs_subcommand(subcommand: &str) -> bool {
    subcommand == SUBCOMMAND
}

/// Report whether `path` is a mountpoint or contains an active mount beneath it.
///
/// An unreadable mount table counts as a mount, so nothing is deleted while it is unknown whether
/// a mounted filesystem would lose its files.
pub(super) fn contains_mount(path: &Path) -> bool {
    backend::contains_mount(path).unwrap_or_else(|error| {
        tracing::warn!(path = %path.display(), %error, "could not read mounts; assuming one");
        true
    })
}

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
mod tests;
