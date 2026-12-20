//! Request branches tried in order by this crate; each owns recognition and consumption.

use model::{Context, DispatchError, ErrorCode, ServerMessage};

use super::{Completion, State};
use crate::connection::Connection;

/// Try the push request branch and consume `pending` only on a match.
/// `state` supplies installed services; any `connection` argument owns subscriptions.
/// Returns the branch's completion after execution or response admission.
/// # Errors
/// Returns `NotImplemented` without consuming the request, or propagates delivery failure.
pub(super) async fn push(
    pending: &mut Option<Context<'_>>,
    state: &State,
    connection: &mut Connection,
) -> Result<(), DispatchError> {
    let Some(context) = pending
        .take_if(|context| matches!(context.request.method.as_str(), "push.unregister.request"))
    else {
        return Err(DispatchError::NotImplemented);
    };
    crate::push::connection::unregister(context, state, connection)
        .await
        .map_err(Into::into)
}

/// Try the editor request branch and consume `pending` only on a match.
/// `state` supplies installed services; any `connection` argument owns subscriptions.
/// Returns the branch's completion after execution or response admission.
/// # Errors
/// Returns `NotImplemented` without consuming the request, or propagates delivery failure.
pub(super) fn editor(
    pending: &mut Option<Context<'_>>,
    _state: &State,
) -> Result<(), DispatchError> {
    let Some(mut context) = pending.take_if(|context| {
        matches!(
            context.request.method.as_str(),
            "editor.available.list.request" | "editor.open.request"
        )
    }) else {
        return Err(DispatchError::NotImplemented);
    };
    let result = crate::server::rpc::editor::execute(
        &context.request.method,
        std::mem::take(&mut context.request.params),
    );
    context.respond(result).map_err(Into::into)
}

/// Try the creation request branch and consume `pending` only on a match.
/// `state` supplies installed services; any `connection` argument owns subscriptions.
/// Returns the branch's completion after execution or response admission.
/// # Errors
/// Returns `NotImplemented` without consuming the request, or propagates delivery failure.
pub(super) async fn creation(
    pending: &mut Option<Context<'_>>,
    state: &State,
    connection: &mut Connection,
) -> Result<(), DispatchError> {
    let Some(context) = pending.take_if(|context| {
        matches!(
            context.request.method.as_str(),
            "creation.subscribe.request"
        )
    }) else {
        return Err(DispatchError::NotImplemented);
    };
    crate::server::connection::creation::dispatch(context, state, connection)
        .await
        .map_err(Into::into)
}

/// Try the session request branch and consume `pending` only on a match.
/// `state` supplies installed services; any `connection` argument owns subscriptions.
/// Returns the branch's completion after execution or response admission.
/// # Errors
/// Returns `NotImplemented` without consuming the request, or propagates delivery failure.
pub(super) async fn session(
    pending: &mut Option<Context<'_>>,
    state: &State,
    connection: &mut Connection,
) -> Result<(), DispatchError> {
    let Some(context) = pending.take_if(|context| {
        matches!(
            context.request.method.as_str(),
            "session.events.set_subscription.request" | "workspace.setup.subscribe.request"
        )
    }) else {
        return Err(DispatchError::NotImplemented);
    };
    if context.request.method == "workspace.setup.subscribe.request" {
        return crate::automation::connection::subscribe(context, state, connection)
            .await
            .map_err(Into::into);
    }
    crate::server::connection::session::subscribe(context, state, connection).map_err(Into::into)
}

/// Try the directory request branch and consume `pending` only on a match.
/// `state` supplies installed services; any `connection` argument owns subscriptions.
/// Returns the branch's completion after execution or response admission.
/// # Errors
/// Returns `NotImplemented` without consuming the request, or propagates delivery failure.
pub(super) async fn directory(
    pending: &mut Option<Context<'_>>,
    state: &State,
    connection: &mut Connection,
) -> Result<(), DispatchError> {
    let Some(context) = pending.take_if(|context| {
        matches!(
            context.request.method.as_str(),
            "project.add.request"
                | "project.create_directory.request"
                | "project.list.request"
                | "project.rename.request"
                | "project.remove.request"
                | "workspace.open.request"
                | "workspace.create.request"
                | "workspace.list.request"
                | "workspace.get.request"
                | "workspace.archive.request"
                | "workspace.title.set.request"
                | "workspace.pin.set.request"
                | "project.config.read.request"
                | "project.config.write.request"
                | "project.icon.set.request"
                | "project.icon.get.request"
        )
    }) else {
        return Err(DispatchError::NotImplemented);
    };
    if context.request.method == "workspace.create.request" {
        return crate::directory::connection::workspace_creation::create(context, state)
            .await
            .map_err(Into::into);
    }
    if context.request.method == "workspace.list.request"
        && context
            .request
            .params
            .get("subscribe")
            .is_some_and(|value| !value.is_null())
    {
        return crate::directory::connection::directory::subscribe(context, state, connection)
            .await
            .map_err(Into::into);
    }
    context
        .rpc(
            state.directory.clone(),
            ErrorCode::RegistryIo,
            crate::directory::rpc::directory::execute,
        )
        .await
        .map_err(Into::into)
}

/// Try the daemon request branch and consume `pending` only on a match.
/// `state` supplies installed services; any `connection` argument owns subscriptions.
/// Returns the branch's completion after execution or response admission.
/// # Errors
/// Returns `NotImplemented` without consuming the request, or propagates delivery failure.
pub(super) async fn daemon(
    pending: &mut Option<Context<'_>>,
    state: &State,
) -> Result<Option<Completion>, DispatchError> {
    let Some(mut context) = pending.take_if(|context| {
        matches!(
            context.request.method.as_str(),
            "daemon.get_status.request"
                | "daemon.host_stats.request"
                | "daemon.config.reload.request"
                | "daemon.update.request"
                | "diagnostics.request"
                | "daemon.config.get.request"
                | "daemon.config.set.request"
                | "server.restart.request"
                | "server.shutdown.request"
        )
    }) else {
        return Err(DispatchError::NotImplemented);
    };
    if matches!(
        context.request.method.as_str(),
        "daemon.get_status.request" | "diagnostics.request"
    ) {
        if !context.request.params.is_object() {
            context.respond(Err(ErrorCode::InvalidMessage))?;
            return Ok(None);
        }
        return Ok(Some(Completion::DaemonSnapshot {
            request_id: context.request.id,
            method: context.request.method,
            params: context.request.params,
        }));
    }
    let params = std::mem::take(&mut context.request.params);
    let result = crate::daemon::connection::dispatch(&context.request.method, params, state).await;
    context.respond(result)?;
    Ok(None)
}

/// Try the automation request branch and consume `pending` only on a match.
/// `state` supplies installed services; any `connection` argument owns subscriptions.
/// Returns the branch's completion after execution or response admission.
/// # Errors
/// Returns `NotImplemented` without consuming the request, or propagates delivery failure.
pub(super) async fn automation(
    pending: &mut Option<Context<'_>>,
    state: &State,
) -> Result<(), DispatchError> {
    let Some(context) = pending.take_if(|context| {
        matches!(
            context.request.method.as_str(),
            "workspace.setup.status.request"
                | "workspace.setup.summary.request"
                | "workspace.setup.run.request"
                | "workspace.script.list.request"
                | "workspace.script.start.request"
                | "workspace.script.stop.request"
                | "workspace.script.run.get.request"
                | "workspace.script.run.wait.request"
        )
    }) else {
        return Err(DispatchError::NotImplemented);
    };
    if context.request.method == "workspace.script.run.wait.request" {
        return crate::automation::connection::wait(context, state).map_err(Into::into);
    }
    context
        .rpc(
            state.workspace_automation.clone(),
            ErrorCode::RegistryIo,
            |service, method, params| crate::automation::rpc::execute(service, method, params),
        )
        .await
        .map_err(Into::into)
}

/// Try the workspace notepad request branch and consume `pending` only on a match.
/// `state` supplies installed services.
/// Returns after the response was admitted.
/// # Errors
/// Returns `NotImplemented` without consuming the request, or propagates delivery failure.
pub(super) async fn notepad(
    pending: &mut Option<Context<'_>>,
    state: &State,
) -> Result<(), DispatchError> {
    let Some(context) = pending.take_if(|context| {
        crate::notepad::rpc::METHODS
            .iter()
            .any(|method| method.name == context.request.method)
    }) else {
        return Err(DispatchError::NotImplemented);
    };
    context
        .rpc(
            state.workspace_notepads.clone(),
            ErrorCode::RegistryIo,
            |service, method, params| crate::notepad::rpc::execute(service, method, params),
        )
        .await
        .map_err(Into::into)
}

/// Try the workspace state request branch and consume `pending` only on a match.
/// `state` supplies installed services; any `connection` argument owns subscriptions.
/// Returns the branch's completion after execution or response admission.
/// # Errors
/// Returns `NotImplemented` without consuming the request, or propagates delivery failure.
pub(super) async fn workspace_state(
    pending: &mut Option<Context<'_>>,
    state: &State,
) -> Result<(), DispatchError> {
    let Some(context) = pending.take_if(|context| {
        matches!(
            context.request.method.as_str(),
            "workspace.clear_attention.request" | "workspace.mark_unread.request"
        )
    }) else {
        return Err(DispatchError::NotImplemented);
    };
    context
        .rpc(
            state.workspace_state.clone(),
            ErrorCode::RegistryIo,
            crate::directory::rpc::workspace_state::execute,
        )
        .await
        .map_err(Into::into)
}

/// Try the managed worktree request branch and consume `pending` only on a match.
/// A successful creation starts Workspace setup before the response and update are sent.
/// # Errors
/// Returns `NotImplemented` without consuming the request, or propagates delivery failure.
pub(super) async fn worktrees(
    pending: &mut Option<Context<'_>>,
    state: &State,
) -> Result<(), DispatchError> {
    let Some(mut context) = pending.take_if(|context| {
        matches!(
            context.request.method.as_str(),
            "workspace.worktree.list.request"
                | "workspace.worktree.create.request"
                | "workspace.worktree.archive.request"
        )
    }) else {
        return Err(DispatchError::NotImplemented);
    };
    let result = context
        .call(
            state.worktrees.clone(),
            ErrorCode::RegistryIo,
            crate::worktrees::rpc::worktrees::execute,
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
    .map_err(Into::into)
}

/// Try the archived Workspace recovery request branch and consume `pending` only on a match.
/// # Errors
/// Returns `NotImplemented` without consuming the request, or propagates delivery failure.
pub(super) async fn workspace_recovery(
    pending: &mut Option<Context<'_>>,
    state: &State,
) -> Result<(), DispatchError> {
    let Some(mut context) = pending.take_if(|context| {
        matches!(
            context.request.method.as_str(),
            "workspace.recovery.inspect.request"
                | "workspace.recovery.list.request"
                | "workspace.recovery.restore.request"
        )
    }) else {
        return Err(DispatchError::NotImplemented);
    };
    let result = context
        .call(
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
    .map_err(Into::into)
}

/// Try the GitHub project request branch and consume `pending` only on a match.
/// # Errors
/// Returns `NotImplemented` without consuming the request, or propagates delivery failure.
pub(super) async fn github_projects(
    pending: &mut Option<Context<'_>>,
    state: &State,
) -> Result<(), DispatchError> {
    let Some(context) = pending.take_if(|context| {
        matches!(
            context.request.method.as_str(),
            "workspace.github.search_repositories.request" | "project.github.clone.request"
        )
    }) else {
        return Err(DispatchError::NotImplemented);
    };
    if context.request.method == "project.github.clone.request" {
        return clone_github_project(context, state).await;
    }
    context
        .rpc(
            state.github_projects.clone(),
            ErrorCode::RegistryIo,
            |service, method, params| {
                crate::directory::rpc::github_projects::execute(service, method, params)
            },
        )
        .await
        .map_err(Into::into)
}

/// Run one clone on the shared blocking budget and relay its opt-in progress events.
async fn clone_github_project(
    mut context: Context<'_>,
    state: &State,
) -> Result<(), DispatchError> {
    let outbound = context.outbound.clone();
    let request_id = context.request.id.clone();
    let method = std::mem::take(&mut context.request.method);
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
    context.respond(result).map_err(Into::into)
}
