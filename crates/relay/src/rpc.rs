//! The retired Relay control methods. Clients, old ones included, still call
//! `relay.status.request` for the daemon's identity and management state, so
//! the methods stay negotiable; the control connection itself is gone and its
//! status is always offline.

use model::methods::{MethodSpec, namespace};
use model::outbound::QueueError;
use model::{Context, ErrorCode};
use serde_json::{Value, json};

use crate::{Connector, Status};

/// Relay request names and directions for host negotiation and envelope validation.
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
/// * `context` - Negotiated, authenticated request routed here by its `relay` namespace.
/// * `connector` - The host-owned connector shared with other control transports.
/// * `management` - Optional non-secret host ownership status; managed hosts reject external control.
/// # Returns
/// Delivers the public connector status and its runtime identity once, consuming the request.
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub fn request(
    context: Context<'_>,
    connector: &Connector,
    management: Option<Value>,
) -> Result<(), QueueError> {
    let result = execute(&context.request, connector, management);
    context.respond(result)
}

fn execute(
    request: &model::Request,
    connector: &Connector,
    management: Option<Value>,
) -> Result<Value, ErrorCode> {
    if management
        .as_ref()
        .is_some_and(|status| status["mode"] == "managed")
        && matches!(namespace(&request.method).1, "start" | "stop")
    {
        return Err(ErrorCode::RelayManaged);
    }
    match namespace(&request.method) {
        ("relay", "start") => return Err(ErrorCode::NotImplemented),
        ("relay", "stop" | "status") => {}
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
