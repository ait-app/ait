//! Managed worktree lifecycle coordinated over local Git and the shared registries.

use domain::workspace::identity::{basename, derive_project_key};
use domain::workspace::provisioning::Checkout;
use domain::workspace::records::{
    PersistedProjectKind, PersistedProjectRecord, PersistedWorkspaceKind, PersistedWorkspaceRecord,
};
use domain::workspace::registry::generate_workspace_id;
use domain::workspace::registry::{
    ActiveProjectInput, RegistryError, WorkspaceArchiveContext, WorkspaceMutationContext,
};
use domain::workspace::sandbox::WorkspaceSandbox;
use domain::workspace::worktrees::{
    CreatedManagedWorktree, ManagedWorktreeCreate, ManagedWorktreeInfo, OwnedWorktree,
    WorktreeChangeRequest, WorktreeCreateMode, WorktreeError,
};
use model::workspace::lifecycle::WorkspaceNaming;
use model::workspace::registry::{ProjectRegistry, WorkspaceRegistry};
use model::workspace::worktrees::ManagedWorktrees;

use crate::support::random::random_hex;
use crate::worktrees::ports::WorktreeArchiveCleanup;

use super_workspace::{EnclosingSuperWorkspace, enclosing_super_workspace, is_super_project};

mod isolated;
pub mod members;
pub mod provisioning;
mod super_workspace;
pub mod turns;

/// Business rejection for sandboxed worktrees on platforms without an OS write sandbox.
const SANDBOX_UNSUPPORTED: &str =
    "Sandboxed worktree isolation requires macOS or Linux; this host cannot confine Agent writes";
/// Business rejection for the directory-only read-only level requested on a new worktree.
const READ_ONLY_NEEDS_DIRECTORY: &str =
    "Read-only isolation applies to an existing directory, not a new worktree";
/// Business rejection for archiving one member worktree out of a super workspace.
const MEMBER_OF_SUPER_WORKSPACE: &str =
    "This worktree belongs to a super workspace; archive that workspace instead";
/// Business rejection for selecting the super workspace Project as an ordinary owner.
const SUPER_PROJECT_HOLDS_SUPER_WORKSPACES: &str =
    "The super workspace project holds super workspaces only";

/// Create action independent of the transport schema.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CreateAction {
    /// Create a new branch from the selected or default base.
    BranchOff,
    /// Check out an existing branch.
    Checkout,
}

/// Validated worktree creation intent from the API layer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreateWorktree {
    /// GitHub work item to persist with the new workspace.
    pub linked_work: Option<domain::workspace::records::LinkedWork>,
    /// Caller-reserved workspace identity, when supplied.
    pub workspace_id: Option<String>,
    /// Explicit title override, including an explicitly empty title.
    pub title: Option<String>,
    /// Explicit branch name, independent of the worktree slug.
    pub branch_name: Option<String>,
    /// Default base branch override.
    pub base_branch: Option<String>,
    /// Selected source directory.
    pub cwd: String,
    /// Optional owning project identity.
    pub project_id: Option<String>,
    /// Optional worktree name seed.
    pub worktree_slug: Option<String>,
    /// Optional base or checkout ref.
    pub ref_name: Option<String>,
    /// Explicit or default action.
    pub action: CreateAction,
    /// Optional forge change-request checkout source.
    pub checkout_source: Option<WorktreeChangeRequest>,
    /// First-Agent prompt used as a provisional workspace title.
    pub first_agent_prompt: Option<String>,
    /// Whether the caller supplied any first-Agent context.
    pub expects_initial_agent: bool,
    /// Optional OS-enforced Agent write confinement recorded with the Workspace.
    pub sandbox: Option<WorkspaceSandbox>,
}

/// Registered worktree creation result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreatedWorkspace {
    /// Persisted workspace.
    pub workspace: PersistedWorkspaceRecord,
    /// Owning project used for descriptor construction.
    pub(crate) project: PersistedProjectRecord,
}

/// Archive scope independent of the transport schema.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchiveScope {
    /// Archive one workspace record.
    Workspace,
    /// Archive all workspace records in one managed worktree.
    Worktree,
}

/// Worktree archive selection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveWorktree {
    /// Exact target path, when supplied.
    pub worktree_path: Option<String>,
    /// Main repository root.
    pub repo_root: Option<String>,
    /// Managed worktree directory name.
    pub worktree_slug: Option<String>,
    /// Branch used to locate a managed worktree.
    pub branch_name: Option<String>,
    /// Exact workspace record to archive.
    pub workspace_id: Option<String>,
    /// Archive granularity.
    pub scope: ArchiveScope,
}

/// Completed archive effects.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchivedWorktree {
    /// Workspace identities archived by this operation.
    workspace_ids: Vec<String>,
}

/// An archive marked in the registry, awaiting resource closure before disk removal.
/// The filesystem owner alone creates and consumes the contained ownership proof.
#[derive(Debug)]
pub struct PendingArchive {
    /// All selected Workspace identities, including archived records requiring cleanup retry.
    pub workspace_ids: Vec<String>,
    archived: ArchivedWorktree,
    ownership: Option<ArchiveOwnership>,
    scope: ArchiveScope,
}

/// What an archive removes from disk once no active Workspace references it.
#[derive(Debug)]
enum ArchiveOwnership {
    /// One managed worktree.
    Worktree(OwnedWorktree),
    /// A super workspace directory with every member worktree in it.
    SuperWorkspace(EnclosingSuperWorkspace),
}

impl ArchiveOwnership {
    /// Directory whose remaining active Workspaces retain it.
    fn root(&self) -> &str {
        match self {
            Self::Worktree(owned) => &owned.path,
            Self::SuperWorkspace(found) => &found.owned.directory,
        }
    }
}

/// Worktree lifecycle failure.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum WorktreesError {
    /// Git or filesystem adapter failure.
    #[error(transparent)]
    Worktree(#[from] WorktreeError),
    /// Registry persistence or validation failed.
    #[error("project or workspace registry operation failed")]
    Registry,
    /// The selected Workspace does not exist or is archived.
    #[error("Unknown workspace: {0}")]
    UnknownWorkspace(String),
    /// An explicitly selected project does not exist.
    #[error("Unknown project: {0}")]
    UnknownProject(String),
    /// An explicitly selected project is archived.
    #[error("Archived project: {0}")]
    ArchivedProject(String),
    /// The source directory is outside the explicitly selected project and its repository.
    #[error("Directory {cwd} is outside project {project_id} ({root_path}) and its Git repository")]
    ProjectMismatch {
        /// Explicitly selected project.
        project_id: String,
        /// Root directory of the selected project.
        root_path: String,
        /// Rejected source directory.
        cwd: String,
    },
    /// Files cannot be replaced below a running turn.
    #[error(
        "An agent is still working in this workspace; wait for it to finish or stop it, then \
         try again"
    )]
    WorkspaceBusy,
    /// Creation failed after Git succeeded and rollback also failed.
    #[error("{cause}; rollback also failed: {rollback}")]
    Rollback {
        /// Original registry or provisioning failure.
        cause: Box<Self>,
        /// Cleanup failure.
        rollback: WorktreeError,
    },
}

/// Public classification used by transports without depending on adapter contracts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorktreeFailureKind {
    /// The selected directory is not in a Git repository.
    NotGitRepository,
    /// The archive target is outside the managed root.
    NotAllowed,
    /// A branch is already checked out.
    BranchAlreadyCheckedOut,
    /// Checkout omitted a branch or change request.
    MissingCheckoutTarget,
    /// Checkout named an unknown branch.
    UnknownBranch,
    /// Any other Git, registry, validation, or rollback failure.
    Other,
}

impl WorktreesError {
    /// Return the stable transport-facing failure class.
    #[must_use]
    pub fn kind(&self) -> WorktreeFailureKind {
        match self {
            Self::Worktree(error) => match error {
                WorktreeError::NotGitRepository | WorktreeError::DirectoryIsolationUnavailable => {
                    WorktreeFailureKind::NotGitRepository
                }
                WorktreeError::NotAllowed => WorktreeFailureKind::NotAllowed,
                WorktreeError::BranchAlreadyCheckedOut(_) => {
                    WorktreeFailureKind::BranchAlreadyCheckedOut
                }
                WorktreeError::MissingCheckoutTarget => WorktreeFailureKind::MissingCheckoutTarget,
                WorktreeError::UnknownBranch(_) => WorktreeFailureKind::UnknownBranch,
                WorktreeError::Invalid(_)
                | WorktreeError::ForgeUnavailable
                | WorktreeError::Io(_) => WorktreeFailureKind::Other,
            },
            Self::Rollback { cause, .. } => cause.kind(),
            Self::Registry
            | Self::UnknownWorkspace(_)
            | Self::UnknownProject(_)
            | Self::ArchivedProject(_)
            | Self::WorkspaceBusy
            | Self::ProjectMismatch { .. } => WorktreeFailureKind::Other,
        }
    }

    /// Return the stable wire error category; a failed rollback reports its cause.
    #[must_use]
    pub fn code(&self) -> &'static str {
        match self {
            Self::Worktree(error) => match error {
                // Released clients know the first code; only the message tells the two apart.
                WorktreeError::NotGitRepository | WorktreeError::DirectoryIsolationUnavailable => {
                    "not_git_repository"
                }
                WorktreeError::NotAllowed => "not_allowed",
                WorktreeError::BranchAlreadyCheckedOut(_) => "branch_already_checked_out",
                WorktreeError::MissingCheckoutTarget => "missing_checkout_target",
                WorktreeError::UnknownBranch(_) => "unknown_branch",
                WorktreeError::ForgeUnavailable => "unsupported_capability",
                WorktreeError::Invalid(_) => "invalid_request",
                WorktreeError::Io(_) => "unknown",
            },
            Self::Registry => "registry_io",
            Self::UnknownWorkspace(_) => "unknown_workspace",
            Self::UnknownProject(_) => "unknown_project",
            Self::ArchivedProject(_) => "archived_project",
            Self::WorkspaceBusy => "workspace_busy",
            Self::ProjectMismatch { .. } => "project_mismatch",
            Self::Rollback { cause, .. } => cause.code(),
        }
    }
}

/// Serialized worktree application service.
#[derive(Debug)]
pub struct Worktrees {
    projects: Box<dyn ProjectRegistry>,
    workspaces: Box<dyn WorkspaceRegistry>,
    managed: std::sync::Arc<dyn ManagedWorktrees>,
    server_id: String,
    names: Option<std::sync::Arc<dyn WorkspaceNaming>>,
    archive_cleanup: Option<Box<dyn WorktreeArchiveCleanup>>,
    member_edits: members::ActiveEdits,
}

impl Worktrees {
    /// Compose independent registry and local Git adapters.
    #[must_use]
    pub fn new(
        projects: Box<dyn ProjectRegistry>,
        workspaces: Box<dyn WorkspaceRegistry>,
        managed: Box<dyn ManagedWorktrees>,
        server_id: String,
    ) -> Self {
        Self {
            projects,
            workspaces,
            managed: managed.into(),
            server_id,
            names: None,
            archive_cleanup: None,
            member_edits: members::ActiveEdits::default(),
        }
    }

    /// Install host resource cleanup for every explicit and automatic archive path.
    pub fn set_archive_cleanup(&mut self, cleanup: Box<dyn WorktreeArchiveCleanup>) {
        self.archive_cleanup = Some(cleanup);
    }

    /// Install first-prompt workspace naming for successful creations.
    #[must_use]
    pub fn with_workspace_names(mut self, names: std::sync::Arc<dyn WorkspaceNaming>) -> Self {
        self.names = Some(names);
        self
    }

    /// Queue naming after creation, preserving any explicit branch selection.
    pub(crate) fn name_workspace(&self, id: String, context: String) {
        if let Some(names) = &self.names {
            names.schedule(id, context, None);
        }
    }

    /// List server-owned worktrees for a repository.
    ///
    /// # Errors
    /// Returns categorized Git and filesystem failures.
    pub(crate) fn list(&self, cwd: &str) -> Result<Vec<ManagedWorktreeInfo>, WorktreesError> {
        self.managed.list(cwd).map_err(Into::into)
    }

    /// Create a Git worktree and then register its workspace, rolling back Git on later failure.
    ///
    /// A source directory outside Git gets an isolated copy instead, where the host can make one
    /// (see [`Self::create_isolated`]).
    ///
    /// An explicitly selected project is validated before any Git work: it must be active and
    /// `input.cwd` must belong to it, as [`Self::require_project_source`] defines.
    ///
    /// # Errors
    /// Returns validation, Git, project selection, registry, or rollback errors.
    pub fn create(
        &self,
        input: &CreateWorktree,
        timestamp: &str,
    ) -> Result<CreatedWorkspace, WorktreesError> {
        if input.sandbox == Some(WorkspaceSandbox::ReadOnly) {
            return Err(WorktreeError::Invalid(READ_ONLY_NEEDS_DIRECTORY.to_owned()).into());
        }
        if input.sandbox.is_some() && !cfg!(any(target_os = "macos", target_os = "linux")) {
            return Err(WorktreeError::Invalid(SANDBOX_UNSUPPORTED.to_owned()).into());
        }
        if let Some(workspace_id) = &input.workspace_id
            && self
                .workspaces
                .get(workspace_id)
                .map_err(map_registry)?
                .is_some()
        {
            return Err(WorktreeError::Invalid("workspaceId already exists".to_owned()).into());
        }
        // A copy of a copy is made from the original, which is where its changes return to.
        let copied_from = self.managed.isolated_source(&input.cwd)?;
        let original = copied_from.map(|cwd| CreateWorktree {
            cwd,
            ..input.clone()
        });
        let input = original.as_ref().unwrap_or(input);
        if let Some(project_id) = &input.project_id {
            self.require_project_source(project_id, &input.cwd)?;
        }
        if self.managed.repository_root(&input.cwd) == Err(WorktreeError::NotGitRepository) {
            return self.create_isolated(input, timestamp);
        }
        self.create_git_worktree(input, timestamp)
    }

    fn create_git_worktree(
        &self,
        input: &CreateWorktree,
        timestamp: &str,
    ) -> Result<CreatedWorkspace, WorktreesError> {
        let change_request = input
            .checkout_source
            .as_ref()
            .map(|source| {
                self.managed.resolve_change_request(
                    &input.cwd,
                    source,
                    normalize_ref(input.ref_name.as_deref()),
                )
            })
            .transpose()?;
        let slug = input
            .worktree_slug
            .as_deref()
            .or_else(|| {
                change_request
                    .as_ref()
                    .map(|target| target.local_branch.as_str())
            })
            .or_else(|| {
                (input.action == CreateAction::Checkout)
                    .then_some(input.ref_name.as_deref())
                    .flatten()
            })
            .map(slugify)
            .filter(|slug| !slug.is_empty())
            .map_or_else(random_slug, Ok)?;
        let untrusted_source = change_request.as_ref().and_then(|target| {
            target.untrusted_repository.as_ref().map(|repository| {
                domain::workspace::records::UntrustedWorkspaceSource::ChangeRequest {
                    forge: target.forge.clone(),
                    number: target.number,
                    head_repository: repository.clone(),
                }
            })
        });
        let mode = if let Some(target) = change_request {
            WorktreeCreateMode::ChangeRequest(target)
        } else {
            match input.action {
                CreateAction::BranchOff => WorktreeCreateMode::BranchOff {
                    base_ref: normalize_ref(input.ref_name.as_deref())
                        .or_else(|| normalize_ref(input.base_branch.as_deref()))
                        .map(str::to_owned),
                    branch_name: normalize_ref(input.branch_name.as_deref())
                        .map_or_else(|| slug.clone(), str::to_owned),
                },
                CreateAction::Checkout => WorktreeCreateMode::Checkout {
                    branch_name: normalize_ref(input.ref_name.as_deref())
                        .map(str::to_owned)
                        .ok_or(WorktreeError::MissingCheckoutTarget)?,
                },
            }
        };
        let created = self.managed.create(&ManagedWorktreeCreate {
            cwd: input.cwd.clone(),
            slug,
            mode,
        })?;
        let cause = match self.register_created(&created, input, timestamp, untrusted_source) {
            Ok(registered) => return Ok(registered),
            Err(cause) => cause,
        };
        let owned = OwnedWorktree {
            path: created.worktree_path,
            repo_root: Some(created.repo_root),
        };
        match self.managed.remove(&owned) {
            Ok(()) => Err(cause),
            Err(rollback) => Err(WorktreesError::Rollback {
                cause: Box::new(cause),
                rollback,
            }),
        }
    }

    /// Archive one workspace or all active workspace records in a managed worktree.
    ///
    /// # Errors
    /// Returns invalid selection, ownership, registry, Git, or filesystem failures.
    pub(crate) fn archive(
        &self,
        input: &ArchiveWorktree,
        timestamp: &str,
    ) -> Result<ArchivedWorktree, WorktreesError> {
        let pending = self.begin_archive(input, timestamp)?;
        self.finish_archive(pending)
    }

    /// Begin a due automatic archive of `id` for the merged PR at `url`.
    /// Recheck cancellation and ownership at `now` before recording the consumed PR.
    /// Returns a plan for the host to retire resources before removing the checkout.
    ///
    /// # Errors
    /// Returns a registry error or rejects a stale, cancelled, early or unmanaged target.
    pub fn begin_merged_archive(
        &self,
        id: &str,
        url: &str,
        now: chrono::DateTime<chrono::Utc>,
    ) -> Result<PendingArchive, WorktreesError> {
        let records = self.workspaces.list().map_err(map_registry)?;
        let workspace = records
            .iter()
            .find(|record| record.workspace_id == id)
            .filter(|record| {
                !record.is_archived()
                    && record.is_managed_worktree
                    && record.auto_archived_change_request_url.as_deref() != Some(url)
                    && record.github.as_ref().is_some_and(|github| {
                        github.archive_url.as_deref() == Some(url)
                            && github
                                .archive_at
                                .is_some_and(|at| at <= now.timestamp_millis())
                    })
            })
            .ok_or(WorktreeError::NotAllowed)?;
        let ownership = archive_ownership(self.managed.as_ref(), &records, workspace)
            .ok_or(WorktreeError::NotAllowed)?;
        self.workspaces
            .archive(
                id,
                &now.to_rfc3339(),
                &WorkspaceArchiveContext {
                    auto_archived_change_request_url: Some(url.to_owned()),
                },
            )
            .map_err(map_registry)?;
        Ok(PendingArchive {
            workspace_ids: vec![id.to_owned()],
            archived: ArchivedWorktree {
                workspace_ids: vec![id.to_owned()],
            },
            ownership: Some(ownership),
            scope: ArchiveScope::Workspace,
        })
    }

    /// Mark selected Workspaces archived while retaining the checkout for live resource cleanup.
    ///
    /// Every archive passes here, also one that another service already recorded, so this is
    /// where the super workspace Project goes once it owns no active Workspace.
    ///
    /// # Errors
    /// Returns selection, ownership, or registry failures; completed registry writes are retained.
    pub fn begin_archive(
        &self,
        input: &ArchiveWorktree,
        timestamp: &str,
    ) -> Result<PendingArchive, WorktreesError> {
        let target = self.resolve_archive_target(input)?;
        let records = self.workspaces.list().map_err(map_registry)?;
        let (selected, ownership) = match input.scope {
            ArchiveScope::Workspace => {
                let workspace = if let Some(workspace_id) = &input.workspace_id {
                    records
                        .iter()
                        .find(|workspace| workspace.workspace_id == *workspace_id)
                        .cloned()
                } else {
                    let mut matches = records
                        .iter()
                        .filter(|workspace| !workspace.is_archived())
                        .filter(|workspace| same_path(&*self.managed, &workspace.cwd, &target))
                        .cloned()
                        .collect::<Vec<_>>();
                    matches.sort_by_key(|workspace| {
                        (
                            workspace.kind != PersistedWorkspaceKind::Worktree,
                            workspace.created_at.clone(),
                        )
                    });
                    matches.into_iter().next()
                };
                let ownership = workspace
                    .as_ref()
                    .and_then(|workspace| archive_ownership(&*self.managed, &records, workspace));
                let selected = workspace.into_iter().collect::<Vec<_>>();
                (selected, ownership)
            }
            ArchiveScope::Worktree => {
                let owned = self
                    .managed
                    .owned(&target)
                    .map_err(|_| WorktreeError::NotAllowed)?;
                if enclosing_super_workspace(&*self.managed, &records, &owned.path).is_some() {
                    return Err(WorktreeError::Invalid(MEMBER_OF_SUPER_WORKSPACE.to_owned()).into());
                }
                let selected = records
                    .iter()
                    .filter(|workspace| references(&*self.managed, workspace, &owned.path))
                    .cloned()
                    .collect::<Vec<_>>();
                (selected, Some(ArchiveOwnership::Worktree(owned)))
            }
        };

        let workspace_ids = selected
            .iter()
            .map(|workspace| workspace.workspace_id.clone())
            .collect();
        let mut archived = Vec::with_capacity(selected.len());
        for workspace in selected
            .into_iter()
            .filter(|workspace| !workspace.is_archived())
        {
            self.workspaces
                .archive(
                    &workspace.workspace_id,
                    timestamp,
                    &WorkspaceArchiveContext::default(),
                )
                .map_err(map_registry)?;
            archived.push(workspace.workspace_id);
        }
        self.archive_empty_super_project(timestamp);
        Ok(PendingArchive {
            workspace_ids,
            archived: ArchivedWorktree {
                workspace_ids: archived,
            },
            ownership,
            scope: input.scope,
        })
    }

    /// Finish a prepared archive only after the host has closed Agents and terminals.
    ///
    /// New active references retain the checkout. Worktree-wide callers receive an error and
    /// must prepare again, preventing a concurrent Workspace creation from being deleted.
    /// # Errors
    /// Returns registry, concurrent-reference, or owned checkout removal failures.
    pub fn finish_archive(
        &self,
        pending: PendingArchive,
    ) -> Result<ArchivedWorktree, WorktreesError> {
        if let Some(cleanup) = &self.archive_cleanup {
            cleanup.close_workspaces(&pending.workspace_ids)?;
        }
        if let Some(ownership) = pending.ownership {
            let remaining_reference = self.actively_referenced(ownership.root())?;
            if remaining_reference && pending.scope == ArchiveScope::Worktree {
                return Err(WorktreeError::Invalid(
                    "Worktree gained an active Workspace during archive; retry".to_owned(),
                )
                .into());
            }
            if !remaining_reference {
                match ownership {
                    ArchiveOwnership::Worktree(owned) => self.managed.remove(&owned)?,
                    ArchiveOwnership::SuperWorkspace(found) => {
                        self.managed.remove_super_directory(&found.owned)?;
                    }
                }
            }
        }
        Ok(pending.archived)
    }

    /// Workspace whose checkout `pending` is expected to remove, so its teardown can run first.
    ///
    /// Prefers the Workspace that created the worktree, then the oldest selected one. A super
    /// workspace directory yields the super workspace that created it, whose members each run
    /// their teardown. Returns none when the archive keeps the checkout: it is not Ait-owned or
    /// another active Workspace still references it. [`Self::finish_archive`] repeats the
    /// reference check before removal.
    /// Also none when any Workspace on the checkout, archived ones included, still awaits setup
    /// approval: the checkout's teardown is unreviewed code, whichever Workspace archives last.
    /// # Errors
    /// Returns registry failures.
    pub fn teardown_workspace(
        &self,
        pending: &PendingArchive,
    ) -> Result<Option<PersistedWorkspaceRecord>, WorktreesError> {
        let Some(ownership) = &pending.ownership else {
            return Ok(None);
        };
        if self.actively_referenced(ownership.root())? {
            return Ok(None);
        }
        let records = self.workspaces.list().map_err(map_registry)?;
        if records.iter().any(|workspace| {
            workspace.untrusted_source.is_some()
                && references(&*self.managed, workspace, ownership.root())
        }) {
            return Ok(None);
        }
        let owned = match ownership {
            ArchiveOwnership::Worktree(owned) => owned,
            ArchiveOwnership::SuperWorkspace(found) => {
                return Ok(records
                    .into_iter()
                    .find(|workspace| workspace.workspace_id == found.workspace_id));
            }
        };
        let mut selected = records
            .into_iter()
            .filter(|workspace| {
                pending.workspace_ids.contains(&workspace.workspace_id)
                    && references(&*self.managed, workspace, &owned.path)
            })
            .collect::<Vec<_>>();
        selected.sort_by(|left, right| {
            (
                left.kind != PersistedWorkspaceKind::Worktree,
                &left.created_at,
            )
                .cmp(&(
                    right.kind != PersistedWorkspaceKind::Worktree,
                    &right.created_at,
                ))
        });
        Ok(selected.into_iter().next())
    }

    /// Whether an unarchived Workspace still references the checkout at `root`.
    fn actively_referenced(&self, root: &str) -> Result<bool, WorktreesError> {
        Ok(self
            .workspaces
            .list()
            .map_err(map_registry)?
            .iter()
            .any(|workspace| {
                !workspace.is_archived() && references(&*self.managed, workspace, root)
            }))
    }

    fn register_created(
        &self,
        created: &CreatedManagedWorktree,
        input: &CreateWorktree,
        timestamp: &str,
        untrusted_source: Option<domain::workspace::records::UntrustedWorkspaceSource>,
    ) -> Result<CreatedWorkspace, WorktreesError> {
        let project = self.resolve_project(created, input.project_id.as_deref(), timestamp)?;
        let workspace = PersistedWorkspaceRecord {
            workspace_id: input.workspace_id.clone().map_or_else(
                || generate_workspace_id().map_err(|_| WorktreesError::Registry),
                Ok,
            )?,
            project_id: project.project_id.clone(),
            cwd: created.workspace_cwd.clone(),
            kind: PersistedWorkspaceKind::Worktree,
            display_name: created.branch_name.clone(),
            title: match &input.title {
                Some(title) => normalize_ref(Some(title)).map(str::to_owned),
                None => input
                    .first_agent_prompt
                    .as_deref()
                    .and_then(first_prompt_title),
            },
            branch: Some(created.branch_name.clone()),
            worktree_root: Some(created.worktree_path.clone()),
            base_branch: created
                .base_branch
                .clone()
                .or_else(|| created.comparison_base_ref.clone()),
            is_managed_worktree: true,
            main_repo_root: Some(created.repo_root.clone()),
            created_at: timestamp.to_owned(),
            updated_at: timestamp.to_owned(),
            archived_at: None,
            github: input.linked_work.clone().map(|linked| {
                domain::workspace::records::WorkspaceGithub {
                    linked_work: Some(linked),
                    ..Default::default()
                }
            }),
            auto_archived_change_request_url: None,
            pinned_at: None,
            labels: None,
            auto_name: input.title.is_none().then(|| {
                domain::workspace::records::PendingWorkspaceName {
                    placeholder_branch: (input.checkout_source.is_none()
                        && input.action == CreateAction::BranchOff
                        && normalize_ref(input.branch_name.as_deref()).is_none()
                        && input
                            .worktree_slug
                            .as_deref()
                            .is_none_or(|slug| slug.trim().is_empty()))
                    .then(|| created.branch_name.clone()),
                }
            }),
            untrusted_source,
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

    /// Return the project `id` when it exists and is not archived.
    ///
    /// # Errors
    /// Returns registry, unknown project, or archived project failures.
    pub(crate) fn active_project(
        &self,
        id: &str,
    ) -> Result<PersistedProjectRecord, WorktreesError> {
        let project = self
            .projects
            .get(id)
            .map_err(map_registry)?
            .ok_or_else(|| WorktreesError::UnknownProject(id.to_owned()))?;
        if project.is_archived() {
            return Err(WorktreesError::ArchivedProject(id.to_owned()));
        }
        Ok(project)
    }

    /// Refuse a source directory `cwd` that does not belong to the active project `id`. It
    /// belongs when it is in the Git repository of the project root, which covers linked
    /// worktrees and excludes repositories nested in the root, or, for a project root outside
    /// Git, when it lies inside that root.
    fn require_project_source(&self, id: &str, cwd: &str) -> Result<(), WorktreesError> {
        let project = self.active_project(id)?;
        if is_super_project(&project) {
            return Err(
                WorktreeError::Invalid(SUPER_PROJECT_HOLDS_SUPER_WORKSPACES.to_owned()).into(),
            );
        }
        let belongs = same_path(&*self.managed, &project.root_path, cwd)
            || match self.managed.repository_root(&project.root_path) {
                Ok(root) => root == self.managed.repository_root(cwd)?,
                Err(_) => self.managed.contains(&project.root_path, cwd),
            };
        if belongs {
            return Ok(());
        }
        Err(WorktreesError::ProjectMismatch {
            project_id: project.project_id,
            root_path: project.root_path,
            cwd: cwd.to_owned(),
        })
    }

    fn resolve_project(
        &self,
        created: &CreatedManagedWorktree,
        project_id: Option<&str>,
        timestamp: &str,
    ) -> Result<PersistedProjectRecord, WorktreesError> {
        if let Some(project_id) = project_id {
            return self.ensure_git_project(self.active_project(project_id)?, timestamp);
        }

        let source_project_id = self
            .workspaces
            .list()
            .map_err(map_registry)?
            .into_iter()
            .filter(|workspace| !workspace.is_archived())
            .find(|workspace| {
                same_path(&*self.managed, &workspace.cwd, &created.source_cwd)
                    || same_path(&*self.managed, &workspace.cwd, &created.repo_root)
            })
            .map(|workspace| workspace.project_id);
        if let Some(project_id) = source_project_id
            && let Some(project) = self.projects.get(&project_id).map_err(map_registry)?
            // A repository made inside a super workspace directory is a project of its own.
            && !is_super_project(&project)
        {
            return self.ensure_git_project(project, timestamp);
        }

        let checkout = Checkout {
            cwd: created.repo_root.clone(),
            is_git: true,
            current_branch: None,
            remote_url: created.remote_url.clone(),
            worktree_root: Some(created.repo_root.clone()),
            is_managed_worktree: false,
            main_repo_root: None,
        };
        self.projects
            .get_or_create_active_by_root(&ActiveProjectInput {
                root_path: created.repo_root.clone(),
                kind: PersistedProjectKind::Git,
                display_name: basename(&created.repo_root),
                project_key: Some(derive_project_key(&checkout, &self.server_id)),
                timestamp: timestamp.to_owned(),
            })
            .map_err(map_registry)
    }

    fn ensure_git_project(
        &self,
        mut project: PersistedProjectRecord,
        timestamp: &str,
    ) -> Result<PersistedProjectRecord, WorktreesError> {
        if project.kind == PersistedProjectKind::Git {
            return Ok(project);
        }
        project.kind = PersistedProjectKind::Git;
        timestamp.clone_into(&mut project.updated_at);
        self.projects.upsert(&project).map_err(map_registry)?;
        Ok(project)
    }

    fn resolve_archive_target(&self, input: &ArchiveWorktree) -> Result<String, WorktreesError> {
        if let Some(path) = normalize_ref(input.worktree_path.as_deref()) {
            return Ok(path.to_owned());
        }
        if let Some(slug) = normalize_ref(input.worktree_slug.as_deref()) {
            let repo_root = normalize_ref(input.repo_root.as_deref()).ok_or_else(|| {
                WorktreeError::Invalid(
                    "repoRoot is required when worktreeSlug is supplied".to_owned(),
                )
            })?;
            return self
                .managed
                .path_for_slug(repo_root, slug)
                .map_err(Into::into);
        }
        if let (Some(repo_root), Some(branch)) = (
            normalize_ref(input.repo_root.as_deref()),
            normalize_ref(input.branch_name.as_deref()),
        ) {
            return self
                .managed
                .list(repo_root)?
                .into_iter()
                .find(|entry| entry.branch_name.as_deref() == Some(branch))
                .map(|entry| entry.path)
                .ok_or_else(|| {
                    WorktreeError::Invalid(format!(
                        "Managed worktree not found for branch {branch}"
                    ))
                    .into()
                });
        }
        if let Some(workspace_id) = &input.workspace_id {
            return self
                .workspaces
                .get(workspace_id)
                .map_err(map_registry)?
                .map(|workspace| workspace.cwd)
                .ok_or_else(|| {
                    WorktreeError::Invalid(format!("Workspace not found: {workspace_id}")).into()
                });
        }
        Err(WorktreeError::Invalid(
            "worktreePath, worktreeSlug, or repoRoot+branchName is required".to_owned(),
        )
        .into())
    }
}

/// What archiving `workspace` may remove: the super workspace directory around it when there
/// is one, otherwise its own managed worktree.
fn archive_ownership(
    managed: &dyn ManagedWorktrees,
    records: &[PersistedWorkspaceRecord],
    workspace: &PersistedWorkspaceRecord,
) -> Option<ArchiveOwnership> {
    enclosing_super_workspace(managed, records, &workspace.cwd)
        .map(ArchiveOwnership::SuperWorkspace)
        .or_else(|| workspace_ownership(managed, workspace).map(ArchiveOwnership::Worktree))
}

/// Directory that archiving `workspace` deletes once no active Workspace references it, or
/// `None` when the archive only hides the record. It can hold more than the Workspace's own
/// directory.
///
/// `records` are all registered Workspaces, archived ones included.
pub(super) fn archive_removed_directory(
    managed: &dyn ManagedWorktrees,
    records: &[PersistedWorkspaceRecord],
    workspace: &PersistedWorkspaceRecord,
) -> Option<String> {
    archive_ownership(managed, records, workspace).map(|ownership| ownership.root().to_owned())
}

fn workspace_ownership(
    managed: &dyn ManagedWorktrees,
    workspace: &PersistedWorkspaceRecord,
) -> Option<OwnedWorktree> {
    if workspace.is_managed_worktree
        && let (Some(worktree_root), Some(main_repo_root)) = (
            workspace.worktree_root.as_deref(),
            workspace.main_repo_root.as_deref(),
        )
    {
        let mut owned = managed.owned(worktree_root).ok()?;
        // The original of an isolated directory is no repository to unregister a worktree from.
        owned.repo_root = (!workspace.is_isolated_directory()).then(|| main_repo_root.to_owned());
        return Some(owned);
    }
    if workspace.kind != PersistedWorkspaceKind::Worktree {
        return None;
    }
    managed
        .owned(workspace.worktree_root.as_deref().unwrap_or(&workspace.cwd))
        .ok()
}

fn references(
    managed: &dyn ManagedWorktrees,
    workspace: &PersistedWorkspaceRecord,
    root: &str,
) -> bool {
    workspace
        .worktree_root
        .as_deref()
        .is_some_and(|candidate| same_path(managed, candidate, root))
        || managed.contains(root, &workspace.cwd)
}

pub(super) fn same_path(managed: &dyn ManagedWorktrees, left: &str, right: &str) -> bool {
    managed.contains(left, right) && managed.contains(right, left)
}

fn normalize_ref(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

fn first_prompt_title(prompt: &str) -> Option<String> {
    let line = prompt
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())?;
    let normalized = line.split_whitespace().collect::<Vec<_>>().join(" ");
    let title = normalized.chars().take(60).collect::<String>();
    (!title.is_empty()).then_some(title)
}

fn slugify(input: &str) -> String {
    let mut slug = String::new();
    let mut separator = false;
    for character in input.chars().flat_map(char::to_lowercase) {
        if character.is_ascii_lowercase() || character.is_ascii_digit() {
            if separator && !slug.is_empty() {
                slug.push('-');
            }
            separator = false;
            slug.push(character);
        } else {
            separator = true;
        }
    }
    if slug.len() <= 50 {
        return slug;
    }
    let mut truncated = slug[..50].to_owned();
    if let Some(index) = truncated.rfind('-')
        && index > 25
    {
        truncated.truncate(index);
    }
    truncated.trim_end_matches('-').to_owned()
}

fn random_slug() -> Result<String, WorktreesError> {
    random_hex::<4>()
        .map(|suffix| format!("worktree-{suffix}"))
        .map_err(|_| WorktreesError::Registry)
}

const fn map_registry(_error: RegistryError) -> WorktreesError {
    WorktreesError::Registry
}

#[cfg(test)]
pub(super) mod tests;
