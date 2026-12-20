//! Workspace recovery dispatch and post-response update projection.

/// Client methods implemented by this component; consumed by capability discovery.
pub const METHODS: &[MethodSpec] = &[
    MethodSpec::request("workspace.recovery.inspect.request").read(GuestTarget::Legacy),
    MethodSpec::request("workspace.recovery.list.request").read(GuestTarget::Legacy),
    MethodSpec::request("workspace.recovery.restore.request").write(GuestTarget::Legacy),
];

use model::methods::{GuestTarget, MethodSpec};
use serde::Serialize;
use serde_json::Value;

use crate::support::error::ErrorCode;
use crate::support::time::now_timestamp;
use crate::worktrees::protocol::workspace_recovery::{
    ArchivedWorkspaceEntry, WorkspaceRecoveryAction, WorkspaceRecoveryInspectResult,
    WorkspaceRecoveryListRequest, WorkspaceRecoveryListResult, WorkspaceRecoveryRequest,
    WorkspaceRecoveryRestoreResult, WorkspaceRecoveryState, WorkspaceRecoveryUnavailableReason,
};
use crate::worktrees::service::workspace_recovery::{
    ArchivedWorkspace, WorkspaceRecovery, WorkspaceRecoveryAction as ApplicationRecoveryAction,
    WorkspaceRecoveryState as ApplicationRecoveryState,
    WorkspaceRecoveryUnavailableReason as ApplicationUnavailableReason,
};
use model::rpc::{decode, encode};
/// Recovery result and update to publish after its response.
pub(crate) struct Dispatched {
    /// Serialized response.
    pub(crate) value: Value,
    /// Optional Workspace update.
    pub(crate) event: Option<Value>,
}
/// Execute recovery inspection or restoration.
///
/// # Errors
/// Rejects invalid input, unknown methods, or registry failures.
pub(crate) fn execute(
    workspace_state: &WorkspaceRecovery,
    method: &str,
    params: Value,
) -> Result<Dispatched, ErrorCode> {
    match method {
        "workspace.recovery.inspect.request" => recovery_inspect(workspace_state, &decode(params)?),
        "workspace.recovery.list.request" => recovery_list(workspace_state, decode(params)?),
        "workspace.recovery.restore.request" => recovery_restore(workspace_state, decode(params)?),
        _ => Err(ErrorCode::MethodNotFound),
    }
}
fn recovery_inspect(
    workspace_state: &WorkspaceRecovery,
    request: &WorkspaceRecoveryRequest,
) -> Result<Dispatched, ErrorCode> {
    let state = workspace_state
        .inspect_recovery(&request.workspace_id)
        .map_err(|_| ErrorCode::RegistryIo)?;
    value(WorkspaceRecoveryInspectResult {
        state: recovery_state(state),
    })
}

/// Default and largest number of archived Workspaces one list request returns.
const LIST_DEFAULT: usize = 20;
const LIST_MAX: usize = 50;

fn recovery_list(
    workspace_state: &WorkspaceRecovery,
    request: WorkspaceRecoveryListRequest,
) -> Result<Dispatched, ErrorCode> {
    let limit = request.limit.unwrap_or(LIST_DEFAULT);
    if !(1..=LIST_MAX).contains(&limit) {
        return Err(ErrorCode::InvalidMessage);
    }
    let entries = workspace_state
        .list_archived(limit)
        .map_err(|_| ErrorCode::RegistryIo)?
        .into_iter()
        .map(archived_entry)
        .collect();
    value(WorkspaceRecoveryListResult { entries })
}

fn archived_entry(workspace: ArchivedWorkspace) -> ArchivedWorkspaceEntry {
    ArchivedWorkspaceEntry {
        workspace_id: workspace.workspace_id,
        workspace_name: workspace.workspace_name,
        project_id: workspace.project_id,
        project_name: workspace.project_name,
        archived_at: workspace.archived_at,
        action: recovery_action(workspace.action),
        branch: workspace.branch,
    }
}

const fn recovery_action(action: ApplicationRecoveryAction) -> WorkspaceRecoveryAction {
    match action {
        ApplicationRecoveryAction::Unarchive => WorkspaceRecoveryAction::Unarchive,
        ApplicationRecoveryAction::Restore => WorkspaceRecoveryAction::Restore,
    }
}

fn recovery_restore(
    workspace_state: &WorkspaceRecovery,
    request: WorkspaceRecoveryRequest,
) -> Result<Dispatched, ErrorCode> {
    match workspace_state.restore(&request.workspace_id, &now_timestamp()) {
        Ok(recovered) => {
            let descriptor = domain::workspace::protocol::projection::workspace_descriptor(
                &recovered.workspace,
                Some(&recovered.project),
            );
            dispatched(
                WorkspaceRecoveryRestoreResult {
                    workspace_id: request.workspace_id,
                    accepted: true,
                    error: None,
                },
                Some(serde_json::json!({
                    "kind":"upsert",
                    "workspace":descriptor,
                })),
            )
        }
        Err(error) => value(WorkspaceRecoveryRestoreResult {
            workspace_id: request.workspace_id,
            accepted: false,
            error: Some(error.to_string()),
        }),
    }
}

fn recovery_state(state: ApplicationRecoveryState) -> WorkspaceRecoveryState {
    match state {
        ApplicationRecoveryState::Recoverable {
            workspace_id,
            workspace_name,
            action,
            branch,
        } => WorkspaceRecoveryState::Recoverable {
            workspace_id,
            workspace_name,
            action: recovery_action(action),
            branch,
        },
        ApplicationRecoveryState::Unavailable {
            workspace_id,
            reason,
            message,
        } => WorkspaceRecoveryState::Unavailable {
            workspace_id,
            reason: match reason {
                ApplicationUnavailableReason::WorkspaceNotFound => {
                    WorkspaceRecoveryUnavailableReason::WorkspaceNotFound
                }
                ApplicationUnavailableReason::WorkspaceNotArchived => {
                    WorkspaceRecoveryUnavailableReason::WorkspaceNotArchived
                }
                ApplicationUnavailableReason::ProjectNotFound => {
                    WorkspaceRecoveryUnavailableReason::ProjectNotFound
                }
                ApplicationUnavailableReason::ProjectDirectoryMissing => {
                    WorkspaceRecoveryUnavailableReason::ProjectDirectoryMissing
                }
                ApplicationUnavailableReason::WorkspaceDirectoryMissing => {
                    WorkspaceRecoveryUnavailableReason::WorkspaceDirectoryMissing
                }
                ApplicationUnavailableReason::WorktreeBranchMissing => {
                    WorkspaceRecoveryUnavailableReason::WorktreeBranchMissing
                }
            },
            message,
        },
    }
}

fn value(value: impl Serialize) -> Result<Dispatched, ErrorCode> {
    dispatched(value, None)
}

fn dispatched(value: impl Serialize, event: Option<Value>) -> Result<Dispatched, ErrorCode> {
    Ok(Dispatched {
        value: encode(value, ErrorCode::RegistryIo)?,
        event,
    })
}

#[cfg(test)]
mod tests;
