//! Service branches entered after `dispatch` routes a method prefix to them.

use model::methods::{Method, split};
use model::outbound::QueueError;
use model::{Context, ErrorCode};

use super::State;
use crate::connection::Connection;

/// Execute a routed forge request and send its response.
///
/// # Arguments
/// * `method` - The request's method with nothing consumed; forge spans several namespaces.
/// * `context` - Request payload whose method prefix belongs to the forge service.
/// * `state` - Installed services used to fill missing wording and run the request.
///
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn forge(
    method: Method,
    mut context: Context,
    state: &State,
) -> Result<(), QueueError> {
    let (root, path) = method.split();
    if (root, split(path)) == ("checkout", ("pr", "create"))
        && let Err(error) = super::summary::fill(
            state,
            domain::summary::SummaryKind::PullRequest,
            &mut context.request.params,
        )
        .await
    {
        return context.respond(Err(error));
    }
    // A read must not wait behind a speculative network request. Writes and
    // workspace status observations continue on the original serialized service.
    let reader = matches!(
        (root, split(path)),
        (
            "checkout",
            ("github", "browse") | ("pr", "timeline" | "diff")
        )
    )
    .then(|| state.forge.try_lock().ok()?.reader())
    .flatten();
    let service = reader.map_or_else(
        || state.forge.clone(),
        |reader| std::sync::Arc::new(std::sync::Mutex::new(reader)),
    );
    // Guests must still pass the repository check on each timeline request.
    if method.path() == "checkout.github.browse"
        && context.request.params["action"] == "identity"
        && !matches!(context.actor, model::share::Actor::Owner)
    {
        context.request.params["cacheOnly"] = false.into();
    }
    if method.path() == "checkout.github.browse" && context.request.params["action"] == "watch" {
        let params = std::mem::take(&mut context.request.params);
        let outbound = context.outbound.clone();
        let owner = matches!(context.actor, model::share::Actor::Owner);
        let response = context
            .runtime
            .run_queued(service, ErrorCode::ProjectIo, move |forge| {
                let url = params["url"].clone();
                let notify = Box::new(move |changes: u8| {
                    let _ = outbound.send(&model::ServerMessage::Event {
                        method: "checkout.github.changed".to_owned(),
                        params: serde_json::json!({"url":url,"changes":changes}),
                    });
                });
                let watching = owner && forge.watch(&params, notify) == Some(true);
                Ok(serde_json::json!({"data":{"watching":watching},"error":null}))
            })
            .await;
        return context.respond(response);
    }
    context
        .rpc(
            method,
            service,
            ErrorCode::ProjectIo,
            |service, method, params| crate::forge::rpc::execute(service, method, params),
        )
        .await
}

/// Hand a routed files request to the connection-owned files state.
///
/// # Arguments
/// * `method` - The request's method with nothing consumed; files span several namespaces.
/// * `context` - Request payload whose method prefix belongs to the files service.
/// * `state` - Installed services used to run the request.
/// * `connection` - Connection-owned file subscriptions and uploads.
///
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn files(
    method: Method,
    context: Context,
    state: &State,
    connection: &mut Connection,
) -> Result<(), QueueError> {
    connection
        .files
        .request(
            crate::files::connection::state::FileRequest {
                id: context.request.id,
                method,
                params: context.request.params,
                available_subscriptions: context.available_subscriptions,
            },
            state,
            &context.outbound,
        )
        .await
}
