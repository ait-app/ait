//! Physical connection ownership for browser-host subscriptions.

/// Client methods implemented by this component; consumed by capability discovery.
pub(crate) const METHODS: &[MethodSpec] = &[
    MethodSpec::request("browser.host.register.request").write(GuestTarget::HostOperator),
    MethodSpec::response("browser.automation.execute.response").write(GuestTarget::HostOperator),
];

use crate::broker::{Broker, Registration};
use model::methods::{GuestTarget, MethodSpec};
use model::{ErrorCode, outbound::Outbound};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// Host leases released on explicit subscription release or physical disconnect.
#[derive(Debug, Default)]
pub struct Connection {
    hosts: BTreeMap<String, Registration>,
    pub(crate) tunnels: crate::tunnel::Tunnels,
}
impl Connection {
    /// Number of occupied connection subscription slots.
    #[must_use]
    pub fn len(&self) -> usize {
        self.hosts.len() + self.tunnels.len()
    }
    /// Whether this connection owns no browser registrations.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    /// Release only registrations owned by this connection.
    pub fn release(&mut self, id: &str) {
        self.hosts.remove(id);
        self.tunnels.release(id);
    }
    /// Register a host and return its subscription identity.
    /// # Errors
    /// Returns validation or broker capacity errors before publishing a lease.
    pub(crate) fn register(
        &mut self,
        broker: &Broker,
        params: Value,
        outbound: Outbound,
    ) -> Result<Value, ErrorCode> {
        let request = serde_json::from_value(params).map_err(|_| ErrorCode::InvalidMessage)?;
        let lease = broker.register(request, outbound)?;
        let id = lease.id().to_owned();
        self.hosts.insert(id.clone(), lease);
        Ok(json!({"subscriptionId":id}))
    }
    /// Route a callback using only this connection's registration identities.
    pub fn receive(&self, broker: &Broker, id: &str, params: Value) {
        let owners: BTreeSet<_> = self.hosts.keys().map(String::as_str).collect();
        let _ = broker.receive(id, params, &owners);
    }
}
