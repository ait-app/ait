//! Per-Agent capability tokens for the injected daemon MCP (ADR-1080).
//!
//! A token names one Agent and lives only in daemon memory, indexed by SHA-256 digest, from the
//! opening of the native session it is injected into until that session's binding is dropped.
//! The MCP route takes the caller Agent from the token, never from a request header.

use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, PoisonError, RwLock};

use secrecy::SecretString;
use sha2::{Digest, Sha256};

/// Start of every issued token, which tells it apart from a Bot-scoped credential.
const PREFIX: &str = "ait-agent-";
/// Length of an issued token: the prefix and two simple version 4 UUIDs in hex.
const TOKEN_LENGTH: usize = PREFIX.len() + 64;

type Fingerprint = [u8; 32];

fn fingerprint(secret: &str) -> Fingerprint {
    Sha256::digest(secret.as_bytes()).into()
}

/// Daemon-wide registry shared by the sessions that receive a token and the MCP route that
/// resolves it.
pub struct AgentTokens {
    /// Agent of every token in force, by the digest of its secret.
    issued: RwLock<HashMap<Fingerprint, String>>,
}

impl fmt::Debug for AgentTokens {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let issued = self
            .issued
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .len();
        formatter
            .debug_struct("AgentTokens")
            .field("issued", &issued)
            .finish_non_exhaustive()
    }
}

impl AgentTokens {
    /// Create an empty registry; nothing resolves until a token is issued.
    #[must_use]
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            issued: RwLock::new(HashMap::new()),
        })
    }

    /// Resolve a presented bearer `secret` to the Agent it was issued for.
    ///
    /// # Returns
    ///
    /// The Agent's identity, or `None` when the secret is unknown or its token was dropped.
    #[must_use]
    pub fn resolve(&self, secret: &str) -> Option<String> {
        if secret.len() != TOKEN_LENGTH {
            return None;
        }
        self.issued
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&fingerprint(secret))
            .cloned()
    }

    /// Issue a token naming `agent_id`, in force until the returned [`AgentToken`] is dropped.
    ///
    /// Tokens of the same Agent are independent: each belongs to one session opening, so a
    /// failed or replaced opening never invalidates the token of another.
    #[must_use]
    pub fn issue(self: &Arc<Self>, agent_id: &str) -> AgentToken {
        let secret = format!(
            "{PREFIX}{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let fingerprint = fingerprint(&secret);
        self.issued
            .write()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(fingerprint, agent_id.to_owned());
        AgentToken {
            registry: self.clone(),
            fingerprint,
            secret: SecretString::from(secret),
        }
    }
}

/// One issued token; dropping it revokes the token.
pub struct AgentToken {
    registry: Arc<AgentTokens>,
    fingerprint: Fingerprint,
    secret: SecretString,
}

impl AgentToken {
    /// The bearer secret to present on the MCP route.
    #[must_use]
    pub const fn secret(&self) -> &SecretString {
        &self.secret
    }
}

impl fmt::Debug for AgentToken {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("AgentToken").finish_non_exhaustive()
    }
}

impl Drop for AgentToken {
    fn drop(&mut self) {
        self.registry
            .issued
            .write()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.fingerprint);
    }
}

#[cfg(test)]
mod tests;
