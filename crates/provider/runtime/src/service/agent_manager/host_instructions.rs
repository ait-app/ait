//! The Host's own instructions, appended to the system prompt of the sessions it launches.
//!
//! The text is the `appendSystemPrompt` field of the daemon configuration. A session takes it
//! when it is launched and keeps it until it closes: adapters compare every configuration they
//! receive with the one they were launched with, and some refuse a system prompt that changed
//! mid-session. A change of the setting therefore reaches an Agent with its next launch.
//!
//! The text is layered over the Agent's durable configuration and never written to the Agent
//! record, so a relaunch cannot append it twice and clearing the setting removes it.

use domain::agent_runtime::StoredAgentConfig;
use model::storage::daemon_config::DaemonConfigStore;

use crate::ports::mcp_scope::McpSubject;

/// Daemon configuration field that holds the text; empty means none.
const SETTING: &str = "appendSystemPrompt";
/// Longest system prompt, in bytes, that every adapter with one accepts.
const MAX_BYTES: usize = 65_536;
/// What separates the Agent's own system prompt from the Host's instructions.
const SEPARATOR: &str = "\n\n";

/// The instructions one session was launched with, re-applied to every effective configuration
/// it later receives (inputs, configuration updates); never serialized or persisted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct HostInstructions(String);

/// The instructions the session opened for `subject` is launched with, if any.
///
/// `deliverable` is whether the session can take a system prompt at all: its adapter delivers
/// one and it is opened for interaction. A hidden internal Agent, such as a Bot's own session,
/// runs on the instructions of its owner alone. Text no adapter accepts, and a configuration
/// that cannot be read, are logged without their content and launch the session without it.
pub(super) fn launched(
    config: Option<&dyn DaemonConfigStore>,
    subject: &McpSubject<'_>,
    deliverable: bool,
) -> Option<HostInstructions> {
    if !deliverable || subject.internal {
        return None;
    }
    let config = match config?.get() {
        Ok(config) => config,
        Err(error) => {
            tracing::warn!(agent_id = subject.agent_id, error_kind = %error,
                "Host system prompt could not be read; the session is launched without it");
            return None;
        }
    };
    let text = config.get(SETTING)?.as_str()?.trim();
    if text.is_empty() {
        return None;
    }
    if text.len() > MAX_BYTES || text.contains('\0') {
        tracing::warn!(
            agent_id = subject.agent_id,
            bytes = text.len(),
            "Host system prompt is not deliverable; the session is launched without it"
        );
        return None;
    }
    Some(HostInstructions(text.to_owned()))
}

impl HostInstructions {
    /// Append these instructions to the system prompt of a session's `effective`
    /// configuration, never the stored one.
    ///
    /// The Agent's own prompt comes first and is kept whole. Returns `false`, leaving
    /// `effective` unchanged, when both together exceed what every adapter accepts.
    pub(super) fn apply(&self, effective: &mut StoredAgentConfig) -> bool {
        match &mut effective.system_prompt {
            Some(own) if !own.trim().is_empty() => {
                if own.len() + SEPARATOR.len() + self.0.len() > MAX_BYTES {
                    return false;
                }
                own.reserve_exact(SEPARATOR.len() + self.0.len());
                own.push_str(SEPARATOR);
                own.push_str(&self.0);
            }
            prompt => *prompt = Some(self.0.clone()),
        }
        true
    }
}

#[cfg(test)]
mod tests;
