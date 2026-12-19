//! Concrete service state and crate-owned request dispatch.

mod summary;

use std::sync::{Arc, Mutex};

use model::{Context, DispatchError, ErrorCode, Runtime};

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
use crate::support::segments;
use model::outbound::QueueError;
use model::valid_id;
use serde_json::{Value, json};

/// Service in this crate that owns a method prefix.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Route {
    Checkout,
    Forge,
    Files,
}

/// Choose the owning service from the method's leading segments.
fn route(method: &str) -> Option<Route> {
    match segments::request(method)? {
        ("checkout", path) => match segments::split(path).0 {
            "pr" | "forge" | "github" => Some(Route::Forge),
            _ => Some(Route::Checkout),
        },
        ("forge" | "github", _) => Some(Route::Forge),
        ("directory" | "fs" | "file", _) => Some(Route::Files),
        _ => None,
    }
}

/// Dispatch an admitted request through filesystem-owned services and connection state.
/// Routes by the method's leading segments; each service matches the remaining segments.
/// Returns `DispatchError::NotImplemented` while leaving an unmatched Context available.
///
/// # Arguments
/// * `pending` - Pending request, consumed only when this crate owns its method prefix.
/// * `state` - Installed services and resources used to execute the request.
/// * `connection` - Connection-owned subscriptions and streams for this capability.
///
/// # Errors
/// Returns `NotImplemented` for a foreign prefix and `Delivery` for an outbound failure.
/// Business failures, including unknown methods under an owned prefix, use the request's
/// error envelope.
pub async fn dispatch(
    pending: &mut Option<Context<'_>>,
    state: &State,
    connection: &mut Connection,
) -> Result<(), DispatchError> {
    let Some(context) = pending.take() else {
        return Ok(());
    };
    let Some(route) = route(&context.request.method) else {
        *pending = Some(context);
        return Err(DispatchError::NotImplemented);
    };
    match route {
        Route::Checkout => checkout(context, state, connection).await,
        Route::Forge => requests::forge(context, state).await,
        Route::Files => requests::files(context, state, connection).await,
    }
    .map_err(Into::into)
}

async fn checkout(
    mut context: Context<'_>,
    state: &State,
    connection: &mut Connection,
) -> Result<(), QueueError> {
    if let Err(error) =
        summary::fill(state, &context.request.method, &mut context.request.params).await
    {
        return context.respond(Err(error));
    }
    let path = segments::request(&context.request.method).map_or("", |(_, path)| path);
    let params = std::mem::take(&mut context.request.params);
    let reply = match segments::split(path) {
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
        _ => crate::git::connection::dispatch(&context.request.method, params, state).await,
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

#[cfg(test)]
mod tests;
