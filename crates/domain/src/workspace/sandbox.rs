//! OS-enforced write confinement for Agent processes in a sandboxed Workspace.
//!
//! The Workspace record carries the isolation level; this module states which paths a
//! confined Agent process tree may write, and which daemon state it may not read.
//! Platform adapters resolve and enforce the policy.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::workspace::records::PersistedWorkspaceRecord;

/// OS write confinement of a Workspace's Agent processes, persisted with the Workspace.
///
/// Creation requests carry the level under these names. Records and descriptors use
/// [`split`], because readers released before `read_only` reject it as a `sandbox` value.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceSandbox {
    /// On a managed linked worktree or isolated directory: Agent processes may write only that
    /// checkout, its Git metadata and provider state.
    WorktreeWrites,
    /// On an existing directory: Agent processes may write no project or user file, only
    /// provider state and temporary directories.
    ReadOnly,
}

/// Confinement requested for one Agent launch in a sandboxed Workspace.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WriteConfinement {
    level: WorkspaceSandbox,
    root: PathBuf,
    isolated_directory: bool,
    daemon_state: Option<PathBuf>,
}

/// Daemon data directory subtrees that hold user content rather than daemon state.
///
/// Managed worktrees are checkouts, `uploads` holds files clients sent, Timeline entries name
/// pictures in `agents/provider-images` by absolute path, and `notepads` holds the Workspace
/// notepads. Everything else in the data directory, such as `local-api.token`, Bot and Hub
/// credentials and the Timeline databases, is daemon state.
pub const DAEMON_USER_CONTENT: [&str; 4] =
    ["worktrees", "uploads", "agents/provider-images", "notepads"];

impl WriteConfinement {
    /// Return the confinement required by `workspace`, or none for an unsandboxed Workspace.
    ///
    /// The recorded checkout root is preferred over the selected directory, which may be a
    /// subdirectory of the checkout.
    #[must_use]
    pub fn for_workspace(workspace: &PersistedWorkspaceRecord) -> Option<Self> {
        workspace.sandbox.map(|level| Self {
            level,
            root: PathBuf::from(workspace.worktree_root.as_deref().unwrap_or(&workspace.cwd)),
            isolated_directory: workspace.is_isolated_directory(),
            daemon_state: None,
        })
    }

    /// Hide the daemon data directory `data_directory`, except [`DAEMON_USER_CONTENT`], from
    /// the confined process tree's reads.
    #[must_use]
    pub fn hiding_daemon_state(mut self, data_directory: PathBuf) -> Self {
        self.daemon_state = Some(data_directory);
        self
    }

    /// Daemon data directory the confined process tree may not read, when the host named one.
    #[must_use]
    pub fn daemon_state(&self) -> Option<&Path> {
        self.daemon_state.as_deref()
    }

    /// Whether [`Self::root`] is an isolated copy of a directory outside Git, which has no Git
    /// directories to open.
    #[must_use]
    pub fn is_isolated_directory(&self) -> bool {
        self.isolated_directory
    }

    /// Isolation level recorded with the Workspace.
    #[must_use]
    pub fn level(&self) -> WorkspaceSandbox {
        self.level
    }

    /// Recorded Workspace root, before platform path resolution: the only project tree
    /// `WorktreeWrites` opens, and the tree `ReadOnly` seals.
    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }
}

/// Record and descriptor encoding of an optional [`WorkspaceSandbox`], for a flattened field.
///
/// `worktree_writes` stays under `sandbox`, the only value readers released before
/// `read_only` accept there; `read_only` is the separate flag `readOnly: true`. Those readers
/// ignore the flag instead of failing to load every Workspace, at the cost of treating the
/// Workspace as unsandboxed. Both keys are absent for an unsandboxed Workspace.
pub mod split {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    use super::WorkspaceSandbox;

    /// The one level older readers accept under `sandbox`.
    #[derive(Clone, Copy, Serialize, Deserialize)]
    #[serde(rename_all = "snake_case")]
    enum Legacy {
        WorktreeWrites,
    }

    #[derive(Default, Serialize, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Fields {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sandbox: Option<Legacy>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        read_only: bool,
    }

    /// Write `level` as its `sandbox` or `readOnly` key, or as neither when it is absent.
    ///
    /// # Errors
    ///
    /// Returns the serializer's own failure.
    pub fn serialize<S: Serializer>(
        level: &Option<WorkspaceSandbox>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        match level {
            None => Fields::default(),
            Some(WorkspaceSandbox::WorktreeWrites) => Fields {
                sandbox: Some(Legacy::WorktreeWrites),
                read_only: false,
            },
            Some(WorkspaceSandbox::ReadOnly) => Fields {
                sandbox: None,
                read_only: true,
            },
        }
        .serialize(serializer)
    }

    /// Read the level from the `sandbox` and `readOnly` keys; when both are set, the stricter
    /// `read_only` wins.
    ///
    /// # Errors
    ///
    /// Returns the deserializer's failure, including an unknown `sandbox` value.
    pub fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Option<WorkspaceSandbox>, D::Error> {
        let fields = Fields::deserialize(deserializer)?;
        Ok(if fields.read_only {
            Some(WorkspaceSandbox::ReadOnly)
        } else {
            fields
                .sandbox
                .map(|Legacy::WorktreeWrites| WorkspaceSandbox::WorktreeWrites)
        })
    }
}

/// Writable locations for one confined process tree, and the trees it may not read.
///
/// Reads are restricted only below hidden trees, which hold daemon credentials and other
/// sessions' secrets; revealed trees and files inside them stay readable, and so do the
/// writable locations inside them.
///
/// Paths are absolute and already resolved to their real locations. Protected paths stay
/// read-only even inside an allowed tree, because unconfined processes execute them later.
/// Reopened trees and prefixes are writable again inside a protected path, and protected
/// paths inside a reopened tree stay read-only.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WritePolicy {
    trees: Vec<PathBuf>,
    prefixes: Vec<PathBuf>,
    protected: Vec<PathBuf>,
    reopened: Vec<PathBuf>,
    reopened_prefixes: Vec<PathBuf>,
    /// Root of a read-only Workspace: protected, with later allowances inside it reopened.
    sealed: Option<PathBuf>,
    hidden: Vec<PathBuf>,
    revealed: Vec<PathBuf>,
    revealed_files: Vec<PathBuf>,
}

/// Shared Git directory entries that unconfined Git or the daemon would execute or obey: the
/// configuration and hooks, the main checkout's own configuration, and the private
/// directories of the other linked worktrees and of the main checkout's submodules, whose
/// configuration, hooks and common-dir pointers steer Git run in those checkouts.
const PROTECTED_GIT_ENTRIES: [&str; 5] =
    ["config", "hooks", "config.worktree", "worktrees", "modules"];

impl WritePolicy {
    /// Allow a linked worktree together with the Git directories that `git commit` writes.
    ///
    /// # Arguments
    ///
    /// * `worktree` - Real path of the checkout directory.
    /// * `git_dir` - Real path of the worktree's private Git directory.
    /// * `common_dir` - Real path of the repository's shared Git directory.
    ///
    /// # Returns
    ///
    /// A policy that allows the checkout and both Git directories. It protects the
    /// worktree's `.git` pointer, [`PROTECTED_GIT_ENTRIES`] of the shared directory, and the
    /// private configuration and common-dir pointer. A private directory inside the protected
    /// `worktrees` directory is reopened.
    #[must_use]
    pub fn worktree(worktree: &Path, git_dir: &Path, common_dir: &Path) -> Self {
        let mut protected = Vec::with_capacity(PROTECTED_GIT_ENTRIES.len() + 3);
        protected.push(worktree.join(".git"));
        protected.extend(
            PROTECTED_GIT_ENTRIES
                .iter()
                .map(|entry| common_dir.join(entry)),
        );
        if git_dir != common_dir {
            protected.push(git_dir.join("config.worktree"));
        }
        protected.push(git_dir.join("commondir"));
        let mut trees = vec![worktree.to_path_buf(), common_dir.to_path_buf()];
        if !git_dir.starts_with(common_dir) {
            trees.push(git_dir.to_path_buf());
        }
        let reopened = (git_dir != common_dir && git_dir.starts_with(common_dir))
            .then(|| git_dir.to_path_buf())
            .into_iter()
            .collect();
        Self {
            trees,
            protected,
            reopened,
            ..Self::default()
        }
    }

    /// Allow the isolated copy of a directory outside Git at real path `root`, and no other
    /// project location: neither the original directory nor another copy.
    ///
    /// `.git` stays read-only. The copy has none, and a repository made there by a confined
    /// process could name commands that unconfined Git runs later.
    #[must_use]
    pub fn isolated_directory(root: &Path) -> Self {
        Self {
            trees: vec![root.to_path_buf()],
            protected: vec![root.join(".git")],
            ..Self::default()
        }
    }

    /// Allow no project location and keep the Workspace at real path `root` read-only.
    ///
    /// `root` is protected, so it stays read-only inside a location that is writable for
    /// another reason, such as a shared temporary directory. Locations allowed afterwards
    /// strictly inside `root`, such as provider state below a Workspace opened on the home
    /// directory, are reopened; one equal to `root` stays read-only.
    #[must_use]
    pub fn read_only(root: &Path) -> Self {
        Self {
            protected: vec![root.to_path_buf()],
            sealed: Some(root.to_path_buf()),
            ..Self::default()
        }
    }

    /// Allow writes anywhere below `path`, including creating `path` itself.
    pub fn allow_tree(&mut self, path: PathBuf) {
        if self.seals(&path) {
            self.reopened.push(path.clone());
        }
        self.trees.push(path);
    }

    /// Allow writes to every path whose spelling starts with `path`, such as atomic-rename
    /// siblings of a state file.
    pub fn allow_prefix(&mut self, path: PathBuf) {
        if self.seals(&path) {
            self.reopened_prefixes.push(path.clone());
        }
        self.prefixes.push(path);
    }

    /// Root of a read-only Workspace, when this policy seals one.
    ///
    /// Backends must also keep its ancestors from being renamed: inside a writable location
    /// that would move the root to a path no protection names.
    #[must_use]
    pub fn sealed(&self) -> Option<&Path> {
        self.sealed.as_deref()
    }

    /// Whether `path` lies strictly inside the root of a read-only Workspace.
    fn seals(&self, path: &Path) -> bool {
        self.sealed
            .as_deref()
            .is_some_and(|root| path != root && path.starts_with(root))
    }

    /// Keep `path` and everything below it read-only, even inside an allowed tree.
    pub fn protect(&mut self, path: PathBuf) {
        self.protected.push(path);
    }

    /// Writable directory trees.
    #[must_use]
    pub fn trees(&self) -> &[PathBuf] {
        &self.trees
    }

    /// Writable path-spelling prefixes.
    #[must_use]
    pub fn prefixes(&self) -> &[PathBuf] {
        &self.prefixes
    }

    /// Read-only exceptions inside the writable locations.
    #[must_use]
    pub fn protected(&self) -> &[PathBuf] {
        &self.protected
    }

    /// Trees writable again inside a protected path; backends apply them after the
    /// protections, then protect again the protected paths inside them.
    #[must_use]
    pub fn reopened(&self) -> &[PathBuf] {
        &self.reopened
    }

    /// Path-spelling prefixes writable again inside a protected path, applied with
    /// [`Self::reopened`].
    #[must_use]
    pub fn reopened_prefixes(&self) -> &[PathBuf] {
        &self.reopened_prefixes
    }

    /// Keep `path` and everything below it unreadable, apart from revealed locations.
    pub fn hide(&mut self, path: PathBuf) {
        self.hidden.push(path);
    }

    /// Keep the tree at `path` readable inside a hidden tree.
    pub fn reveal_tree(&mut self, path: PathBuf) {
        self.revealed.push(path);
    }

    /// Keep the single file at `path` readable inside a hidden tree.
    pub fn reveal_file(&mut self, path: PathBuf) {
        self.revealed_files.push(path);
    }

    /// Trees whose contents the confined process tree may not read.
    #[must_use]
    pub fn hidden(&self) -> &[PathBuf] {
        &self.hidden
    }

    /// Trees readable inside a hidden tree: the revealed ones and the writable trees there,
    /// which a process could not use without reading them.
    pub fn readable_trees(&self) -> impl Iterator<Item = &Path> {
        self.revealed
            .iter()
            .chain(
                self.trees
                    .iter()
                    .filter(|tree| self.hidden.iter().any(|hidden| tree.starts_with(hidden))),
            )
            .map(PathBuf::as_path)
    }

    /// Files readable inside a hidden tree.
    #[must_use]
    pub fn readable_files(&self) -> &[PathBuf] {
        &self.revealed_files
    }

    /// Protected paths inside a reopened tree, which backends protect again after reopening.
    pub fn reprotected(&self) -> impl Iterator<Item = &Path> {
        self.protected
            .iter()
            .filter(|path| self.reopened.iter().any(|tree| path.starts_with(tree)))
            .map(PathBuf::as_path)
    }
}

#[cfg(test)]
mod tests;
