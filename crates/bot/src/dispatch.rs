//! Ait request dispatch for the installed Bot service.

use model::methods::Method;
use model::outbound::QueueError;
use model::{Context, ErrorCode};

use crate::service::Bots;

/// Host-installed Bot service.
#[derive(Debug, Default)]
pub struct State {
    /// Complete application service, absent in capability-limited hosts.
    pub bots: Option<Bots>,
}

/// Execute a request routed to this crate by its `bot` namespace.
///
/// # Arguments
/// * `method` - The request's method, split on entry.
/// * `context` - Request payload whose namespace belongs to this crate.
/// * `state` - Installed Bot service.
///
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub async fn dispatch(
    method: Method,
    mut context: Context<'_>,
    state: &State,
) -> Result<(), QueueError> {
    let result = if context.runtime.cancellation.is_cancelled() {
        Err(ErrorCode::ServerDraining)
    } else if let Some(bots) = &state.bots {
        let params = std::mem::take(&mut context.request.params);
        bots.execute(method.as_str(), params).await
    } else {
        Err(ErrorCode::UnsupportedCapability)
    };
    context.respond(result)
}
