//! Host publication ports. Authentication, transport and durable storage remain adapters.

use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::watch;
use uuid::Uuid;

/// Publication authority. A different center or node session must never receive old queued data.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Scope {
    /// Canonical authenticated center origin, without credentials.
    pub center: String,
    /// Session from the accepted serve grant.
    pub node_session_id: Uuid,
}

/// Discovered center capabilities, retained across temporary physical disconnections.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LinkState {
    /// Current publication authority; absent after explicit stop or authorization rejection.
    pub scope: Option<Scope>,
    /// Whether calls can currently be sent.
    pub online: bool,
    /// Current logical link, used to republish snapshots after a fresh link.
    pub link: Option<Uuid>,
    /// Methods advertised by the latest welcome; empty for legacy centers.
    pub methods: Vec<String>,
    /// The account this Host belongs to, from the latest welcome. A center that names it also
    /// accepts who caused an event in `hub.events.publish`; older centers leave it absent.
    pub account: Option<Uuid>,
}

impl LinkState {
    /// Whether the authenticated center advertises `method`, even while reconnecting.
    #[must_use]
    pub fn supports(&self, method: &str) -> bool {
        self.scope.is_some() && self.methods.iter().any(|available| available == method)
    }
}

/// Safe center call failures; never include request bodies or provider credentials.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum CallError {
    /// No matching online link, or the call lost its logical link before a reply.
    #[error("center link unavailable")]
    Unavailable,
    /// The center did not advertise this method.
    #[error("center method unsupported")]
    Unsupported,
    /// Bounded call admission is full.
    #[error("center call capacity reached")]
    Capacity,
    /// An invalid reply or oversized request was encountered.
    #[error("invalid center call or reply")]
    Protocol,
    /// A business error code, without the center's free-form error message.
    #[error("center rejected publication: {0}")]
    Rejected(String),
}

/// A serve link adapter, independent of local business RPC connections.
#[async_trait::async_trait]
pub trait Center: fmt::Debug + Send + Sync {
    /// Observe authority, physical connection and discovered capability changes.
    fn state(&self) -> watch::Receiver<LinkState>;

    /// Call `method` only under `scope`, returning the result or a classified failure.
    /// Completion requires a business reply, never just a transport acknowledgement.
    /// Pending calls survive physical resume; a new logical link requires an idempotent retry.
    async fn call(
        &self,
        scope: Scope,
        method: &'static str,
        params: Value,
    ) -> Result<Value, CallError>;

    /// Observe center-initiated outcomes of this Host's published shares.
    /// Adapters without share support never produce one.
    fn share_status(&self) -> watch::Receiver<Option<crate::share::Outcome>> {
        watch::channel(None).1
    }
}

/// Remembers who each Agent's turn is owed to, so the Host can name them on the turn's events.
pub trait TurnSenders: fmt::Debug + Send + Sync {
    /// Who submitted the input `agent` last admitted into a turn: the `sender` the API layer
    /// recorded for it. `None` when nobody was recorded, or nothing is remembered.
    fn turn_sender(&self, agent: &str) -> Option<Value>;
}

/// Host-owned post-commit observer, invoked before connection focus or subscription filtering.
pub trait EventPublisher: fmt::Debug + Send + Sync {
    /// Offer an immutable committed event without blocking on network I/O.
    /// Return true only when the center route owns this event's native notification;
    /// local native push must then be suppressed. Ordinary client observers still receive state.
    fn publish(&self, method: &str, params: &Value) -> bool;
}

/// Safe publication journal failures.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("Host publication journal unavailable or invalid")]
pub struct StoreError;

/// Blocking atomic storage for the daemon-owned publication journal schema.
pub trait OutboxStore: fmt::Debug + Send + Sync {
    /// Read a bounded journal; missing storage returns null.
    /// # Errors
    /// Returns a safe I/O or malformed-document error without modifying existing storage.
    fn load(&self) -> Result<Value, StoreError>;
    /// Atomically replace the journal with JSON-encoded `document` bytes before acknowledging
    /// an enqueue or removal; callers encode once so they can bound the size they commit.
    /// # Errors
    /// Returns a safe I/O or oversized-document error; the previous committed document remains
    /// usable.
    fn save(&self, document: &[u8]) -> Result<(), StoreError>;
}

#[cfg(test)]
mod tests;
