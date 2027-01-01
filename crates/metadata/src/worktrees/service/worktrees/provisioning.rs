//! Adapter from the unified Workspace creation port to the shared worktree service.

use std::sync::{Arc, Mutex, PoisonError};

use domain::workspace::worktrees::{
    CreatedIsolatedDirectory, CreatedWorktreeWorkspace, DirectoryGit, SuperWorkspaceCreation,
    WorktreeAction, WorktreeCreation, WorktreeCreationError, WorktreeError,
};
use model::workspace::worktrees::{ManagedWorktrees, WorktreeProvisioning};

use super::{CreateAction, CreateWorktree, Worktrees, WorktreesError};

/// Directory adapter sharing the same serialized service as the worktree RPCs.
#[derive(Debug, Clone)]
pub struct WorkspaceWorktrees {
    worktrees: Arc<Mutex<Worktrees>>,
    /// The adapter of `worktrees`, for reads that must not wait for its running creation.
    managed: Arc<dyn ManagedWorktrees>,
}

impl WorkspaceWorktrees {
    /// Bind unified workspace creation to an existing shared worktree service.
    #[must_use]
    pub fn new(worktrees: Arc<Mutex<Worktrees>>) -> Self {
        let managed = worktrees
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .managed
            .clone();
        Self { worktrees, managed }
    }
}

impl WorktreeProvisioning for WorkspaceWorktrees {
    fn prepare_directory(
        &self,
        cwd: &str,
        intent: &DirectoryGit,
    ) -> Result<(), WorktreeCreationError> {
        let intent = match intent {
            DirectoryGit::BranchOff { branch, base } => DirectoryGit::BranchOff {
                branch: super::slugify(branch),
                base: base.clone(),
            },
            DirectoryGit::Checkout { .. } => intent.clone(),
        };
        self.worktrees
            .lock()
            .map_err(|_| failure(&WorktreesError::Registry))?
            .managed
            .prepare_directory(cwd, &intent)
            .map_err(|error| failure(&error.into()))
    }

    fn archive(&self, workspace_id: &str, timestamp: &str) -> Result<(), WorktreeCreationError> {
        let worktrees = self
            .worktrees
            .lock()
            .map_err(|_| failure(&WorktreesError::Registry))?;
        let workspace = worktrees
            .workspaces
            .get(workspace_id)
            .map_err(|_| failure(&WorktreesError::Registry))?
            .ok_or_else(|| failure(&WorktreeError::NotAllowed.into()))?;
        let owned = super::workspace_ownership(worktrees.managed.as_ref(), &workspace)
            .ok_or_else(|| failure(&WorktreeError::NotAllowed.into()))?;
        worktrees
            .archive(
                &super::ArchiveWorktree {
                    worktree_path: Some(owned.path),
                    repo_root: None,
                    worktree_slug: None,
                    branch_name: None,
                    workspace_id: Some(workspace_id.to_owned()),
                    scope: super::ArchiveScope::Workspace,
                },
                timestamp,
            )
            .map(|_| ())
            .map_err(|error| failure(&error))
    }

    fn create(
        &self,
        input: &WorktreeCreation,
        timestamp: &str,
    ) -> Result<CreatedWorktreeWorkspace, WorktreeCreationError> {
        let worktrees = self
            .worktrees
            .lock()
            .map_err(|_| failure(&WorktreesError::Registry))?;
        let project = input
            .project_id
            .as_deref()
            .map(|id| worktrees.active_project(id))
            .transpose()
            .map_err(|error| failure(&error))?;
        let cwd = input
            .cwd
            .as_deref()
            .filter(|cwd| !cwd.trim().is_empty())
            .or_else(|| project.as_ref().map(|project| project.root_path.as_str()))
            .ok_or_else(|| WorktreeCreationError {
                code: "source_required",
                message: "cwd or projectId is required for a worktree-backed workspace".to_owned(),
            })?;
        let created = worktrees
            .create(
                &CreateWorktree {
                    linked_work: input.linked_work.clone(),
                    cwd: cwd.to_owned(),
                    project_id: input.project_id.clone(),
                    workspace_id: input.workspace_id.clone(),
                    title: input.title.clone(),
                    branch_name: input.branch_name.clone(),
                    base_branch: input.base_branch.clone(),
                    worktree_slug: input.worktree_slug.clone(),
                    ref_name: input.ref_name.clone(),
                    action: match input.action {
                        WorktreeAction::BranchOff => CreateAction::BranchOff,
                        WorktreeAction::Checkout => CreateAction::Checkout,
                    },
                    checkout_source: input.checkout_source.clone(),
                    first_agent_prompt: input.first_agent_prompt.clone(),
                    expects_initial_agent: input.expects_initial_agent,
                    sandbox: input.sandbox,
                },
                timestamp,
            )
            .map_err(|error| failure(&error))?;
        Ok(CreatedWorktreeWorkspace {
            workspace: created.workspace,
            project: created.project,
        })
    }

    fn isolated_directory(&self, cwd: &str) -> Option<CreatedIsolatedDirectory> {
        self.managed.isolated_source(cwd).ok()??;
        let root = self.managed.owned(cwd).ok()?.path;
        Some(CreatedIsolatedDirectory {
            source: self.managed.isolated_source(&root).ok()??,
            root,
            workspace_cwd: cwd.to_owned(),
        })
    }

    fn create_super(
        &self,
        input: &SuperWorkspaceCreation,
        timestamp: &str,
    ) -> Result<CreatedWorktreeWorkspace, WorktreeCreationError> {
        let created = self
            .worktrees
            .lock()
            .map_err(|_| failure(&WorktreesError::Registry))?
            .create_super(input, timestamp)
            .map_err(|error| failure(&error))?;
        Ok(CreatedWorktreeWorkspace {
            workspace: created.workspace,
            project: created.project,
        })
    }

    fn reopen_super(
        &self,
        workspace_id: &str,
        timestamp: &str,
    ) -> Result<CreatedWorktreeWorkspace, WorktreeCreationError> {
        let reopened = self
            .worktrees
            .lock()
            .map_err(|_| failure(&WorktreesError::Registry))?
            .reopen_super(workspace_id, timestamp)
            .map_err(|error| failure(&error))?;
        Ok(CreatedWorktreeWorkspace {
            workspace: reopened.workspace,
            project: reopened.project,
        })
    }
}

fn failure(error: &WorktreesError) -> WorktreeCreationError {
    WorktreeCreationError {
        code: error.code(),
        message: error.to_string(),
    }
}
