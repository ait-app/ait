//! Owner RPC methods for share settings; guest connections never reach them.

use domain::workspace::records::{PersistedProjectRecord, PersistedWorkspaceRecord};
use model::hub::Center;
use model::methods::{GuestTarget, Method, MethodSpec};
use model::outbound::QueueError;
use model::share::ShareScope;
use model::{Context, ErrorCode, Payload};
use serde::de::DeserializeOwned;
use serde_json::Value;

use super::setting::{RemoveRequest, SetRequest, ShareError};
use crate::Shared;
use provider::service::agent_execution::Operation;

/// Share methods owned by the API crate.
pub(crate) const METHODS: &[MethodSpec] = &[
    MethodSpec::request("share.task.submit.request").write(GuestTarget::Inbox),
    MethodSpec::request("share.task.list.request").connect(GuestTarget::Inbox),
    MethodSpec::request("rules.list.request"),
    MethodSpec::request("rules.set.request"),
    MethodSpec::request("share.list.request"),
    MethodSpec::request("share.set.request"),
    MethodSpec::request("share.remove.request"),
    MethodSpec::request("share.groups.list.request"),
];

/// Execute a share or rules request routed here by its namespace.
///
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(crate) async fn request(
    method: &Method,
    context: Context,
    state: &Shared,
) -> Result<(), QueueError> {
    let result = execute(method, &context.request, state).await;
    context.respond(result)
}

async fn execute(method: &Method, request: &Payload, state: &Shared) -> Result<Value, ErrorCode> {
    match method.split() {
        ("rules", "list") => Ok(state.shares.rules()),
        ("rules", "set") => {
            state
                .shares
                .set_rules(decode(&request.params["rules"])?)
                .await
        }
        ("share", "list") => {
            let mut list = state.shares.list();
            list["verifiedClients"] = Value::Bool(verified_clients(state));
            Ok(list)
        }
        ("share", "groups.list") => Ok(state.shares.groups()),
        ("share", "set") => {
            let set: SetRequest = decode(&request.params)?;
            if set.requires_verified_client() && !verified_clients(state) {
                return Err(ErrorCode::UnsupportedCapability);
            }
            require_active(
                state,
                set.scope().ok_or(ShareError::Resource)?,
                set.permission,
            )
            .await?;
            state.shares.set(set).await
        }
        ("share", "remove") => {
            let remove: RemoveRequest = decode(&request.params)?;
            state
                .shares
                .remove(remove.resource_kind, &remove.resource_key, remove.group_id)
                .await
        }
        _ => Err(ErrorCode::MethodNotFound),
    }
}

fn verified_clients(state: &Shared) -> bool {
    state
        .relay
        .hub()
        .state()
        .borrow()
        .supports(model::share::VERIFIED_CLIENTS)
}

/// Require the shared workspace or project to exist and be active; a node always exists.
async fn require_active(
    state: &Shared,
    scope: ShareScope,
    permission: model::share::ShareRole,
) -> Result<(), ErrorCode> {
    match scope {
        ShareScope::Agent(id) => {
            agent_workspace(
                state,
                &id,
                permission == model::share::ShareRole::Collaborator,
            )
            .await?;
        }
        ShareScope::Workspace(id) => {
            active_workspace(state, &id)
                .await?
                .ok_or(ShareError::Workspace)?;
        }
        ShareScope::Project(id) => {
            active_project(state, &id)
                .await?
                .ok_or(ShareError::Project)?;
        }
        ShareScope::Node => {}
    }
    Ok(())
}

/// Resolve a complete, active Agent identifier without accepting aliases or prefixes.
/// # Errors
/// Returns Forbidden for an unknown, archived, or non-workspace Agent.
pub(crate) async fn agent_workspace(
    state: &Shared,
    id: &str,
    writable: bool,
) -> Result<String, ErrorCode> {
    let response = state
        .provider
        .agent_execution
        .execute(Operation::Get, serde_json::json!({"agentId":id}))
        .await
        .map_err(|_| ErrorCode::Forbidden)?;
    let agent = &response["agent"];
    if agent["id"] != id || !agent["archivedAt"].is_null() {
        return Err(ErrorCode::Forbidden);
    }
    if writable
        && (!agent["provider"].as_str().is_some_and(|provider| {
            state
                .provider
                .agent_execution
                .supports_shared_input(provider)
        }) || agent["labels"]
            .get(provider::service::agent_mcp::GUEST_SHARE_LABEL)
            .is_some()
            || agent["labels"].get(domain::bot::BOT_SCOPE_LABEL).is_some())
    {
        return Err(ErrorCode::Forbidden);
    }
    let workspace = agent["workspaceId"].as_str().ok_or(ErrorCode::Forbidden)?;
    active_workspace(state, workspace)
        .await?
        .ok_or(ErrorCode::Forbidden)?;
    Ok(workspace.to_owned())
}

fn decode<T: DeserializeOwned>(params: &Value) -> Result<T, ErrorCode> {
    T::deserialize(params).map_err(|_| ErrorCode::InvalidMessage)
}

/// Read workspace `id` when it exists and is not archived.
///
/// # Errors
/// Returns `UnsupportedCapability` without a directory, or registry failures.
pub(crate) async fn active_workspace(
    state: &Shared,
    id: &str,
) -> Result<Option<PersistedWorkspaceRecord>, ErrorCode> {
    Ok(all_workspaces(state)
        .await?
        .into_iter()
        .find(|workspace| workspace.workspace_id == id && !workspace.is_archived()))
}

/// Read every registered workspace, archived ones included.
///
/// # Errors
/// Returns `UnsupportedCapability` without a directory, or registry failures.
pub(crate) async fn all_workspaces(
    state: &Shared,
) -> Result<Vec<PersistedWorkspaceRecord>, ErrorCode> {
    state
        .runtime
        .run_queued(
            state.metadata.directory.clone(),
            ErrorCode::RegistryIo,
            |directory| {
                directory
                    .list_workspaces()
                    .map_err(|_| ErrorCode::RegistryIo)
            },
        )
        .await
}

/// Read project `id` when it exists and is not archived.
///
/// # Errors
/// Returns `UnsupportedCapability` without a directory, or registry failures.
pub(crate) async fn active_project(
    state: &Shared,
    id: &str,
) -> Result<Option<PersistedProjectRecord>, ErrorCode> {
    let id = id.to_owned();
    state
        .runtime
        .run_queued(
            state.metadata.directory.clone(),
            ErrorCode::RegistryIo,
            move |directory| {
                let projects = directory
                    .list_projects()
                    .map_err(|_| ErrorCode::RegistryIo)?;
                Ok(projects
                    .into_iter()
                    .find(|project| project.project_id == id && !project.is_archived()))
            },
        )
        .await
}

#[cfg(test)]
mod tests;
