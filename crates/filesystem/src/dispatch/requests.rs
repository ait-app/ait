//! Service branches entered after `dispatch` routes a method prefix to them.

use model::outbound::QueueError;
use model::{Context, ErrorCode};

use super::State;
use crate::connection::Connection;

/// Execute a routed forge request and send its response.
///
/// # Arguments
/// * `context` - Request whose method prefix belongs to the forge service.
/// * `state` - Installed services used to fill missing wording and run the request.
///
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn forge(mut context: Context<'_>, state: &State) -> Result<(), QueueError> {
    if let Err(error) =
        super::summary::fill(state, &context.request.method, &mut context.request.params).await
    {
        return context.respond(Err(error));
    }
    context
        .rpc(
            state.forge.clone(),
            ErrorCode::ProjectIo,
            |service, method, params| crate::forge::rpc::execute(service, method, params),
        )
        .await
}

/// Hand a routed files request to the connection-owned files state.
///
/// # Arguments
/// * `context` - Request whose method prefix belongs to the files service.
/// * `state` - Installed services used to run the request.
/// * `connection` - Connection-owned file subscriptions and uploads.
///
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn files(
    context: Context<'_>,
    state: &State,
    connection: &mut Connection,
) -> Result<(), QueueError> {
    connection
        .files
        .request(
            crate::files::connection::state::FileRequest {
                id: context.request.id,
                method: context.request.method,
                params: context.request.params,
                available_subscriptions: context.available_subscriptions,
            },
            state,
            context.outbound,
        )
        .await
}
