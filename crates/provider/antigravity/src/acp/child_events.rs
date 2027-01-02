//! Route native-prefixed ACP child tools only after independent harness attribution.
use std::collections::VecDeque;

use provider_core::ports::{
    agent_session::{AgentSessionError, AgentTurnEvent},
    controls::{PermissionRequester, SubagentEvent},
};
use serde_json::json;

#[derive(Debug, Default)]
pub(super) struct Pending {
    events: VecDeque<AgentTurnEvent>,
}

impl Pending {
    /// Whether no unattributed child events await harness resolution.
    pub(super) fn is_empty(&self) -> bool {
        self.events.is_empty()
    }

    /// Hold racing observations instead of publishing them under an unverified parent.
    pub(super) fn admit(
        &mut self,
        event: AgentTurnEvent,
        resolve: impl Fn(&str) -> PermissionRequester,
    ) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        // Native trajectory is the sole tool-history authority. ACP and native terminal
        // payloads differ, so publishing both under one key would violate immutable history.
        if child_call(&event).is_some()
            && matches!(&event, AgentTurnEvent::Timeline(entry) | AgentTurnEvent::Progress { entry, .. }
                if entry.item["type"] == "tool_call")
        {
            return Ok(None);
        }
        if let Some(call) = child_call(&event)
            && resolve(call) == PermissionRequester::Unknown
        {
            if self.events.len() >= 512 {
                return Err(AgentSessionError::Failed);
            }
            self.events.push_back(event);
            return Ok(None);
        }
        Ok(Some(route(event, resolve)))
    }

    /// One late identity may unblock its own event without stalling unrelated child streams.
    pub(super) fn poll(
        &mut self,
        resolve: impl Fn(&str) -> PermissionRequester,
    ) -> Option<AgentTurnEvent> {
        let index = self.events.iter().position(|event| {
            child_call(event)
                .is_some_and(|call| matches!(resolve(call), PermissionRequester::Child(_)))
        })?;
        self.events.remove(index).map(|event| route(event, resolve))
    }
}

fn child_call(event: &AgentTurnEvent) -> Option<&str> {
    let (AgentTurnEvent::Timeline(entry) | AgentTurnEvent::Progress { entry, .. }) = event else {
        return None;
    };
    let call = if entry.item["type"] == "tool_call" {
        entry.item["callId"].as_str()?
    } else if entry.item["type"] == "notification" {
        entry.item["metadata"]["toolCallId"].as_str()?
    } else {
        return None;
    };
    let (child, _) = call.split_once(':')?;
    uuid::Uuid::parse_str(child).ok()?;
    Some(call)
}

fn route(event: AgentTurnEvent, resolve: impl Fn(&str) -> PermissionRequester) -> AgentTurnEvent {
    let Some(call) = child_call(&event) else {
        return event;
    };
    let PermissionRequester::Child(id) = resolve(call) else {
        return event;
    };
    let Some((_, native_call)) = call.split_once(':') else {
        return event;
    };
    let native_call = native_call.to_owned();
    let (mut entry, observation) = match event {
        AgentTurnEvent::Timeline(entry) => (entry, None),
        AgentTurnEvent::Progress { entry, observation } => (entry, Some(observation)),
        event => return event,
    };
    // The root ACP turn is not a native child execution. Its independent trajectory supplies it.
    entry.turn_id = None;
    entry.item["metadata"]["toolCallId"] = json!(native_call);
    entry.key = format!("native:antigravity:{id}:notice:{}", entry.key);
    AgentTurnEvent::Subagent(match observation {
        Some(observation) => SubagentEvent::Progress {
            id,
            entry,
            observation,
        },
        None => SubagentEvent::Timeline { id, entry },
    })
}

#[cfg(test)]
mod tests;
