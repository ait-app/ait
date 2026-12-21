//! Connection-owned request integration.
/// Client methods implemented by this component; consumed by capability discovery.
pub(crate) const METHODS: &[MethodSpec] = &[
    MethodSpec::request("daemon.get_status.request").read(GuestTarget::Legacy),
    MethodSpec::request("daemon.host_stats.request").read(GuestTarget::Legacy),
    MethodSpec::request("daemon.config.reload.request").write(GuestTarget::Legacy),
    MethodSpec::request("daemon.update.request").admin(GuestTarget::Legacy),
    MethodSpec::request("diagnostics.request").read(GuestTarget::Legacy),
    MethodSpec::request("daemon.config.get.request").read(GuestTarget::Legacy),
    MethodSpec::request("daemon.config.set.request").write(GuestTarget::Legacy),
    MethodSpec::request("server.restart.request").admin(GuestTarget::Legacy),
    MethodSpec::request("server.shutdown.request").admin(GuestTarget::Legacy),
];

use model::ErrorCode;
use model::methods::{GuestTarget, Method, MethodSpec};
use serde_json::Value;

use crate::daemon::rpc;
use crate::dispatch::State as Shared;

/// Execute a daemon or server lifecycle request; `method` has nothing consumed.
///
/// # Errors
/// Returns lifecycle validation, missing-service, daemon or configuration failures.
pub(crate) async fn dispatch(
    method: Method,
    params: Value,
    state: &Shared,
) -> Result<Value, ErrorCode> {
    if let Some(request) = rpc::lifecycle(&method, &params)? {
        state.request_lifecycle(request.intent);
        return Ok(request.value);
    }
    if method.split() == ("daemon", "host_stats") {
        let daemon = &state.daemon;
        rpc::validate_host_stats(&params)?;
        daemon.refresh_host_stats(&state.runtime);
        return Ok(rpc::execute(daemon, &method, params)?.value);
    }
    let events = state.session_events.clone();
    state
        .run_shared(
            Some(state.daemon.clone()),
            ErrorCode::DaemonIo,
            move |daemon| {
                let executed = rpc::execute(daemon, &method, params)?;
                if let Some(config) = executed.changed_config {
                    events.publish(
                        domain::session::protocol::SessionEventKind::DaemonConfig,
                        &serde_json::json!({"status":"daemon_config_changed","config":config}),
                    );
                }
                Ok(executed.value)
            },
        )
        .await
}
