//! Session-private MCP configuration, separate from durable Agent settings.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, OnceLock, Weak};

use domain::agent_runtime::StoredAgentConfig;
use model::storage::daemon_config::DaemonConfigStore;
use secrecy::{ExposeSecret, SecretString};
use serde_json::{Value, json};

use crate::ports::mcp_scope::{AgentShares, McpAccess, McpScopes, McpSubject};

pub mod tokens;

use tokens::{AgentToken, AgentTokens};

/// Label carrying the share identity of an Agent created by a guest session.
///
/// Such Agents never receive the daemon MCP, which reaches every Workspace on this Host.
pub const GUEST_SHARE_LABEL: &str = "ait.guest.share-id";

/// Label carrying the visiting account of an Agent created by a guest session.
pub const GUEST_USER_LABEL: &str = "ait.guest.user-id";

/// Name of the injected daemon MCP server in a session's `mcp_servers` and `tool_policy`.
pub(crate) const SERVER: &str = "ait";

/// Host-owned connection facts and mutable injection policy shared by execution lanes.
#[derive(Debug, Clone)]
pub struct AgentMcp {
    url: String,
    tokens: Arc<AgentTokens>,
    config: Arc<dyn DaemonConfigStore>,
    scopes: Option<Arc<dyn McpScopes>>,
    shares: Arc<OnceLock<Weak<dyn AgentShares>>>,
    requires_share_store: bool,
}

/// Session-lifetime MCP decision, re-applied to every effective config (launch, inputs, config
/// updates); never serialized or persisted.
#[derive(Debug)]
pub(crate) enum Binding {
    /// The Agent's own token, in force while this binding lives; an existing user `ait`
    /// entry wins (ADR-202).
    Unscoped {
        url: String,
        token: AgentToken,
        agent_id: String,
    },
    /// Scoped credential; always replaces any `ait` entry. `worker_tools` pre-approves the
    /// Bot ticket worker tools in the effective tool policy.
    Scoped {
        url: String,
        token: SecretString,
        agent_id: String,
        worker_tools: bool,
    },
    /// A writable single-Agent share. Never inherit the owner's local servers.
    Conversation,
    /// No daemon MCP; always removes any `ait` entry.
    Strip,
}

impl AgentMcp {
    /// Construct a connection for an assigned local listener and the registry its MCP route
    /// resolves Agent tokens from.
    /// Wildcard listeners use a loopback client address. Policy is read at session opening.
    #[must_use]
    pub fn new(
        address: SocketAddr,
        tokens: Arc<AgentTokens>,
        config: Arc<dyn DaemonConfigStore>,
    ) -> Self {
        let ip = match address.ip() {
            IpAddr::V4(ip) if ip.is_unspecified() => IpAddr::V4(Ipv4Addr::LOCALHOST),
            IpAddr::V6(ip) if ip.is_unspecified() => IpAddr::V6(Ipv6Addr::LOCALHOST),
            ip => ip,
        };
        Self {
            url: format!("http://{}/mcp/agents", SocketAddr::new(ip, address.port())),
            tokens,
            config,
            scopes: None,
            shares: Arc::default(),
            requires_share_store: false,
        }
    }

    /// Defer queue recovery and session credentials until the Host has loaded its grants.
    #[must_use]
    pub const fn require_share_store(mut self) -> Self {
        self.requires_share_store = true;
        self
    }

    pub(super) fn awaiting_share_store(&self) -> bool {
        self.requires_share_store && !self.shares().is_some_and(|book| book.loaded())
    }

    /// Attach the Host's live grant source to all execution lanes exactly once.
    pub(super) fn attach_shares(&self, shares: Weak<dyn AgentShares>) -> bool {
        self.shares.set(shares).is_ok()
    }

    /// Issue Bot-session and subtree credentials from `scopes` when sessions open.
    ///
    /// Single-Agent grants always take precedence.
    #[must_use]
    pub fn with_scopes(mut self, scopes: Arc<dyn McpScopes>) -> Self {
        self.scopes = Some(scopes);
        self
    }

    /// Decide the session's binding from the subject's credential and the current policy.
    ///
    /// `deliverable` is whether this session can receive the daemon MCP at all, and
    /// `additive_preapproval` whether its adapter's tool pre-approval is additive, so that a
    /// worker credential pre-approves the worker tools (ADR-274). `None` keeps the
    /// configuration unchanged: an unscoped session that is not deliverable, whose policy
    /// disables injection, or whose user configured an `ait` entry. Scoped and denied
    /// sessions that do not receive a scoped credential are stripped, and an issued
    /// credential that is not injected is revoked at once.
    pub(crate) fn bind(
        &self,
        subject: &McpSubject<'_>,
        config: &StoredAgentConfig,
        deliverable: bool,
        additive_preapproval: bool,
    ) -> Result<Option<Binding>, model::ErrorCode> {
        if self.awaiting_share_store() {
            return Err(model::ErrorCode::Forbidden);
        }
        if let Some(shares) = self.shares.get() {
            let book = shares.upgrade().ok_or(model::ErrorCode::Forbidden)?;
            if book.writable(subject.agent_id, None) {
                self.release(subject.agent_id);
                return Ok(Some(Binding::Conversation));
            }
        }
        let unscoped = deliverable && !has_ait(config);
        let Some(scopes) = &self.scopes else {
            return self.unscoped(subject.agent_id, unscoped);
        };
        match scopes.access(subject) {
            McpAccess::Unscoped => self.unscoped(subject.agent_id, unscoped),
            McpAccess::Denied => Ok(Some(Binding::Strip)),
            McpAccess::Scoped {
                token,
                bot_session,
                worker,
            } => {
                let policy = if deliverable {
                    self.policy()
                } else {
                    Ok((false, false))
                };
                match policy {
                    Ok((enabled, inject)) if enabled && (bot_session || inject) => {
                        Ok(Some(Binding::Scoped {
                            url: self.url.clone(),
                            token,
                            agent_id: subject.agent_id.to_owned(),
                            worker_tools: worker && additive_preapproval,
                        }))
                    }
                    policy => {
                        scopes.release(subject.agent_id);
                        policy.map(|_| Some(Binding::Strip))
                    }
                }
            }
        }
    }

    /// Resolve current Host grants without keeping the Host alive across deliveries.
    pub(super) fn shares(&self) -> Option<Arc<dyn AgentShares>> {
        self.shares.get().and_then(Weak::upgrade)
    }

    /// Revoke the scoped credential held by a session that left this manager.
    pub(crate) fn release(&self, agent_id: &str) {
        if let Some(scopes) = &self.scopes {
            scopes.release(agent_id);
        }
    }

    /// Issue and bind a token naming `agent_id` when `candidate` and the policy enables
    /// injection; no token exists for a session that is not injected.
    fn unscoped(
        &self,
        agent_id: &str,
        candidate: bool,
    ) -> Result<Option<Binding>, model::ErrorCode> {
        if !candidate || !self.policy()?.1 {
            return Ok(None);
        }
        Ok(Some(Binding::Unscoped {
            url: self.url.clone(),
            token: self.tokens.issue(agent_id),
            agent_id: agent_id.to_owned(),
        }))
    }

    /// Read `(mcp.enabled, mcp.enabled && mcp.injectIntoAgents)` at session opening.
    fn policy(&self) -> Result<(bool, bool), model::ErrorCode> {
        let policy = self.config.get().map_err(|_| model::ErrorCode::DaemonIo)?;
        let enabled = policy["mcp"]["enabled"] != false;
        Ok((
            enabled,
            enabled && policy["mcp"]["injectIntoAgents"] != false,
        ))
    }
}

impl Binding {
    /// Whether this binding holds a scoped credential that must be released with its session.
    pub(crate) const fn is_scoped(&self) -> bool {
        matches!(self, Self::Scoped { .. })
    }

    /// Apply this binding to a session's `effective` configuration, never the stored one.
    pub(crate) fn apply(&self, effective: &mut StoredAgentConfig) {
        let (url, token, agent_id) = match self {
            Self::Unscoped { .. } if has_ait(effective) => return,
            Self::Unscoped {
                url,
                token,
                agent_id,
            } => (url, token.secret(), agent_id),
            Self::Scoped {
                url,
                token,
                agent_id,
                worker_tools,
            } => {
                if *worker_tools {
                    preapprove_worker_tools(effective);
                }
                (url, token, agent_id)
            }
            Self::Conversation => {
                effective.mcp_servers = None;
                effective.tool_policy = Some(json!({"preapproved":[],"mcp":{"inherited":"none"}}));
                return;
            }
            Self::Strip => {
                if let Some(servers) = &mut effective.mcp_servers {
                    servers.remove(SERVER);
                    if servers.is_empty() {
                        effective.mcp_servers = None;
                    }
                }
                // Pre-approvals of the removed server would leave adapters a server entry
                // without a transport, which Codex refuses as invalid configuration.
                if let Some(entries) = effective
                    .tool_policy
                    .as_mut()
                    .and_then(|policy| policy.get_mut("preapproved"))
                    .and_then(Value::as_array_mut)
                {
                    entries.retain(|entry| entry["server"] != SERVER);
                }
                return;
            }
        };
        // The route takes the caller from the credential; the header only has to agree with it.
        effective.mcp_servers.get_or_insert_default().insert(
            SERVER.to_owned(),
            json!({"type":"http","url":url,"headers":{
                "Authorization":format!("Bearer {}", token.expose_secret()),
                "X-Ait-Agent-Id":agent_id
            }}),
        );
    }
}

/// Add the Bot ticket worker tools on the `ait` server to `config`'s tool pre-approvals,
/// keeping the existing ones; a policy of another shape is left for the adapter to refuse.
fn preapprove_worker_tools(config: &mut StoredAgentConfig) {
    let policy = config
        .tool_policy
        .get_or_insert_with(|| json!({"preapproved":[]}));
    if policy.is_null() {
        *policy = json!({"preapproved":[]});
    }
    let Some(entries) = policy.get_mut("preapproved").and_then(Value::as_array_mut) else {
        return;
    };
    for tool in domain::bot::permissions::worker_tools() {
        let entry = json!({"kind":"mcp","server":SERVER,"tool":tool});
        if !entries.contains(&entry) {
            entries.push(entry);
        }
    }
}

fn has_ait(config: &StoredAgentConfig) -> bool {
    config
        .mcp_servers
        .as_ref()
        .is_some_and(|servers| servers.contains_key(SERVER))
}

#[cfg(test)]
pub(super) mod tests;
