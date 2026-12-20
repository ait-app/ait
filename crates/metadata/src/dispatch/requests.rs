//! Branches entered after `dispatch` routes a method namespace to them; each matches the
//! remaining segments it owns.

use model::methods::Method;
use model::outbound::QueueError;
use model::{Context, ErrorCode, ServerMessage};

use super::{Completion, State};
use crate::connection::Connection;

/// Execute a routed editor request and send its response.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) fn editor(method: &Method, mut context: Context<'_>) -> Result<(), QueueError> {
    let result = crate::server::rpc::editor::execute(
        method.as_str(),
        std::mem::take(&mut context.request.params),
    );
    context.respond(result)
}

/// Execute a routed Project or Workspace directory request.
/// `state` supplies installed services; `connection` owns Workspace list subscriptions.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn directory(
    method: Method,
    context: Context<'_>,
    state: &State,
    connection: &mut Connection,
) -> Result<(), QueueError> {
    match method.split() {
        ("workspace", "create") => {
            return crate::directory::connection::workspace_creation::create(context, state).await;
        }
        ("workspace", "list")
            if context
                .request
                .params
                .get("subscribe")
                .is_some_and(|value| !value.is_null()) =>
        {
            return crate::directory::connection::directory::subscribe(context, state, connection)
                .await;
        }
        _ => {}
    }
    context
        .rpc(
            method,
            state.directory.clone(),
            ErrorCode::RegistryIo,
            |directory, method, params| {
                crate::directory::rpc::directory::execute(directory, method.as_str(), params)
            },
        )
        .await
}

/// Execute a routed daemon, diagnostics or server lifecycle request.
/// Status and diagnostics snapshots return work for the API to finish.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn daemon(
    method: Method,
    mut context: Context<'_>,
    state: &State,
) -> Result<Option<Completion>, QueueError> {
    if matches!(
        method.split(),
        ("daemon", "get_status") | ("diagnostics", "")
    ) {
        if !context.request.params.is_object() {
            context.respond(Err(ErrorCode::InvalidMessage))?;
            return Ok(None);
        }
        return Ok(Some(Completion::DaemonSnapshot {
            request_id: context.request.id,
            method: method.into_string(),
            params: context.request.params,
        }));
    }
    let params = std::mem::take(&mut context.request.params);
    let result = crate::daemon::connection::dispatch(method.as_str(), params, state).await;
    context.respond(result)?;
    Ok(None)
}

/// Execute a routed Workspace setup or script request; `method` is positioned after `workspace`.
/// `connection` owns setup subscriptions.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn automation(
    method: Method,
    context: Context<'_>,
    state: &State,
    connection: &mut Connection,
) -> Result<(), QueueError> {
    match method.split() {
        ("setup", "subscribe") => {
            return crate::automation::connection::subscribe(context, state, connection).await;
        }
        ("script", "run.wait") => return crate::automation::connection::wait(context, state),
        _ => {}
    }
    context
        .rpc(
            method,
            state.workspace_automation.clone(),
            ErrorCode::RegistryIo,
            |service, method, params| {
                crate::automation::rpc::execute(service, method.as_str(), params)
            },
        )
        .await
}

/// Execute a routed Workspace notepad request.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn notepad(
    method: Method,
    context: Context<'_>,
    state: &State,
) -> Result<(), QueueError> {
    context
        .rpc(
            method,
            state.workspace_notepads.clone(),
            ErrorCode::RegistryIo,
            |service, method, params| {
                crate::notepad::rpc::execute(service, method.as_str(), params)
            },
        )
        .await
}

/// Execute a routed Workspace attention or unread request.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn workspace_state(
    method: Method,
    context: Context<'_>,
    state: &State,
) -> Result<(), QueueError> {
    context
        .rpc(
            method,
            state.workspace_state.clone(),
            ErrorCode::RegistryIo,
            |service, method, params| {
                crate::directory::rpc::workspace_state::execute(service, method.as_str(), params)
            },
        )
        .await
}

/// Execute a routed managed worktree request.
/// A successful creation starts Workspace setup before the response and update are sent.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn worktrees(
    method: Method,
    mut context: Context<'_>,
    state: &State,
) -> Result<(), QueueError> {
    let result = context
        .call(
            method,
            state.worktrees.clone(),
            ErrorCode::RegistryIo,
            |service, method, params| {
                crate::worktrees::rpc::worktrees::execute(service, method.as_str(), params)
            },
        )
        .await;
    if let Ok(reply) = &result
        && let Some(workspace_id) = reply.created_workspace_id.clone()
    {
        let _ = state
            .run(
                state.workspace_automation.clone(),
                ErrorCode::RegistryIo,
                move |automation| {
                    automation
                        .start_created_setup(&workspace_id)
                        .map(|_| ())
                        .map_err(|_| ErrorCode::RegistryIo)
                },
            )
            .await;
    }
    match result {
        Ok(reply) => context.workspace(reply.value, reply.event),
        Err(error) => context.respond(Err(error)),
    }
}

/// Execute a routed archived Workspace recovery request.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn workspace_recovery(
    method: Method,
    mut context: Context<'_>,
    state: &State,
) -> Result<(), QueueError> {
    let result = context
        .call(
            method,
            state.workspace_recovery.clone(),
            ErrorCode::RegistryIo,
            |service, method, params| {
                crate::worktrees::rpc::workspace_recovery::execute(service, method.as_str(), params)
            },
        )
        .await;
    match result {
        Ok(reply) => context.workspace(reply.value, reply.event),
        Err(error) => context.respond(Err(error)),
    }
}

/// Execute a routed GitHub repository search or Project clone request.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn github_projects(
    method: Method,
    context: Context<'_>,
    state: &State,
) -> Result<(), QueueError> {
    if method.split() == ("project", "github.clone") {
        return clone_github_project(method, context, state).await;
    }
    context
        .rpc(
            method,
            state.github_projects.clone(),
            ErrorCode::RegistryIo,
            |service, method, params| {
                crate::directory::rpc::github_projects::execute(service, method.as_str(), params)
            },
        )
        .await
}

/// Run one clone on the shared blocking budget and relay its opt-in progress events.
async fn clone_github_project(
    method: Method,
    mut context: Context<'_>,
    state: &State,
) -> Result<(), QueueError> {
    let outbound = context.outbound.clone();
    let request_id = context.request.id.clone();
    let params = std::mem::take(&mut context.request.params);
    let result = state
        .runtime
        .run_queued(
            state.github_projects.clone(),
            ErrorCode::RegistryIo,
            move |service| {
                crate::directory::rpc::github_projects::execute_with_progress(
                    service,
                    method.as_str(),
                    params,
                    &mut |repo, progress| {
                        let params = crate::directory::rpc::github_projects::progress_payload(
                            &request_id,
                            repo,
                            progress,
                        );
                        if let Err(error) = outbound.send(&ServerMessage::Event {
                            method: crate::directory::rpc::github_projects::PROGRESS_EVENT
                                .to_owned(),
                            params,
                        }) {
                            tracing::debug!(
                                %error,
                                "GitHub clone progress could not be delivered"
                            );
                        }
                    },
                )
                .map_err(Into::into)
            },
        )
        .await;
    context.respond(result)
}
