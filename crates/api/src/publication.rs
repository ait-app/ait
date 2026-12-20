//! Shared machine authorization and complete disconnection over authenticated HTTP/RPC.

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use host_link::control::{Authorization, AuthorizationMode};
use model::methods::{Method, MethodSpec};
use model::outbound::QueueError;
use model::{Context, ErrorCode};
use serde_json::{Value, json};

use crate::{ApiError, Shared};

pub(super) const METHODS: &[MethodSpec] = &[
    MethodSpec::request("publication.status.request"),
    MethodSpec::request("publication.authorize.request"),
    MethodSpec::request("publication.stop.request"),
];

async fn status(state: &Shared) -> Value {
    json!({
        "serverId": state.info.server_id,
        "instanceId": state.info.instance_id,
        "platform": std::env::consts::OS,
        "management": state.relay_management(),
        "hub": {
            "status": state.relay.hub().status().await,
        },
        "relay": relay::Status::default(),
    })
}

pub(super) async fn http_status(State(state): State<std::sync::Arc<Shared>>) -> Json<Value> {
    Json(status(&state).await)
}

pub(super) async fn http_authorize(
    State(state): State<std::sync::Arc<Shared>>,
    input: Result<Json<Authorization>, axum::extract::rejection::JsonRejection>,
) -> Result<StatusCode, ApiError> {
    let Json(authorization) = input.map_err(|_| ApiError(StatusCode::BAD_REQUEST))?;
    let control = state
        .publication_control
        .as_ref()
        .ok_or(ApiError(StatusCode::CONFLICT))?;
    control
        .authorize(authorization, AuthorizationMode::Explicit)
        .await
        .map_err(http_error)?;
    Ok(StatusCode::ACCEPTED)
}

pub(super) async fn http_disconnect(
    State(state): State<std::sync::Arc<Shared>>,
) -> Result<StatusCode, ApiError> {
    let control = state
        .publication_control
        .as_ref()
        .ok_or(ApiError(StatusCode::CONFLICT))?;
    control.disconnect().await.map_err(http_error)?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) fn http_error(error: host_link::Error) -> ApiError {
    ApiError(classify(error).0)
}

/// The HTTP status and RPC code of one publication failure, so both routes agree on which
/// failures a retry can fix.
fn classify(error: host_link::Error) -> (StatusCode, ErrorCode) {
    match error {
        host_link::Error::Protocol => (StatusCode::BAD_REQUEST, ErrorCode::InvalidMessage),
        // A human must reauthorize, approve again or stop the other instance first.
        host_link::Error::Unauthorized | host_link::Error::Denied | host_link::Error::Conflict => {
            (StatusCode::CONFLICT, ErrorCode::Forbidden)
        }
        host_link::Error::Storage => (StatusCode::INTERNAL_SERVER_ERROR, ErrorCode::DaemonIo),
        host_link::Error::Unavailable
        | host_link::Error::AccessRejected
        | host_link::Error::SessionExpired
        | host_link::Error::Pending
        | host_link::Error::SlowDown => (StatusCode::SERVICE_UNAVAILABLE, ErrorCode::DaemonIo),
    }
}

/// Execute a publication request, or `relay.stop` while publication control is installed.
///
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn request(
    method: &Method,
    context: Context<'_>,
    state: &Shared,
) -> Result<(), QueueError> {
    let result = execute(method, &context.request, state).await;
    context.respond(result)
}

async fn execute(
    method: &Method,
    request: &model::Payload,
    state: &Shared,
) -> Result<Value, ErrorCode> {
    let control = state
        .publication_control
        .as_ref()
        .ok_or(ErrorCode::RelayManaged)?;
    let (root, path) = method.split();
    let result = match (root, path) {
        ("publication", "authorize") => {
            let authorization = serde_json::from_value(request.params["authorization"].clone())
                .map_err(|_| ErrorCode::InvalidMessage)?;
            let mode = request
                .params
                .get("mode")
                .map_or(Ok(AuthorizationMode::Explicit), |mode| {
                    serde_json::from_value(mode.clone()).map_err(|_| ErrorCode::InvalidMessage)
                })?;
            control.authorize(authorization, mode).await
        }
        ("publication" | "relay", "stop") => control.disconnect().await,
        ("publication", "status") => Ok(()),
        _ => return Err(ErrorCode::MethodNotFound),
    };
    result.map_err(|error| classify(error).1)?;
    if root == "relay" {
        return Ok(json!({
            "serverId": state.info.server_id,
            "instanceId": state.info.instance_id,
            "platform": std::env::consts::OS,
            "status": relay::Status::default(),
            "management": state.relay_management(),
        }));
    }
    Ok(status(state).await)
}

#[cfg(test)]
mod tests;
