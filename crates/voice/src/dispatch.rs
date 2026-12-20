//! Speech request entry point; the API owns only physical transport and negotiation.

use std::sync::Arc;

use model::methods::Method;
use model::outbound::QueueError;
use model::{Context, ErrorCode, Runtime};

use crate::{connection::Connection, service::Speech};

/// Concrete services and shared runtime used by speech request and event handlers.
#[derive(Debug)]
pub struct State {
    /// Common server task/admission resources.
    pub runtime: Arc<Runtime>,
    /// Optional installed speech service; its backend configuration may independently be disabled.
    pub speech: Option<Speech>,
}

/// Dispatch a request routed to this crate by its `voice` namespace.
///
/// # Arguments
/// * `method` - The request's method, split on entry, positioned after its namespace.
/// * `context` - Request payload whose namespace belongs to this crate.
/// * `state` - Installed services and resources used to execute the request.
/// * `connection` - Connection-owned subscriptions and streams for this capability.
///
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
/// Business errors are delivered in the correlated response.
pub async fn dispatch(
    method: Method,
    mut context: Context,
    state: &State,
    connection: &mut Connection,
) -> Result<(), QueueError> {
    let (abort, stopped) = match method.path() {
        "abort" => (true, true),
        "mode.set" => (false, context.request.params["enabled"] == false),
        _ => (false, false),
    };
    let native_stopped = abort && connection.has_native_voice();
    let result = match &state.speech {
        Some(speech) if !state.runtime.cancellation.is_cancelled() => connection
            .request(
                method.as_str(),
                std::mem::take(&mut context.request.params),
                speech,
            )
            .await
            .map_err(Into::into),
        Some(_) => Err(ErrorCode::ServerDraining),
        None => Err(ErrorCode::UnsupportedCapability),
    };
    let notify = stopped && result.is_ok();
    context.outbound.respond(context.request.id, result)?;
    if notify && native_stopped {
        context.outbound.send(&model::ServerMessage::Event {
            method: "voice.session.closed".to_owned(),
            params: serde_json::json!({}),
        })?;
    }
    if notify {
        context.outbound.send(&model::ServerMessage::Event {
            method: "voice.input.state".to_owned(),
            params: serde_json::json!({"isSpeaking":false}),
        })?;
    }
    Ok(())
}
