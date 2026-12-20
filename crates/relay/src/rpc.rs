//! The retired Relay control methods. Clients, old ones included, still call
//! `relay.status.request` for the daemon's identity and management state, so
//! the methods stay negotiable; the control connection itself is gone and its
//! status is always offline.

use model::methods::{Method, MethodSpec};
use model::outbound::QueueError;
use model::{Context, ErrorCode};
use serde_json::{Value, json};

use crate::{Connector, Status};

/// Relay request names and directions for host negotiation and envelope validation.
///
/// Clients stopped proposing `relay.start.request` and `relay.stop.request`;
/// they stay here only for released clients whose online-service flag still
/// requires all three. Remove every retired Relay control method in 0.4.0,
/// together with the `relay.stop` takeover in `api`'s dispatch.
pub const METHODS: &[MethodSpec] = &[
    MethodSpec::request("relay.status.request"),
    MethodSpec::request("relay.start.request"),
    MethodSpec::request("relay.stop.request"),
];

/// Handle an admitted relay request. `relay.start.request` never starts a
/// connection: a managed host refuses it as `relay_managed`, any other as
/// `not_implemented`; `relay.stop.request` has nothing left to stop.
///
/// # Arguments
/// * `method` - The request's method, positioned after `relay`.
/// * `context` - Negotiated, authenticated request payload.
/// * `connector` - The host-owned connector shared with other control transports.
/// * `management` - Optional non-secret host ownership status; managed hosts reject external control.
/// # Returns
/// Delivers the public connector status and its runtime identity once, consuming the request.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub fn request(
    method: &Method,
    context: Context,
    connector: &Connector,
    management: Option<Value>,
) -> Result<(), QueueError> {
    let result = execute(method, connector, management);
    context.respond(result)
}

fn execute(
    method: &Method,
    connector: &Connector,
    management: Option<Value>,
) -> Result<Value, ErrorCode> {
    let operation = method.split();
    if management
        .as_ref()
        .is_some_and(|status| status["mode"] == "managed")
        && matches!(operation, ("start" | "stop", ""))
    {
        return Err(ErrorCode::RelayManaged);
    }
    match operation {
        ("start", "") => return Err(ErrorCode::NotImplemented),
        ("stop" | "status", "") => {}
        _ => return Err(ErrorCode::MethodNotFound),
    }
    Ok(json!({
        "serverId": connector.local.server_id,
        "instanceId": connector.local.instance_id,
        "platform": std::env::consts::OS,
        "status": Status::default(),
        "management": management.unwrap_or_else(|| json!({"mode":"external"})),
    }))
}

#[cfg(test)]
mod tests;
