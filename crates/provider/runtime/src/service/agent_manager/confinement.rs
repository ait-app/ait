//! Attach Workspace placement to native launches: the owning Workspace's identity, and OS
//! write confinement when that Workspace is sandboxed.

use std::borrow::Cow;

use domain::workspace::sandbox::WriteConfinement;
use model::ErrorCode;

use super::{AgentManager, AgentManagerError};
use provider_core::ports::agent_session::AgentSessionSpec;

impl AgentManager {
    /// Attach the Workspace identity and the confinement required by `workspace_id` to `launch`.
    ///
    /// # Arguments
    ///
    /// * `launch` - Native launch settings, borrowed until a change is needed.
    /// * `workspace_id` - Placement of the Agent being created or resumed, if any.
    ///
    /// # Returns
    ///
    /// The unchanged launch outside a Workspace, otherwise a copy naming the Workspace and,
    /// when it is sandboxed, confined to it.
    ///
    /// # Errors
    ///
    /// Returns `Registry` when the placement cannot be read, and `ConfinementUnsupported`
    /// when the provider adapter cannot confine its native process.
    pub(super) fn confine<'a>(
        &self,
        launch: Cow<'a, AgentSessionSpec>,
        workspace_id: Option<&str>,
    ) -> Result<Cow<'a, AgentSessionSpec>, AgentManagerError> {
        self.place_launch(launch, workspace_id)
            .map(|(spec, _)| spec)
    }

    /// Resolve the project and confinement together from the same trusted Workspace record.
    pub(super) fn place_launch<'a>(
        &self,
        mut launch: Cow<'a, AgentSessionSpec>,
        workspace_id: Option<&str>,
    ) -> Result<(Cow<'a, AgentSessionSpec>, Option<String>), AgentManagerError> {
        if launch.workspace_id.as_deref() != workspace_id {
            launch.to_mut().workspace_id = workspace_id.map(str::to_owned);
        }
        let (Some(workspaces), Some(id)) = (&self.workspaces, workspace_id) else {
            return Ok((launch, None));
        };
        let Some(workspace) = workspaces
            .get(id)
            .map_err(|_| AgentManagerError::Registry)?
        else {
            return Ok((launch, None));
        };
        let Some(confinement) = WriteConfinement::for_workspace(&workspace) else {
            // Restoring an Agent can override its cwd without changing Workspace ownership.
            // A different directory must still resolve inside the owning Workspace.
            let matches = launch.cwd == workspace.cwd
                || self.inventory().is_some() && inside_workspace(&launch.cwd, &workspace.cwd);
            return Ok((launch, matches.then_some(workspace.project_id)));
        };
        if !self
            .clients
            .get(&launch.provider)
            .is_some_and(|client| client.supports_write_confinement())
        {
            return Err(AgentManagerError::ConfinementUnsupported(
                launch.provider.clone(),
            ));
        }
        launch.to_mut().confinement = Some(confinement);
        Ok((launch, None))
    }

    /// Confine an owned native control launch, such as a rewind, for `workspace_id`.
    ///
    /// # Errors
    ///
    /// Returns `UnsupportedCapability` for an adapter without confinement support and
    /// `AgentIo` when the placement cannot be read.
    pub(super) fn confine_control(
        &self,
        spec: AgentSessionSpec,
        workspace_id: Option<&str>,
    ) -> Result<AgentSessionSpec, ErrorCode> {
        self.confine(Cow::Owned(spec), workspace_id)
            .map(Cow::into_owned)
            .map_err(|error| match error {
                AgentManagerError::ConfinementUnsupported(_) => ErrorCode::UnsupportedCapability,
                _ => ErrorCode::AgentIo,
            })
    }
}

fn inside_workspace(cwd: &str, workspace: &str) -> bool {
    let Ok(directory) = super::native_sessions::canonical(cwd) else {
        return false;
    };
    super::native_sessions::canonical(workspace)
        .is_ok_and(|root| std::path::Path::new(&directory).starts_with(root))
}

#[cfg(test)]
mod tests;
