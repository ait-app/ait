//! Optional host observations. A failed observation must never fail or replay an input.

use std::sync::Arc;

use model::workspace::git::{TurnBaseline, TurnChangeObserver};
use provider_core::ports::agent_session::AgentTurnEvent;
use provider_core::protocol::timeline::NativeItem;
use serde_json::json;

use crate::storage::timeline::{MAX_ENTRY_BYTES, Timeline};
use crate::support::time::now_timestamp;

impl super::AgentManager {
    /// Install the host's shared working tree observer in this manager and its future lanes.
    #[must_use]
    pub fn with_turn_changes(mut self, observer: Arc<dyn TurnChangeObserver>) -> Self {
        self.turn_changes = Some(observer);
        self
    }
}

/// A checkout delta alone cannot attribute background edits to a conversational turn.
#[derive(Debug)]
pub(super) struct Observation {
    baseline: Box<dyn TurnBaseline>,
    may_write: bool,
}

impl Observation {
    /// Recognize live tool activity or history explicitly attributed to the active turn.
    pub(super) fn record(&mut self, event: &AgentTurnEvent, turn: Option<&str>) {
        if self.may_write {
            return;
        }
        let can_write = |entry: &NativeItem| {
            entry.item["type"] == "tool_call"
                && (matches!(
                    entry.item["detail"]["type"].as_str(),
                    Some("edit" | "write" | "shell")
                ) || entry.item["name"] == "terminal")
        };
        self.may_write = match event {
            AgentTurnEvent::Timeline(entry) | AgentTurnEvent::Progress { entry, .. } => {
                (entry.turn_id.is_none() || entry.turn_id.as_deref() == turn) && can_write(entry)
            }
            AgentTurnEvent::History(entries) => entries.iter().any(|entry| {
                turn.is_some() && entry.turn_id.as_deref() == turn && can_write(entry)
            }),
            _ => false,
        };
    }
}

pub(super) async fn begin(
    observer: Option<&Arc<dyn TurnChangeObserver>>,
    cwd: &str,
) -> Option<Observation> {
    let observer = observer?.clone();
    let cwd = cwd.to_owned();
    let baseline = tokio::task::spawn_blocking(move || observer.begin(&cwd))
        .await
        .ok()
        .flatten()?;
    Some(Observation {
        baseline,
        may_write: false,
    })
}

pub(super) async fn settle(timeline: Option<&Timeline>, agent: &mut super::LiveAgent) {
    if !matches!(
        agent.pending,
        Some(AgentTurnEvent::Completed(_) | AgentTurnEvent::Failed | AgentTurnEvent::Cancelled)
    ) {
        return;
    }
    let (Some(observation), Some(timeline), Some(turn)) =
        (agent.baseline.take(), timeline, agent.turn.as_deref())
    else {
        return;
    };
    let result = tokio::task::spawn_blocking(move || {
        observation
            .may_write
            .then(|| observation.baseline.finish())
            .flatten()
    })
    .await;
    let Ok(Some(mut files)) = result else {
        return;
    };
    // Keep the file list atomic even when escaping the patches exceeds the entry budget.
    let limit = MAX_ENTRY_BYTES - 8192;
    if serde_json::to_vec(&files).is_ok_and(|data| data.len() > limit) {
        for file in &mut files {
            file.patch = None;
        }
        if serde_json::to_vec(&files).is_ok_and(|data| data.len() > limit) {
            return;
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    let entry = NativeItem {
        key: format!("host:turn-changes:{id}"),
        turn_id: Some(turn.to_owned()),
        timestamp: now_timestamp(),
        item: json!({"type":"plugin","pluginId":"ait","kind":"turn-changes","version":1,
            "id":id,"data":{"files":files}}),
    };
    if let Err(error) = timeline.append(&agent.record.id, &agent.record.provider, &[entry]) {
        tracing::warn!(?error, "Could not record turn changes");
    }
}
