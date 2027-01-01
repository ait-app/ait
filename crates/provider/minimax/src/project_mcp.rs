//! Workspace `.mcp.json` servers that `MiniMax` Code leaves disconnected until they are approved.
//!
//! Since 0.9.0 each server needs an approval stored per profile, workspace path and configuration
//! digest. Native ACP skips the others without a notification, so their tools would just be
//! missing. The native `/mcp` command names them without a model call or a conversation entry.
//! Servers that Ait passes in `session/new` belong to the client session and need no approval.

use std::path::Path;
use std::time::SystemTime;

use serde_json::{Value, json};

/// Native command that lists the MCP servers of a session.
const COMMAND: &str = "mcp";
/// Longest listing kept; the rest of a longer one is ignored.
const MAX_LISTING: usize = 64 * 1024;
/// Most servers named in one notice.
const MAX_NAMED: usize = 8;
/// Longest server name shown; `.mcp.json` does not bound its keys.
const MAX_NAME: usize = 80;
/// What follows the name of a listed server that awaits approval.
const PENDING: &str = " \u{2014} pending approval \u{b7} ";

/// Identity of one state of the workspace's `.mcp.json`.
pub(super) type Stamp = (Option<SystemTime>, u64);

/// What one native session has said about the approval of its workspace's servers.
#[derive(Debug)]
pub(super) struct Approvals {
    /// Whether the agent runs prompts submitted during another one in order.
    queues_prompts: bool,
    /// Whether the agent offers [`COMMAND`]; unknown until it lists its commands.
    offered: Option<bool>,
    /// State of `.mcp.json` that the last listing covered.
    listed: Option<Stamp>,
    /// Listing submitted and not answered yet.
    listing: Option<Listing>,
}

impl Approvals {
    /// Start with nothing listed for the agent that sent `initialize_meta`.
    pub(super) fn new(initialize_meta: &Value) -> Self {
        Self {
            queues_prompts: initialize_meta["promptQueueing"]["supported"] == true,
            offered: None,
            listed: None,
            listing: None,
        }
    }

    /// Rebuild approval state for a reconnected process, preserving the last listed `.mcp.json`
    /// stamp so unchanged files do not emit duplicate notices.
    pub(super) fn reconnected(&self, initialize_meta: &Value) -> Self {
        Self {
            queues_prompts: initialize_meta["promptQueueing"]["supported"] == true,
            offered: None,
            listed: self.listed,
            listing: None,
        }
    }

    /// State of the `.mcp.json` in `cwd` that no listing has covered; `None` when none is needed
    /// or the agent could not queue one ahead of a prompt.
    pub(super) async fn unlisted(&self, cwd: &str) -> Option<Stamp> {
        if !self.queues_prompts || self.listing.is_some() {
            return None;
        }
        stamp(cwd)
            .await
            .filter(|stamp| Some(stamp) != self.listed.as_ref())
    }

    /// Whether the agent offers the listing command; `None` while it has not said.
    pub(super) const fn offered(&self) -> Option<bool> {
        self.offered
    }

    /// Stop waiting for the agent's commands. A later command list still counts.
    pub(super) const fn stop_waiting(&mut self) {
        self.offered = Some(false);
    }

    /// Record that the prompt `id` lists the servers for the `.mcp.json` state `stamp`.
    pub(super) fn submitted(&mut self, id: String, stamp: Stamp) {
        self.listed = Some(stamp);
        self.listing = Some(Listing {
            id,
            text: String::new(),
        });
    }

    /// Whether a submitted listing is still unanswered.
    pub(super) const fn awaiting(&self) -> bool {
        self.listing.is_some()
    }

    /// Read one session `update`; true when it was part of the listing and not of the turn.
    pub(super) fn observe(&mut self, update: &Value) -> bool {
        match (update["sessionUpdate"].as_str(), &mut self.listing) {
            (Some("available_commands_update"), _) => {
                let commands = update["availableCommands"].as_array();
                self.offered = Some(commands.is_some_and(|commands| {
                    commands.iter().any(|command| command["name"] == COMMAND)
                }));
                false
            }
            (Some("agent_message_chunk"), Some(listing)) => {
                listing.push(update);
                true
            }
            _ => false,
        }
    }

    /// Take the listing that the response `message` completes.
    pub(super) fn settle(&mut self, message: &Value) -> Option<Listing> {
        self.listing.take_if(|listing| message["id"] == listing.id)
    }
}

/// Prompt that asks the agent for the listing in the native `session`.
pub(super) fn prompt(session: &str) -> Value {
    json!({"sessionId":session,"prompt":[{"type":"text","text":format!("/{COMMAND}")}]})
}

/// Stamp of the `.mcp.json` in `cwd`; `None` when there is none to approve.
async fn stamp(cwd: &str) -> Option<Stamp> {
    let metadata = tokio::fs::metadata(Path::new(cwd).join(".mcp.json"))
        .await
        .ok()?;
    Some((metadata.modified().ok(), metadata.len()))
}

/// An outstanding [`COMMAND`] prompt and the listing it has answered so far.
#[derive(Debug)]
pub(super) struct Listing {
    /// Correlation ID of the prompt.
    id: String,
    text: String,
}

impl Listing {
    /// Append the text of one native message `update`.
    fn push(&mut self, update: &Value) {
        if let Some(text) = update["content"]["text"].as_str()
            && self.text.len() + text.len() <= MAX_LISTING
        {
            self.text.push_str(text);
        }
    }

    /// Timeline item naming the servers that await approval; `None` when there are none.
    ///
    /// Names come from the repository, so they never become part of the suggested command.
    pub(super) fn notice(&self) -> Option<Value> {
        let mut pending = self
            .text
            .lines()
            .filter_map(|line| Some(line.strip_prefix("- ")?.split_once(PENDING)?.0));
        let mut names = pending
            .by_ref()
            .take(MAX_NAMED)
            .map(|name| {
                name.chars()
                    .filter(|character| !character.is_control())
                    .take(MAX_NAME)
                    .collect::<String>()
            })
            .collect::<Vec<_>>()
            .join(", ");
        if names.is_empty() {
            return None;
        }
        let unnamed = pending.count();
        if unnamed > 0 {
            names = format!("{names} and {unnamed} more");
        }
        let message = format!(
            "MiniMax Code did not connect these MCP servers from the workspace's .mcp.json: \
             {names}. They need your approval on this host, and again whenever their \
             configuration changes. Review .mcp.json, run `mcode mcp approve <name>` in the \
             workspace directory, then send another message."
        );
        Some(json!({"type":"notification","level":"warning","message":message}))
    }
}

#[cfg(test)]
mod tests;
