//! Shared method metadata declared by capability components.

mod guest;

pub use guest::GuestTarget;

/// Split a method name into its namespace and the dotted path after it, so dispatchers route
/// segment by segment. The `.request` suffix of a correlated request is not part of the path.
///
/// # Arguments
/// * `method` - Canonical method name such as `checkout.diff.get.request` or `server.info`.
///
/// # Returns
/// The first segment and the remaining path, such as `("checkout", "diff.get")`.
#[must_use]
pub fn namespace(method: &str) -> (&str, &str) {
    split(method.strip_suffix(".request").unwrap_or(method))
}

/// Split a dotted method path at its first segment.
///
/// # Arguments
/// * `path` - Remaining path returned by [`namespace`] or an earlier `split`.
///
/// # Returns
/// The first segment and the remainder; the remainder is empty for the last segment.
#[must_use]
pub fn split(path: &str) -> (&str, &str) {
    path.split_once('.').unwrap_or((path, ""))
}

/// Direction and correlation behavior of an inbound method.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InboundKind {
    /// A correlated request that receives a response or protocol error.
    Request,
    /// An uncorrelated client event.
    Event,
    /// A client response to work initiated by the server.
    Response,
}

/// Guest authority necessary for a registered method. New methods are owner-only.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    /// Administrative operation outside configurable read and write grants.
    Admin,
    /// Observes resources without changing them.
    Read,
    /// Changes a resource or starts work.
    Write,
    /// Transport negotiation that discloses no shared content.
    Connect,
}

/// One component-owned method and its inbound message behavior.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MethodSpec {
    /// Ait method name accepted on the wire.
    pub name: &'static str,
    /// Inbound message behavior.
    pub kind: InboundKind,
    /// Minimum guest authority, independent of the resource scope.
    pub action: Action,
    /// Resource binding for guest projection and Cedar policy.
    pub target: GuestTarget,
}

impl MethodSpec {
    /// Declare a guest-readable method, still subject to scope checks.
    #[must_use]
    pub const fn read(mut self, target: GuestTarget) -> Self {
        self.target = target;
        self.action = Action::Read;
        self
    }

    /// Declare a modifying method, still subject to ownership checks.
    #[must_use]
    pub const fn write(mut self, target: GuestTarget) -> Self {
        self.target = target;
        self.action = Action::Write;
        self
    }

    /// Declare a connection management method available with either grant.
    #[must_use]
    pub const fn connect(mut self, target: GuestTarget) -> Self {
        self.target = target;
        self.action = Action::Connect;
        self
    }

    /// Declare an administrative action outside the configurable read and write rules.
    /// The target still sets the required scope.
    #[must_use]
    pub const fn admin(mut self, target: GuestTarget) -> Self {
        self.target = target;
        self.action = Action::Admin;
        self
    }

    /// Declare a correlated client request.
    ///
    /// # Arguments
    /// * `name` - Exact Ait wire method name.
    ///
    /// # Returns
    /// Static request metadata for the owning component.
    #[must_use]
    pub const fn request(name: &'static str) -> Self {
        Self {
            name,
            kind: InboundKind::Request,
            action: Action::Admin,
            target: GuestTarget::Owner,
        }
    }

    /// Declare an uncorrelated client event.
    ///
    /// # Arguments
    /// * `name` - Exact Ait wire method name.
    ///
    /// # Returns
    /// Static event metadata for the owning component.
    #[must_use]
    pub const fn event(name: &'static str) -> Self {
        Self {
            name,
            kind: InboundKind::Event,
            action: Action::Admin,
            target: GuestTarget::Owner,
        }
    }

    /// Declare a client response to work initiated by the server.
    ///
    /// # Arguments
    /// * `name` - Exact Ait wire method name.
    ///
    /// # Returns
    /// Static response metadata for the owning component.
    #[must_use]
    pub const fn response(name: &'static str) -> Self {
        Self {
            name,
            kind: InboundKind::Response,
            action: Action::Admin,
            target: GuestTarget::Owner,
        }
    }
}

#[cfg(test)]
mod tests;
