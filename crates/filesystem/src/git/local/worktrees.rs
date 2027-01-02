//! Local managed Git worktree adapter.

mod change_request;
mod directory;
mod include;
mod isolated;
pub(in crate::git::local) mod layerfs;
mod removal;
pub(super) mod turns;

use std::fs::{File, OpenOptions};
use std::path::{Component, Path, PathBuf};
use std::process::ExitStatus;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use chrono::{DateTime, Utc};
use domain::storage::daemon_config::GitWorktreeSubcommand;
use domain::workspace::provisioning::PROJECT_CONFIG_FILE_NAME;
use domain::workspace::records::PersistedWorkspaceRecord;
use sha2::{Digest, Sha256};

use domain::workspace::worktrees::{
    AppliedDirectory, ArchivedWorktreeRestore, ChangeRequestCheckout, CreatedIsolatedDirectory,
    CreatedManagedWorktree, DirectoryGit, IsolatedDirectoryCreate, ManagedWorktreeCreate,
    ManagedWorktreeFork, ManagedWorktreeInfo, OwnedSuperWorkspace, OwnedWorktree,
    SharedStorageCompactOutcome, SharedStorageDoctorOutcome, SharedStoragePoolUsage,
    SharedWorkspaceUsage, SuperWorkspaceSlot, WorkspaceRecoveryRuntimeError, WorktreeChangeRequest,
    WorktreeCreateMode, WorktreeError,
};
use model::storage::daemon_config::DaemonConfigStore;
use model::workspace::worktrees::{
    ChangeRequestResolver, ManagedWorktrees, SharedWorkspaceStorage, WorkspaceRecoveryRuntime,
};

pub(super) use isolated::can_isolate;

use crate::support::checkout_base;
use crate::support::process::{self, Bounds, CURRENT_BRANCH_ARGUMENTS, RunError};

const OUTPUT_LIMIT: u64 = 64 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(10);
const WRITE_TIMEOUT: Duration = Duration::from_secs(120);
/// Empty directory below the managed root that is the root of the super workspace Project.
/// The leading dot keeps it apart from repository and super workspace directories.
const SUPER_PROJECT_DIRECTORY: &str = ".super-workspaces";

/// Local Git adapter that owns worktrees below one server data directory.
#[derive(Debug, Clone)]
pub struct LocalManagedWorktrees {
    root: PathBuf,
    config: Option<Arc<dyn DaemonConfigStore>>,
    change_requests: Arc<dyn ChangeRequestResolver>,
    layerfs_program: Option<PathBuf>,
}

impl LocalManagedWorktrees {
    /// Select the base directory whose `<repository-hash>/<slug>` children are server-owned.
    /// `change_requests` resolves forge-backed checkouts before Git placement.
    #[must_use]
    pub fn new(root: PathBuf, change_requests: Arc<dyn ChangeRequestResolver>) -> Self {
        Self {
            root,
            config: None,
            change_requests,
            layerfs_program: None,
        }
    }

    /// Return this adapter with live Host `config` for Git worktree operations.
    #[must_use]
    pub fn with_daemon_config(mut self, config: Arc<dyn DaemonConfigStore>) -> Self {
        self.config = Some(config);
        self
    }

    #[cfg(test)]
    pub(crate) fn with_layerfs_program(mut self, program: PathBuf) -> Self {
        self.layerfs_program = Some(program);
        self
    }

    fn subcommand(&self) -> Result<GitWorktreeSubcommand, WorktreeError> {
        super::worktree_subcommand(self.config.as_deref())
            .map_err(|error| WorktreeError::Io(error.to_string()))
    }

    fn repository(cwd: &str) -> Result<Repository, WorktreeError> {
        let cwd = canonical_directory(cwd)?;
        let checkout_root = git_path(&cwd, &["rev-parse", "--show-toplevel"])?;
        let repo_root = main_repository_root(&cwd)?;
        let relative_cwd = cwd
            .strip_prefix(&checkout_root)
            .map(Path::to_path_buf)
            .map_err(|_| {
                WorktreeError::Invalid("Workspace cwd is outside its source worktree".to_owned())
            })?;
        let remote_url = optional_git(&repo_root, &["remote", "get-url", "origin"]);
        Ok(Repository {
            source_cwd: cwd,
            checkout_root,
            repo_root,
            relative_cwd,
            remote_url,
        })
    }

    fn project_root(&self, repo_root: &Path) -> PathBuf {
        self.root.join(repository_hash(repo_root))
    }

    /// Record, for every active managed worktree in `workspaces` that has no base branch of
    /// its own yet, the base the workspace registry saved for it. Worktrees created before
    /// bases were recorded, and ones whose record was lost, take their base this way.
    ///
    /// The worktree's Git directory is read from its `.git` pointer, so a worktree that needs
    /// nothing costs a few small file reads. Git runs only to confirm that a bare name saved
    /// by an older server is a branch. A workspace without a usable saved base, outside the
    /// managed root, or whose worktree is missing is skipped.
    ///
    /// # Returns
    /// The number of worktrees that took a base.
    #[must_use]
    pub fn adopt_saved_bases(&self, workspaces: &[PersistedWorkspaceRecord]) -> usize {
        workspaces
            .iter()
            .filter(|workspace| self.adopt_saved_base(workspace))
            .count()
    }

    fn adopt_saved_base(&self, workspace: &PersistedWorkspaceRecord) -> bool {
        if workspace.is_archived() || !workspace.is_managed_worktree {
            return false;
        }
        let (Some(root), Some(saved)) = (&workspace.worktree_root, &workspace.base_branch) else {
            return false;
        };
        // A workspace that checked out an existing branch saved that branch itself.
        let Some(base) = checkout_base::saved_branch(saved).filter(|base| {
            *base != workspace.display_name && Some(*base) != workspace.branch.as_deref()
        }) else {
            return false;
        };
        let Ok(root) = self.owned_root(root) else {
            return false;
        };
        let Some(git_dir) = linked_git_dir(&root) else {
            return false;
        };
        if !matches!(checkout_base::read(&git_dir), Ok(None)) {
            return false;
        }
        // A full reference was a branch when it was saved. A bare name from an older server
        // can also be a tag, an abbreviated commit or another remote's branch.
        (saved.starts_with("refs/") || branch_exists(&root, base))
            && checkout_base::write(&git_dir, base).is_ok()
    }

    /// Delete the checkouts that earlier removals moved aside but did not finish deleting,
    /// such as when the daemon stopped mid-deletion. Blocks until done; run it off the
    /// startup path.
    pub fn purge_removed(&self) {
        removal::purge(&self.root);
    }

    /// Remount managed `LayerFS` worktrees on a background thread and wait at most `limit` for it.
    ///
    /// The daemon needs the folders of its worktrees, but a `LayerFS` that hangs must not keep it
    /// from starting; the remount then goes on in the background.
    ///
    /// # Returns
    /// Whether the remount ended within `limit`.
    pub fn remount_worktrees_within(&self, limit: Duration) -> bool {
        if let Err(error) = self.layerfs().protect_unmounted() {
            tracing::warn!(%error, "could not protect unmounted layerfs worktrees");
        }
        let (done, ended) = std::sync::mpsc::channel();
        let managed = self.clone();
        let spawned = std::thread::Builder::new()
            .name("worktree-layerfs-remount".to_owned())
            .spawn(move || {
                managed.remount_worktrees();
                let _ = done.send(());
            });
        if let Err(error) = spawned {
            tracing::warn!(%error, "could not start layerfs worktree remount");
            return false;
        }
        let ended = ended.recv_timeout(limit).is_ok();
        if !ended {
            tracing::warn!(
                seconds = limit.as_secs(),
                "layerfs worktree remount is slow; it continues in the background"
            );
        }
        ended
    }

    /// The `LayerFS` backend of this managed root, whatever subcommand is configured now.
    fn layerfs(&self) -> layerfs::LayerFs {
        layerfs::LayerFs::new(&self.root, self.layerfs_program.as_deref())
    }

    /// Remount every `LayerFS` worktree under this managed root; without any this does nothing.
    fn remount_worktrees(&self) {
        if let Err(error) = self.layerfs().mount_all() {
            tracing::warn!(%error, "could not remount layerfs worktrees at startup");
        }
    }

    /// Report whether this managed root has ever created a `LayerFS` worktree.
    ///
    /// Only inspects local `.layerfs` metadata without spawning subprocesses, and always
    /// returns `false` on platforms where `LayerFS` is unsupported.
    #[must_use]
    pub fn is_layerfs_used(&self) -> bool {
        self.layerfs().is_used()
    }

    /// Periodically checkpoint live `LayerFS` worktrees, promote quiescent build caches into
    /// shared repository bases, drop deferred branches, and compact idle Stores; without any
    /// this does nothing.
    pub fn sync_worktrees(&self) {
        self.sync_worktrees_idle(&[]);
    }

    /// Like [`Self::sync_worktrees`], while excluding worktrees overlapping `busy_roots` from
    /// automatic background build-cache promotion so active Agent turns, scripts, or terminal
    /// commands are never sampled mid-compile.
    pub fn sync_worktrees_idle(&self, busy_roots: &[PathBuf]) {
        if let Err(error) = self.layerfs().maintain_idle(busy_roots) {
            tracing::warn!(%error, "could not sync layerfs worktrees");
        }
    }

    /// Managed worktree root containing `path`: `<root>/<repository-hash>/<slug>`.
    fn owned_root(&self, path: &str) -> Result<PathBuf, WorktreeError> {
        let base = normalized_absolute(&self.root)?;
        let target = normalized_absolute(Path::new(path))?;
        let relative = target
            .strip_prefix(&base)
            .map_err(|_| WorktreeError::NotAllowed)?;
        let mut components = relative.components();
        let Some(Component::Normal(project)) = components.next() else {
            return Err(WorktreeError::NotAllowed);
        };
        let Some(Component::Normal(slug)) = components.next() else {
            return Err(WorktreeError::NotAllowed);
        };
        Ok(base.join(project).join(slug))
    }

    /// Super workspace directory named by `path`: exactly `<root>/<name>`, where no
    /// repository directory or the trash can be because `name` contains a hyphen.
    fn super_directory(&self, path: &str) -> Result<PathBuf, WorktreeError> {
        // A link in the directory's place would lead to whatever it names.
        if Path::new(path)
            .symlink_metadata()
            .is_ok_and(|metadata| metadata.file_type().is_symlink())
        {
            return Err(WorktreeError::NotAllowed);
        }
        let base = normalized_absolute(&self.root)?;
        let target = normalized_absolute(Path::new(path))?;
        let mut components = target
            .strip_prefix(&base)
            .map_err(|_| WorktreeError::NotAllowed)?
            .components();
        match (components.next(), components.next()) {
            (Some(Component::Normal(name)), None)
                if name.to_str().is_some_and(is_super_directory_name) =>
            {
                Ok(base.join(name))
            }
            _ => Err(WorktreeError::NotAllowed),
        }
    }

    /// Add the worktree `input` describes at `target` and finish its checkout, removing it
    /// again when a step after `git worktree add` fails.
    fn create_at(
        &self,
        input: &ManagedWorktreeCreate,
        repository: Repository,
        target: &Path,
        subcommand: &str,
    ) -> Result<CreatedManagedWorktree, WorktreeError> {
        let plan = create_plan(&repository.repo_root, &input.slug, &input.mode, subcommand)?;
        if let Some(parent) = target.parent() {
            create_private_directory(parent)?;
        }
        let target_text = path_text(target)?;
        if layerfs::is_layerfs_subcommand(subcommand) {
            self.layerfs()
                .add(&repository.repo_root, target, &plan.arguments)?;
        } else {
            let mut git_arguments = Vec::with_capacity(3 + plan.arguments.len());
            git_arguments.extend([subcommand, "add", target_text.as_str()]);
            git_arguments.extend(plan.arguments.iter().map(String::as_str));
            git(&repository.repo_root, &git_arguments, WRITE_TIMEOUT, &[0])?;
        }

        let result = (|| {
            let worktree_path = target
                .canonicalize()
                .map_err(|error| WorktreeError::Io(error.to_string()))?;
            let workspace_cwd = within(&worktree_path, &repository.relative_cwd);
            if !workspace_cwd.is_dir() {
                return Err(WorktreeError::Invalid(format!(
                    "Selected project directory is missing from the worktree: {}",
                    workspace_cwd.display()
                )));
            }
            seed_config(&repository.source_cwd, &workspace_cwd)?;
            if copies_local_files(&input.mode) {
                include::copy(&repository.checkout_root, &worktree_path)?;
            }
            if let Some(base) = &plan.base_branch {
                record_base(&worktree_path, Some(base))?;
            }
            if let WorktreeCreateMode::ChangeRequest(target) = &input.mode {
                change_request::configure(&worktree_path, &plan.branch_name, target)?;
            }
            Ok(CreatedManagedWorktree {
                repo_root: path_text(&repository.repo_root)?,
                source_cwd: path_text(&repository.source_cwd)?,
                workspace_cwd: path_text(&workspace_cwd)?,
                worktree_path: path_text(&worktree_path)?,
                branch_name: plan.branch_name,
                comparison_base_ref: plan.comparison_base_ref,
                base_branch: plan.base_branch,
                remote_url: repository.remote_url,
            })
        })();
        if result.is_err() {
            let owned = OwnedWorktree {
                path: target_text,
                repo_root: path_text(&repository.repo_root).ok(),
            };
            let _ = self.remove_worktree(&owned, subcommand);
        }
        result
    }

    fn normalize_owned(&self, path: &str) -> Result<OwnedWorktree, WorktreeError> {
        let worktree_path = self.owned_root(path)?;
        let repo_root = infer_repo_root(&worktree_path).and_then(|path| path_text(&path).ok());
        Ok(OwnedWorktree {
            path: path_text(&worktree_path)?,
            repo_root,
        })
    }
}

impl ManagedWorktrees for LocalManagedWorktrees {
    fn resolve_change_request(
        &self,
        cwd: &str,
        source: &WorktreeChangeRequest,
        head_ref: Option<&str>,
    ) -> Result<ChangeRequestCheckout, WorktreeError> {
        self.change_requests
            .resolve_change_request(cwd, source, head_ref)
    }

    fn prepare_directory(&self, cwd: &str, intent: &DirectoryGit) -> Result<(), WorktreeError> {
        directory::prepare(cwd, intent)
    }

    fn list(&self, cwd: &str) -> Result<Vec<ManagedWorktreeInfo>, WorktreeError> {
        let repository = Self::repository(cwd)?;
        let project_root = normalized_absolute(&self.project_root(&repository.repo_root))?;
        let command = self.subcommand()?;
        let output = git(
            &repository.repo_root,
            &[list_subcommand(command.as_str()), "list", "--porcelain"],
            READ_TIMEOUT,
            &[0],
        )?;
        Ok(parse_worktree_list(&output.stdout)
            .into_iter()
            .filter_map(|entry| {
                let path = normalized_absolute(Path::new(&entry.path)).ok()?;
                path.strip_prefix(&project_root).ok()?;
                Some(ManagedWorktreeInfo {
                    created_at: created_at(&path),
                    path: path_text(&path).ok()?,
                    branch_name: entry.branch_name,
                    head: entry.head,
                })
            })
            .collect::<Vec<_>>())
    }

    fn repository_root(&self, cwd: &str) -> Result<String, WorktreeError> {
        path_text(&main_repository_root(&canonical_directory(cwd)?)?)
    }

    fn create(
        &self,
        input: &ManagedWorktreeCreate,
    ) -> Result<CreatedManagedWorktree, WorktreeError> {
        self.create_worktree(input, self.subcommand()?.as_str())
    }

    fn isolated_source(&self, cwd: &str) -> Result<Option<String>, WorktreeError> {
        isolated::source(self, cwd)
    }

    fn create_isolated_directory(
        &self,
        input: &IsolatedDirectoryCreate,
    ) -> Result<CreatedIsolatedDirectory, WorktreeError> {
        isolated::create(self, input)
    }

    fn apply_isolated_directory(
        &self,
        root: &str,
        force: bool,
    ) -> Result<AppliedDirectory, WorktreeError> {
        isolated::apply(self, root, force)
    }

    fn rewind(&self, worktree: &OwnedWorktree, commit: &str) -> Result<(), WorktreeError> {
        self.rewind_worktree(worktree, commit)
    }

    fn fork(&self, input: &ManagedWorktreeFork) -> Result<CreatedManagedWorktree, WorktreeError> {
        self.fork_worktree(input)
    }

    fn owned(&self, path: &str) -> Result<OwnedWorktree, WorktreeError> {
        self.normalize_owned(path)
    }

    fn path_for_slug(&self, repo_root: &str, slug: &str) -> Result<String, WorktreeError> {
        validate_slug(slug)?;
        let repository = Self::repository(repo_root)?;
        path_text(&self.project_root(&repository.repo_root).join(slug))
    }

    fn contains(&self, root: &str, candidate: &str) -> bool {
        let Ok(root) = normalized_absolute(Path::new(root)) else {
            return false;
        };
        let Ok(candidate) = normalized_absolute(Path::new(candidate)) else {
            return false;
        };
        candidate == root || candidate.starts_with(root)
    }

    fn remove(&self, worktree: &OwnedWorktree) -> Result<(), WorktreeError> {
        self.remove_worktree(worktree, self.subcommand()?.as_str())
    }

    fn super_project_root(&self) -> Result<String, WorktreeError> {
        let directory = self.root.join(SUPER_PROJECT_DIRECTORY);
        create_private_directory(&directory)?;
        path_text(
            &directory
                .canonicalize()
                .map_err(|error| WorktreeError::Io(error.to_string()))?,
        )
    }

    fn create_super_directory(
        &self,
        name: &str,
        repo_roots: &[String],
    ) -> Result<String, WorktreeError> {
        validate_slug(name)?;
        if !is_super_directory_name(name) {
            return Err(WorktreeError::Invalid(
                "Invalid super workspace name".to_owned(),
            ));
        }
        create_private_directory(&self.root)?;
        // The name is every member's branch too, so a branch left by an earlier workspace
        // of the same name rules it out: a member never starts from old work.
        let unused = |candidate: &String| {
            repo_roots
                .iter()
                .all(|repo_root| !branch_name_taken(Path::new(repo_root), candidate))
        };
        // Creating, not probing, claims the name: two creations never share a directory.
        let directory = std::iter::once(name.to_owned())
            .chain((1_u64..).map(|suffix| format!("{name}-{suffix}")))
            .filter(unused)
            .map(|candidate| self.root.join(candidate))
            .find_map(|candidate| match create_new_private_directory(&candidate) {
                Ok(()) => Some(Ok(candidate)),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => None,
                Err(error) => Some(Err(WorktreeError::Io(error.to_string()))),
            })
            .ok_or_else(|| {
                WorktreeError::Io("unable to allocate super workspace directory".to_owned())
            })??;
        path_text(
            &directory
                .canonicalize()
                .map_err(|error| WorktreeError::Io(error.to_string()))?,
        )
    }

    fn create_member(
        &self,
        input: &ManagedWorktreeCreate,
        slot: &SuperWorkspaceSlot,
    ) -> Result<CreatedManagedWorktree, WorktreeError> {
        validate_slug(&input.slug)?;
        validate_member_name(&slot.name)?;
        let (branch_name, new_branch) = match &input.mode {
            WorktreeCreateMode::BranchOff { branch_name, .. } => (branch_name, true),
            WorktreeCreateMode::Continue { branch_name } => (branch_name, false),
            WorktreeCreateMode::ChangeRequest(_)
            | WorktreeCreateMode::Checkout { .. }
            | WorktreeCreateMode::Restore { .. } => {
                return Err(WorktreeError::Invalid(
                    "A super workspace member starts a new branch or continues a local one"
                        .to_owned(),
                ));
            }
        };
        let target = self.super_directory(&slot.directory)?.join(&slot.name);
        if target.symlink_metadata().is_ok() {
            return Err(WorktreeError::Invalid(format!(
                "Super workspace already holds a directory named {}",
                slot.name
            )));
        }
        let repository = Self::repository(&input.cwd)?;
        let repo_root = path_text(&repository.repo_root)?;
        let taken =
            || WorktreeError::Invalid(format!("Branch name {branch_name} is taken in {repo_root}"));
        let command = self.subcommand()?;
        let prune = || self.prune_worktrees(Path::new(&repo_root), command.as_str());
        if !new_branch {
            // A checkout deleted by hand must not keep its branch in use.
            prune();
        } else if branch_name_taken(&repository.repo_root, branch_name) {
            return Err(taken());
        }
        // A new branch did not exist, so whatever a failure leaves of it was made here. Git
        // keeps a branch that is checked out, so the checkout goes first.
        let forget = |path: String, branch: &str| {
            let owned = OwnedWorktree {
                path,
                repo_root: Some(repo_root.clone()),
            };
            let _ = self.remove_worktree(&owned, command.as_str());
            prune();
            if new_branch {
                let _ = self.discard_branch(&repo_root, branch);
            }
        };
        let created = match self.create_at(input, repository, &target, command.as_str()) {
            Ok(created) => created,
            Err(error) => {
                // `git worktree add -b` makes the branch before the checkout.
                forget(path_text(&target)?, branch_name);
                return Err(error);
            }
        };
        if created.branch_name == *branch_name {
            return Ok(created);
        }
        // The branch appeared after the check, so the checkout started from it under
        // another name.
        forget(created.worktree_path, &created.branch_name);
        Err(taken())
    }

    fn remove_member(
        &self,
        slot: &SuperWorkspaceSlot,
        repo_root: &str,
    ) -> Result<(), WorktreeError> {
        validate_member_name(&slot.name)?;
        let target = self.super_directory(&slot.directory)?.join(&slot.name);
        // Ownership follows links, so one in the member's place could name another checkout.
        if target
            .symlink_metadata()
            .is_ok_and(|metadata| metadata.file_type().is_symlink())
        {
            return Err(WorktreeError::NotAllowed);
        }
        self.remove_worktree(
            &OwnedWorktree {
                path: path_text(&target)?,
                repo_root: Some(repo_root.to_owned()),
            },
            self.subcommand()?.as_str(),
        )
    }

    fn has_local_branch(&self, repo_root: &str, branch: &str) -> bool {
        local_branch_exists(Path::new(repo_root), branch)
    }

    fn discard_branch(&self, repo_root: &str, branch: &str) -> Result<(), WorktreeError> {
        let repo_root = Path::new(repo_root);
        if !local_branch_exists(repo_root, branch) {
            return Ok(());
        }
        let reference = format!("refs/heads/{branch}");
        let others = format!("--exclude={reference}");
        let own = git(
            repo_root,
            &[
                "rev-list",
                "--max-count=1",
                &reference,
                "--not",
                &others,
                "--all",
            ],
            READ_TIMEOUT,
            &[0],
        )?;
        if !own.stdout.trim().is_empty() {
            return Err(WorktreeError::Invalid(format!(
                "Branch {branch} holds commits no other reference reaches"
            )));
        }
        git(repo_root, &["branch", "-D", branch], WRITE_TIMEOUT, &[0])?;
        Ok(())
    }

    fn remove_super_directory(&self, owned: &OwnedSuperWorkspace) -> Result<(), WorktreeError> {
        let directory = self.super_directory(&owned.directory)?;
        // Once the directory is gone, each member's `.git` pointer no longer leads back.
        let command = self.subcommand()?;
        if layerfs::is_layerfs_subcommand(command.as_str())
            || removal::contains_mount(&directory)
            || self.super_directory_has_layerfs_member(&directory, &owned.repo_roots)?
        {
            self.remove_super_members(&directory, &owned.repo_roots, command.as_str())?;
            if removal::contains_mount(&directory) {
                return Err(mounted_error("super workspace", &directory));
            }
        }
        let unregister = || {
            for repo_root in &owned.repo_roots {
                self.prune_worktrees(Path::new(repo_root), command.as_str());
            }
        };
        if let Some(trashed) = removal::move_aside(&self.root, &directory) {
            unregister();
            removal::delete_in_background(trashed);
            return Ok(());
        }
        if removal::contains_mount(&directory) {
            return Err(mounted_error("super workspace", &directory));
        }
        match std::fs::remove_dir_all(&directory) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(WorktreeError::Io(error.to_string())),
        }
        unregister();
        Ok(())
    }
}

impl LocalManagedWorktrees {
    fn prune_worktrees(&self, repo_root: &Path, subcommand: &str) {
        // The library also prunes plain worktrees, but only where `LayerFS` runs.
        if layerfs::is_layerfs_subcommand(subcommand) && layerfs::SUPPORTED {
            if let Err(error) = self.layerfs().prune(repo_root) {
                tracing::warn!(%error, "could not prune layerfs worktrees");
            }
            return;
        }
        let arguments = [list_subcommand(subcommand), "prune"];
        let _ = git(repo_root, &arguments, READ_TIMEOUT, &[0]);
    }

    fn super_directory_has_layerfs_member(
        &self,
        directory: &Path,
        repo_roots: &[String],
    ) -> Result<bool, WorktreeError> {
        let layerfs = self.layerfs();
        if !layerfs.is_used() {
            return Ok(false);
        }
        let Ok(entries) = std::fs::read_dir(directory) else {
            return Ok(false);
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path
                .symlink_metadata()
                .is_ok_and(|meta| meta.file_type().is_symlink() || !meta.is_dir())
            {
                continue;
            }
            let repositories = repo_roots.iter().map(|repo| Some(Path::new(repo)));
            for repository in std::iter::once(None).chain(repositories) {
                if layerfs.owns(repository, &path)? {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    /// Remove every member worktree inside a super workspace directory individually via the
    /// configured subcommand before the parent directory is removed.
    fn remove_super_members(
        &self,
        directory: &Path,
        repo_roots: &[String],
        subcommand: &str,
    ) -> Result<(), WorktreeError> {
        let list_cmd = list_subcommand(subcommand);
        let mut members: Vec<(PathBuf, Option<String>)> = Vec::new();
        for repo_root in repo_roots {
            let Ok(output) = git(
                Path::new(repo_root),
                &[list_cmd, "list", "--porcelain"],
                READ_TIMEOUT,
                &[0],
            ) else {
                continue;
            };
            for entry in parse_worktree_list(&output.stdout) {
                let candidate = PathBuf::from(&entry.path);
                let normalized = normalized_absolute(&candidate).unwrap_or(candidate);
                if normalized != directory
                    && normalized.starts_with(directory)
                    && !members.iter().any(|(existing, _)| existing == &normalized)
                {
                    members.push((normalized, Some(repo_root.clone())));
                }
            }
        }
        if let Ok(entries) = std::fs::read_dir(directory) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path
                    .symlink_metadata()
                    .is_ok_and(|meta| meta.file_type().is_symlink() || !meta.is_dir())
                {
                    continue;
                }
                let normalized = normalized_absolute(&path).unwrap_or(path);
                if !members.iter().any(|(existing, _)| existing == &normalized) {
                    members.push((normalized, None));
                }
            }
        }
        for (member_path, repo_root) in members {
            let text = path_text(&member_path)?;
            self.remove_worktree(
                &OwnedWorktree {
                    path: text,
                    repo_root,
                },
                subcommand,
            )?;
        }
        Ok(())
    }
    fn create_worktree(
        &self,
        input: &ManagedWorktreeCreate,
        subcommand: &str,
    ) -> Result<CreatedManagedWorktree, WorktreeError> {
        validate_slug(&input.slug)?;
        let repository = Self::repository(&input.cwd)?;
        let project_root = self.project_root(&repository.repo_root);
        create_private_directory(&self.root)?;
        create_private_directory(&project_root)?;
        let target = available_path(&project_root.join(&input.slug))?;
        self.create_at(input, repository, &target, subcommand)
    }

    fn remove_worktree(
        &self,
        worktree: &OwnedWorktree,
        subcommand: &str,
    ) -> Result<(), WorktreeError> {
        let owned = self.normalize_owned(&worktree.path)?;
        let path = PathBuf::from(&owned.path);
        let repo_root = worktree
            .repo_root
            .as_deref()
            .or(owned.repo_root.as_deref())
            .map(PathBuf::from);
        if self.layerfs().remove(repo_root.as_deref(), &path)? {
            return Ok(());
        }
        if let Some(trashed) = removal::move_aside(&self.root, &path) {
            // The moved checkout's `.git` pointer no longer leads back, so prune unregisters it.
            if let Some(repo_root) = &repo_root {
                self.prune_worktrees(repo_root, subcommand);
            }
            removal::delete_in_background(trashed);
            return Ok(());
        }
        let git_subcommand = list_subcommand(subcommand);
        // Git would delete the files in a mounted filesystem one by one. Only a custom subcommand
        // can know how to end its own mount.
        if git_subcommand == "worktree" && removal::contains_mount(&path) {
            return Err(mounted_error("worktree directory", &path));
        }
        if let Some(repo_root) = &repo_root {
            let removed = git(
                repo_root,
                &[git_subcommand, "remove", &owned.path, "--force"],
                WRITE_TIMEOUT,
                &[0],
            );
            if let Err(error) = removed
                && (removal::contains_mount(&path)
                    || (git_subcommand != "worktree" && path.exists()))
            {
                return Err(error);
            }
        }
        if removal::contains_mount(&path) {
            return Err(mounted_error("worktree directory", &path));
        }
        match std::fs::remove_dir_all(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(WorktreeError::Io(error.to_string())),
        }
        if path.exists() {
            return Err(WorktreeError::Io(format!(
                "Failed to remove worktree directory: {}",
                path.display()
            )));
        }
        if let Some(repo_root) = repo_root {
            self.prune_worktrees(&repo_root, subcommand);
        }
        Ok(())
    }
}

impl SharedWorkspaceStorage for LocalManagedWorktrees {
    fn workspace_usage(&self, path: &Path) -> Result<Option<SharedWorkspaceUsage>, WorktreeError> {
        let layerfs = self.layerfs();
        if !layerfs.is_used() {
            return Ok(None);
        }
        let Ok(base) = normalized_absolute(&self.root) else {
            return Ok(None);
        };
        let Ok(target) = normalized_absolute(path) else {
            return Ok(None);
        };
        if target == base || !target.starts_with(&base) {
            return Ok(None);
        }
        layerfs.usage(&target)
    }

    fn pools(&self) -> Result<Vec<SharedStoragePoolUsage>, WorktreeError> {
        let layerfs = self.layerfs();
        if !layerfs.is_used() {
            return Ok(Vec::new());
        }
        layerfs.pools()
    }

    fn compact(
        &self,
        pool: Option<&str>,
    ) -> Result<Vec<SharedStorageCompactOutcome>, WorktreeError> {
        let layerfs = self.layerfs();
        if !layerfs.is_used() {
            return Ok(Vec::new());
        }
        layerfs.compact(pool)
    }

    fn doctor(&self, pool: Option<&str>) -> Result<Vec<SharedStorageDoctorOutcome>, WorktreeError> {
        let layerfs = self.layerfs();
        if !layerfs.is_used() {
            return Ok(Vec::new());
        }
        layerfs.doctor(pool)
    }
}

impl WorkspaceRecoveryRuntime for LocalManagedWorktrees {
    fn is_directory(&self, path: &str) -> bool {
        Path::new(path).is_dir()
    }

    fn restore_worktree(
        &self,
        input: &ArchivedWorktreeRestore,
    ) -> Result<(), WorkspaceRecoveryRuntimeError> {
        let previous_root = normalized_absolute(Path::new(&input.previous_worktree_root))
            .map_err(map_recovery_error)?;
        let workspace_cwd =
            normalized_absolute(Path::new(&input.workspace_cwd)).map_err(map_recovery_error)?;
        let relative_cwd = workspace_cwd
            .strip_prefix(&previous_root)
            .map(Path::to_path_buf)
            .map_err(|_| {
                WorkspaceRecoveryRuntimeError::Invalid(format!(
                    "Workspace directory is outside its saved worktree: {}",
                    input.workspace_cwd
                ))
            })?;
        if previous_root
            .try_exists()
            .map_err(|error| WorkspaceRecoveryRuntimeError::Io(error.to_string()))?
        {
            return Err(WorkspaceRecoveryRuntimeError::Invalid(format!(
                "Archived worktree path already exists: {}",
                previous_root.display()
            )));
        }
        let slug = previous_root
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| {
                WorkspaceRecoveryRuntimeError::Invalid(
                    "Archived worktree path has no valid directory name".to_owned(),
                )
            })?
            .to_owned();
        let command = self.subcommand().map_err(map_recovery_error)?;
        let subcommand = command.as_str();
        self.prune_worktrees(Path::new(&input.source_repo_root), subcommand);
        let created = self
            .create_worktree(
                &ManagedWorktreeCreate {
                    cwd: input.source_repo_root.clone(),
                    slug,
                    mode: WorktreeCreateMode::Restore {
                        branch_name: input.branch.clone(),
                        base_ref: input.base_ref.clone(),
                    },
                },
                subcommand,
            )
            .map_err(map_recovery_error)?;
        let created_root =
            normalized_absolute(Path::new(&created.worktree_path)).map_err(map_recovery_error)?;
        let restored_cwd = within(&created_root, &relative_cwd);
        if created_root != previous_root || !restored_cwd.is_dir() {
            let _ = self.remove_worktree(
                &OwnedWorktree {
                    path: created.worktree_path,
                    repo_root: Some(created.repo_root),
                },
                subcommand,
            );
            let message = if created_root == previous_root {
                format!(
                    "Selected project directory is missing from the restored worktree: {}",
                    restored_cwd.display()
                )
            } else {
                format!(
                    "Recreated worktree diverged from {}: {}",
                    previous_root.display(),
                    created_root.display()
                )
            };
            return Err(WorkspaceRecoveryRuntimeError::Invalid(message));
        }
        Ok(())
    }
}

#[derive(Debug)]
struct Repository {
    source_cwd: PathBuf,
    /// Root of the checkout that contains `source_cwd`; it may itself be a linked worktree.
    checkout_root: PathBuf,
    repo_root: PathBuf,
    relative_cwd: PathBuf,
    remote_url: Option<String>,
}

#[derive(Debug)]
struct CreatePlan {
    branch_name: String,
    comparison_base_ref: Option<String>,
    /// Branch recorded as the new worktree's base; `None` leaves it on the default branch.
    base_branch: Option<String>,
    arguments: Vec<String>,
}

/// Private Git directory of the linked worktree at `root`, read from its `.git` pointer file
/// without starting Git. `None` when `root` is not a linked worktree with a Git directory.
///
/// The directory must point back at this worktree, as Git's `gitdir` file in it does: a
/// rewritten `.git` cannot lead a write anywhere else.
fn linked_git_dir(root: &Path) -> Option<PathBuf> {
    let pointer_path = root.join(".git");
    let pointer = checkout_base::regular_file_text(&pointer_path, OUTPUT_LIMIT).ok()??;
    // A relative pointer is relative to the worktree root; joining keeps an absolute one.
    let git_dir = root.join(pointer.strip_prefix("gitdir:")?.trim());
    let back = checkout_base::regular_file_text(&git_dir.join("gitdir"), OUTPUT_LIMIT).ok()??;
    let back = git_dir.join(back.trim()).canonicalize().ok()?;
    (back == pointer_path.canonicalize().ok()?).then_some(git_dir)
}

/// Whether `name` is a local branch or an `origin` branch of the repository at `cwd`.
fn branch_exists(cwd: &Path, name: &str) -> bool {
    [
        format!("refs/heads/{name}"),
        format!("refs/remotes/origin/{name}"),
    ]
    .iter()
    .any(|reference| {
        git(
            cwd,
            &["show-ref", "--verify", "--quiet", reference],
            READ_TIMEOUT,
            &[0],
        )
        .is_ok()
    })
}

/// `branch` as a base to record, or `None` when the record cannot hold its name.
fn recordable_base(branch: &str) -> Option<String> {
    checkout_base::is_branch_name(branch).then(|| branch.to_owned())
}

/// Record `base` in the private Git directory of the checkout at `checkout`; `None` removes
/// the record, so the checkout compares with the default branch.
fn record_base(checkout: &Path, base: Option<&str>) -> Result<(), WorktreeError> {
    let git_dir = git_path(checkout, &["rev-parse", "--absolute-git-dir"])?;
    match base {
        Some(base) => checkout_base::write(&git_dir, base),
        None => checkout_base::clear(&git_dir),
    }
    .map_err(|error| WorktreeError::Io(error.to_string()))
}

fn create_plan(
    repo_root: &Path,
    slug: &str,
    mode: &WorktreeCreateMode,
    subcommand: &str,
) -> Result<CreatePlan, WorktreeError> {
    match mode {
        WorktreeCreateMode::ChangeRequest(target) => change_request::plan(repo_root, target),
        WorktreeCreateMode::BranchOff {
            base_ref,
            branch_name,
        } => {
            validate_branch(repo_root, branch_name)?;
            let base_name = base_ref
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
                .map_or_else(|| default_branch(repo_root), Ok)?;
            if base_name == "HEAD" {
                return Err(WorktreeError::Invalid(
                    "Base branch cannot be HEAD when creating a managed worktree".to_owned(),
                ));
            }
            let resolved_base = resolve_base(repo_root, &base_name)?;
            let branch_exists = local_branch_exists(repo_root, branch_name);
            let base = if branch_exists {
                branch_name.to_owned()
            } else {
                resolved_base.clone()
            };
            let candidate = if branch_exists { slug } else { branch_name };
            let actual_branch = unique_branch(repo_root, candidate);
            Ok(CreatePlan {
                branch_name: actual_branch.clone(),
                base_branch: checkout_base::branch_of_ref(&resolved_base).map(str::to_owned),
                comparison_base_ref: Some(resolved_base),
                arguments: vec![
                    "-b".to_owned(),
                    actual_branch,
                    "--no-track".to_owned(),
                    base,
                ],
            })
        }
        WorktreeCreateMode::Checkout { branch_name } => {
            validate_branch(repo_root, branch_name)?;
            ensure_local_branch(repo_root, branch_name)?;
            if branch_checked_out(repo_root, branch_name, subcommand)? {
                let actual_branch = unique_branch(repo_root, branch_name);
                return Ok(CreatePlan {
                    branch_name: actual_branch.clone(),
                    comparison_base_ref: Some(branch_name.clone()),
                    base_branch: recordable_base(branch_name),
                    arguments: vec![
                        "-b".to_owned(),
                        actual_branch,
                        "--no-track".to_owned(),
                        branch_name.clone(),
                    ],
                });
            }
            // An existing branch checked out as it is keeps comparing with the default branch.
            Ok(CreatePlan {
                branch_name: branch_name.clone(),
                comparison_base_ref: Some(branch_name.clone()),
                base_branch: None,
                arguments: vec![branch_name.clone()],
            })
        }
        WorktreeCreateMode::Continue { branch_name } => {
            validate_branch(repo_root, branch_name)?;
            if !local_branch_exists(repo_root, branch_name) {
                return Err(WorktreeError::UnknownBranch(branch_name.clone()));
            }
            let base = default_branch(repo_root).ok();
            unused_branch_plan(repo_root, branch_name, base.as_deref(), subcommand)
        }
        WorktreeCreateMode::Restore {
            branch_name,
            base_ref,
        } => {
            validate_branch(repo_root, branch_name)?;
            ensure_local_branch(repo_root, branch_name)?;
            unused_branch_plan(repo_root, branch_name, base_ref.as_deref(), subcommand)
        }
    }
}

/// Plan the checkout of the local branch `branch_name` under its own name, comparing with
/// `base_ref` when that still resolves.
///
/// # Errors
/// Returns `BranchAlreadyCheckedOut` when another checkout has the branch, and Git failures.
fn unused_branch_plan(
    repo_root: &Path,
    branch_name: &str,
    base_ref: Option<&str>,
    subcommand: &str,
) -> Result<CreatePlan, WorktreeError> {
    if branch_checked_out(repo_root, branch_name, subcommand)? {
        return Err(WorktreeError::BranchAlreadyCheckedOut(
            branch_name.to_owned(),
        ));
    }
    let comparison_base_ref = base_ref.and_then(|base_ref| resolve_base(repo_root, base_ref).ok());
    Ok(CreatePlan {
        branch_name: branch_name.to_owned(),
        // A workspace that checked out an existing branch saved that branch as its
        // comparison base; it has no base of its own to record.
        base_branch: comparison_base_ref
            .as_deref()
            .and_then(checkout_base::branch_of_ref)
            .filter(|base| *base != branch_name)
            .map(str::to_owned),
        comparison_base_ref,
        arguments: vec![branch_name.to_owned()],
    })
}

fn map_recovery_error(error: WorktreeError) -> WorkspaceRecoveryRuntimeError {
    match error {
        WorktreeError::BranchAlreadyCheckedOut(branch) => {
            WorkspaceRecoveryRuntimeError::BranchAlreadyCheckedOut(branch)
        }
        WorktreeError::UnknownBranch(branch) => {
            WorkspaceRecoveryRuntimeError::UnknownBranch(branch)
        }
        WorktreeError::Invalid(message) => WorkspaceRecoveryRuntimeError::Invalid(message),
        WorktreeError::Io(message) => WorkspaceRecoveryRuntimeError::Io(message),
        error @ (WorktreeError::NotGitRepository
        | WorktreeError::DirectoryIsolationUnavailable
        | WorktreeError::NotAllowed
        | WorktreeError::MissingCheckoutTarget
        | WorktreeError::ForgeUnavailable) => {
            WorkspaceRecoveryRuntimeError::Invalid(error.to_string())
        }
    }
}

fn validate_slug(slug: &str) -> Result<(), WorktreeError> {
    if slug.is_empty()
        || slug.len() > 100
        || !slug
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || b"-/".contains(&byte))
        || slug.starts_with('-')
        || slug.ends_with('-')
        || slug.contains("--")
        || slug.split('/').any(str::is_empty)
    {
        return Err(WorktreeError::Invalid("Invalid worktree name".to_owned()));
    }
    Ok(())
}

/// Whether `name` can name a super workspace directory below the managed root: one visible
/// path component with a hyphen, which no repository-hash directory has.
fn is_super_directory_name(name: &str) -> bool {
    name.contains('-') && !name.starts_with('.') && !name.contains(['/', '\\'])
}

/// Check that `name` is one ordinary path component, so a member stays inside its super
/// workspace directory.
fn validate_member_name(name: &str) -> Result<(), WorktreeError> {
    let mut components = Path::new(name).components();
    if matches!(
        (components.next(), components.next()),
        (Some(Component::Normal(component)), None) if component == name
    ) && !name.contains(['\\', '\0'])
    {
        return Ok(());
    }
    Err(WorktreeError::Invalid(format!(
        "Invalid super workspace member name: {name}"
    )))
}

fn validate_branch(repo_root: &Path, branch: &str) -> Result<(), WorktreeError> {
    if git(
        repo_root,
        &["check-ref-format", "--branch", branch],
        READ_TIMEOUT,
        &[0, 1, 128],
    )?
    .status
    .success()
    {
        Ok(())
    } else {
        Err(WorktreeError::Invalid(format!(
            "Invalid branch name: Git rejected ref name '{branch}'"
        )))
    }
}

fn default_branch(repo_root: &Path) -> Result<String, WorktreeError> {
    if let Some(remote) = optional_git(
        repo_root,
        &[
            "symbolic-ref",
            "--quiet",
            "--short",
            "refs/remotes/origin/HEAD",
        ],
    ) && let Some(branch) = remote.strip_prefix("origin/")
        && !branch.is_empty()
    {
        return Ok(branch.to_owned());
    }
    if let Some(branch) = optional_git(repo_root, &CURRENT_BRANCH_ARGUMENTS)
        && !branch.is_empty()
    {
        return Ok(branch);
    }
    for branch in ["main", "master"] {
        if local_branch_exists(repo_root, branch) {
            return Ok(branch.to_owned());
        }
    }
    Err(WorktreeError::Io(
        "Unable to resolve repository default branch".to_owned(),
    ))
}

fn resolve_base(repo_root: &Path, requested: &str) -> Result<String, WorktreeError> {
    let exact = if requested.starts_with("refs/") {
        Some(requested.to_owned())
    } else {
        requested
            .strip_prefix("origin/")
            .map(|_| format!("refs/remotes/{requested}"))
    };
    let candidates = exact.map_or_else(
        || {
            vec![
                format!("refs/heads/{requested}"),
                format!("refs/remotes/origin/{requested}"),
                requested.to_owned(),
            ]
        },
        |exact| vec![exact],
    );
    candidates
        .into_iter()
        .find(|candidate| {
            git(
                repo_root,
                &["rev-parse", "--verify", candidate],
                READ_TIMEOUT,
                &[0],
            )
            .is_ok()
        })
        .ok_or_else(|| WorktreeError::Io(format!("Base branch not found: {requested}")))
}

fn ensure_local_branch(repo_root: &Path, branch: &str) -> Result<(), WorktreeError> {
    if local_branch_exists(repo_root, branch) {
        return Ok(());
    }
    let refspec = format!("{branch}:{branch}");
    git(
        repo_root,
        &["fetch", "origin", &refspec],
        WRITE_TIMEOUT,
        &[0],
    )
    .map(|_| ())
    .map_err(|_| WorktreeError::UnknownBranch(branch.to_owned()))
}

fn local_branch_exists(repo_root: &Path, branch: &str) -> bool {
    let reference = format!("refs/heads/{branch}");
    git(
        repo_root,
        &["show-ref", "--verify", "--quiet", &reference],
        READ_TIMEOUT,
        &[0],
    )
    .is_ok()
}

/// Whether Git cannot create the local branch `name`: it exists, or a branch below
/// `name/` occupies the place its reference would take.
fn branch_name_taken(repo_root: &Path, name: &str) -> bool {
    if local_branch_exists(repo_root, name) {
        return true;
    }
    let below = format!("refs/heads/{name}/");
    git(
        repo_root,
        &["for-each-ref", "--count=1", "--format=%(refname)", &below],
        READ_TIMEOUT,
        &[0],
    )
    .is_ok_and(|output| !output.stdout.trim().is_empty())
}

fn unique_branch(repo_root: &Path, candidate: &str) -> String {
    if !local_branch_exists(repo_root, candidate) {
        return candidate.to_owned();
    }
    (1_u64..=u64::MAX)
        .map(|suffix| format!("{candidate}-{suffix}"))
        .find(|branch| !local_branch_exists(repo_root, branch))
        .expect("unbounded branch suffix iterator")
}

/// Map the `layerfs` backend to standard `worktree` for `git ... list --porcelain`.
pub(super) fn list_subcommand(subcommand: &str) -> &str {
    if layerfs::is_layerfs_subcommand(subcommand) {
        "worktree"
    } else {
        subcommand
    }
}

fn branch_checked_out(
    repo_root: &Path,
    branch: &str,
    subcommand: &str,
) -> Result<bool, WorktreeError> {
    let output = git(
        repo_root,
        &[list_subcommand(subcommand), "list", "--porcelain"],
        READ_TIMEOUT,
        &[0],
    )?;
    Ok(parse_worktree_list(&output.stdout)
        .iter()
        .any(|entry| entry.branch_name.as_deref() == Some(branch)))
}

/// Whether a new worktree takes the source checkout's `.worktreeinclude` files.
///
/// A fork's change request runs code the user has not reviewed, so local secrets stay out of
/// it. A restored worktree may be such a checkout too, and its record of that lives in the
/// workspace registry rather than here, so restoration copies nothing either.
fn copies_local_files(mode: &WorktreeCreateMode) -> bool {
    match mode {
        WorktreeCreateMode::ChangeRequest(target) => target.untrusted_repository.is_none(),
        WorktreeCreateMode::BranchOff { .. }
        | WorktreeCreateMode::Checkout { .. }
        | WorktreeCreateMode::Continue { .. } => true,
        WorktreeCreateMode::Restore { .. } => false,
    }
}

fn seed_config(source_cwd: &Path, target_cwd: &Path) -> Result<(), WorktreeError> {
    let source = source_cwd.join(PROJECT_CONFIG_FILE_NAME);
    let target = target_cwd.join(PROJECT_CONFIG_FILE_NAME);
    let metadata = match source.symlink_metadata() {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(WorktreeError::Io(error.to_string())),
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(WorktreeError::Io(
            "ait.json is not a regular file".to_owned(),
        ));
    }
    let mut input = File::open(source).map_err(|error| WorktreeError::Io(error.to_string()))?;
    let mut output = match OpenOptions::new().write(true).create_new(true).open(target) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => return Ok(()),
        Err(error) => return Err(WorktreeError::Io(error.to_string())),
    };
    std::io::copy(&mut input, &mut output).map_err(|error| WorktreeError::Io(error.to_string()))?;
    output
        .sync_all()
        .map_err(|error| WorktreeError::Io(error.to_string()))
}

fn create_private_directory(path: &Path) -> Result<(), WorktreeError> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(path)
        .map_err(|error| WorktreeError::Io(error.to_string()))?;
    let metadata = path
        .symlink_metadata()
        .map_err(|error| WorktreeError::Io(error.to_string()))?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(WorktreeError::Io(
            "managed worktree root is not a directory".to_owned(),
        ));
    }
    Ok(())
}

/// Create `path` as a directory only its owner can enter, failing when anything is there.
fn create_new_private_directory(path: &Path) -> std::io::Result<()> {
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)
}

fn available_path(path: &Path) -> Result<PathBuf, WorktreeError> {
    if !path
        .try_exists()
        .map_err(|error| WorktreeError::Io(error.to_string()))?
    {
        return Ok(path.to_path_buf());
    }
    (1_u64..=u64::MAX)
        .map(|suffix| PathBuf::from(format!("{}-{suffix}", path.display())))
        .find(|candidate| !candidate.exists())
        .ok_or_else(|| WorktreeError::Io("unable to allocate worktree path".to_owned()))
}

fn infer_repo_root(worktree: &Path) -> Option<PathBuf> {
    let common = git_path(
        worktree,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )
    .ok()?;
    if common.file_name().is_some_and(|name| name == ".git") {
        common.parent().map(Path::to_path_buf)
    } else {
        Some(common)
    }
}

fn repository_hash(repo_root: &Path) -> String {
    let digest = Sha256::digest(repo_root.to_string_lossy().as_bytes());
    let mut first = [0_u8; 8];
    first.copy_from_slice(&digest[..8]);
    let mut value = u64::from_be_bytes(first);
    let mut encoded = Vec::new();
    while value > 0 {
        let digit = u8::try_from(value % 36).expect("base36 digit");
        encoded.push(if digit < 10 {
            b'0' + digit
        } else {
            b'a' + digit - 10
        });
        value /= 36;
    }
    while encoded.len() < 13 {
        encoded.push(b'0');
    }
    encoded.reverse();
    String::from_utf8(encoded)
        .expect("base36 is ASCII")
        .chars()
        .take(8)
        .collect()
}

#[derive(Debug)]
struct ParsedWorktree {
    path: String,
    branch_name: Option<String>,
    head: Option<String>,
}

fn parse_worktree_list(output: &str) -> Vec<ParsedWorktree> {
    let mut entries = Vec::new();
    let mut current: Option<ParsedWorktree> = None;
    for line in output.lines().chain(std::iter::once("")) {
        if let Some(path) = line.strip_prefix("worktree ") {
            if let Some(entry) = current.take() {
                entries.push(entry);
            }
            current = Some(ParsedWorktree {
                path: path.trim().to_owned(),
                branch_name: None,
                head: None,
            });
        } else if let Some(entry) = current.as_mut() {
            if let Some(branch) = line.strip_prefix("branch ") {
                entry.branch_name = Some(
                    branch
                        .trim()
                        .strip_prefix("refs/heads/")
                        .unwrap_or(branch.trim())
                        .to_owned(),
                );
            } else if let Some(head) = line.strip_prefix("HEAD ") {
                entry.head = Some(head.trim().to_owned());
            } else if line.is_empty()
                && let Some(entry) = current.take()
            {
                entries.push(entry);
            }
        }
    }
    entries
}

fn created_at(path: &Path) -> String {
    let time = path
        .metadata()
        .ok()
        .and_then(|metadata| metadata.created().or_else(|_| metadata.modified()).ok())
        .unwrap_or(SystemTime::UNIX_EPOCH);
    DateTime::<Utc>::from(time).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn canonical_directory(path: &str) -> Result<PathBuf, WorktreeError> {
    let path = Path::new(path)
        .canonicalize()
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory => {
                WorktreeError::NotGitRepository
            }
            _ => WorktreeError::Io(error.to_string()),
        })?;
    if path.is_dir() {
        Ok(path)
    } else {
        Err(WorktreeError::NotGitRepository)
    }
}

/// Main repository root of the repository containing the canonical directory `cwd`.
fn main_repository_root(cwd: &Path) -> Result<PathBuf, WorktreeError> {
    let common_dir = git_path(
        cwd,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?;
    if common_dir.file_name().is_some_and(|name| name == ".git") {
        common_dir
            .parent()
            .map(Path::to_path_buf)
            .ok_or(WorktreeError::NotGitRepository)
    } else {
        Ok(common_dir)
    }
}

fn git_path(cwd: &Path, arguments: &[&str]) -> Result<PathBuf, WorktreeError> {
    let output = git(cwd, arguments, READ_TIMEOUT, &[0])?;
    let path = PathBuf::from(output.stdout.trim());
    let absolute = if path.is_absolute() {
        path
    } else {
        cwd.join(path)
    };
    normalized_absolute(&absolute)
}

fn optional_git(cwd: &Path, arguments: &[&str]) -> Option<String> {
    git(cwd, arguments, READ_TIMEOUT, &[0])
        .ok()
        .map(|output| output.stdout.trim().to_owned())
        .filter(|value| !value.is_empty())
}

struct GitOutput {
    status: ExitStatus,
    stdout: String,
}

fn git(
    cwd: &Path,
    arguments: &[&str],
    timeout: Duration,
    accepted: &[i32],
) -> Result<GitOutput, WorktreeError> {
    git_bounded(cwd, arguments, timeout, accepted, OUTPUT_LIMIT)
}

/// [`git`] with a caller-chosen limit on standard output.
fn git_bounded(
    cwd: &Path,
    arguments: &[&str],
    timeout: Duration,
    accepted: &[i32],
    stdout_limit: u64,
) -> Result<GitOutput, WorktreeError> {
    // Network commands honor a repository core.sshCommand and otherwise fail instead of
    // prompting: stdin is null and terminal, credential, askpass and ssh prompts are off.
    let mut command = process::git_command(cwd);
    command
        .arg("--no-optional-locks")
        .args(["-c", "core.fsmonitor=false"])
        .args(arguments);
    process::disable_git_prompts(&mut command, cwd, arguments);
    let bounds = Bounds {
        timeout,
        stdout_limit,
        stderr_limit: OUTPUT_LIMIT,
    };
    let output = process::run_bounded(&mut command, bounds, None).map_err(|error| match error {
        RunError::StdoutExceeded => {
            WorktreeError::Io("Git command output exceeded limit".to_owned())
        }
        RunError::TimedOut | RunError::StderrExceeded | RunError::Cancelled => {
            WorktreeError::Io("Git command timed out".to_owned())
        }
        RunError::Spawn(error) | RunError::Io(error) => WorktreeError::Io(error.to_string()),
    })?;
    if !accepted.contains(&output.code()) {
        if arguments.first() == Some(&"rev-parse") {
            return Err(WorktreeError::NotGitRepository);
        }
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(WorktreeError::Io(if stderr.trim().is_empty() {
            "Git command failed".to_owned()
        } else {
            stderr.trim().to_owned()
        }));
    }
    Ok(GitOutput {
        status: output.status,
        stdout: String::from_utf8(output.stdout)
            .map_err(|error| WorktreeError::Io(error.to_string()))?,
    })
}

fn mounted_error(kind: &str, path: &Path) -> WorktreeError {
    WorktreeError::Io(format!(
        "Refused to remove {kind} that has, or may have, an active mount: {}",
        path.display()
    ))
}

fn normalized_absolute(path: &Path) -> Result<PathBuf, WorktreeError> {
    if let Ok(canonical) = path.canonicalize() {
        return Ok(canonical);
    }
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(|error| WorktreeError::Io(error.to_string()))?
            .join(path)
    };
    let mut normalized = PathBuf::new();
    for component in absolute.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            Component::Normal(_) => {
                normalized.push(component.as_os_str());
                // Preserve real directory identity even when a later component is absent.
                // Resolve symlinks before `..`, including macOS /var -> /private/var.
                if let Ok(canonical) = normalized.canonicalize() {
                    normalized = canonical;
                }
            }
            Component::Prefix(_) | Component::RootDir => {
                normalized.push(component.as_os_str());
            }
        }
    }
    Ok(normalized)
}

fn path_text(path: &Path) -> Result<String, WorktreeError> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| WorktreeError::Invalid("worktree path is not UTF-8".to_owned()))
}

/// `relative` below `root`. An empty `relative` is `root` itself: `Path::join("")` would add a
/// trailing separator, and the Workspace directory is compared with other paths as text.
fn within(root: &Path, relative: &Path) -> PathBuf {
    if relative.as_os_str().is_empty() {
        root.to_path_buf()
    } else {
        root.join(relative)
    }
}

#[cfg(test)]
mod tests;
