//! Shared method metadata declared by capability components.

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
    /// No guest grant may authorize this method.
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
}

impl MethodSpec {
    /// Declare a guest-readable method, still subject to scope checks.
    #[must_use]
    pub const fn read(mut self) -> Self {
        self.action = Action::Read;
        self
    }

    /// Declare a modifying method, still subject to ownership checks.
    #[must_use]
    pub const fn write(mut self) -> Self {
        self.action = Action::Write;
        self
    }

    /// Declare a connection management method available with either grant.
    #[must_use]
    pub const fn connect(mut self) -> Self {
        self.action = Action::Connect;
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
        }
    }
}

#[cfg(test)]
mod tests;
