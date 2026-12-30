//! Branches entered after `dispatch` routes a method namespace to them; each matches the
//! remaining segments it owns.

use model::methods::Method;
use model::outbound::QueueError;
use model::{Context, ErrorCode, ServerMessage};

use super::{Completion, State};
use crate::connection::Connection;

/// Execute a routed Project or Workspace directory request.
/// `state` supplies installed services; `connection` owns Workspace list subscriptions.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn directory(
    method: Method,
    context: Context,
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
                crate::directory::rpc::directory::execute(directory, method, params)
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
    mut context: Context,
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
            method,
            params: context.request.params,
        }));
    }
    let params = std::mem::take(&mut context.request.params);
    let result = crate::daemon::connection::dispatch(method, params, state).await;
    context.respond(result)?;
    Ok(None)
}

/// Execute a routed Workspace setup or script request.
/// `connection` owns setup subscriptions.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn automation(
    method: Method,
    context: Context,
    state: &State,
    connection: &mut Connection,
) -> Result<(), QueueError> {
    match method.split() {
        ("workspace", "setup.subscribe") => {
            return crate::automation::connection::subscribe(context, state, connection).await;
        }
        ("workspace", "script.run.wait") => {
            return crate::automation::connection::wait(context, state);
        }
        _ => {}
    }
    context
        .rpc(
            method,
            state.workspace_automation.clone(),
            ErrorCode::RegistryIo,
            |service, method, params| crate::automation::rpc::execute(service, method, params),
        )
        .await
}

/// Execute a routed Workspace notepad request.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn notepad(
    method: Method,
    context: Context,
    state: &State,
) -> Result<(), QueueError> {
    context
        .rpc(
            method,
            state.workspace_notepads.clone(),
            ErrorCode::RegistryIo,
            |service, method, params| crate::notepad::rpc::execute(service, method, params),
        )
        .await
}

/// Execute a routed Workspace attention or unread request.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn workspace_state(
    method: Method,
    context: Context,
    state: &State,
) -> Result<(), QueueError> {
    context
        .rpc(
            method,
            state.workspace_state.clone(),
            ErrorCode::RegistryIo,
            |service, method, params| {
                crate::directory::rpc::workspace_state::execute(service, method, params)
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
    mut context: Context,
    state: &State,
) -> Result<(), QueueError> {
    let result = context
        .call(
            method,
            state.worktrees.clone(),
            ErrorCode::RegistryIo,
            |service, method, params| {
                crate::worktrees::rpc::worktrees::execute(service, method, params)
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
    mut context: Context,
    state: &State,
) -> Result<(), QueueError> {
    let result = context
        .call(
            method,
            state.workspace_recovery.clone(),
            ErrorCode::RegistryIo,
            |service, method, params| {
                crate::worktrees::rpc::workspace_recovery::execute(service, method, params)
            },
        )
        .await;
    match result {
        Ok(reply) => context.workspace(reply.value, reply.event),
        Err(error) => context.respond(Err(error)),
    }
}

/// Execute a routed Workspace storage request.
/// Reading the scan touches memory only and takes no job permit; starting one reads the
/// registry on the shared budget and leaves the walks to threads of their own; shared
/// pool compaction and health checks run on tracked blocking threads outside the short-job budget.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn workspace_storage(
    method: Method,
    mut context: Context,
    state: &State,
) -> Result<(), QueueError> {
    use crate::worktrees::rpc::storage::execute;

    let params = std::mem::take(&mut context.request.params);
    let result = match method.split() {
        ("workspace", "storage.get") => {
            execute(&state.workspace_storage, &state.runtime, &method, params)
        }
        ("workspace", "storage.compact" | "storage.doctor") => {
            run_storage_maintenance(state, method, params).await
        }
        _ => {
            let runtime = state.runtime.clone();
            state
                .runtime
                .run_shared_queued(
                    state.workspace_storage.clone(),
                    ErrorCode::RegistryIo,
                    move |storage| execute(storage, &runtime, &method, params),
                )
                .await
        }
    };
    context.respond(result)
}

/// Run long-running shared pool compaction or health checks on a tracked blocking thread without
/// holding one of the short-job permits.
async fn run_storage_maintenance(
    state: &State,
    method: Method,
    params: serde_json::Value,
) -> Result<serde_json::Value, ErrorCode> {
    let runtime = state.runtime.clone();
    let storage = state.workspace_storage.clone();
    let job = {
        let _admission = runtime
            .admission
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if runtime.cancellation.is_cancelled() {
            return Err(ErrorCode::ServerDraining);
        }
        let tracking = runtime.tasks.token();
        let task_runtime = runtime.clone();
        tokio::task::spawn_blocking(move || {
            let _tracking = tracking;
            crate::worktrees::rpc::storage::execute(&storage, &task_runtime, &method, params)
        })
    };
    job.await.map_err(|_| ErrorCode::ProjectIo)?
}

/// Execute a routed GitHub repository search or Project clone request.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn github_projects(
    method: Method,
    context: Context,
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
                crate::directory::rpc::github_projects::execute(service, method, params)
            },
        )
        .await
}

/// Run one clone on the shared blocking budget and relay its opt-in progress events.
async fn clone_github_project(
    method: Method,
    mut context: Context,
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
                    &method,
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
