//! Going back to the files a turn left behind, and starting another Workspace from them.
//!
//! The host composes a rewind from two calls: [`Worktrees::rewind_target`] names the Workspaces
//! whose Agents must pause, and [`Worktrees::rewind`] replaces the files while they do.

use domain::workspace::records::PersistedWorkspaceRecord;
use domain::workspace::sandbox::WorkspaceSandbox;
use domain::workspace::worktrees::{ManagedWorktreeFork, OwnedWorktree, WorktreeError};

use super::super_workspace::invalid;
use super::{
    CreateAction, CreateWorktree, CreatedWorkspace, Worktrees, WorktreesError, map_registry,
    normalize_ref, random_slug, references, slugify,
};

/// Business rejection of a Workspace whose files its Agents may not write either.
const READ_ONLY: &str = "This workspace is read-only";
/// Business rejection of a Workspace that spans several checkouts.
const SEVERAL_CHECKOUTS: &str =
    "A super workspace has no checkpoints of its own; its projects keep separate files";
/// Business rejection when the Workspaces of the checkout changed before their Agents paused.
const TARGET_CHANGED: &str = "The workspaces of this checkout changed meanwhile; try again";

/// A checkout whose files are about to be replaced.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RewindTarget {
    /// Active Workspaces with files in the checkout, the requested one included.
    pub workspace_ids: Vec<String>,
    workspace_id: String,
    checkout: OwnedWorktree,
}

/// Request for a Workspace with the files another one had at a checkpoint.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForkWorkspace {
    /// Workspace that made the checkpoint.
    pub source_workspace_id: String,
    /// Checkpoint to take the files from.
    pub commit: String,
    /// New branch name; derived from the source's branch when absent.
    pub branch_name: Option<String>,
    /// Title of the new Workspace; named after its first prompt when absent.
    pub title: Option<String>,
}

impl Worktrees {
    /// Select the checkout that rewinding `workspace_id` changes, and everyone who uses it.
    ///
    /// # Errors
    /// Returns an unknown or archived Workspace, a read-only or super workspace, one outside
    /// the managed worktrees, and registry failures.
    pub fn rewind_target(&self, workspace_id: &str) -> Result<RewindTarget, WorktreesError> {
        let workspace = self.checkpointed(workspace_id)?;
        let checkout = self.checkout(&workspace)?;
        let workspace_ids = self
            .workspaces
            .list()
            .map_err(map_registry)?
            .into_iter()
            .filter(|other| !other.is_archived())
            .filter(|other| {
                references(&*self.managed, other, &checkout.path)
                    // The Agents of a super workspace work in the checkouts below it.
                    || (other.super_workspace.is_some()
                        && self.managed.contains(&other.cwd, &checkout.path))
            })
            .map(|other| other.workspace_id)
            .collect();
        Ok(RewindTarget {
            workspace_ids,
            workspace_id: workspace.workspace_id,
            checkout,
        })
    }

    /// Replace the files of `target` with those of the checkpoint `commit`. Its Agents must
    /// be paused.
    ///
    /// # Errors
    /// Returns a target that changed since it was selected, and the failures of
    /// [`Self::rewind_target`] and of the checkout.
    pub fn rewind(&self, target: &RewindTarget, commit: &str) -> Result<(), WorktreesError> {
        if self.rewind_target(&target.workspace_id)? != *target {
            return Err(invalid(TARGET_CHANGED));
        }
        self.managed
            .rewind(&target.checkout, commit)
            .map_err(Into::into)
    }

    /// Create and register a Workspace with the files of a checkpoint, on a new branch from
    /// the source's current Git commit.
    ///
    /// It belongs to the source's Project and keeps its write confinement. When the source
    /// still awaits approval of its untrusted code, so does the new one.
    ///
    /// # Errors
    /// Returns the rejections of [`Self::rewind_target`], project, checkout, registry, or
    /// rollback failures.
    pub fn fork(
        &self,
        input: &ForkWorkspace,
        timestamp: &str,
    ) -> Result<CreatedWorkspace, WorktreesError> {
        let source = self.checkpointed(&input.source_workspace_id)?;
        self.checkout(&source)?;
        self.active_project(&source.project_id)?;
        let wanted = normalize_ref(input.branch_name.as_deref());
        let branch_name = wanted.map_or_else(
            || {
                let slug = slugify(&source.display_name);
                let branch = source.branch.as_deref().unwrap_or(&slug);
                format!("{branch}-fork")
            },
            str::to_owned,
        );
        let slug = Some(slugify(&branch_name))
            .filter(|slug| !slug.is_empty())
            .map_or_else(random_slug, Ok)?;
        let created = self.managed.fork(&ManagedWorktreeFork {
            cwd: source.cwd.clone(),
            commit: input.commit.clone(),
            branch_name,
            slug,
        })?;
        let registration = CreateWorktree {
            workspace_id: None,
            title: input.title.clone(),
            branch_name: wanted.map(str::to_owned),
            base_branch: None,
            cwd: source.cwd,
            project_id: Some(source.project_id),
            worktree_slug: None,
            ref_name: None,
            action: CreateAction::BranchOff,
            checkout_source: None,
            linked_work: None,
            first_agent_prompt: None,
            expects_initial_agent: false,
            sandbox: source.sandbox,
        };
        let cause = match self.register_created(
            &created,
            &registration,
            timestamp,
            source.untrusted_source,
        ) {
            Ok(registered) => return Ok(registered),
            Err(cause) => cause,
        };
        let removed = self
            .managed
            .remove(&OwnedWorktree {
                path: created.worktree_path,
                repo_root: Some(created.repo_root.clone()),
            })
            .and_then(|()| {
                self.managed
                    .discard_branch(&created.repo_root, &created.branch_name)
            });
        match removed {
            Ok(()) => Err(cause),
            Err(rollback) => Err(WorktreesError::Rollback {
                cause: Box::new(cause),
                rollback,
            }),
        }
    }

    /// The active Workspace `id`, unless its kind rules out checkpoints.
    fn checkpointed(&self, id: &str) -> Result<PersistedWorkspaceRecord, WorktreesError> {
        let workspace = self
            .workspaces
            .get(id)
            .map_err(map_registry)?
            .filter(|workspace| !workspace.is_archived())
            .ok_or_else(|| WorktreesError::UnknownWorkspace(id.to_owned()))?;
        if workspace.sandbox == Some(WorkspaceSandbox::ReadOnly) {
            return Err(invalid(READ_ONLY));
        }
        if workspace.super_workspace.is_some() {
            return Err(invalid(SEVERAL_CHECKOUTS));
        }
        Ok(workspace)
    }

    fn checkout(
        &self,
        workspace: &PersistedWorkspaceRecord,
    ) -> Result<OwnedWorktree, WorktreeError> {
        let root = workspace.worktree_root.as_deref();
        self.managed.owned(root.unwrap_or(&workspace.cwd))
    }
}
