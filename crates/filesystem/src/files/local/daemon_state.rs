//! Keeps the daemon's own data directory out of reach of workspace file access.
//!
//! A workspace rooted at the user's home (or any ancestor of the data directory) would otherwise
//! expose the local API token, Bot credentials and the timeline databases to every connected
//! client. Only the subtrees that hold user content stay reachable: managed worktrees, the files
//! clients uploaded themselves, the pictures provider adapters store for the timeline and the
//! workspace notepads.

use std::path::{Path, PathBuf};

use super::{absolute, resolve_missing};
use crate::files::ports::FileError;

/// Message returned when a request reaches into the daemon data directory.
pub(super) const DENIED: &str = "Access to daemon state is not allowed";

/// Data directory subtrees that hold user content rather than daemon state.
///
/// Timeline entries name pictures in `agents/provider-images` by absolute path, and the Notepad
/// tab edits `notepads/<workspace>/notepad.md` from its own folder; clients reach both through
/// the file methods.
const USER_CONTENT: [&str; 4] = ["worktrees", "uploads", "agents/provider-images", "notepads"];

/// The daemon data directory and its user-content exceptions, as canonical paths.
#[derive(Debug)]
pub(super) struct DaemonState {
    root: PathBuf,
    user_content: [PathBuf; 4],
}

impl DaemonState {
    /// Resolve `data_directory` through existing symlinks so it compares with resolved requests.
    pub(super) fn new(data_directory: &Path) -> Self {
        let root = absolute(data_directory.to_owned())
            .and_then(|path| resolve_missing(&path))
            .unwrap_or_else(|_| data_directory.to_owned());
        let user_content = USER_CONTENT.map(|name| root.join(name));
        Self { root, user_content }
    }

    /// Whether the canonical `path` lies inside daemon state outside the user-content subtrees.
    pub(super) fn protects(&self, path: &Path) -> bool {
        path.starts_with(&self.root)
            && !self
                .user_content
                .iter()
                .any(|allowed| path.starts_with(allowed))
    }

    /// Refuse access to a canonical `path` inside daemon state.
    pub(super) fn guard(&self, path: &Path) -> Result<(), FileError> {
        if self.protects(path) {
            return Err(FileError(DENIED.to_owned()));
        }
        Ok(())
    }

    /// Refuse to delete, move or copy a canonical `path` whose tree contains daemon state.
    pub(super) fn guard_tree(&self, path: &Path, verb: &str) -> Result<(), FileError> {
        if self.root.starts_with(path) {
            return Err(FileError(format!(
                "Cannot {verb} a folder that contains daemon state"
            )));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
