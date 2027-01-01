//! Serialized services coordinating ports.
//!
//! Workspace setup and script coordination over registry and process ports.

use domain::workspace::records::{PersistedWorkspaceRecord, UntrustedWorkspaceSource};
use domain::workspace::registry::RegistryError;
use model::workspace::registry::WorkspaceRegistry;

use crate::automation::ports::{
    AutomationEvent, AutomationEventSink, ScriptRunCompletion, ScriptRunSnapshot, ScriptRunTarget,
    ScriptSnapshot, SetupLifecycle, SetupSnapshot, TeardownJob, WorkspaceAutomationError,
    WorkspaceAutomationRuntime, WorkspacePlacement,
};

/// Setup status including a durable automation block when present.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SetupStatus {
    /// No setup has run and the workspace is trusted.
    Absent,
    /// Setup is blocked pending explicit approval.
    Blocked {
        /// Empty setup detail uses the current placement.
        placement: WorkspacePlacement,
        /// Untrusted checkout provenance.
        source: UntrustedWorkspaceSource,
    },
    /// Runtime snapshot for a started setup.
    Snapshot(SetupSnapshot),
}

/// Workspace automation failure.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum WorkspaceAutomationServiceError {
    /// Workspace is missing or archived.
    #[error("Workspace not found: {0}")]
    WorkspaceNotFound(String),
    /// Registry persistence failed.
    #[error("workspace registry operation failed")]
    Registry,
    /// Runtime/configuration failure.
    #[error(transparent)]
    Runtime(#[from] WorkspaceAutomationError),
}

/// Serialized setup/script application service.
pub struct WorkspaceAutomation {
    workspaces: Box<dyn WorkspaceRegistry>,
    runtime: Box<dyn WorkspaceAutomationRuntime>,
    event_sink: Option<AutomationEventSink>,
}

impl std::fmt::Debug for WorkspaceAutomation {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("WorkspaceAutomation")
            .field("workspaces", &self.workspaces)
            .field("runtime", &self.runtime)
            .finish_non_exhaustive()
    }
}

impl WorkspaceAutomation {
    /// Retire process resources by Workspace identity, including already archived retry targets.
    /// # Errors
    /// Returns runtime cleanup failures without dropping the remaining process ownership.
    pub fn close_workspaces(
        &self,
        workspace_ids: &[String],
    ) -> Result<(), WorkspaceAutomationServiceError> {
        self.runtime
            .close_workspaces(workspace_ids)
            .map_err(Into::into)
    }

    /// Compose the independent registry and process runtime.
    #[must_use]
    pub fn new(
        workspaces: Box<dyn WorkspaceRegistry>,
        runtime: Box<dyn WorkspaceAutomationRuntime>,
    ) -> Self {
        Self {
            workspaces,
            runtime,
            event_sink: None,
        }
    }

    /// Install a push sink for setup and script lifecycle changes.
    pub fn set_event_sink(&mut self, sink: AutomationEventSink) {
        self.runtime.set_event_sink(sink.clone());
        self.event_sink = Some(sink);
    }

    /// Read cached or durable blocked setup state.
    ///
    /// # Errors
    /// Returns registry failures.
    pub(crate) fn setup_status(
        &self,
        workspace_id: &str,
    ) -> Result<SetupStatus, WorkspaceAutomationServiceError> {
        if let Some(snapshot) = self.runtime.setup_snapshot(workspace_id) {
            return Ok(SetupStatus::Snapshot(snapshot));
        }
        let Some(workspace) = self.workspaces.get(workspace_id).map_err(map_registry)? else {
            return Ok(SetupStatus::Absent);
        };
        Ok(workspace
            .untrusted_source
            .clone()
            .map_or(SetupStatus::Absent, |source| SetupStatus::Blocked {
                placement: placement(&workspace),
                source,
            }))
    }

    /// Clear one durable automation block and start setup in the background.
    ///
    /// Trusted workspaces return false, matching Paseo's idempotent approval RPC.
    ///
    /// # Errors
    /// Returns missing workspace, registry, configuration, or runtime failures.
    pub(crate) fn approve_and_start_setup(
        &self,
        workspace_id: &str,
        timestamp: &str,
    ) -> Result<bool, WorkspaceAutomationServiceError> {
        let workspace = self.active_workspace(workspace_id)?;
        if workspace.untrusted_source.is_none() {
            return Ok(false);
        }
        let updated = self
            .workspaces
            .update(workspace_id, &|workspace| {
                let mut workspace = workspace.clone();
                workspace.untrusted_source = None;
                timestamp.clone_into(&mut workspace.updated_at);
                workspace
            })
            .map_err(map_registry)?
            .ok_or_else(|| {
                WorkspaceAutomationServiceError::WorkspaceNotFound(workspace_id.to_owned())
            })?;
        self.runtime
            .start_setup(&placement(&updated))
            .map_err(Into::into)
    }

    /// Start setup for a newly created trusted workspace.
    ///
    /// # Errors
    /// Returns missing workspace, registry, configuration, or runtime failures.
    pub fn start_created_setup(
        &self,
        workspace_id: &str,
    ) -> Result<bool, WorkspaceAutomationServiceError> {
        let workspace = self.active_workspace(workspace_id)?;
        if workspace.untrusted_source.is_some() {
            return Ok(false);
        }
        self.runtime
            .start_setup(&placement(&workspace))
            .map_err(Into::into)
    }

    /// Start setup for the member of project `project_id` alone, newly added to a super
    /// workspace. Returns false when it is not a member or a setup run is already active.
    ///
    /// # Errors
    /// Returns missing workspace, registry, configuration, or runtime failures.
    pub fn start_member_setup(
        &self,
        workspace_id: &str,
        project_id: &str,
    ) -> Result<bool, WorkspaceAutomationServiceError> {
        let mut workspace = self.active_workspace(workspace_id)?;
        let Some(recorded) = &mut workspace.super_workspace else {
            return Ok(false);
        };
        recorded
            .members
            .retain(|member| member.project_id == project_id);
        // Without a member the placement would run the setup of the directory itself.
        if recorded.members.is_empty() || workspace.untrusted_source.is_some() {
            return Ok(false);
        }
        self.runtime
            .start_setup(&placement(&workspace))
            .map_err(Into::into)
    }

    /// Whether a setup run of `workspace_id` is in progress.
    #[must_use]
    pub fn setup_running(&self, workspace_id: &str) -> bool {
        self.runtime
            .setup_snapshot(workspace_id)
            .is_some_and(|snapshot| snapshot.lifecycle == SetupLifecycle::Running)
    }

    /// List configured scripts with refreshed process state.
    ///
    /// # Errors
    /// Returns missing workspace, registry, or runtime failures.
    pub(crate) fn list_scripts(
        &self,
        workspace_id: &str,
    ) -> Result<Vec<ScriptSnapshot>, WorkspaceAutomationServiceError> {
        let workspace = self.active_workspace(workspace_id)?;
        self.runtime
            .list_scripts(&placement(&workspace))
            .map_err(Into::into)
    }

    /// Start one configured script with caller `args` passed as positional parameters.
    ///
    /// # Errors
    /// Returns missing workspace, blocked automation, refused arguments, registry, or runtime
    /// failures.
    pub(crate) fn start_script(
        &self,
        workspace_id: &str,
        script_name: &str,
        args: &[String],
    ) -> Result<ScriptSnapshot, WorkspaceAutomationServiceError> {
        let workspace = self.active_workspace(workspace_id)?;
        if workspace.untrusted_source.is_some() {
            return Err(WorkspaceAutomationError::Io(
                "Workspace automation is blocked until setup is approved".to_owned(),
            )
            .into());
        }
        let result = self
            .runtime
            .start_script(&placement(&workspace), script_name, args)?;
        self.publish_scripts(&workspace);
        Ok(result)
    }

    /// Stop one running script.
    ///
    /// # Errors
    /// Returns missing workspace, registry, or runtime failures.
    pub(crate) fn stop_script(
        &self,
        workspace_id: &str,
        script_name: &str,
    ) -> Result<ScriptSnapshot, WorkspaceAutomationServiceError> {
        let workspace = self.active_workspace(workspace_id)?;
        let result = self
            .runtime
            .stop_script(&placement(&workspace), script_name)?;
        self.publish_scripts(&workspace);
        Ok(result)
    }

    /// Read one retained script run of an active Workspace.
    ///
    /// # Errors
    /// Returns missing workspace, registry, unknown-run, or process inspection failures.
    pub(crate) fn script_run(
        &self,
        workspace_id: &str,
        target: ScriptRunTarget<'_>,
    ) -> Result<ScriptRunSnapshot, WorkspaceAutomationServiceError> {
        self.active_workspace(workspace_id)?;
        self.runtime
            .script_run(workspace_id, target)
            .map_err(Into::into)
    }

    /// Observe completion of one retained script run of an active Workspace.
    ///
    /// # Errors
    /// Returns missing workspace, registry, or unknown-run failures.
    pub(crate) fn script_run_completion(
        &self,
        workspace_id: &str,
        run_id: &str,
    ) -> Result<ScriptRunCompletion, WorkspaceAutomationServiceError> {
        self.active_workspace(workspace_id)?;
        self.runtime
            .script_run_completion(workspace_id, run_id)
            .map_err(Into::into)
    }

    /// Prepare teardown for the checkout of `workspace`, which may already be archived.
    ///
    /// Workspaces whose automation is still blocked for untrusted code never run teardown,
    /// matching the setup trust gate.
    ///
    /// # Errors
    /// Returns configuration or port allocation failures.
    pub fn prepare_teardown(
        &self,
        workspace: &PersistedWorkspaceRecord,
    ) -> Result<Option<TeardownJob>, WorkspaceAutomationServiceError> {
        if workspace.untrusted_source.is_some() {
            return Ok(None);
        }
        self.runtime
            .prepare_teardown(&placement(workspace))
            .map_err(Into::into)
    }

    fn publish_scripts(&self, workspace: &PersistedWorkspaceRecord) {
        let Some(sink) = &self.event_sink else {
            return;
        };
        if let Ok(scripts) = self.runtime.list_scripts(&placement(workspace)) {
            sink(AutomationEvent::Scripts {
                workspace_id: workspace.workspace_id.clone(),
                scripts,
            });
        }
    }

    fn active_workspace(
        &self,
        workspace_id: &str,
    ) -> Result<PersistedWorkspaceRecord, WorkspaceAutomationServiceError> {
        self.workspaces
            .get(workspace_id)
            .map_err(map_registry)?
            .filter(|workspace| !workspace.is_archived())
            .ok_or_else(|| {
                WorkspaceAutomationServiceError::WorkspaceNotFound(workspace_id.to_owned())
            })
    }
}

fn placement(workspace: &PersistedWorkspaceRecord) -> WorkspacePlacement {
    WorkspacePlacement {
        workspace_id: workspace.workspace_id.clone(),
        cwd: workspace.cwd.clone(),
        worktree_path: workspace
            .worktree_root
            .clone()
            .unwrap_or_else(|| workspace.cwd.clone()),
        repo_root: workspace
            .main_repo_root
            .clone()
            .unwrap_or_else(|| workspace.cwd.clone()),
        branch_name: workspace.branch.clone().unwrap_or_default(),
        members: workspace
            .super_workspace
            .iter()
            .flat_map(|recorded| &recorded.members)
            .map(|member| WorkspacePlacement {
                workspace_id: workspace.workspace_id.clone(),
                cwd: member.cwd.clone(),
                worktree_path: member.worktree_root.clone(),
                repo_root: member.main_repo_root.clone(),
                branch_name: member.branch.clone(),
                members: Vec::new(),
            })
            .collect(),
    }
}

const fn map_registry(_error: RegistryError) -> WorkspaceAutomationServiceError {
    WorkspaceAutomationServiceError::Registry
}

#[cfg(test)]
mod tests;
