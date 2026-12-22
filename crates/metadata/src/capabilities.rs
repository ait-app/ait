//! Connection and metadata service method declarations.

use model::methods::{GuestTarget, MethodSpec};

const CONNECTION_METHODS: &[MethodSpec] = &[
    MethodSpec::request("server.info").connect(GuestTarget::Handshake),
    MethodSpec::request("connection.ping").connect(GuestTarget::Handshake),
    MethodSpec::request("server.status.subscribe").read(GuestTarget::Open),
    MethodSpec::request("subscription.release.request").read(GuestTarget::Open),
    MethodSpec::request("editor.available.list.request").read(GuestTarget::HostOperator),
    MethodSpec::request("editor.open.request").write(GuestTarget::HostOperator),
    MethodSpec::event("session.heartbeat"),
    MethodSpec::request("session.events.set_subscription.request").read(GuestTarget::HostOperator),
    MethodSpec::request("creation.subscribe.request").read(GuestTarget::HostOperator),
];

/// Return the connection methods that are separate from the metadata business methods.
/// # Returns
/// Static names and message directions for host negotiation and envelope validation.
pub fn connection_methods() -> impl Iterator<Item = MethodSpec> {
    CONNECTION_METHODS.iter().copied()
}

/// Return every metadata business method for negotiation and envelope validation.
/// # Returns
/// Static names and message directions, independent of host installation or backend availability.
pub fn implemented_methods() -> impl Iterator<Item = MethodSpec> {
    [
        crate::push::connection::METHODS,
        crate::directory::rpc::directory::METHODS,
        crate::directory::rpc::directory::PROJECT_CONFIG_METHODS,
        crate::directory::rpc::directory::PROJECT_ICON_METHODS,
        crate::daemon::connection::METHODS,
        crate::labels::rpc::METHODS,
        crate::notepad::rpc::METHODS,
        crate::automation::rpc::METHODS,
        crate::directory::rpc::workspace_state::METHODS,
        crate::worktrees::rpc::worktrees::METHODS,
        crate::worktrees::rpc::workspace_recovery::METHODS,
        crate::worktrees::rpc::storage::METHODS,
        crate::directory::rpc::github_projects::METHODS,
    ]
    .into_iter()
    .flat_map(|methods| methods.iter().copied())
}

#[cfg(test)]
mod tests;
