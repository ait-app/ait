use model::methods::{Method, split};
use model::outbound::{Outbound, QueueError};
use model::{Context, ErrorCode};

use super::ConnectionSubscriptions;
use crate::Shared;
use provider::service::agent_execution::Operation;

/// Component that owns a method namespace, or a composed operation inside one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Owner {
    WorkspaceCreation,
    WorkspaceArchive,
    WorkspaceMembers,
    Shares,
    Publication,
    Relay,
    Schedule,
    Bot,
    Browser,
    Voice,
    Filesystem,
    Provider,
    Terminal,
    Metadata,
}

/// Choose the owner from the method's leading segments.
///
/// # Arguments
/// * `method` - The admitted request's method, split on entry.
/// * `params` - Its parameters; `workspace.create` depends on whether it launches an Agent.
/// * `publication` - Whether publication control is installed and takes over `relay.stop`.
///
/// # Returns
/// The owning component, or `None` when no component implements the namespace.
fn owner(method: &Method, params: &serde_json::Value, publication: bool) -> Option<Owner> {
    let (root, path) = method.split();
    Some(match (root, split(path)) {
        ("workspace", ("create", "")) if super::workspace_creation::launches_agent(params) => {
            Owner::WorkspaceCreation
        }
        ("workspace", ("archive", "") | ("worktree", "archive")) | ("project", ("remove", "")) => {
            Owner::WorkspaceArchive
        }
        ("workspace", ("member", _)) => Owner::WorkspaceMembers,
        ("share" | "rules", _) => Owner::Shares,
        // Retired with the other Relay control methods in 0.4.0 (see `relay::rpc::METHODS`).
        ("relay", ("stop", "")) if publication => Owner::Publication,
        ("publication", _) => Owner::Publication,
        ("relay", _) => Owner::Relay,
        ("schedule", _) => Owner::Schedule,
        ("bot", _) => Owner::Bot,
        ("browser", _) => Owner::Browser,
        ("voice", _) => Owner::Voice,
        ("checkout" | "directory" | "file" | "forge" | "fs" | "github", _) => Owner::Filesystem,
        ("agent" | "provider", _) => Owner::Provider,
        ("terminal", _) => Owner::Terminal,
        (
            "connection" | "creation" | "daemon" | "diagnostics" | "editor" | "project" | "push"
            | "server" | "session" | "subscription" | "workspace",
            _,
        ) => Owner::Metadata,
        _ => return None,
    })
}

/// Route an admitted request to its owner by the method's namespace. A component that owns a
/// single namespace receives the method with that namespace consumed; one that spans several
/// receives it whole and consumes its own segments.
///
/// # Arguments
/// * `method` - The request's method, split when the request entered the system.
/// * `context` - The request payload and its connection resources.
/// * `state` - Installed services.
/// * `subscriptions` - Connection-owned subscriptions of every component.
///
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn request(
    method: Method,
    context: Context,
    state: &Shared,
    subscriptions: &mut ConnectionSubscriptions,
) -> Result<(), QueueError> {
    let Some(owner) = owner(
        &method,
        &context.request.params,
        state.publication_control.is_some(),
    ) else {
        return context.respond(Err(ErrorCode::NotImplemented));
    };
    if owner == Owner::Metadata
        && method.split() == ("creation", "subscribe")
        && let Err(error) = super::creation_receipts::validate(&context.request.params, state).await
    {
        return context.respond(Err(error));
    }
    match owner {
        Owner::WorkspaceCreation => super::workspace_creation::request(context, state).await,
        Owner::WorkspaceArchive => super::workspace_archive::request(method, context, state).await,
        Owner::WorkspaceMembers => super::workspace_members::request(&method, context, state),
        Owner::Shares => crate::shares::rpc::request(&method, context, state).await,
        Owner::Publication => crate::publication::request(&method, context, state).await,
        Owner::Relay => relay::rpc::request(
            &method.rest(),
            context,
            &state.relay,
            Some(state.relay_management()),
        ),
        Owner::Schedule => {
            schedule::dispatch::dispatch(method.rest(), context, &state.schedule).await
        }
        Owner::Bot => bot::dispatch::dispatch(method, context, &state.bot).await,
        Owner::Browser => browser::dispatch::dispatch(
            method.rest(),
            context,
            &state.browser,
            &mut subscriptions.browser,
        ),
        Owner::Voice => {
            voice::dispatch::dispatch(
                method.rest(),
                context,
                &state.voice,
                &mut subscriptions.voice,
            )
            .await
        }
        Owner::Filesystem => {
            filesystem::dispatch::dispatch(
                method,
                context,
                &state.filesystem,
                &mut subscriptions.filesystem,
            )
            .await
        }
        Owner::Provider => {
            let outbound = context.outbound.clone();
            match provider::dispatch::dispatch(
                method,
                context,
                &state.provider,
                &mut subscriptions.provider,
            )
            .await?
            {
                Some(completion) => complete_provider(completion, state, &outbound).await,
                None => Ok(()),
            }
        }
        Owner::Terminal => {
            terminal::dispatch::dispatch(
                method.rest(),
                context,
                &state.terminal,
                &mut subscriptions.terminals,
            )
            .await
        }
        Owner::Metadata => {
            let outbound = context.outbound.clone();
            match metadata::dispatch::dispatch(
                method,
                context,
                &state.metadata,
                &mut subscriptions.metadata,
            )
            .await?
            {
                Some(completion) => {
                    complete_metadata(completion, state, subscriptions, &outbound).await
                }
                None => Ok(()),
            }
        }
    }
}

async fn complete_provider(
    completion: provider::dispatch::Completion,
    state: &Shared,
    outbound: &Outbound,
) -> Result<(), QueueError> {
    match completion {
        provider::dispatch::Completion::CloseTerminals {
            request_id,
            mut value,
            terminal_ids,
        } => {
            let result = terminal::dispatch::close_many(&state.terminal, terminal_ids)
                .await
                .map(|terminals| {
                    value["terminals"] = terminals;
                    value
                });
            outbound.respond(request_id, result)
        }
        provider::dispatch::Completion::TimelineExport { request_id, export } => {
            let result = super::timeline_export::register(state, export).await;
            outbound.respond(request_id, result)
        }
        provider::dispatch::Completion::ReleaseTimelineExport {
            request_id,
            agent_id,
            token,
        } => {
            let result = super::timeline_export::release(state, agent_id, token).await;
            outbound.respond(request_id, result)
        }
    }
}

async fn complete_metadata(
    completion: metadata::dispatch::Completion,
    state: &Shared,
    subscriptions: &mut ConnectionSubscriptions,
    outbound: &Outbound,
) -> Result<(), QueueError> {
    match completion {
        metadata::dispatch::Completion::DaemonSnapshot {
            request_id,
            method,
            params,
        } => {
            let result = daemon_snapshot(state, method, params).await;
            outbound.respond(request_id, result)
        }
        metadata::dispatch::Completion::Release {
            request_id,
            subscription_id,
        } => {
            subscriptions.release(&subscription_id);
            let value =
                serde_json::to_value(model::server::SubscriptionReleaseResult { subscription_id })
                    .map_err(|_| ErrorCode::InvalidMessage);
            outbound.respond(request_id, value)
        }
    }
}

async fn daemon_snapshot(
    state: &Shared,
    method: Method,
    params: serde_json::Value,
) -> Result<serde_json::Value, ErrorCode> {
    // Status and diagnostics identify the running process, so they answer from the
    // discovered catalog and never wait on a rediscovery of known Providers.
    let value = state
        .provider
        .agent_execution
        .execute(Operation::KnownAvailable, serde_json::json!({}))
        .await?;
    let providers =
        serde_json::from_value(value["providers"].clone()).map_err(|_| ErrorCode::AgentIo)?;
    metadata::dispatch::daemon_snapshot(&state.metadata, method, params, providers).await
}

#[cfg(test)]
mod tests;
