//! Project and workspace directory use cases over the Paseo-shaped registry ports.

use std::path::Path;
use std::sync::{Arc, Mutex};

use domain::storage::project::{
    ProjectConfigRevision as StoreConfigRevision, ProjectConfigStoreError, ProjectConfigWrite,
    ProjectIconStoreError,
};
use domain::workspace::identity::{SUPER_WORKSPACE_PROJECT_KEY, basename, derive_project_key};
use domain::workspace::lifecycle::WorkspaceCreation;
use domain::workspace::provisioning::{Checkout, DirectorySourceError};
use domain::workspace::records::{
    PersistedProjectKind, PersistedProjectRecord, PersistedWorkspaceKind, PersistedWorkspaceRecord,
};
use domain::workspace::registry::{
    ActiveProjectInput, RegistryError, WorkspaceArchiveContext, WorkspaceMutationContext,
};
use domain::workspace::sandbox::WorkspaceSandbox;
use model::storage::project::{ProjectConfigStore, ProjectIconStore};
use model::workspace::provisioning::DirectorySource;
use model::workspace::registry::{MutationSubscription, ProjectRegistry, WorkspaceRegistry};

use crate::support::random::random_hyphenated_id;

mod activity;
pub(crate) use activity::InitialAgent;

/// Safe application error for registry-backed directory operations.
#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum DirectoryError {
    /// Registry validation, storage, freeze, or observer handling failed.
    #[error("project or workspace registry operation failed")]
    Registry,
    /// The selected directory does not exist.
    #[error("directory not found")]
    DirectoryNotFound,
    /// A directory name violates the single-child-name contract.
    #[error("invalid directory name")]
    InvalidDirectoryName,
    /// The selected parent does not exist or is not a directory.
    #[error("parent directory not found")]
    ParentDirectoryNotFound,
    /// The target child directory already exists.
    #[error("directory already exists")]
    DirectoryExists,
    /// Creation cannot replace a Workspace already registered under the selected identity.
    #[error("workspace ID is already in use")]
    WorkspaceIdConflict,
    /// Filesystem permissions rejected the requested operation.
    #[error("permission denied")]
    PermissionDenied,
    /// A filesystem or Git inspection operation failed.
    #[error("filesystem operation failed")]
    FileSystem,
    /// Project registration failed after creating a directory.
    #[error("project registration failed")]
    RegistrationFailed {
        /// Directory that was created before registration failed.
        directory_path: String,
        /// Whether rollback also failed, so the directory can remain on disk.
        rollback_failed: bool,
    },
    /// An explicitly selected project does not exist.
    #[error("unknown project")]
    UnknownProject,
    /// An explicitly selected project is archived.
    #[error("archived project")]
    ArchivedProject,
    /// The selected directory is outside the explicitly selected project and its repository.
    #[error("directory is outside the selected project and its Git repository")]
    ProjectMismatch,
    /// The saved project config is invalid JSON or violates its wire schema.
    #[error("invalid project config")]
    InvalidProjectConfig,
    /// The project config changed since the caller read it.
    #[error("stale project config")]
    StaleProjectConfig {
        /// Current revision, or none when the file was removed.
        current_revision: Option<ProjectConfigRevision>,
    },
    /// The project config could not be staged or atomically installed.
    #[error("project config write failed")]
    ProjectConfigWriteFailed,
    /// Uploaded icon bytes violate Paseo's size, format, or dimensions contract.
    #[error("invalid project icon")]
    InvalidProjectIcon,
    /// Custom icon persistence or automatic discovery failed.
    #[error("project icon storage failed")]
    ProjectIconStorage,
    /// The requested sandbox level cannot be recorded on a directory Workspace of this host.
    #[error("{0}")]
    Sandbox(&'static str),
    /// The Project that groups super workspaces cannot take part in the requested operation.
    #[error("{0}")]
    SuperProject(&'static str),
}

/// Business rejection for a directory Workspace placed in the super workspace Project.
const SUPER_PROJECT_HOLDS_SUPER_WORKSPACES: &str =
    "The super workspace project holds super workspaces only";
/// Business rejection for removing the super workspace Project while it has open Workspaces:
/// removal keeps files, so their directories and member worktrees would be left without an owner.
const SUPER_PROJECT_IN_USE: &str = "Archive the super workspaces before removing their project";

/// Business rejection for read-only Workspaces on platforms without an OS write sandbox.
const READ_ONLY_UNSUPPORTED: &str =
    "Read-only isolation requires macOS or Linux; this host cannot confine Agent writes";
/// Business rejection for a worktree sandbox level requested on an existing directory.
const SANDBOX_NEEDS_WORKTREE: &str =
    "Sandboxed worktree isolation needs a new worktree, not an existing directory";

/// Check that `sandbox` can confine Agents of a Workspace on an existing directory.
///
/// # Errors
/// Returns `Sandbox` for a level that needs a worktree, and for read-only isolation on a
/// platform without an OS write sandbox.
fn directory_sandbox(sandbox: Option<WorkspaceSandbox>) -> Result<(), DirectoryError> {
    match sandbox {
        Some(WorkspaceSandbox::WorktreeWrites) => {
            Err(DirectoryError::Sandbox(SANDBOX_NEEDS_WORKTREE))
        }
        Some(WorkspaceSandbox::ReadOnly)
            if !cfg!(any(target_os = "macos", target_os = "linux")) =>
        {
            Err(DirectoryError::Sandbox(READ_ONLY_UNSUPPORTED))
        }
        Some(WorkspaceSandbox::ReadOnly) | None => Ok(()),
    }
}

/// Application-level project configuration revision.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ProjectConfigRevision {
    /// Last modification time in Unix milliseconds.
    pub(crate) mtime_ms: f64,
    /// File size in bytes.
    pub(crate) size: f64,
}

/// Successful project configuration read.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ProjectConfigRead {
    /// Canonical active project root.
    pub(crate) repo_root: String,
    /// Parsed document, or none when `ait.json` is absent.
    pub(crate) config: Option<serde_json::Value>,
    /// Matching file revision, or none when absent.
    pub(crate) revision: Option<ProjectConfigRevision>,
    /// Whether worktree setup differs from HEAD, if known.
    pub(crate) uncommitted_setup: Option<bool>,
}

/// Successful project configuration write.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ProjectConfigWritten {
    /// Canonical active project root.
    pub(crate) repo_root: String,
    /// Installed document.
    pub(crate) config: serde_json::Value,
    /// Revision after installation.
    pub(crate) revision: ProjectConfigRevision,
    /// Whether worktree setup differs from HEAD, if known.
    pub(crate) uncommitted_setup: Option<bool>,
}

/// Effective project icon bytes and MIME type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ProjectIconValue {
    /// Raw validated image bytes.
    pub bytes: Vec<u8>,
    /// MIME type detected by the adapter.
    pub mime_type: String,
}

/// Blocking project/workspace coordinator; clones share the same registries and adapters.
#[derive(Debug, Clone)]
pub struct Directory {
    sync: model::directory_sync::DirectorySync,
    activity: activity::ActivityProjection,
    git_observer: Option<Arc<dyn model::workspace::git::WorkspaceGitObserver>>,
    creations: model::creation::Creations,
    names: Option<super::workspace_names::WorkspaceNames>,
    runtime_source: Option<Arc<dyn model::workspace::runtime::WorkspaceRuntimeSource>>,
    worktree_provisioning: Option<Arc<dyn model::workspace::worktrees::WorktreeProvisioning>>,
    projects: Arc<dyn ProjectRegistry>,
    workspaces: Arc<dyn WorkspaceRegistry>,
    source: Arc<dyn DirectorySource>,
    config_store: Arc<dyn ProjectConfigStore>,
    icon_store: Arc<dyn ProjectIconStore>,
    server_id: String,
    changes: Option<model::changes::Changes>,
    workspace_changes: Option<model::changes::Changes>,
    mutation_subscriptions: Arc<Mutex<Vec<Box<dyn MutationSubscription>>>>,
}

/// Independent adapters composed for Project and Workspace directory use cases.
#[derive(Debug)]
pub struct DirectoryDependencies {
    /// Durable Project records.
    pub projects: Box<dyn ProjectRegistry>,
    /// Durable Workspace records.
    pub workspaces: Box<dyn WorkspaceRegistry>,
    /// Local directory inspection and creation.
    pub source: Box<dyn DirectorySource>,
    /// `ait.json` persistence.
    pub config_store: Box<dyn ProjectConfigStore>,
    /// Project icon persistence.
    pub icon_store: Box<dyn ProjectIconStore>,
    /// Stable current server identity.
    pub server_id: String,
}

impl Directory {
    /// Compose independent registry adapters.
    #[must_use]
    pub fn new(dependencies: DirectoryDependencies) -> Self {
        Self {
            sync: model::directory_sync::DirectorySync::new(uuid::Uuid::new_v4().to_string()),
            activity: activity::ActivityProjection::default(),
            git_observer: None,
            creations: model::creation::Creations::default(),
            names: None,
            runtime_source: None,
            worktree_provisioning: None,
            projects: dependencies.projects.into(),
            workspaces: dependencies.workspaces.into(),
            source: dependencies.source.into(),
            config_store: dependencies.config_store.into(),
            icon_store: dependencies.icon_store.into(),
            server_id: dependencies.server_id,
            changes: None,
            workspace_changes: None,
            mutation_subscriptions: Arc::new(Mutex::new(Vec::new())),
        }
    }

    /// Wake directory subscribers after committed registry or runtime changes.
    #[must_use]
    pub fn with_changes(mut self, changes: model::changes::Changes) -> Self {
        let project_changes = changes.clone();
        let workspace_changes = changes.clone();
        let subscriptions = vec![
            self.projects.subscribe_to_mutations(Arc::new(move |_| {
                project_changes.notify();
                Ok(())
            })),
            self.workspaces.subscribe_to_mutations(Arc::new(move |_| {
                workspace_changes.notify();
                Ok(())
            })),
        ];
        self.mutation_subscriptions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .extend(subscriptions);
        self.workspace_changes = Some(changes.extend());
        self.changes = Some(changes);
        self
    }

    /// Observe durable Project mutations for a session event transport.
    #[must_use]
    pub fn with_project_updates(
        self,
        publish: Arc<dyn Fn(&domain::workspace::registry::ProjectMutation) + Send + Sync>,
    ) -> Self {
        let subscription = self
            .projects
            .subscribe_to_mutations(Arc::new(move |mutation| {
                publish(mutation);
                Ok(())
            }));
        self.mutation_subscriptions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(subscription);
        self
    }

    /// Observe durable Workspace mutations for setup progress publication.
    #[must_use]
    pub fn with_workspace_updates(
        self,
        publish: Arc<dyn Fn(&domain::workspace::registry::WorkspaceMutation) + Send + Sync>,
    ) -> Self {
        let subscription = self
            .workspaces
            .subscribe_to_mutations(Arc::new(move |mutation| {
                publish(mutation);
                Ok(())
            }));
        self.mutation_subscriptions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(subscription);
        self
    }

    /// Return the shared wakeup signal, when active push has been composed.
    #[must_use]
    pub fn changes(&self) -> Option<model::changes::Changes> {
        self.changes.clone()
    }

    /// Return the Workspace directory wakeup signal, when active push has been composed.
    ///
    /// It observes every [`Directory::changes`] notification; Workspace runtime sources notify
    /// it directly so checkout facts never wake Agent or Hub projections.
    #[must_use]
    pub fn workspace_changes(&self) -> Option<model::changes::Changes> {
        self.workspace_changes.clone()
    }

    /// Share the process generation and directory checkpoints with other projection owners.
    #[must_use]
    pub fn directory_sync(&self) -> model::directory_sync::DirectorySync {
        self.sync.clone()
    }

    /// Add a shared read-only activity source to Workspace list status projection.
    ///
    /// The returned directory shares its status transition history across clones.
    #[must_use]
    pub fn with_activity_source(
        mut self,
        source: Arc<dyn model::workspace::attention::WorkspaceActivitySource>,
    ) -> Self {
        self.activity.add(source);
        self
    }

    /// Install shared, nonblocking checkout facts for Workspace list and update projections.
    #[must_use]
    pub fn with_runtime_source(
        mut self,
        source: Arc<dyn model::workspace::runtime::WorkspaceRuntimeSource>,
    ) -> Self {
        self.runtime_source = Some(source);
        self
    }

    /// Return nonblocking checkout facts for `cwd`, or none when no source is installed.
    pub(crate) fn runtime_snapshot(
        &self,
        cwd: &str,
    ) -> Option<domain::workspace::runtime::WorkspaceRuntimeSnapshot> {
        self.runtime_source
            .as_ref()
            .map(|source| source.snapshot(cwd))
    }

    /// Install filesystem-owned background Git observations for directory subscriptions.
    #[must_use]
    pub fn with_git_observer(
        mut self,
        observer: Arc<dyn model::workspace::git::WorkspaceGitObserver>,
    ) -> Self {
        self.git_observer = Some(observer);
        self
    }

    pub(crate) fn git_observer(
        &self,
    ) -> Option<Arc<dyn model::workspace::git::WorkspaceGitObserver>> {
        self.git_observer.clone()
    }

    /// Install the shared first-prompt naming coordinator.
    #[must_use]
    pub fn with_workspace_names(mut self, names: super::workspace_names::WorkspaceNames) -> Self {
        self.names = Some(names);
        self
    }

    /// Queue first-prompt metadata after successfully creating a directory workspace.
    pub(crate) fn name_workspace(&self, id: String, context: String) {
        if let Some(names) = &self.names {
            names.schedule(id, context, None);
        }
    }

    /// Share durable creation receipts with the native Agent worker.
    #[must_use]
    pub fn with_creations(mut self, creations: model::creation::Creations) -> Self {
        self.creations = creations;
        self
    }

    /// Return the metadata-owned creation coordinator.
    #[must_use]
    pub fn creations(&self) -> model::creation::Creations {
        self.creations.clone()
    }

    /// Install the filesystem-owned worktree creation adapter.
    #[must_use]
    pub fn with_worktrees(
        mut self,
        provisioning: Arc<dyn model::workspace::worktrees::WorktreeProvisioning>,
    ) -> Self {
        self.worktree_provisioning = Some(provisioning);
        self
    }

    /// Return the installed worktree provisioning capability, when available.
    #[must_use]
    pub(crate) fn worktrees(
        &self,
    ) -> Option<&dyn model::workspace::worktrees::WorktreeProvisioning> {
        self.worktree_provisioning.as_deref()
    }

    /// Share worktree lifecycle ownership with an Agent that requested automatic cleanup.
    #[must_use]
    pub(crate) fn shared_worktrees(
        &self,
    ) -> Option<Arc<dyn model::workspace::worktrees::WorktreeProvisioning>> {
        self.worktree_provisioning.clone()
    }

    /// Register or refresh the oldest active project for a selected directory.
    ///
    /// The selected directory remains the project root even when it is nested below a Git root.
    ///
    /// # Errors
    /// Returns a categorized inspection or registry error.
    pub(crate) fn add_project(
        &self,
        path: &str,
        timestamp: &str,
    ) -> Result<PersistedProjectRecord, DirectoryError> {
        let checkout = self.source.inspect(path).map_err(map_source)?;
        self.project_for_checkout(&checkout, timestamp)
    }

    /// Atomically create one child directory and register it as a project where possible.
    ///
    /// # Errors
    /// Returns validation, filesystem, rollback, or registry errors with Paseo-compatible classes.
    pub(crate) fn create_project_directory(
        &self,
        parent_path: &str,
        name: &str,
        timestamp: &str,
    ) -> Result<(String, PersistedProjectRecord), DirectoryError> {
        validate_directory_name(name)?;
        if parent_path.trim().is_empty() {
            return Err(DirectoryError::ParentDirectoryNotFound);
        }
        let parent = self
            .source
            .inspect(parent_path.trim())
            .map_err(map_parent_source)?;
        let directory_path = self
            .source
            .create_child(&parent.cwd, name)
            .map_err(map_create_source)?;
        if let Ok(project) = self.add_project(&directory_path, timestamp) {
            Ok((directory_path, project))
        } else {
            let rollback_failed = self.source.remove_empty(&directory_path).is_err();
            Err(DirectoryError::RegistrationFailed {
                directory_path,
                rollback_failed,
            })
        }
    }

    /// Always create a fresh workspace record for an existing directory.
    ///
    /// # Errors
    /// Returns a categorized sandbox, inspection, explicit-project, identity, or registry
    /// error, and `SuperProject` when the directory resolves to the super workspace Project.
    pub fn create_workspace(
        &self,
        creation: WorkspaceCreation<'_>,
    ) -> Result<PersistedWorkspaceRecord, DirectoryError> {
        let WorkspaceCreation {
            path,
            title,
            project_id,
            workspace_id,
            expects_initial_agent,
            timestamp,
            sandbox,
        } = creation;
        directory_sandbox(sandbox)?;
        let workspace_id = match workspace_id {
            Some(id) => id,
            None => generate_workspace_id()?,
        };
        if self
            .workspaces
            .get(&workspace_id)
            .map_err(map_error)?
            .is_some()
        {
            return Err(DirectoryError::WorkspaceIdConflict);
        }
        let checkout = self.source.inspect(path).map_err(map_source)?;
        let project = match project_id {
            Some(project_id) => self.require_active_project(project_id, &checkout, timestamp)?,
            None => self.project_for_checkout(&checkout, timestamp)?,
        };
        if is_super_project(&project) {
            return Err(DirectoryError::SuperProject(
                SUPER_PROJECT_HOLDS_SUPER_WORKSPACES,
            ));
        }
        let mut workspace = workspace_record(
            workspace_id,
            &project.project_id,
            &checkout,
            normalize_optional_text(title),
            timestamp,
        );
        workspace.sandbox = sandbox;
        // It then warns before archiving and can apply its changes, as the first one there does.
        if !checkout.is_git
            && let Some(isolated) = self
                .worktrees()
                .and_then(|worktrees| worktrees.isolated_directory(&checkout.cwd))
        {
            workspace.is_managed_worktree = true;
            workspace.worktree_root = Some(isolated.root);
            workspace.main_repo_root = Some(isolated.source);
        }
        if workspace.title.is_none() {
            workspace.auto_name = Some(domain::workspace::records::PendingWorkspaceName {
                placeholder_branch: None,
            });
        }
        self.workspaces
            .upsert(
                &workspace,
                WorkspaceMutationContext {
                    expects_initial_agent: expects_initial_agent.then_some(true),
                },
            )
            .map_err(map_error)?;
        Ok(workspace)
    }

    /// Reuse, restore, or create the oldest workspace for an existing directory.
    ///
    /// A read-only Workspace shares its directory with ordinary ones and is entered only by
    /// identity, so it is never the one reused or restored here.
    ///
    /// # Errors
    /// Returns a categorized inspection or registry error.
    pub fn open_workspace(
        &self,
        path: &str,
        timestamp: &str,
    ) -> Result<PersistedWorkspaceRecord, DirectoryError> {
        let checkout = self.source.inspect(path).map_err(map_source)?;
        let mut matching = self
            .workspaces
            .list()
            .map_err(map_error)?
            .into_iter()
            .filter(|workspace| {
                workspace.sandbox != Some(WorkspaceSandbox::ReadOnly)
                    && self.source.equivalent(&workspace.cwd, &checkout.cwd)
            })
            .collect::<Vec<_>>();
        matching.sort_by(|left, right| {
            left.created_at
                .cmp(&right.created_at)
                .then_with(|| left.workspace_id.cmp(&right.workspace_id))
        });
        if let Some(active) = matching.iter().find(|workspace| !workspace.is_archived())
            && let Some(refreshed) = self.refresh_workspace(active, &checkout, timestamp)?
        {
            return Ok(refreshed);
        }
        let archived = matching.iter().find(|workspace| workspace.is_archived());
        // The worktree service orders this with archiving the Project of the super workspaces.
        if let Some(archived) = archived.filter(|workspace| workspace.super_workspace.is_some())
            && let Some(worktrees) = self.worktrees()
            && self
                .projects
                .get(&archived.project_id)
                .map_err(map_error)?
                .is_some()
        {
            return worktrees
                .reopen_super(&archived.workspace_id, timestamp)
                .map(|reopened| reopened.workspace)
                .map_err(|_| DirectoryError::Registry);
        }
        if let Some(archived) = archived
            && self
                .projects
                .get(&archived.project_id)
                .map_err(map_error)?
                .is_some_and(|project| !project.is_archived())
            && let Some(restored) = self
                .workspaces
                .update(&archived.workspace_id, &|current| {
                    let mut restored = placement(current.clone(), &checkout, timestamp);
                    restored.archived_at = None;
                    restored
                })
                .map_err(map_error)?
        {
            self.refresh_project_for_workspace(&restored, &checkout, timestamp)?;
            return Ok(restored);
        }
        self.create_workspace(WorkspaceCreation {
            path: &checkout.cwd,
            title: None,
            project_id: None,
            workspace_id: None,
            expects_initial_agent: false,
            timestamp,
            sandbox: None,
        })
    }

    /// List all project records in registry insertion order.
    ///
    /// # Errors
    /// Returns `DirectoryError::Registry` when the registry cannot be read.
    pub fn list_projects(&self) -> Result<Vec<PersistedProjectRecord>, DirectoryError> {
        self.projects.list().map_err(map_error)
    }

    /// Read one project record, including an archived one.
    ///
    /// # Errors
    /// Returns `DirectoryError::Registry` when the registry cannot be read.
    pub(crate) fn get_project(
        &self,
        project_id: &str,
    ) -> Result<Option<PersistedProjectRecord>, DirectoryError> {
        self.projects.get(project_id).map_err(map_error)
    }

    /// List all workspace records in registry insertion order.
    ///
    /// # Errors
    /// Returns `DirectoryError::Registry` when the registry cannot be read.
    pub fn list_workspaces(&self) -> Result<Vec<PersistedWorkspaceRecord>, DirectoryError> {
        self.workspaces.list().map_err(map_error)
    }

    /// Read exactly one Workspace and its Project, retaining archive information.
    /// # Errors
    /// Returns a registry failure without enumerating the host's directory.
    pub(crate) fn workspace_target(
        &self,
        id: &str,
    ) -> Result<Option<(PersistedWorkspaceRecord, Option<PersistedProjectRecord>)>, DirectoryError>
    {
        let Some(workspace) = self.workspaces.get(id).map_err(map_error)? else {
            return Ok(None);
        };
        let project = self
            .projects
            .get(&workspace.project_id)
            .map_err(map_error)?;
        Ok(Some((workspace, project)))
    }

    /// Check a completed creation's exact Workspace record and directory, including archived records.
    /// Returns false when either was removed, without reopening or recreating anything.
    /// # Errors
    /// Returns registry or filesystem inspection failures other than a missing directory.
    pub fn contains_workspace_directory(&self, id: &str) -> Result<bool, DirectoryError> {
        let Some(workspace) = self.workspaces.get(id).map_err(map_error)? else {
            return Ok(false);
        };
        match self.source.canonical(&workspace.cwd) {
            Ok(_) => Ok(true),
            Err(DirectorySourceError::NotFound) => Ok(false),
            Err(error) => Err(map_source(error)),
        }
    }

    /// Read `ait.json` for a known active project root.
    ///
    /// # Errors
    /// Returns project-not-found or invalid-config errors inline to the API layer.
    pub(crate) fn read_project_config(
        &self,
        requested_root: &str,
    ) -> Result<ProjectConfigRead, DirectoryError> {
        let repo_root = self.resolve_active_project_root(requested_root)?;
        let document = self
            .config_store
            .read(&repo_root)
            .map_err(map_config_read_error)?;
        Ok(ProjectConfigRead {
            uncommitted_setup: self
                .source
                .uncommitted_worktree_setup(&repo_root, document.config.as_ref()),
            repo_root,
            config: document.config,
            revision: document.revision.map(application_config_revision),
        })
    }

    /// Optimistically write `ait.json` for a known active project root.
    ///
    /// # Errors
    /// Returns project-not-found, stale-revision, or write failures inline to the API layer.
    pub(crate) fn write_project_config(
        &self,
        requested_root: &str,
        config: &serde_json::Value,
        expected_revision: Option<ProjectConfigRevision>,
    ) -> Result<ProjectConfigWritten, DirectoryError> {
        let repo_root = self.resolve_active_project_root(requested_root)?;
        match self
            .config_store
            .write(
                &repo_root,
                config,
                expected_revision.map(store_config_revision),
            )
            .map_err(map_config_write_error)?
        {
            ProjectConfigWrite::Written { config, revision } => Ok(ProjectConfigWritten {
                uncommitted_setup: self
                    .source
                    .uncommitted_worktree_setup(&repo_root, Some(&config)),
                repo_root,
                config,
                revision: application_config_revision(revision),
            }),
            ProjectConfigWrite::Stale { current_revision } => {
                Err(DirectoryError::StaleProjectConfig {
                    current_revision: current_revision.map(application_config_revision),
                })
            }
        }
    }

    /// Store uploaded custom icon bytes or return a project to automatic discovery.
    ///
    /// # Errors
    /// Returns missing-project, invalid-image, registry, or icon-storage failures.
    pub(crate) fn set_project_icon(
        &self,
        project_id: &str,
        upload: Option<&[u8]>,
        timestamp: &str,
    ) -> Result<Option<PersistedProjectRecord>, DirectoryError> {
        if self.projects.get(project_id).map_err(map_error)?.is_none() {
            return Ok(None);
        }
        let revision = if let Some(bytes) = upload {
            self.icon_store
                .write_custom(project_id, bytes)
                .map_err(map_icon_error)?;
            Some(generate_icon_revision()?)
        } else {
            self.icon_store
                .remove_custom(project_id)
                .map_err(map_icon_error)?;
            None
        };
        let updated = self
            .projects
            .update(project_id, &|project| {
                let mut project = project.clone();
                project.custom_icon_revision.clone_from(&revision);
                timestamp.clone_into(&mut project.updated_at);
                project
            })
            .map_err(map_error)?;
        if updated.is_none() {
            let _ = self.icon_store.remove_custom(project_id);
        }
        Ok(updated)
    }

    /// Read the effective custom or automatically discovered icon.
    ///
    /// # Errors
    /// Returns missing-project or icon-storage failures.
    pub(crate) fn get_project_icon(
        &self,
        project_id: &str,
    ) -> Result<Option<ProjectIconValue>, DirectoryError> {
        let Some(project) = self.projects.get(project_id).map_err(map_error)? else {
            return Err(DirectoryError::UnknownProject);
        };
        let icon = if project.custom_icon_revision.is_some() {
            self.icon_store
                .read_custom(project_id)
                .map_err(map_icon_error)?
        } else {
            self.icon_store
                .find_automatic(&project.root_path)
                .map_err(map_icon_error)?
        };
        Ok(icon.map(|icon| ProjectIconValue {
            bytes: icon.bytes,
            mime_type: icon.mime_type,
        }))
    }

    /// Update a project name, returning none when the identity is absent.
    ///
    /// # Errors
    /// Returns `DirectoryError::Registry` when validation or persistence fails.
    pub(crate) fn rename_project(
        &self,
        project_id: &str,
        custom_name: Option<&str>,
        updated_at: &str,
    ) -> Result<Option<PersistedProjectRecord>, DirectoryError> {
        self.projects
            .update(project_id, &|project| {
                let mut project = project.clone();
                project.custom_name = custom_name.map(str::to_owned);
                updated_at.clone_into(&mut project.updated_at);
                project
            })
            .map_err(map_error)
    }

    /// Archive active child workspaces and remove a project record.
    ///
    /// Returns the workspace identities archived by this call. As in Paseo, an absent project is
    /// an idempotent successful removal.
    ///
    /// # Errors
    /// Returns `DirectoryError::Registry` after any committed prefix if a later write fails, and
    /// `SuperProject` before any change when the super workspace Project still has an active
    /// Workspace.
    pub(crate) fn remove_project(
        &self,
        project_id: &str,
        archived_at: &str,
    ) -> Result<Vec<String>, DirectoryError> {
        let active_workspace_ids = self
            .workspaces
            .list()
            .map_err(map_error)?
            .into_iter()
            .filter(|workspace| workspace.project_id == project_id && !workspace.is_archived())
            .map(|workspace| workspace.workspace_id)
            .collect::<Vec<_>>();
        if !active_workspace_ids.is_empty()
            && self
                .projects
                .get(project_id)
                .map_err(map_error)?
                .is_some_and(|project| is_super_project(&project))
        {
            return Err(DirectoryError::SuperProject(SUPER_PROJECT_IN_USE));
        }
        for workspace_id in &active_workspace_ids {
            self.workspaces
                .archive(
                    workspace_id,
                    archived_at,
                    &WorkspaceArchiveContext::default(),
                )
                .map_err(map_error)?;
        }
        self.projects.remove(project_id).map_err(map_error)?;
        let _ = self.icon_store.remove_custom(project_id);
        Ok(active_workspace_ids)
    }

    /// Archive a workspace record, returning none when it is absent.
    ///
    /// # Errors
    /// Returns `DirectoryError::Registry` when the registry cannot read or persist the record.
    pub fn archive_workspace(
        &self,
        workspace_id: &str,
        archived_at: &str,
    ) -> Result<Option<PersistedWorkspaceRecord>, DirectoryError> {
        if self
            .workspaces
            .get(workspace_id)
            .map_err(map_error)?
            .is_none()
        {
            return Ok(None);
        }
        self.workspaces
            .archive(
                workspace_id,
                archived_at,
                &WorkspaceArchiveContext::default(),
            )
            .map_err(map_error)?;
        self.workspaces.get(workspace_id).map_err(map_error)
    }

    /// Set a workspace title, returning none when it is absent.
    ///
    /// # Errors
    /// Returns `DirectoryError::Registry` when validation or persistence fails.
    pub(crate) fn set_workspace_title(
        &self,
        workspace_id: &str,
        title: Option<&str>,
        updated_at: &str,
    ) -> Result<Option<PersistedWorkspaceRecord>, DirectoryError> {
        self.workspaces
            .update(workspace_id, &|workspace| {
                let mut workspace = workspace.clone();
                workspace.title = title.map(str::to_owned);
                workspace.auto_name = None;
                updated_at.clone_into(&mut workspace.updated_at);
                workspace
            })
            .map_err(map_error)
    }

    /// Set the workspace follow override or consume its pending archive.
    /// # Errors
    /// Returns registry failures.
    pub(crate) fn set_pr_follow(
        &self,
        id: &str,
        mode: Option<domain::workspace::records::PrFollow>,
        agent: Option<&str>,
        cancel: bool,
    ) -> Result<Option<PersistedWorkspaceRecord>, DirectoryError> {
        self.workspaces
            .update(id, &|old| {
                let mut record = old.clone();
                let github = record.github.get_or_insert_default();
                if cancel {
                    if let Some(url) = github.archive_url.take() {
                        record.auto_archived_change_request_url = Some(url);
                    }
                    github.archive_at = None;
                } else {
                    github.pr_follow = mode;
                    github.agent_id = agent.map(str::to_owned);
                }
                record
            })
            .map_err(map_error)
    }

    /// Set a workspace pin timestamp, returning none when it is absent.
    ///
    /// # Errors
    /// Returns `DirectoryError::Registry` when validation or persistence fails.
    pub(crate) fn set_workspace_pin(
        &self,
        workspace_id: &str,
        pinned_at: Option<&str>,
        updated_at: &str,
    ) -> Result<Option<PersistedWorkspaceRecord>, DirectoryError> {
        self.workspaces
            .update(workspace_id, &|workspace| {
                let mut workspace = workspace.clone();
                workspace.pinned_at = pinned_at.map(str::to_owned);
                updated_at.clone_into(&mut workspace.updated_at);
                workspace
            })
            .map_err(map_error)
    }

    fn project_for_checkout(
        &self,
        checkout: &Checkout,
        timestamp: &str,
    ) -> Result<PersistedProjectRecord, DirectoryError> {
        if let Some(project) = self.super_project_at(&checkout.cwd)? {
            return Ok(project);
        }
        self.projects
            .get_or_create_active_by_root(&ActiveProjectInput {
                root_path: checkout.cwd.clone(),
                kind: project_kind(checkout),
                display_name: basename(&checkout.cwd),
                project_key: Some(derive_project_key(checkout, &self.server_id)),
                timestamp: timestamp.to_owned(),
            })
            .map_err(map_error)
    }

    /// The active super workspace Project rooted at `root`. Registering that directory by its
    /// root would otherwise turn the Project into an ordinary one and drop its fixed key.
    fn super_project_at(
        &self,
        root: &str,
    ) -> Result<Option<PersistedProjectRecord>, DirectoryError> {
        Ok(self
            .projects
            .list()
            .map_err(map_error)?
            .into_iter()
            .find(|project| {
                !project.is_archived()
                    && is_super_project(project)
                    && self.source.equivalent(&project.root_path, root)
            }))
    }

    fn require_active_project(
        &self,
        project_id: &str,
        workspace_checkout: &Checkout,
        timestamp: &str,
    ) -> Result<PersistedProjectRecord, DirectoryError> {
        let project = self
            .projects
            .get(project_id)
            .map_err(map_error)?
            .ok_or(DirectoryError::UnknownProject)?;
        if project.is_archived() {
            return Err(DirectoryError::ArchivedProject);
        }
        let checkout = if self
            .source
            .equivalent(&project.root_path, &workspace_checkout.cwd)
        {
            workspace_checkout.clone()
        } else {
            let root = self
                .source
                .inspect(&project.root_path)
                .map_err(map_source)?;
            if !self.belongs(workspace_checkout, &root) {
                return Err(DirectoryError::ProjectMismatch);
            }
            root
        };
        self.refresh_project(project, &checkout, timestamp)?
            .ok_or(DirectoryError::UnknownProject)
    }

    /// Whether `workspace` belongs to the project rooted at `project`: a checkout of the same Git
    /// repository, which covers its linked worktrees and excludes repositories nested in it, or,
    /// for a project outside Git, a directory inside the project root.
    fn belongs(&self, workspace: &Checkout, project: &Checkout) -> bool {
        if project.is_git {
            return self.source.same_repository(&workspace.cwd, &project.cwd);
        }
        matches!(
            (
                self.source.canonical(&workspace.cwd),
                self.source.canonical(&project.cwd),
            ),
            (Ok(directory), Ok(root)) if Path::new(&directory).starts_with(&root)
        )
    }

    fn refresh_project_for_workspace(
        &self,
        workspace: &PersistedWorkspaceRecord,
        workspace_checkout: &Checkout,
        timestamp: &str,
    ) -> Result<(), DirectoryError> {
        if let Some(project) = self
            .projects
            .get(&workspace.project_id)
            .map_err(map_error)?
        {
            let checkout = if self.source.equivalent(&project.root_path, &workspace.cwd) {
                workspace_checkout.clone()
            } else {
                self.source
                    .inspect(&project.root_path)
                    .map_err(map_source)?
            };
            self.refresh_project(project, &checkout, timestamp)?;
        }
        Ok(())
    }

    /// Apply the checkout-derived kind and key to the latest project record.
    /// Returns none when the project was removed after it was read.
    ///
    /// The super workspace Project is returned unchanged: its key is fixed, not derived.
    fn refresh_project(
        &self,
        project: PersistedProjectRecord,
        checkout: &Checkout,
        timestamp: &str,
    ) -> Result<Option<PersistedProjectRecord>, DirectoryError> {
        if is_super_project(&project) {
            return Ok(Some(project));
        }
        let kind = project_kind(checkout);
        let key = Some(derive_project_key(checkout, &self.server_id));
        if project.kind == kind && project.project_key == key {
            return Ok(Some(project));
        }
        self.projects
            .update(&project.project_id, &|current| {
                let mut updated = current.clone();
                if updated.kind != kind || updated.project_key != key {
                    updated.kind = kind;
                    updated.project_key.clone_from(&key);
                    timestamp.clone_into(&mut updated.updated_at);
                }
                updated
            })
            .map_err(map_error)
    }

    /// Apply the checkout placement to the latest workspace record.
    /// Returns none when the workspace was removed after it was read.
    fn refresh_workspace(
        &self,
        workspace: &PersistedWorkspaceRecord,
        checkout: &Checkout,
        timestamp: &str,
    ) -> Result<Option<PersistedWorkspaceRecord>, DirectoryError> {
        self.refresh_project_for_workspace(workspace, checkout, timestamp)?;
        let updated = placement(workspace.clone(), checkout, timestamp);
        if updated == *workspace {
            return Ok(Some(updated));
        }
        self.workspaces
            .update(&workspace.workspace_id, &|current| {
                placement(current.clone(), checkout, timestamp)
            })
            .map_err(map_error)
    }

    fn resolve_active_project_root(&self, requested_root: &str) -> Result<String, DirectoryError> {
        let requested = self
            .source
            .canonical(requested_root)
            .map_err(|_| DirectoryError::UnknownProject)?;
        for project in self.projects.list().map_err(map_error)? {
            if project.is_archived() {
                continue;
            }
            let Ok(root) = self.source.canonical(&project.root_path) else {
                continue;
            };
            if self.source.equivalent(&root, &requested) {
                return Ok(root);
            }
        }
        Err(DirectoryError::UnknownProject)
    }
}

const fn map_error(_error: RegistryError) -> DirectoryError {
    DirectoryError::Registry
}

const fn map_source(error: DirectorySourceError) -> DirectoryError {
    match error {
        DirectorySourceError::NotFound => DirectoryError::DirectoryNotFound,
        DirectorySourceError::AlreadyExists => DirectoryError::DirectoryExists,
        DirectorySourceError::PermissionDenied => DirectoryError::PermissionDenied,
        DirectorySourceError::Io => DirectoryError::FileSystem,
    }
}

const fn map_parent_source(error: DirectorySourceError) -> DirectoryError {
    match error {
        DirectorySourceError::NotFound | DirectorySourceError::AlreadyExists => {
            DirectoryError::ParentDirectoryNotFound
        }
        DirectorySourceError::PermissionDenied => DirectoryError::PermissionDenied,
        DirectorySourceError::Io => DirectoryError::FileSystem,
    }
}

const fn map_create_source(error: DirectorySourceError) -> DirectoryError {
    match error {
        DirectorySourceError::NotFound => DirectoryError::ParentDirectoryNotFound,
        DirectorySourceError::AlreadyExists => DirectoryError::DirectoryExists,
        DirectorySourceError::PermissionDenied => DirectoryError::PermissionDenied,
        DirectorySourceError::Io => DirectoryError::FileSystem,
    }
}

const fn map_config_read_error(_error: ProjectConfigStoreError) -> DirectoryError {
    DirectoryError::InvalidProjectConfig
}

const fn map_config_write_error(_error: ProjectConfigStoreError) -> DirectoryError {
    DirectoryError::ProjectConfigWriteFailed
}

const fn map_icon_error(error: ProjectIconStoreError) -> DirectoryError {
    match error {
        ProjectIconStoreError::Invalid => DirectoryError::InvalidProjectIcon,
        ProjectIconStoreError::Io => DirectoryError::ProjectIconStorage,
    }
}

const fn application_config_revision(revision: StoreConfigRevision) -> ProjectConfigRevision {
    ProjectConfigRevision {
        mtime_ms: revision.mtime_ms,
        size: revision.size,
    }
}

const fn store_config_revision(revision: ProjectConfigRevision) -> StoreConfigRevision {
    StoreConfigRevision {
        mtime_ms: revision.mtime_ms,
        size: revision.size,
    }
}

fn validate_directory_name(name: &str) -> Result<(), DirectoryError> {
    if name.trim().is_empty()
        || name != name.trim()
        || matches!(name, "." | "..")
        || name.contains(['/', '\\', '\0'])
        || name.as_bytes().get(1) == Some(&b':')
        || Path::new(name).is_absolute()
    {
        return Err(DirectoryError::InvalidDirectoryName);
    }
    Ok(())
}

const fn project_kind(checkout: &Checkout) -> PersistedProjectKind {
    if checkout.is_git {
        PersistedProjectKind::Git
    } else {
        PersistedProjectKind::NonGit
    }
}

fn workspace_record(
    workspace_id: String,
    project_id: &str,
    checkout: &Checkout,
    title: Option<String>,
    timestamp: &str,
) -> PersistedWorkspaceRecord {
    PersistedWorkspaceRecord {
        workspace_id,
        project_id: project_id.to_owned(),
        cwd: checkout.cwd.clone(),
        kind: workspace_kind(checkout),
        display_name: checkout
            .current_branch
            .as_deref()
            .filter(|branch| !branch.trim().is_empty() && !branch.eq_ignore_ascii_case("HEAD"))
            .map_or_else(|| basename(&checkout.cwd), str::to_owned),
        title,
        branch: normalize_branch(checkout.current_branch.clone()),
        worktree_root: checkout.is_git.then(|| {
            checkout
                .worktree_root
                .clone()
                .unwrap_or_else(|| checkout.cwd.clone())
        }),
        base_branch: None,
        is_managed_worktree: checkout.is_git && checkout.is_managed_worktree,
        main_repo_root: checkout
            .is_git
            .then(|| checkout.main_repo_root.clone())
            .flatten(),
        created_at: timestamp.to_owned(),
        updated_at: timestamp.to_owned(),
        archived_at: None,
        github: None,
        auto_archived_change_request_url: None,
        pinned_at: None,
        labels: None,
        auto_name: None,
        untrusted_source: None,
        super_workspace: None,
        sandbox: None,
    }
}

/// Whether `project` is the one that owns the super workspaces of this host.
fn is_super_project(project: &PersistedProjectRecord) -> bool {
    project.project_key.as_deref() == Some(SUPER_WORKSPACE_PROJECT_KEY)
}

/// Apply the checkout placement to `workspace`. A super workspace is a plain directory
/// wherever it lies, and an isolated directory stays one whatever is done inside it, so their
/// records are returned unchanged.
fn placement(
    mut workspace: PersistedWorkspaceRecord,
    checkout: &Checkout,
    timestamp: &str,
) -> PersistedWorkspaceRecord {
    if workspace.super_workspace.is_some() || workspace.is_isolated_directory() {
        return workspace;
    }
    let kind = workspace_kind(checkout);
    let branch = normalize_branch(checkout.current_branch.clone());
    let worktree_root = checkout.is_git.then(|| {
        checkout
            .worktree_root
            .clone()
            .unwrap_or_else(|| checkout.cwd.clone())
    });
    let main_repo_root = checkout
        .is_git
        .then(|| checkout.main_repo_root.clone())
        .flatten();
    let owned = checkout.is_git && checkout.is_managed_worktree;
    if workspace.kind != kind
        || workspace.branch != branch
        || workspace.worktree_root != worktree_root
        || workspace.main_repo_root != main_repo_root
        || workspace.is_managed_worktree != owned
    {
        workspace.kind = kind;
        workspace.branch = branch;
        workspace.worktree_root = worktree_root;
        workspace.main_repo_root = main_repo_root;
        workspace.is_managed_worktree = owned;
        timestamp.clone_into(&mut workspace.updated_at);
    }
    workspace
}

const fn workspace_kind(checkout: &Checkout) -> PersistedWorkspaceKind {
    if !checkout.is_git {
        PersistedWorkspaceKind::Directory
    } else if checkout.main_repo_root.is_some() {
        PersistedWorkspaceKind::Worktree
    } else {
        PersistedWorkspaceKind::LocalCheckout
    }
}

fn normalize_branch(branch: Option<String>) -> Option<String> {
    branch
        .map(|branch| branch.trim().to_owned())
        .filter(|branch| !branch.is_empty() && !branch.eq_ignore_ascii_case("HEAD"))
}

/// Trim optional user text, treating blank text as absent.
pub(crate) fn normalize_optional_text(text: Option<String>) -> Option<String> {
    text.map(|text| text.trim().to_owned())
        .filter(|text| !text.is_empty())
}

/// Allocate a fresh Paseo Workspace identity using operating-system randomness.
///
/// # Errors
/// Returns a filesystem error if the random source is unavailable.
fn generate_workspace_id() -> Result<String, DirectoryError> {
    domain::workspace::registry::generate_workspace_id().map_err(|_| DirectoryError::FileSystem)
}

fn generate_icon_revision() -> Result<String, DirectoryError> {
    random_hyphenated_id().map_err(|_| DirectoryError::ProjectIconStorage)
}

#[cfg(test)]
mod tests;
