//! Worktree provisioning consumed by the unified Workspace creation workflow, and the local Git
//! adapters the worktree services coordinate.

use std::fmt::Debug;
use std::path::Path;

use domain::workspace::worktrees::{
    AppliedDirectory, ArchivedWorktreeRestore, ChangeRequestCheckout, CreatedIsolatedDirectory,
    CreatedManagedWorktree, CreatedWorktreeWorkspace, DirectoryGit, IsolatedDirectoryCreate,
    ManagedWorktreeCreate, ManagedWorktreeFork, ManagedWorktreeInfo, OwnedSuperWorkspace,
    OwnedWorktree, SharedStorageCompactOutcome, SharedStorageDoctorOutcome, SharedStoragePoolUsage,
    SharedWorkspaceUsage, SuperWorkspaceCreation, SuperWorkspaceSlot,
    WorkspaceRecoveryRuntimeError, WorktreeChangeRequest, WorktreeCreation, WorktreeCreationError,
    WorktreeError,
};

/// Blocking adapter that creates Git placement and registers it atomically with rollback.
pub trait WorktreeProvisioning: Debug + Send + Sync {
    /// Prepare the source checkout for a legacy Agent creation request.
    ///
    /// # Errors
    /// Returns invalid branch, dirty checkout, Git, or persistence failures.
    fn prepare_directory(
        &self,
        cwd: &str,
        intent: &DirectoryGit,
    ) -> Result<(), WorktreeCreationError>;

    /// Archive an owned worktree Workspace and remove its unreferenced managed checkout.
    ///
    /// Only the filesystem owner resolves and validates the managed path.
    /// # Errors
    /// Returns ownership, Git cleanup, or persistence failures without removing unrelated paths.
    fn archive(&self, workspace_id: &str, timestamp: &str) -> Result<(), WorktreeCreationError>;

    /// Create the requested workspace using the reserved identity and timestamp.
    ///
    /// # Errors
    /// Returns validation, Git, registration, or rollback failures.
    fn create(
        &self,
        input: &WorktreeCreation,
        timestamp: &str,
    ) -> Result<CreatedWorktreeWorkspace, WorktreeCreationError>;

    /// Return the isolated directory that is or contains `cwd`, with `cwd` as its selected
    /// directory, so a Workspace opened there is recorded as one.
    ///
    /// It does not wait for a creation in progress. The default knows none, as does an adapter
    /// that cannot read its records.
    fn isolated_directory(&self, _cwd: &str) -> Option<CreatedIsolatedDirectory> {
        None
    }

    /// Create a super workspace: a new directory holding one managed worktree of each
    /// selected Git project, registered as one Workspace.
    ///
    /// The default refuses with `unsupported_capability`, for an adapter that only creates
    /// single worktrees.
    ///
    /// # Errors
    /// Returns validation, project selection, Git, registration, or rollback failures. A
    /// failure removes the directory and every worktree already created in it.
    fn create_super(
        &self,
        _input: &SuperWorkspaceCreation,
        _timestamp: &str,
    ) -> Result<CreatedWorktreeWorkspace, WorktreeCreationError> {
        Err(WorktreeCreationError {
            code: "unsupported_capability",
            message: "Super workspaces are not supported by this host".to_owned(),
        })
    }

    /// Make the archived super workspace `workspace_id` active again on the directory it still
    /// has, together with the Project that owns it.
    ///
    /// The default refuses with `unsupported_capability`, as [`Self::create_super`] does.
    ///
    /// # Errors
    /// Returns unknown workspace and registry failures.
    fn reopen_super(
        &self,
        _workspace_id: &str,
        _timestamp: &str,
    ) -> Result<CreatedWorktreeWorkspace, WorktreeCreationError> {
        Err(WorktreeCreationError {
            code: "unsupported_capability",
            message: "Super workspaces are not supported by this host".to_owned(),
        })
    }
}

/// Blocking forge lookup that turns a selected change request into Git checkout facts.
pub trait ChangeRequestResolver: Debug + Send + Sync {
    /// Resolve `source` for the repository containing `cwd`, without mutating the checkout.
    /// `head_ref` overrides the local branch candidate when the caller already chose one.
    /// # Errors
    /// Returns unsupported forge, invalid request, authentication, or lookup failures.
    fn resolve_change_request(
        &self,
        cwd: &str,
        source: &WorktreeChangeRequest,
        head_ref: Option<&str>,
    ) -> Result<ChangeRequestCheckout, WorktreeError>;
}

/// Blocking adapter for server-owned linked Git checkouts.
pub trait ManagedWorktrees: Debug + Send + Sync {
    /// Resolve forge facts before choosing a worktree name or creating Git placement.
    /// # Errors
    /// Returns unsupported forge, invalid request, authentication, or lookup failures.
    fn resolve_change_request(
        &self,
        _cwd: &str,
        _source: &WorktreeChangeRequest,
        _head_ref: Option<&str>,
    ) -> Result<ChangeRequestCheckout, WorktreeError> {
        Err(WorktreeError::ForgeUnavailable)
    }

    /// Change a clean source checkout according to legacy Agent Git placement.
    ///
    /// # Errors
    /// Returns branch validation, dirtiness, or bounded Git execution failures.
    fn prepare_directory(&self, cwd: &str, intent: &DirectoryGit) -> Result<(), WorktreeError>;

    /// List managed worktrees belonging to the repository containing `cwd`.
    ///
    /// # Errors
    /// Returns a categorized Git or filesystem error.
    fn list(&self, cwd: &str) -> Result<Vec<ManagedWorktreeInfo>, WorktreeError>;

    /// Main repository root of the Git repository containing `cwd`, shared by its linked
    /// worktrees.
    ///
    /// # Errors
    /// Returns `NotGitRepository` outside a repository, or a categorized Git failure.
    fn repository_root(&self, cwd: &str) -> Result<String, WorktreeError>;

    /// Create one managed linked checkout and map the source-relative cwd into it.
    ///
    /// # Errors
    /// Returns a categorized validation, Git, or filesystem error. Failures after `git worktree
    /// add` make a best-effort rollback before returning.
    fn create(
        &self,
        input: &ManagedWorktreeCreate,
    ) -> Result<CreatedManagedWorktree, WorktreeError>;

    /// Place in the original directory that `cwd`, inside an isolated directory, is a copy of;
    /// `None` when `cwd` is in no isolated directory. The place may no longer exist.
    ///
    /// # Errors
    /// Returns a filesystem failure when the records of the isolated directories are unreadable.
    fn isolated_source(&self, cwd: &str) -> Result<Option<String>, WorktreeError>;

    /// Create one managed isolated copy of a directory outside Git and map `input.cwd` into it.
    ///
    /// # Errors
    /// Returns `DirectoryIsolationUnavailable` where the platform or the configured worktree
    /// command cannot make one, `NotGitRepository` for a missing directory, `Invalid` for an
    /// unusable name or source, or a filesystem failure. A failed call leaves no copy.
    fn create_isolated_directory(
        &self,
        input: &IsolatedDirectoryCreate,
    ) -> Result<CreatedIsolatedDirectory, WorktreeError>;

    /// Write the changes made in the isolated directory at `root` since its creation, or since
    /// the last call that wrote them, to its original directory.
    ///
    /// Unless `force` is set, a file that also changed in the original directory is a conflict,
    /// and with any conflict nothing is written.
    ///
    /// # Errors
    /// Returns `NotAllowed` for a root that is not an isolated directory of the managed root, or
    /// a filesystem failure, after which some files may already be written.
    fn apply_isolated_directory(
        &self,
        root: &str,
        force: bool,
    ) -> Result<AppliedDirectory, WorktreeError>;

    /// Replace the files of `worktree` with those it had at the checkpoint `commit`.
    ///
    /// Git's HEAD, branch and commits stay, so later commits show as changes in the working
    /// tree. The replaced files are saved as a checkpoint first. No process may use the
    /// directory meanwhile. The default refuses, for an adapter that keeps no checkpoints.
    ///
    /// # Errors
    /// Returns `NotAllowed` for a path outside the managed root, `Invalid` for a malformed
    /// commit or a checkout without checkpoints, and `Io` when `commit` is unknown or a program
    /// still uses the directory. The files stay as they were then.
    fn rewind(&self, _worktree: &OwnedWorktree, _commit: &str) -> Result<(), WorktreeError> {
        Err(WorktreeError::Invalid(
            "Checkpoints are not supported by this host".to_owned(),
        ))
    }

    /// Create one managed checkout with the files another one had at a checkpoint, on a new
    /// branch from that one's current Git commit. The source stays as it is.
    ///
    /// The default refuses, as [`Self::rewind`] does.
    ///
    /// # Errors
    /// Returns the failures of [`Self::rewind`] and [`Self::create`]. A failed call leaves
    /// neither checkout nor branch where possible.
    fn fork(&self, _input: &ManagedWorktreeFork) -> Result<CreatedManagedWorktree, WorktreeError> {
        Err(WorktreeError::Invalid(
            "Checkpoints are not supported by this host".to_owned(),
        ))
    }

    /// Directory standing as the root of the Project that owns every super workspace,
    /// created on first use.
    ///
    /// It stays empty: no checkout is inside it, so the Project root alone reaches no
    /// Workspace.
    ///
    /// # Errors
    /// Returns filesystem failures.
    fn super_project_root(&self) -> Result<String, WorktreeError>;

    /// Create the directory of a super workspace directly below the managed root.
    ///
    /// `name` is the wanted directory name. Its members take the directory name as their
    /// branch, so a numeric suffix is added until the name is free below the managed root
    /// and can be created as a local branch in every repository of `repo_roots`.
    ///
    /// # Returns
    /// The absolute path of the created directory.
    ///
    /// # Errors
    /// Returns `Invalid` for a name that is not a worktree name containing a hyphen, which
    /// keeps it apart from repository directories, and filesystem failures.
    fn create_super_directory(
        &self,
        name: &str,
        repo_roots: &[String],
    ) -> Result<String, WorktreeError>;

    /// Create one managed linked checkout at `slot` inside a super workspace directory.
    ///
    /// `input.mode` is `BranchOff`, which starts the member from its base on a new branch of
    /// exactly that name, or `Continue`, which checks out the existing local branch. The
    /// checkout directory is `slot.name`, not `input.slug`.
    ///
    /// # Errors
    /// Returns `NotAllowed` for a slot outside a super workspace directory of the managed
    /// root, `Invalid` for another mode or when the name of a new branch is taken,
    /// `BranchAlreadyCheckedOut` when a continued branch is in use, and the failures of
    /// [`Self::create`]. A failed call leaves no checkout. It also takes back the branch it
    /// made, unless that branch already holds commits of its own, and never deletes a
    /// continued one.
    fn create_member(
        &self,
        input: &ManagedWorktreeCreate,
        slot: &SuperWorkspaceSlot,
    ) -> Result<CreatedManagedWorktree, WorktreeError>;

    /// Delete the member checkout at `slot` with its uncommitted changes and unregister it
    /// from the repository at `repo_root`. The branch stays. A checkout that is already gone
    /// is not an error.
    ///
    /// # Errors
    /// Returns `NotAllowed` for a slot outside a super workspace directory of the managed
    /// root or one that a link stands in for, `Invalid` for a member name that is not one
    /// path component, or a filesystem failure when the checkout remains.
    fn remove_member(
        &self,
        slot: &SuperWorkspaceSlot,
        repo_root: &str,
    ) -> Result<(), WorktreeError>;

    /// Whether the repository at `repo_root` has the local branch `branch`.
    fn has_local_branch(&self, repo_root: &str, branch: &str) -> bool;

    /// Delete the local branch `branch` of the repository at `repo_root`, undoing a member
    /// whose checkout is already gone. A missing branch is not an error.
    ///
    /// # Errors
    /// Returns `Invalid` and keeps the branch when it holds commits no other reference
    /// reaches, and Git failures, including a branch that is still checked out.
    fn discard_branch(&self, repo_root: &str, branch: &str) -> Result<(), WorktreeError>;

    /// Delete a super workspace directory with everything in it and unregister its
    /// worktrees from their repositories.
    ///
    /// # Errors
    /// Returns `NotAllowed` for a path that is not directly below the managed root, or a
    /// filesystem failure when the directory remains.
    fn remove_super_directory(&self, owned: &OwnedSuperWorkspace) -> Result<(), WorktreeError>;

    /// Resolve a path, possibly below a worktree root, into an ownership proof.
    ///
    /// # Errors
    /// Returns `NotAllowed` for paths outside the managed root.
    fn owned(&self, path: &str) -> Result<OwnedWorktree, WorktreeError>;

    /// Resolve a managed worktree path from repository and slug.
    ///
    /// # Errors
    /// Returns validation or Git inspection errors.
    fn path_for_slug(&self, repo_root: &str, slug: &str) -> Result<String, WorktreeError>;

    /// Return whether `candidate` is the root or a descendant of `root` after normalization.
    fn contains(&self, root: &str, candidate: &str) -> bool;

    /// Delete a proven managed worktree or isolated directory and prune stale Git administration state.
    ///
    /// # Errors
    /// Returns only after both Git and recursive filesystem removal fail to remove the target.
    fn remove(&self, worktree: &OwnedWorktree) -> Result<(), WorktreeError>;
}

/// Blocking local runtime used by archived Workspace recovery.
pub trait WorkspaceRecoveryRuntime: Debug + Send + Sync {
    /// Return true only when the exact path currently names a directory.
    fn is_directory(&self, path: &str) -> bool;

    /// Recreate the saved linked checkout and selected descendant directory.
    ///
    /// # Errors
    /// Returns a categorized validation, Git, or filesystem failure. An unsuccessful restore
    /// removes any worktree created during the attempt before returning where possible.
    fn restore_worktree(
        &self,
        input: &ArchivedWorktreeRestore,
    ) -> Result<(), WorkspaceRecoveryRuntimeError>;
}

/// Blocking adapter for workspaces that keep their files in shared, deduplicated storage pools.
///
/// Which backend provides the pools is known to the adapter only: pool identifiers are opaque and
/// the errors of [`compact`](Self::compact) and [`doctor`](Self::doctor) do not name it.
pub trait SharedWorkspaceStorage: Debug + Send + Sync {
    /// Return the logical usage and backing pool of the workspace at or around `path`, or
    /// `Ok(None)` when its files are not in a shared pool of this host.
    ///
    /// # Errors
    /// Returns a categorized `WorktreeError` when the workspace cannot be inspected.
    fn workspace_usage(&self, path: &Path) -> Result<Option<SharedWorkspaceUsage>, WorktreeError>;

    /// Summarize disk usage, deduplicated bytes and reclaimable space of every pool of this host.
    ///
    /// # Errors
    /// Returns a categorized `WorktreeError` when the pools cannot be queried.
    fn pools(&self) -> Result<Vec<SharedStoragePoolUsage>, WorktreeError>;

    /// Save the workspaces of `pool` (or of every pool when `None`), take the idle ones offline,
    /// compact, and bring every workspace back.
    ///
    /// # Errors
    /// Returns a categorized `WorktreeError` when compacting or bringing a workspace back fails.
    fn compact(
        &self,
        pool: Option<&str>,
    ) -> Result<Vec<SharedStorageCompactOutcome>, WorktreeError>;

    /// Check the health of `pool` (or of every pool when `None`).
    ///
    /// # Errors
    /// Returns a categorized `WorktreeError` when the pools cannot be listed.
    fn doctor(&self, pool: Option<&str>) -> Result<Vec<SharedStorageDoctorOutcome>, WorktreeError>;
}
