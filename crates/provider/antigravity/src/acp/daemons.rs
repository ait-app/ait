//! AGY can end a prompt while a shell explicitly launched as a daemon keeps running.

use std::collections::{BTreeMap, VecDeque};

use provider_core::{
    ports::agent_session::{AgentSessionError, AgentTurnEvent},
    protocol::timeline::NativeItem,
};
use provider_native::{acp_streaming::Stream, acp_transport::Transport};
use serde_json::{Value, json};

use super::projection::shell_output;

/// Mirror the shared ACP stream's bound on simultaneous tools across prompt boundaries.
const MAX_DAEMONS: usize = 128;

/// ACP reports both pending and executing tools as running cards. Only the latter can detach.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Daemon {
    Pending,
    Running,
}

impl Daemon {
    /// Require a native `run_command` with an explicit boolean flag. A title, a wait time or
    /// assistant text cannot establish that a command is meant to outlive its prompt.
    pub(super) fn track(previous: Option<Self>, update: &Value) -> Option<Self> {
        let initial = update["sessionUpdate"] == "tool_call";
        if !initial && previous.is_none() {
            return None;
        }
        if (initial || update.get("name").is_some()) && update["name"] != "run_command" {
            return None;
        }
        let input = update.get("rawInput").or_else(|| update.get("args"));
        if initial || input.is_some() {
            let input = input?;
            if input["IsDaemon"] != true || input["CommandLine"].as_str()?.trim().is_empty() {
                return None;
            }
        }
        Some(match update["status"].as_str() {
            Some("in_progress") => Self::Running,
            Some("pending") => Self::Pending,
            _ => previous.unwrap_or(Self::Pending),
        })
    }
}

/// Bounded to one ACP connection. A new native process cannot confirm old process exits.
#[derive(Debug, Default)]
pub(super) struct Daemons {
    commands: BTreeMap<String, NativeItem>,
    /// Idle polling must leave unrelated frames for the next prompt's normal validation.
    deferred: Option<Value>,
}

impl Daemons {
    /// Keep at most one live stream's worth of bounded shell cards across all turns.
    pub(super) fn remaining_capacity(&self) -> usize {
        MAX_DAEMONS - self.commands.len()
    }

    /// Close the launch card without inventing an exit status. Later updates have a distinct
    /// immutable key, but the same turn and call identity merge them into this card.
    pub(super) fn launch(&mut self, turn: &str, id: String, mut entry: NativeItem) -> NativeItem {
        let mut launch = entry.clone();
        launch.item["status"] = json!("completed");
        if launch.item["detail"]["output"]
            .as_str()
            .is_none_or(str::is_empty)
        {
            launch.item["detail"]["output"] =
                json!("AGY left this command running in the background when the turn ended.");
        }
        entry.key = format!("native:{turn}:daemon-exit:{id}");
        self.commands.insert(id, entry);
        launch
    }

    /// Consume only known daemon updates. Keep late exits out of the new turn's text stream,
    /// tool accounting and terminal decision. Invalid states fail just as foreground ones do.
    pub(super) fn observe(
        &mut self,
        update: &Value,
        events: &mut VecDeque<AgentTurnEvent>,
    ) -> Result<bool, AgentSessionError> {
        if self.commands.is_empty() {
            return Ok(false);
        }
        let Some(id) = update["toolCallId"].as_str() else {
            return Ok(false);
        };
        let Some(entry) = self.commands.get_mut(id) else {
            return Ok(false);
        };
        match update["sessionUpdate"].as_str() {
            Some("tool_call_update") => {}
            // A live ID must continue to refer to its original call.
            Some("tool_call") => return Err(AgentSessionError::Failed),
            _ => return Ok(false),
        }
        if update.get("name").is_some_and(|name| name != "run_command") {
            return Err(AgentSessionError::Failed);
        }
        // ACP updates can carry output and final status in separate frames.
        shell_output(&mut entry.item["detail"], &update["rawOutput"]);
        let status = match update["status"].as_str() {
            None if update.get("status").is_none() => return Ok(true),
            Some("pending" | "in_progress") => return Ok(true),
            Some("completed") => "completed",
            Some("failed" | "cancelled") => "failed",
            _ => return Err(AgentSessionError::Failed),
        };
        let mut entry = self.commands.remove(id).ok_or(AgentSessionError::Failed)?;
        entry.timestamp = chrono::Utc::now().to_rfc3339();
        entry.item["status"] = json!(status);
        if status == "failed" {
            entry.item["error"] = json!({"message":"AGY background command failed"});
        }
        events.push_back(AgentTurnEvent::Timeline(entry));
        Ok(true)
    }

    /// Read available exits between prompts without waiting or accepting unrelated callbacks.
    /// Returns a transport error if the connection closes or a known update is malformed.
    pub(super) fn poll_idle(
        &mut self,
        transport: &mut Transport,
        session: &str,
        events: &mut VecDeque<AgentTurnEvent>,
    ) -> Result<(), AgentSessionError> {
        for _ in 0..MAX_DAEMONS {
            if self.commands.is_empty() || self.deferred.is_some() {
                break;
            }
            let Some(message) = transport.poll()? else {
                break;
            };
            if message["method"] == "session/update"
                && message.get("id").is_none()
                && message["params"]["sessionId"] == session
            {
                let update = &message["params"]["update"];
                match update["sessionUpdate"].as_str() {
                    Some("session_info_update" | "available_commands_update") => continue,
                    Some("usage_update") => {
                        // Context occupancy can arrive between replies. Preserve it without
                        // creating a prompt or charging another turn's usage.
                        let mut stream = Stream::default();
                        stream.update(update)?;
                        events.append(&mut stream.events);
                        continue;
                    }
                    _ if self.observe(update, events)? => continue,
                    _ => {}
                }
            }
            self.deferred = Some(message);
        }
        Ok(())
    }

    /// Return a deferred frame before reading again, propagating any transport failure.
    pub(super) async fn receive(
        &mut self,
        transport: &mut Transport,
    ) -> Result<Value, AgentSessionError> {
        if let Some(frame) = self.deferred.take() {
            return Ok(frame);
        }
        transport.receive().await
    }
}
