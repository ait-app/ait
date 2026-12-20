//! Concrete service state and crate-owned request dispatch.

mod summary;

use std::sync::{Arc, Mutex};

use model::{Context, ErrorCode, Runtime};

mod requests;

/// Services installed for this capability crate, sharing server-wide runtime resources.
#[derive(Debug)]
pub struct State {
    /// Optional model-backed wording service; unavailable generation uses deterministic fallbacks.
    pub summary_source: Option<Arc<dyn model::summary::SummarySource>>,
    /// Shared Tokio admission, cancellation and task tracking.
    pub runtime: Arc<Runtime>,
    /// Installed checkout service.
    pub checkout: Option<Arc<Mutex<crate::git::service::checkout::Checkout>>>,
    /// Installed forge service.
    pub forge: Option<Arc<Mutex<crate::forge::service::Forge>>>,
    /// Installed files service.
    pub files: Option<Arc<Mutex<crate::files::service::files::Files>>>,
}

impl std::ops::Deref for State {
    type Target = Runtime;

    fn deref(&self) -> &Runtime {
        &self.runtime
    }
}

use crate::connection::Connection;
use model::methods::{Method, split};
use model::outbound::QueueError;
use model::valid_id;
use serde_json::{Value, json};

/// Dispatch a request routed to this crate by its method namespace.
/// The leading segments select the owning service. Checkout consumes its namespace; forge and
/// files span several namespaces and match theirs from the start.
///
/// # Arguments
/// * `method` - The request's method, split on entry, with nothing consumed yet.
/// * `context` - Request payload whose namespace belongs to this crate.
/// * `state` - Installed services and resources used to execute the request.
/// * `connection` - Connection-owned subscriptions and streams for this capability.
///
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
/// Business failures, including unknown methods, use the request's error envelope.
pub async fn dispatch(
    method: Method,
    context: Context<'_>,
    state: &State,
    connection: &mut Connection,
) -> Result<(), QueueError> {
    let (root, path) = method.split();
    match (root, split(path).0) {
        ("checkout", "pr" | "forge" | "github") | ("forge" | "github", _) => {
            requests::forge(method, context, state).await
        }
        ("checkout", _) => checkout(method.rest(), context, state, connection).await,
        ("directory" | "fs" | "file", _) => {
            requests::files(method, context, state, connection).await
        }
        _ => context.respond(Err(ErrorCode::MethodNotFound)),
    }
}

/// Run a checkout request; `method` is positioned after `checkout`.
async fn checkout(
    method: Method,
    mut context: Context<'_>,
    state: &State,
    connection: &mut Connection,
) -> Result<(), QueueError> {
    if method.split() == ("commit", "")
        && let Err(error) = summary::fill(
            state,
            domain::summary::SummaryKind::CommitMessage,
            &mut context.request.params,
        )
        .await
    {
        return context.respond(Err(error));
    }
    let params = std::mem::take(&mut context.request.params);
    let reply = match method.split() {
        ("diff", "unsubscribe") => return unsubscribe_diff(context, params, connection),
        ("diff", "subscribe") => {
            let replacement = params
                .get("subscriptionId")
                .and_then(Value::as_str)
                .is_some_and(|id| connection.diffs.contains_key(id));
            if context.available_subscriptions == 0 && !replacement {
                return context.respond(Err(ErrorCode::ResourceExhausted));
            }
            crate::git::connection::subscribe(params, state, context.outbound.clone()).await
        }
        _ => crate::git::connection::dispatch(method, params, state).await,
    };
    let reply = match reply {
        Ok(reply) => reply,
        Err(error) => return context.respond(Err(error)),
    };
    context
        .outbound
        .send_waiting(&model::ServerMessage::Response {
            request_id: context.request.id,
            result: reply.value,
        })
        .await?;
    if let Some(pending) = reply.subscription {
        let (id, subscription) = pending.activate();
        connection.diffs.insert(id, subscription);
    }
    Ok(())
}

fn unsubscribe_diff(
    context: Context<'_>,
    params: Value,
    connection: &mut Connection,
) -> Result<(), QueueError> {
    let request =
        serde_json::from_value::<crate::git::protocol::CheckoutDiffUnsubscribeRequest>(params);
    let request = match request {
        Ok(request) if valid_id(&request.subscription_id) => request,
        _ => return context.respond(Err(ErrorCode::InvalidMessage)),
    };
    if connection.diffs.remove(&request.subscription_id).is_none() {
        return context.respond(Err(ErrorCode::SubscriptionNotFound));
    }
    context.respond(Ok(json!({"subscriptionId":request.subscription_id})))
}
