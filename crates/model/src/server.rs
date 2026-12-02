//! Server connection envelopes, negotiation, identity and public transport metadata.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Single-connection negotiation identifiers.
pub mod single;

/// Maximum incoming JSON message size, including fragmented messages.
pub const MAX_MESSAGE_BYTES: usize = 1024 * 1024;
/// Maximum queued outgoing messages per connection.
pub(crate) const MAX_QUEUE_MESSAGES: usize = 256;
/// Maximum queued outgoing bytes per connection, including the active write.
pub const MAX_QUEUE_BYTES: usize = 4 * 1024 * 1024;
/// Maximum simultaneous upgraded connections.
pub const MAX_CONNECTIONS: usize = 64;

/// Baseline connection methods available before optional business services are installed.
pub const CAPABILITIES: &[&str] = &[
    "server.info",
    "connection.ping",
    "server.status.subscribe",
    "subscription.release.request",
];

/// Supported protocol version.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Version {
    /// Incompatible protocol generation.
    major: u16,
    /// Backward-compatible revision.
    minor: u16,
}

/// Current public protocol version.
pub const VERSION: Version = Version { major: 1, minor: 0 };

/// Admission state of the server process.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Lifecycle {
    /// New connections can be admitted.
    Ready,
    /// Shutdown has begun; new work is rejected.
    Draining,
}

/// Enforced public transport budgets.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Limits {
    /// Maximum incoming JSON message bytes.
    message_bytes: usize,
    /// Maximum queued outgoing messages.
    queue_messages: usize,
    /// Maximum queued outgoing bytes.
    queue_bytes: usize,
    /// Maximum simultaneous connections.
    connections: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            message_bytes: MAX_MESSAGE_BYTES,
            queue_messages: MAX_QUEUE_MESSAGES,
            queue_bytes: MAX_QUEUE_BYTES,
            connections: MAX_CONNECTIONS,
        }
    }
}

/// Non-secret server identity, registered methods, and implemented capabilities.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServerInfo {
    /// Stable UUID persisted in this server's data directory.
    pub server_id: String,
    /// Running software version, distinct from the wire protocol; absent on older servers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// UUID generated for this process start.
    pub instance_id: String,
    /// Actual bound socket address.
    pub listen: String,
    /// Current admission state.
    pub lifecycle: Lifecycle,
    /// Public wire version.
    pub protocol: Version,
    /// Methods admitted for negotiation, including explicit placeholders.
    pub capabilities: Vec<String>,
    /// Methods with real implementations installed by the host.
    #[serde(default)]
    pub implemented_capabilities: Vec<String>,
    /// Optional behaviors within existing methods, separate from method admission.
    /// An absent or empty list describes older servers without these extensions.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub features: Vec<String>,
    /// Enforced transport budgets.
    pub limits: Limits,
}

/// Safe, stable machine-readable error codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    /// Bot, channel, conversation or receipt does not exist in the requested scope.
    BotNotFound,
    /// Bot ownership, lifecycle or active conversation conflicts with this operation.
    BotConflict,
    /// Local Bot persistence or channel I/O failed.
    BotIo,
    /// Relay control belongs to the unattended device manager.
    RelayManaged,
    /// Schedule request validation, persistence or execution failed.
    ScheduleRequestFailed,
    /// Schedule target changes are blocked until the current occurrence finishes.
    ScheduleRunning,
    /// The graphical host could not establish the requested desktop session.
    DesktopUnavailable,
    /// The graphical host declined to share its screen or accept input.
    DesktopDenied,
    /// Speech backend configuration, processing or I/O failed.
    SpeechIo,
    /// Terminal native process or screen I/O failed.
    TerminalIo,
    /// Terminal no longer exists.
    TerminalNotFound,
    /// Invalid JSON, envelope, parameter, or message order.
    InvalidMessage,
    /// The requested working directory is missing, inaccessible, or not a directory.
    WorkingDirectoryUnavailable,
    /// The offered protocol range cannot be served.
    IncompatibleVersion,
    /// A required or unnegotiated capability cannot be used.
    UnsupportedCapability,
    /// No such canonical method is registered.
    MethodNotFound,
    /// The method is registered, but its behavior is awaiting implementation.
    NotImplemented,
    /// A subscription does not belong to this physical connection.
    SubscriptionNotFound,
    /// A bounded resource is exhausted.
    ResourceExhausted,
    /// New work is no longer accepted.
    ServerDraining,
    /// This is not a supported independent database schema.
    UnsupportedFormat,
    /// A durable key was reused for different parameters.
    IdempotencyConflict,
    /// Project storage, filesystem, or Git failed.
    ProjectIo,
    /// No Agent has this ID.
    AgentNotFound,
    /// No immutable Agent revision has this number.
    AgentRevisionNotFound,
    /// The current Agent revision differs from the expected revision.
    AgentRevisionConflict,
    /// The explicit default changed since the caller read it.
    AgentDefaultConflict,
    /// A disabled Agent cannot be selected.
    AgentDisabled,
    /// A default must be deselected before it is disabled.
    AgentIsDefault,
    /// A transient catalog transaction lock is held.
    CatalogBusy,
    /// Agent storage failed.
    AgentIo,
    /// A workspace record does not exist.
    WorkspaceNotFound,
    /// Project or workspace registry storage failed.
    RegistryIo,
    /// Persisted daemon configuration is invalid.
    DaemonConfigInvalid,
    /// Daemon configuration or runtime I/O failed.
    DaemonIo,
    /// Normalized workspace label name is empty.
    LabelNameEmpty,
    /// No workspace label has the requested name.
    LabelNotFound,
    /// Another workspace label already owns the requested name.
    LabelNameTaken,
    /// A compound label/catalog write has an uncertain durable outcome.
    WorkspaceLabelStorageUncertain,
    /// The connection's scope does not admit this operation; the target is not disclosed.
    Forbidden,
}

impl ErrorCode {
    /// Safe explanation without paths, database diagnostics, or credentials.
    #[must_use]
    pub fn message(self) -> &'static str {
        match self {
            Self::BotNotFound => "Bot resource was not found",
            Self::BotConflict => "Bot resource conflicts with this operation",
            Self::BotIo => "Bot I/O failed; inspect its durable receipt before retrying",
            Self::ScheduleRequestFailed => "Schedule request failed",
            Self::ScheduleRunning => {
                "This schedule is running. Wait for the current run to finish before editing it."
            }
            Self::DesktopUnavailable => "Remote desktop host is unavailable or approval timed out",
            Self::DesktopDenied => "The desktop sharing request was declined on the host",
            Self::SpeechIo => "Speech processing failed",
            Self::TerminalIo => "Terminal I/O failed",
            Self::TerminalNotFound => "Terminal not found",
            Self::InvalidMessage => "Invalid message or parameters",
            Self::WorkingDirectoryUnavailable => {
                "The session's working directory is unavailable. Restore it on the host and retry."
            }
            Self::IncompatibleVersion => "Incompatible protocol version",
            Self::UnsupportedCapability => "Capability was not negotiated",
            Self::MethodNotFound => "Unknown method",
            Self::RelayManaged => "Relay is controlled by the unattended device manager",
            Self::NotImplemented => "Method is not implemented yet",
            Self::SubscriptionNotFound => "Unknown connection subscription",
            Self::ResourceExhausted => "Resource budget exhausted",
            Self::ServerDraining => "Server is draining",
            Self::UnsupportedFormat => "Unsupported independent database format",
            Self::IdempotencyConflict => "Key was already used with different parameters",
            Self::ProjectIo => "Project I/O failed; retry with the same key",
            Self::AgentNotFound => "Agent was not found",
            Self::AgentRevisionNotFound => "Agent revision does not exist",
            Self::AgentRevisionConflict => "Agent revision has changed",
            Self::AgentDefaultConflict => "Default Agent selection has changed",
            Self::AgentDisabled => "Agent is disabled",
            Self::AgentIsDefault => "Deselect the default Agent before disabling it",
            Self::CatalogBusy => "Catalog is busy",
            Self::AgentIo => "Agent operation failed; check the current state before retrying",
            Self::WorkspaceNotFound => "Workspace is not registered",
            Self::RegistryIo => "Project or workspace registry I/O failed",
            Self::DaemonConfigInvalid => "Daemon configuration is invalid",
            Self::DaemonIo => "Daemon configuration or runtime I/O failed",
            Self::LabelNameEmpty => "Workspace label name cannot be empty",
            Self::LabelNotFound => "Workspace label was not found",
            Self::LabelNameTaken => "A workspace label with that name already exists",
            Self::WorkspaceLabelStorageUncertain => {
                "Workspace label storage outcome is uncertain; restart before retrying"
            }
            Self::Forbidden => "Operation is not permitted on this connection",
        }
    }

    /// Whether the unchanged request may succeed after a transient condition clears.
    #[must_use]
    pub fn retryable(self) -> bool {
        matches!(
            self,
            Self::BotIo
                | Self::ResourceExhausted
                | Self::ServerDraining
                | Self::ProjectIo
                | Self::CatalogBusy
                | Self::AgentIo
                | Self::RegistryIo
                | Self::DaemonIo
                | Self::WorkspaceLabelStorageUncertain
        )
    }
}

/// Messages sent by the server.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMessage {
    /// Successful hello, with a fresh physical connection ID.
    ServerInfo {
        /// Server identity, lifecycle, and supported features.
        info: ServerInfo,
        /// Physical connection identity, independent of `client_id`.
        connection_id: String,
        /// Capabilities negotiated on this connection.
        negotiated_capabilities: Vec<String>,
    },
    /// Successful RPC response.
    Response {
        /// Echoed correlation identifier.
        request_id: String,
        /// Method-specific response value.
        result: Value,
    },
    /// Safe protocol error without credentials or internal diagnostics.
    Error {
        /// Correlation identifier, absent before a valid request.
        request_id: Option<String>,
        /// Stable error code.
        code: ErrorCode,
        /// Safe explanation derived solely from the code.
        #[serde(default)]
        message: String,
        /// Retry transient errors with the original durable key.
        #[serde(default)]
        retryable: bool,
    },
    /// Ephemeral connection-owned server lifecycle notification; not a durable event stream.
    Status {
        /// Subscription ID created on this physical connection.
        subscription_id: String,
        /// Current admission state.
        lifecycle: Lifecycle,
    },
    /// Ephemeral method-tagged event owned by a connection subscription.
    Event {
        /// Canonical event method.
        method: String,
        /// Method-specific payload.
        params: Value,
    },
}

/// Client's acceptable minor-version interval for one major version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct VersionOffer {
    /// Required major version.
    major: u16,
    /// Lowest acceptable minor version.
    min_minor: u16,
    /// Highest acceptable minor version.
    max_minor: u16,
}

/// First application message on every physical connection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hello {
    /// Version interval to negotiate.
    protocol: VersionOffer,
    /// Diagnostic label only; never an authenticated identity.
    pub client_id: String,
    /// Optional capabilities the client understands.
    #[serde(default)]
    capabilities: Vec<String>,
    /// Capabilities without which the client cannot operate.
    #[serde(default)]
    required_capabilities: Vec<String>,
}

impl Hello {
    /// Whether the client requires the single-connection workers.
    ///
    /// This selects a requested mode only; `negotiate_available` must still accept the offer.
    #[must_use]
    pub fn requires_single_connection(&self) -> bool {
        self.required_capabilities
            .iter()
            .any(|name| name == single::CAPABILITY)
    }

    /// Negotiate against capabilities actually installed by the composition root.
    ///
    /// # Errors
    /// Rejects malformed offers, incompatible versions, and missing required capabilities.
    pub fn negotiate_available(&self, available: &[String]) -> Result<Vec<String>, ErrorCode> {
        let single = self.requires_single_connection()
            && available.iter().any(|name| name == single::CAPABILITY);
        let limit = if single { single::MAX_CAPABILITIES } else { 64 };
        if !valid_id(&self.client_id)
            || self.capabilities.len() > limit
            || self.required_capabilities.len() > limit
            || (single
                && self
                    .capabilities
                    .iter()
                    .chain(&self.required_capabilities)
                    .collect::<std::collections::BTreeSet<_>>()
                    .len()
                    > single::MAX_CAPABILITIES)
            || self
                .capabilities
                .iter()
                .chain(&self.required_capabilities)
                .any(|s| !valid_id(s))
        {
            return Err(ErrorCode::InvalidMessage);
        }
        if self.protocol.major != VERSION.major
            || self.protocol.min_minor > self.protocol.max_minor
            || self.protocol.min_minor > VERSION.minor
        {
            return Err(ErrorCode::IncompatibleVersion);
        }
        if self
            .required_capabilities
            .iter()
            .any(|s| !available.contains(s))
        {
            return Err(ErrorCode::UnsupportedCapability);
        }
        Ok(available
            .iter()
            .filter(|cap| {
                self.capabilities
                    .iter()
                    .chain(&self.required_capabilities)
                    .any(|s| s == *cap)
            })
            .cloned()
            .collect())
    }
}

/// Messages accepted from an authenticated client.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientMessage {
    /// Negotiate a new connection before sending requests.
    Hello(Hello),
    /// One connection-local RPC; this is not a durable idempotency key.
    Request {
        /// Correlation identifier, at most 128 bytes.
        request_id: String,
        /// Method name.
        method: String,
        /// Method-specific parameters.
        #[serde(default)]
        params: Value,
    },
    /// Uncorrelated client notification using a canonical event method.
    Event {
        /// Event method name.
        method: String,
        /// Method-specific event payload.
        #[serde(default)]
        params: Value,
    },
    /// Reply to a server-initiated operation using a canonical response method.
    Response {
        /// Optional original server request identifier.
        #[serde(default)]
        request_id: Option<String>,
        /// Response method name.
        method: String,
        /// Method-specific response payload.
        #[serde(default)]
        params: Value,
    },
}

/// Validate a bounded, nonempty correlation or diagnostic identifier.
#[must_use]
pub fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 128 && !value.chars().any(char::is_control)
}

/// Release a server-assigned connection subscription.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionReleaseRequest {
    /// Connection-local subscription identity.
    pub subscription_id: String,
}

/// Idempotent subscription release response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionReleaseResult {
    /// Requested connection-local subscription identity.
    pub subscription_id: String,
}

#[cfg(test)]
mod tests;
