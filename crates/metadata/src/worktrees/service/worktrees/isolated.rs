//! Workspaces on isolated copies of directories outside Git.

use domain::workspace::identity::{basename, derive_project_key};
use domain::workspace::provisioning::Checkout;
use domain::workspace::records::{
    PendingWorkspaceName, PersistedProjectKind, PersistedProjectRecord, PersistedWorkspaceKind,
    PersistedWorkspaceRecord,
};
use domain::workspace::registry::{
    ActiveProjectInput, WorkspaceMutationContext, generate_workspace_id,
};
use domain::workspace::sandbox::WorkspaceSandbox;
use domain::workspace::worktrees::{
    AppliedDirectory, CreatedIsolatedDirectory, IsolatedDirectoryCreate, OwnedWorktree,
    WorktreeError,
};

use super::super_workspace::is_super_project;
use super::{
    CreateAction, CreateWorktree, CreatedWorkspace, Worktrees, WorktreesError, first_prompt_title,
    map_registry, normalize_ref, random_slug, slugify,
};

/// Business rejection for a Workspace whose changes have no directory to return to.
const NOT_ISOLATED: &str = "This workspace is not an isolated copy of a directory";
/// Business rejection for a read-only Workspace.
const READ_ONLY: &str = "This workspace is read-only";

impl Worktrees {
    /// Copy the directory `input.cwd` outside Git and register a Workspace on the copy, removing
    /// the copy again on later failure.
    ///
    /// The root of the owning Project is copied, and the Workspace opens the copy of
    /// `input.cwd` in it. Without a selected Project that is the innermost active one around
    /// the directory, or a new Project on the directory itself.
    ///
    /// # Errors
    /// Returns `NotGitRepository` when `input` names a branch or change request, and the
    /// failures of the copy, registry, or rollback.
    pub(super) fn create_isolated(
        &self,
        input: &CreateWorktree,
        timestamp: &str,
    ) -> Result<CreatedWorkspace, WorktreesError> {
        let named_git = [&input.ref_name, &input.base_branch, &input.branch_name]
            .into_iter()
            .any(|name| normalize_ref(name.as_deref()).is_some());
        if named_git
            || input.linked_work.is_some()
            || input.checkout_source.is_some()
            || input.action == CreateAction::Checkout
        {
            return Err(WorktreeError::NotGitRepository.into());
        }
        let project = match &input.project_id {
            Some(id) => Some(self.active_project(id)?),
            None => self.innermost_directory_project(&input.cwd)?,
        };
        let slug = input
            .worktree_slug
            .as_deref()
            .map(slugify)
            .filter(|slug| !slug.is_empty())
            .map_or_else(random_slug, Ok)?;
        let created = self
            .managed
            .create_isolated_directory(&IsolatedDirectoryCreate {
                source: project
                    .as_ref()
                    .map_or_else(|| input.cwd.clone(), |project| project.root_path.clone()),
                cwd: input.cwd.clone(),
                slug,
            })?;
        let cause = match self.register_isolated(&created, project, input, timestamp) {
            Ok(registered) => return Ok(registered),
            Err(cause) => cause,
        };
        let owned = OwnedWorktree {
            path: created.root,
            repo_root: None,
        };
        match self.managed.remove(&owned) {
            Ok(()) => Err(cause),
            Err(rollback) => Err(WorktreesError::Rollback {
                cause: Box::new(cause),
                rollback,
            }),
        }
    }

    /// Write the changes made in the isolated directory of `workspace_id` to its original
    /// directory, as [`model::workspace::worktrees::ManagedWorktrees::apply_isolated_directory`]
    /// does.
    ///
    /// # Errors
    /// Returns `UnknownWorkspace` for a missing or archived Workspace, `Invalid` for one that is
    /// read-only or no isolated directory, and registry or filesystem failures.
    pub(crate) fn apply_directory(
        &self,
        workspace_id: &str,
        force: bool,
    ) -> Result<AppliedDirectory, WorktreesError> {
        let workspace = self
            .workspaces
            .get(workspace_id)
            .map_err(map_registry)?
            .filter(|workspace| !workspace.is_archived())
            .ok_or_else(|| WorktreesError::UnknownWorkspace(workspace_id.to_owned()))?;
        if workspace.sandbox == Some(WorkspaceSandbox::ReadOnly) {
            return Err(WorktreeError::Invalid(READ_ONLY.to_owned()).into());
        }
        let root = workspace
            .worktree_root
            .as_deref()
            .filter(|_| workspace.is_isolated_directory())
            .ok_or_else(|| WorktreeError::Invalid(NOT_ISOLATED.to_owned()))?;
        Ok(self.managed.apply_isolated_directory(root, force)?)
    }

    /// The active Project outside Git with the deepest root around `cwd`.
    fn innermost_directory_project(
        &self,
        cwd: &str,
    ) -> Result<Option<PersistedProjectRecord>, WorktreesError> {
        Ok(self
            .projects
            .list()
            .map_err(map_registry)?
            .into_iter()
            .filter(|project| {
                !project.is_archived()
                    && project.kind == PersistedProjectKind::NonGit
                    && !is_super_project(project)
                    && self.managed.contains(&project.root_path, cwd)
            })
            // Every root contains `cwd`, so the longest one is the innermost.
            .max_by_key(|project| project.root_path.len()))
    }

    fn register_isolated(
        &self,
        created: &CreatedIsolatedDirectory,
        project: Option<PersistedProjectRecord>,
        input: &CreateWorktree,
        timestamp: &str,
    ) -> Result<CreatedWorkspace, WorktreesError> {
        let project = match project {
            Some(project) => project,
            None => self.directory_project(&created.source, timestamp)?,
        };
        let workspace = PersistedWorkspaceRecord {
            workspace_id: input.workspace_id.clone().map_or_else(
                || generate_workspace_id().map_err(|_| WorktreesError::Registry),
                Ok,
            )?,
            project_id: project.project_id.clone(),
            cwd: created.workspace_cwd.clone(),
            kind: PersistedWorkspaceKind::Directory,
            display_name: basename(&created.root),
            title: match &input.title {
                Some(title) => normalize_ref(Some(title)).map(str::to_owned),
                None => input
                    .first_agent_prompt
                    .as_deref()
                    .and_then(first_prompt_title),
            },
            branch: None,
            worktree_root: Some(created.root.clone()),
            base_branch: None,
            is_managed_worktree: true,
            main_repo_root: Some(created.source.clone()),
            created_at: timestamp.to_owned(),
            updated_at: timestamp.to_owned(),
            archived_at: None,
            github: None,
            auto_archived_change_request_url: None,
            pinned_at: None,
            labels: None,
            auto_name: input.title.is_none().then_some(PendingWorkspaceName {
                placeholder_branch: None,
            }),
            untrusted_source: None,
            super_workspace: None,
            sandbox: input.sandbox,
        };
        self.workspaces
            .upsert(
                &workspace,
                WorkspaceMutationContext {
                    expects_initial_agent: input.expects_initial_agent.then_some(true),
                },
            )
            .map_err(map_registry)?;
        Ok(CreatedWorkspace { workspace, project })
    }

    fn directory_project(
        &self,
        root: &str,
        timestamp: &str,
    ) -> Result<PersistedProjectRecord, WorktreesError> {
        let checkout = Checkout {
            cwd: root.to_owned(),
            is_git: false,
            current_branch: None,
            remote_url: None,
            worktree_root: None,
            is_managed_worktree: false,
            main_repo_root: None,
        };
        self.projects
            .get_or_create_active_by_root(&ActiveProjectInput {
                root_path: root.to_owned(),
                kind: PersistedProjectKind::NonGit,
                display_name: basename(root),
                project_key: Some(derive_project_key(&checkout, &self.server_id)),
                timestamp: timestamp.to_owned(),
            })
            .map_err(map_registry)
    }
}
