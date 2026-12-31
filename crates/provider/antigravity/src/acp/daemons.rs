//! AGY can end a prompt while an explicitly daemonized shell or cron schedule keeps running.
//!
//! When a clean `session/cancel` reuses the same ACP connection, this module also absorbs late
//! `tool_call_update` frames for tools cancelled in the previous turn so they cannot leak into
//! subsequent turns as phantom cards.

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
/// Maximum recently cancelled tool IDs retained on a reused connection to absorb late updates.
const MAX_RETIRED_CANCELLED: usize = 256;

/// Native AGY tools explicitly allowed to outlive their launching prompt when `IsDaemon: true`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum DaemonKind {
    Shell,
    Schedule,
}

impl DaemonKind {
    const fn tool_name(self) -> &'static str {
        match self {
            Self::Shell => "run_command",
            Self::Schedule => "schedule",
        }
    }

    const fn launch_output(self) -> &'static str {
        match self {
            Self::Shell => "AGY left this command running in the background when the turn ended.",
            Self::Schedule => {
                "AGY left this schedule running in the background when the turn ended."
            }
        }
    }

    const fn failure_message(self) -> &'static str {
        match self {
            Self::Shell => "AGY background command failed",
            Self::Schedule => "AGY background schedule failed",
        }
    }
}

/// ACP reports both pending and executing tools as running cards. Only the latter can detach.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum DaemonState {
    Pending,
    Running,
}

/// Tracked daemon tool kind and execution phase.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Daemon {
    pub(super) kind: DaemonKind,
    pub(super) state: DaemonState,
}

impl Daemon {
    /// Require an explicit `IsDaemon: true` flag on `run_command` (with non-empty `CommandLine`)
    /// or `schedule` (with non-empty `CronExpression`). One-shot timers (`DurationSeconds`),
    /// titles, wait times or assistant text never establish daemon ownership.
    pub(super) fn track(previous: Option<Self>, update: &Value) -> Option<Self> {
        let initial = update["sessionUpdate"] == "tool_call";
        if !initial && previous.is_none() {
            return None;
        }
        let kind = match update.get("name").and_then(Value::as_str) {
            Some("run_command") => {
                if previous.is_some_and(|prev| prev.kind != DaemonKind::Shell) {
                    return None;
                }
                DaemonKind::Shell
            }
            Some("schedule") => {
                if previous.is_some_and(|prev| prev.kind != DaemonKind::Schedule) {
                    return None;
                }
                DaemonKind::Schedule
            }
            Some(_) => return None,
            None => previous?.kind,
        };
        let input = update.get("rawInput").or_else(|| update.get("args"));
        if initial || input.is_some() {
            let input = input?;
            if input["IsDaemon"] != true {
                return None;
            }
            let required_field = match kind {
                DaemonKind::Shell => "CommandLine",
                DaemonKind::Schedule => "CronExpression",
            };
            if input[required_field].as_str()?.trim().is_empty() {
                return None;
            }
        }
        let state = match update["status"].as_str() {
            Some("in_progress") => DaemonState::Running,
            Some("pending") => DaemonState::Pending,
            _ => previous.map_or(DaemonState::Pending, |prev| prev.state),
        };
        Some(Self { kind, state })
    }
}

#[derive(Debug)]
struct TrackedDaemon {
    kind: DaemonKind,
    entry: NativeItem,
}

/// Bounded to one ACP connection. A new native process cannot confirm old process exits.
#[derive(Debug, Default)]
pub(super) struct Daemons {
    commands: BTreeMap<String, TrackedDaemon>,
    /// Tool IDs cancelled on this reused connection whose late updates must not leak forward.
    retired_cancelled: VecDeque<String>,
    /// Idle polling must leave unrelated frames for the next prompt's normal validation.
    deferred: Option<Value>,
}

impl Daemons {
    /// Whether any explicitly daemonized command or schedule is still running on this connection.
    pub(super) fn has_active(&self) -> bool {
        !self.commands.is_empty()
    }

    /// Keep at most one live stream's worth of bounded daemon cards across all turns.
    pub(super) fn remaining_capacity(&self) -> usize {
        MAX_DAEMONS - self.commands.len()
    }

    /// Record tool IDs cancelled in the just-finished turn so late updates arriving on the
    /// reused connection are absorbed instead of creating phantom cards in the next turn.
    pub(super) fn retire_cancelled(&mut self, ids: impl IntoIterator<Item = String>) {
        for id in ids {
            if self.commands.contains_key(&id) || self.retired_cancelled.iter().any(|k| k == &id) {
                continue;
            }
            if self.retired_cancelled.len() >= MAX_RETIRED_CANCELLED {
                self.retired_cancelled.pop_front();
            }
            self.retired_cancelled.push_back(id);
        }
    }

    /// Close the launch card without inventing an exit status. Later updates have a distinct
    /// immutable key, but the same turn and call identity merge them into this card.
    pub(super) fn launch(
        &mut self,
        turn: &str,
        id: String,
        kind: DaemonKind,
        mut entry: NativeItem,
    ) -> NativeItem {
        let mut launch = entry.clone();
        launch.item["status"] = json!("completed");
        if launch.item["detail"]["output"]
            .as_str()
            .is_none_or(str::is_empty)
        {
            launch.item["detail"]["output"] = json!(kind.launch_output());
        }
        entry.key = format!("native:{turn}:daemon-exit:{id}");
        self.commands.insert(id, TrackedDaemon { kind, entry });
        launch
    }

    /// Consume known daemon updates and absorb late updates for previously cancelled calls.
    /// Keep late exits out of the new turn's text stream, tool accounting and terminal decision.
    pub(super) fn observe(
        &mut self,
        update: &Value,
        events: &mut VecDeque<AgentTurnEvent>,
    ) -> Result<bool, AgentSessionError> {
        let Some(id) = update["toolCallId"].as_str() else {
            return Ok(false);
        };
        if let Some(pos) = self.retired_cancelled.iter().position(|item| item == id) {
            return match update["sessionUpdate"].as_str() {
                Some("tool_call_update") => Ok(true),
                Some("tool_call") => {
                    self.retired_cancelled.remove(pos);
                    Ok(false)
                }
                _ => Ok(false),
            };
        }
        let Some(tracked) = self.commands.get_mut(id) else {
            return Ok(false);
        };
        match update["sessionUpdate"].as_str() {
            Some("tool_call_update") => {}
            // A live ID must continue to refer to its original call.
            Some("tool_call") => return Err(AgentSessionError::Failed),
            _ => return Ok(false),
        }
        if update
            .get("name")
            .is_some_and(|name| name != tracked.kind.tool_name())
        {
            return Err(AgentSessionError::Failed);
        }
        // ACP updates can carry output and final status in separate frames.
        match tracked.kind {
            DaemonKind::Shell => {
                shell_output(&mut tracked.entry.item["detail"], &update["rawOutput"]);
            }
            DaemonKind::Schedule => {
                if let Some(output) = update.get("rawOutput").filter(|value| !value.is_null()) {
                    tracked.entry.item["detail"]["output"] = output.clone();
                }
            }
        }
        let status = match update["status"].as_str() {
            None if update.get("status").is_none() => return Ok(true),
            Some("pending" | "in_progress") => return Ok(true),
            Some("completed") => "completed",
            Some("cancelled" | "canceled") => "canceled",
            Some("failed") => "failed",
            _ => return Err(AgentSessionError::Failed),
        };
        let mut tracked = self.commands.remove(id).ok_or(AgentSessionError::Failed)?;
        tracked.entry.timestamp = chrono::Utc::now().to_rfc3339();
        tracked.entry.item["status"] = json!(status);
        tracked.entry.item["error"] = if status == "failed" {
            json!({"message": tracked.kind.failure_message()})
        } else {
            Value::Null
        };
        events.push_back(AgentTurnEvent::Timeline(tracked.entry));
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
            if (self.commands.is_empty() && self.retired_cancelled.is_empty())
                || self.deferred.is_some()
            {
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
