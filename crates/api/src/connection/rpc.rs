//! One-shot transport adapter for the existing capability dispatch chain.

use model::methods::Method;
use model::outbound::{Frame, Outbound, Queued};
use model::{Context, ErrorCode, Payload, ServerMessage};
use serde_json::Value;
use tokio::sync::mpsc;

use super::ConnectionSubscriptions;
use crate::Shared;

/// Dispatch `method` from its first segment with `params` against `state`, returning its
/// correlated business result.
/// Subscriptions are unavailable and the private output channel is cancelled on completion.
/// # Errors
/// Returns existing RPC errors, malformed replies or exhausted output admission.
pub(crate) async fn execute(
    state: &Shared,
    method: Method,
    params: Value,
) -> Result<Value, ErrorCode> {
    execute_observed(state, method, params, model::share::Actor::Internal, None).await
}

/// Dispatch one creation, relaying progress while retaining ownership of its final response.
/// A disconnected observer does not cancel the admitted creation or its cleanup.
/// # Errors
/// Returns the same dispatch and decoding failures as [`execute`].
pub(crate) async fn execute_observed(
    state: &Shared,
    method: Method,
    params: Value,
    actor: model::share::Actor,
    observer: Option<(Outbound, usize)>,
) -> Result<Value, ErrorCode> {
    let (outbound, mut receiver) = Outbound::new();
    let _lifetime = OutputLifetime(outbound.clone());
    let id = uuid::Uuid::new_v4().to_string();
    let request = Payload {
        id: id.clone(),
        params,
    };
    let mut subscriptions = ConnectionSubscriptions::default();
    let dispatch = super::dispatch::request(
        method,
        Context {
            actor,
            request,
            runtime: state.runtime.clone(),
            outbound: outbound.clone(),
            available_subscriptions: observer.as_ref().map_or(0, |(_, available)| *available),
        },
        state,
        &mut subscriptions,
    );
    let receive = receive(
        &mut receiver,
        &id,
        observer.as_ref().map(|(outbound, _)| outbound),
    );
    tokio::pin!(dispatch, receive);
    tokio::select! {
        result = &mut receive => result,
        result = &mut dispatch => {
            result.map_err(|_| ErrorCode::ResourceExhausted)?;
            receive.await
        }
    }
}

/// Relay creation events independently of the connection's lifetime and retain its result.
async fn receive(
    receiver: &mut mpsc::Receiver<Queued>,
    id: &str,
    observer: Option<&Outbound>,
) -> Result<Value, ErrorCode> {
    while let Some(queued) = receiver.recv().await {
        let Frame::Text(text) = &queued.message else {
            continue;
        };
        let message: ServerMessage =
            serde_json::from_str(text).map_err(|_| ErrorCode::InvalidMessage)?;
        match message {
            ServerMessage::Response { request_id, result } if request_id == id => {
                return Ok(result);
            }
            ServerMessage::Error {
                request_id, code, ..
            } if request_id.as_deref() == Some(id) => return Err(code),
            message => {
                if let Some(observer) = observer {
                    let _ = observer.send(&message);
                }
            }
        }
    }
    Err(ErrorCode::ResourceExhausted)
}

struct OutputLifetime(Outbound);

impl Drop for OutputLifetime {
    fn drop(&mut self) {
        self.0.failure().cancel();
    }
}

#[cfg(test)]
mod tests;
