//! Shared method metadata declared by capability components.

mod guest;

pub use guest::GuestTarget;

/// A canonical method name split into dot-separated segments once, when its request enters the
/// system, and carried beside the request rather than inside it.
///
/// Dispatchers read the leading unconsumed segments, then hand [`Method::rest`] to the next level,
/// so each level only sees the part of the name it routes on. The `.request` suffix of a
/// correlated request is not a segment. [`Method::as_str`] always returns the full name.
///
/// # Examples
///
/// ```
/// use model::methods::Method;
///
/// let method = Method::from("checkout.diff.get.request");
/// assert_eq!(method.split(), ("checkout", "diff.get"));
/// let method = method.rest();
/// assert_eq!(method.split(), ("diff", "get"));
/// assert_eq!(method.as_str(), "checkout.diff.get.request");
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Method {
    name: String,
    /// Byte offset of the first segment no dispatcher has consumed yet.
    start: usize,
    /// End of the routable path: the name without its `.request` suffix.
    end: usize,
}

impl Method {
    /// Split `name` into segments; nothing is consumed yet.
    #[must_use]
    pub fn new(name: String) -> Self {
        let end = routable(&name).len();
        Self {
            name,
            start: 0,
            end,
        }
    }

    /// The full canonical name, independent of how many segments were consumed.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.name
    }

    /// Give up the segmentation and return the full canonical name.
    #[must_use]
    pub fn into_string(self) -> String {
        self.name
    }

    /// The unconsumed dotted path, such as `diff.get` after `checkout` was consumed.
    #[must_use]
    pub fn path(&self) -> &str {
        &self.name[self.start..self.end]
    }

    /// The first unconsumed segment and the path after it; the latter is empty for the last one.
    #[must_use]
    pub fn split(&self) -> (&str, &str) {
        split(self.path())
    }

    /// Consume the first unconsumed segment, leaving the rest for the next dispatcher.
    #[must_use]
    pub fn rest(mut self) -> Self {
        self.start = self
            .path()
            .find('.')
            .map_or(self.end, |dot| self.start + dot + 1);
        self
    }
}

impl From<String> for Method {
    fn from(name: String) -> Self {
        Self::new(name)
    }
}

impl From<&str> for Method {
    fn from(name: &str) -> Self {
        Self::new(name.to_owned())
    }
}

impl PartialEq<str> for Method {
    fn eq(&self, other: &str) -> bool {
        self.name == other
    }
}

impl PartialEq<&str> for Method {
    fn eq(&self, other: &&str) -> bool {
        self.name == *other
    }
}

impl std::fmt::Display for Method {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.name)
    }
}

/// The routable dotted path of a canonical method name: the name without its `.request` suffix.
///
/// Used where a full name arrives as a string, such as a host-internal command, and is then
/// matched segment by segment with [`split`] the same way [`Method::split`] matches it.
///
/// # Arguments
/// * `name` - Full canonical method name, such as `agent.get.request` or `internal.bot`.
///
/// # Returns
/// The name without `.request`, or the whole name when it has no such suffix.
///
/// # Examples
///
/// ```
/// use model::methods::routable;
///
/// assert_eq!(routable("agent.get.request"), "agent.get");
/// assert_eq!(routable("internal.bot"), "internal.bot");
/// ```
#[must_use]
pub fn routable(name: &str) -> &str {
    name.strip_suffix(".request").unwrap_or(name)
}

/// Split a dotted method path at its first segment.
///
/// # Arguments
/// * `path` - Remaining path returned by [`Method::split`] or an earlier `split`.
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
