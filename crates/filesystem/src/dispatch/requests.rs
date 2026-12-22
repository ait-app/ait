//! Service branches entered after `dispatch` routes a method prefix to them.

use model::methods::{Method, split};
use model::outbound::QueueError;
use model::{Context, ErrorCode};
use std::sync::{Arc, Mutex};
use tracing::Instrument;

use super::State;
use crate::connection::Connection;
use crate::forge::ports::GithubWatch;
use crate::forge::service::Forge;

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
    let reader = (matches!(
        (root, split(path)),
        (
            "checkout",
            ("github", "browse") | ("pr", "timeline" | "diff")
        )
    ) || (method.path() == "checkout.forge.get_check_details"
        && context.request.params["part"].is_string()))
    .then(|| state.forge.try_lock().ok()?.reader())
    .flatten();
    let owner = matches!(context.actor, model::share::Actor::Owner);
    let identity =
        method.path() == "checkout.github.browse" && context.request.params["action"] == "identity";
    let watch =
        method.path() == "checkout.github.browse" && context.request.params["action"] == "watch";
    if owner
        && !identity
        && !watch
        && context.request.params["cacheOnly"] != true
        && let Some(reader) = reader
    {
        return read_remote(method, context, reader).await;
    }
    let service = reader.map_or_else(
        || state.forge.clone(),
        |reader| Arc::new(Mutex::new(reader)),
    );
    // Guests must still pass the repository check on each timeline request.
    if identity && !owner {
        context.request.params["cacheOnly"] = false.into();
    }
    if watch {
        let params = std::mem::take(&mut context.request.params);
        let outbound = context.outbound.clone();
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
                let state = owner.then(|| forge.watch(&params, notify)).flatten();
                Ok(serde_json::json!({"data":{
                    "watching":state==Some(GithubWatch::Watching),
                    "unsupported":state==Some(GithubWatch::Unsupported)
                },"error":null}))
            })
            .await;
        return context.respond(response);
    }
    execute(method, context, service).await
}

// The socket worker processes one message at a time. Only independent reads
// leave it, after the normal policy checks and before waiting on gh.
async fn read_remote(method: Method, context: Context, reader: Forge) -> Result<(), QueueError> {
    let runtime = context.runtime.clone();
    let limits = reader.reads.clone();
    let stopped = context.outbound.failure();
    let slot = tokio::select! {
        () = stopped.cancelled() => return Ok(()),
        () = runtime.cancellation.cancelled() => return context.respond(Err(ErrorCode::ServerDraining)),
        slot = limits.admitted.clone().acquire_owned() => slot,
    };
    let Ok(slot) = slot else {
        return context.respond(Err(ErrorCode::ServerDraining));
    };
    runtime.tasks.spawn(
        async move {
            let _slot = slot;
            let permit = tokio::select! {
                biased;
                () = stopped.cancelled() => return,
                () = context.runtime.cancellation.cancelled() => return,
                permit = limits.network.acquire() => permit,
            };
            if let Ok(_permit) = permit
                && execute(method, context, Arc::new(Mutex::new(reader)))
                    .await
                    .is_err()
            {
                stopped.cancel();
            }
        }
        .instrument(tracing::Span::current()),
    );
    Ok(())
}

async fn execute(
    method: Method,
    context: Context,
    service: Arc<Mutex<Forge>>,
) -> Result<(), QueueError> {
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
