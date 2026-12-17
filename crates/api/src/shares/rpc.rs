//! Owner RPC methods for share settings; guest connections never reach them.

use domain::workspace::records::{PersistedProjectRecord, PersistedWorkspaceRecord};
use model::hub::Center;
use model::methods::{GuestTarget, MethodSpec};
use model::share::ShareScope;
use model::{Context, DispatchError, ErrorCode, Request};
use serde::de::DeserializeOwned;
use serde_json::Value;

use super::setting::{RemoveRequest, SetRequest, ShareError};
use crate::Shared;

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

/// Handle a share method, leaving other requests for later handlers.
///
/// # Errors
/// Returns `NotImplemented` for other methods and `Delivery` when the reply cannot be queued.
pub(crate) async fn request(
    context: &mut Option<Context<'_>>,
    state: &Shared,
) -> Result<(), DispatchError> {
    let Some(context) = context.take_if(|context| {
        METHODS
            .iter()
            .any(|method| method.name == context.request.method)
    }) else {
        return Err(DispatchError::NotImplemented);
    };
    let result = execute(&context.request, state).await;
    context.respond(result).map_err(Into::into)
}

async fn execute(request: &Request, state: &Shared) -> Result<Value, ErrorCode> {
    match request.method.as_str() {
        "rules.list.request" => Ok(state.shares.rules()),
        "rules.set.request" => {
            state
                .shares
                .set_rules(decode(&request.params["rules"])?)
                .await
        }
        "share.list.request" => {
            let mut list = state.shares.list();
            list["verifiedClients"] = Value::Bool(verified_clients(state));
            Ok(list)
        }
        "share.groups.list.request" => Ok(state.shares.groups()),
        "share.set.request" => {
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
        "share.remove.request" => {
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
    let execution = state
        .provider
        .agent_execution
        .as_ref()
        .ok_or(ErrorCode::Forbidden)?;
    let response = execution
        .execute("agent.get.request", serde_json::json!({"agentId":id}))
        .await
        .map_err(|_| ErrorCode::Forbidden)?;
    let agent = &response["agent"];
    if agent["id"] != id || !agent["archivedAt"].is_null() {
        return Err(ErrorCode::Forbidden);
    }
    if writable
        && (!agent["provider"]
            .as_str()
            .is_some_and(|provider| execution.supports_shared_input(provider))
            || agent["labels"]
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
