//! Branches entered after `dispatch` routes a method prefix to them; each matches the remaining
//! segments it owns.

use model::methods::Method;
use model::outbound::QueueError;
use model::{Context, ErrorCode};

use super::{Completion, State};

/// Execute a routed host-wide skills request.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn skills(
    method: Method,
    context: Context,
    state: &State,
) -> Result<(), QueueError> {
    context
        .rpc(
            method,
            state.skills.clone(),
            ErrorCode::RegistryIo,
            crate::skills::service::Skills::execute,
        )
        .await
}

/// Execute a routed host-wide MCP server management request.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn mcp_servers(
    method: Method,
    context: Context,
    state: &State,
) -> Result<(), QueueError> {
    context
        .rpc(
            method,
            state.mcp_servers.clone(),
            ErrorCode::McpIo,
            crate::mcp_servers::service::McpServers::execute,
        )
        .await
}

/// Execute a routed Agent directory request; list pages and subscriptions stay on `connection`.
/// `method` is positioned after `agent`.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn runtime(
    method: Method,
    mut context: Context,
    state: &State,
    connection: &mut crate::connection::Connection,
) -> Result<Option<Completion>, QueueError> {
    let mut sync_query = None;
    if method.split() == ("list", "") {
        let params = &context.request.params;
        if let Some(page) = connection.directory_pages.resume(params) {
            context.respond(page)?;
            return Ok(None);
        }
        if !params["subscribe"].is_null() {
            crate::connection::directory::subscribe(context, state, connection).await?;
            return Ok(None);
        }
        if !params["sync"].is_null() {
            sync_query = Some(params.clone());
        }
    }
    let params = std::mem::take(&mut context.request.params);
    match super::agent_runtime::dispatch(&method, params, state).await {
        Ok(reply) if !reply.terminals.is_empty() => Ok(Some(Completion::CloseTerminals {
            request_id: context.request.id,
            value: reply.value,
            terminal_ids: reply.terminals,
        })),
        Ok(reply) => {
            let result = match sync_query {
                Some(params) => connection.directory_pages.first(&params, reply.value),
                None => Ok(reply.value),
            };
            context.respond(result)?;
            Ok(None)
        }
        Err(error) => {
            context.respond(Err(error))?;
            Ok(None)
        }
    }
}

/// Execute a routed native Agent or provider request.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn execution(
    method: Method,
    mut context: Context,
    state: &State,
) -> Result<(), QueueError> {
    if matches!(method.split(), ("agent", "create" | "message.send"))
        && let Some(params) = context.request.params.as_object_mut()
    {
        params.remove("author");
        if let Some(author) = context.actor.message_author() {
            params.insert("author".into(), serde_json::json!(author));
        }
    }
    match method.split() {
        ("agent", "create") => crate::connection::Connection::create(&method, context, state).await,
        ("agent", "finish.wait") => super::agent_execution::wait(
            context.request.id,
            context.request.params,
            state,
            &context.outbound,
        ),
        ("agent", "context.compact") => {
            let params = std::mem::take(&mut context.request.params);
            let result = super::agent_execution::compact(params, state).await;
            context.respond(result)
        }
        _ => super::agent_execution::request(&method, context, state),
    }
}

/// Execute a routed Agent timeline request; subscriptions stay on `connection`.
/// `method` is positioned after `agent.timeline`.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn timeline(
    method: Method,
    mut context: Context,
    state: &State,
    connection: &mut crate::connection::Connection,
) -> Result<(), QueueError> {
    let method = match method.split() {
        ("set_subscription", "") => return connection.subscribe(context, state).await,
        ("append", "") => {
            let Some(plugin) = connection.plugin() else {
                return context.respond(Err(ErrorCode::UnsupportedCapability));
            };
            context.request.params =
                serde_json::json!({"request":context.request.params,"plugin":plugin});
            Method::from("internal.timeline.append")
        }
        _ => method,
    };
    if connection.knows_ticket_origins() {
        return super::agent_execution::request(&method, context, state);
    }
    super::agent_execution::request_projected(
        &method,
        context,
        state,
        crate::timeline_projection::hide_newer_origins,
    )
}
