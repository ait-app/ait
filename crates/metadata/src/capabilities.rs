//! Connection method declarations and metadata service installation.

use model::methods::{GuestTarget, MethodSpec};

const CONNECTION_METHODS: &[MethodSpec] = &[
    MethodSpec::request("server.info").connect(GuestTarget::Handshake),
    MethodSpec::request("connection.ping").connect(GuestTarget::Handshake),
    MethodSpec::request("server.status.subscribe").read(GuestTarget::Open),
    MethodSpec::request("subscription.release.request").read(GuestTarget::Open),
    MethodSpec::request("editor.available.list.request").read(GuestTarget::Legacy),
    MethodSpec::request("editor.open.request").write(GuestTarget::Legacy),
    MethodSpec::event("session.heartbeat"),
    MethodSpec::request("session.events.set_subscription.request").read(GuestTarget::Legacy),
    MethodSpec::request("creation.subscribe.request").read(GuestTarget::Legacy),
];

/// Return the connection methods available independently of metadata service installation.
/// # Returns
/// Static names and message directions for host negotiation and envelope validation.
pub fn connection_methods() -> impl Iterator<Item = MethodSpec> {
    CONNECTION_METHODS.iter().copied()
}

/// Return every optional metadata service method for negotiation and envelope validation.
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
        crate::directory::rpc::github_projects::METHODS,
    ]
    .into_iter()
    .flat_map(|methods| methods.iter().copied())
}

/// Return the complete metadata service method set when its service is `installed`.
/// # Arguments
/// * `installed` - Whether the host provides this crate's optional business service.
/// # Returns
/// Every business method for a present service, or an empty iterator for an absent service.
/// Always available connection methods are returned separately by [`connection_methods`].
pub fn installed_methods(installed: bool) -> impl Iterator<Item = MethodSpec> {
    implemented_methods().filter(move |_| installed)
}

#[cfg(test)]
mod tests;
