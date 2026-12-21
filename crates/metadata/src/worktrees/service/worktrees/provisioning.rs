//! Adapter from the unified Workspace creation port to the shared worktree service.

use std::sync::{Arc, Mutex};

use domain::workspace::worktrees::{
    CreatedWorktreeWorkspace, DirectoryGit, SuperWorkspaceCreation, WorktreeAction,
    WorktreeCreation, WorktreeCreationError, WorktreeError,
};
use model::workspace::worktrees::WorktreeProvisioning;

use super::{CreateAction, CreateWorktree, Worktrees, WorktreesError};

/// Directory adapter sharing the same serialized service as the worktree RPCs.
#[derive(Debug, Clone)]
pub struct WorkspaceWorktrees {
    worktrees: Arc<Mutex<Worktrees>>,
}

impl WorkspaceWorktrees {
    /// Bind unified workspace creation to an existing shared worktree service.
    #[must_use]
    pub fn new(worktrees: Arc<Mutex<Worktrees>>) -> Self {
        Self { worktrees }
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
}

fn failure(error: &WorktreesError) -> WorktreeCreationError {
    let code = match error {
        WorktreesError::Worktree(error) => match error {
            WorktreeError::NotGitRepository => "not_git_repository",
            WorktreeError::NotAllowed => "not_allowed",
            WorktreeError::BranchAlreadyCheckedOut(_) => "branch_already_checked_out",
            WorktreeError::MissingCheckoutTarget => "missing_checkout_target",
            WorktreeError::UnknownBranch(_) => "unknown_branch",
            WorktreeError::ForgeUnavailable => "unsupported_capability",
            WorktreeError::Invalid(_) => "invalid_request",
            WorktreeError::Io(_) => "unknown",
        },
        WorktreesError::Registry => "registry_io",
        WorktreesError::UnknownProject(_) => "unknown_project",
        WorktreesError::ArchivedProject(_) => "archived_project",
        WorktreesError::ProjectMismatch { .. } => "project_mismatch",
        WorktreesError::Rollback { cause, .. } => failure(cause).code,
    };
    WorktreeCreationError {
        code,
        message: error.to_string(),
    }
}
