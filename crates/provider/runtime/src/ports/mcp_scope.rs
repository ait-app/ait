//! Scoped Ait MCP credentials chosen when a native session opens.
//!
//! The registry is owned by the Bot domain; Provider only asks for a decision and revokes the
//! credential when the session it was issued for ends.

use std::collections::BTreeMap;

use secrecy::SecretString;
use serde_json::Value;

/// Agent facts read from a registration or persisted record when opening its native session.
#[derive(Debug, Clone, Copy)]
pub struct McpSubject<'a> {
    /// Identity of the Agent whose session is being opened.
    pub agent_id: &'a str,
    /// Whether the Agent is a hidden internal Agent.
    pub internal: bool,
    /// Opaque internal owner, such as a Bot `AgentOwner`.
    pub owner: Option<&'a Value>,
    /// Agent labels, including the reserved Bot scope label.
    pub labels: &'a BTreeMap<String, String>,
}

/// Credential decision for one native session opening.
#[derive(Debug)]
pub enum McpAccess {
    /// No scoped credential: the Agent's own token (ADR-1080) under the precedence rules of
    /// ADR-202.
    Unscoped,
    /// Scoped credential; `bot_session` sessions ignore `injectIntoAgents`.
    Scoped {
        /// Bearer credential, valid only in daemon memory until released or superseded.
        token: SecretString,
        /// Whether the credential belongs to a Bot's own hidden Agent.
        bot_session: bool,
        /// Whether the credential belongs to an Agent working on a Bot ticket, whose report
        /// tool adapters with additive pre-approval run without asking.
        worker: bool,
    },
    /// Single-Agent writer. Disable configured and inherited MCP servers for the session.
    Conversation,
    /// Inject no `ait` server and remove any configured `ait` entry.
    Denied,
}

/// Current permission to send text through a single-Agent share.
pub trait AgentShares: std::fmt::Debug + Send + Sync {
    /// Check one authenticated grant, or whether any writer exists at session launch.
    fn writable(&self, agent: &str, grant: Option<model::share::VisitorGrant>) -> bool;
}

/// Issues and revokes scoped Ait MCP credentials for native sessions.
pub trait McpScopes: std::fmt::Debug + Send + Sync {
    /// Recheck the exact single-Agent share immediately before dispatching a guest prompt.
    fn admits_writer(&self, _agent: &str, _grant: model::share::VisitorGrant) -> bool {
        false
    }

    /// Decide the credential for a session opening; a new credential supersedes the
    /// previous one issued for the same Agent.
    fn access(&self, subject: &McpSubject<'_>) -> McpAccess;
    /// Revoke the credential issued for `agent_id`, if any; idempotent.
    fn release(&self, agent_id: &str);
}
