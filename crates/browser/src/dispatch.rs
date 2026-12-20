//! Browser request dispatch; callbacks are owned by the physical connection.
use crate::{broker::Broker, connection::Connection};
use model::methods::Method;
use model::outbound::QueueError;
use model::{Context, ErrorCode};
/// Host-composed automation broker.
#[derive(Debug)]
pub struct State {
    /// Shared broker, absent in capability-limited hosts.
    pub broker: Option<Broker>,
}
/// Dispatch a request routed to this crate by its `browser` namespace: tunnel traffic goes to
/// the connection's tunnels, host registration uses one connection subscription slot.
///
/// # Arguments
/// * `method` - The request's method, split on entry, positioned after its namespace.
/// * `context` - Request payload whose namespace belongs to this crate.
/// * `state` - Installed services and resources used to execute the request.
/// * `connection` - Connection-owned subscriptions and streams for this capability.
///
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
/// Business errors are delivered in the response.
pub fn dispatch(
    method: Method,
    mut context: Context<'_>,
    state: &State,
    connection: &mut Connection,
) -> Result<(), QueueError> {
    match method.split() {
        ("tunnel", _) if state.broker.is_some() => {
            return connection.tunnels.dispatch(&method.rest(), context);
        }
        ("tunnel", _) => return context.respond(Err(ErrorCode::UnsupportedCapability)),
        ("host", "register") => {}
        _ => return context.respond(Err(ErrorCode::MethodNotFound)),
    }
    let result = if context.runtime.cancellation.is_cancelled() {
        Err(ErrorCode::ServerDraining)
    } else if context.available_subscriptions == 0 {
        Err(ErrorCode::ResourceExhausted)
    } else if let Some(broker) = &state.broker {
        connection.register(
            broker,
            std::mem::take(&mut context.request.params),
            context.outbound.clone(),
        )
    } else {
        Err(ErrorCode::UnsupportedCapability)
    };
    context.respond(result)
}
