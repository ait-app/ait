//! Replace a stream tool row with one typed row per changed file.

use std::collections::VecDeque;

use provider_core::ports::agent_session::AgentTurnEvent;
use serde_json::{Value, json};

/// Most rows one tool call expands into, so a huge patch cannot flood the timeline.
const MAX_ROWS: usize = 256;

/// One typed detail for a changed file.
#[derive(Debug, Clone, PartialEq)]
pub struct FileRow {
    /// Normalized `write` or `edit` detail.
    pub detail: Value,
    /// The change never happened. A settled row is marked failed, which the changes card skips;
    /// it keeps a row that was shown as running from staying running forever.
    pub failed: bool,
}

impl FileRow {
    /// A change that happened (or is still running).
    #[must_use]
    pub fn new(detail: Value) -> Self {
        Self {
            detail,
            failed: false,
        }
    }

    /// A change that was announced but not applied.
    #[must_use]
    pub fn failed(detail: Value) -> Self {
        Self {
            detail,
            failed: true,
        }
    }
}

/// Replace the tool-call rows among `events[start..]` with one typed row per changed file.
///
/// `rows_for` receives a tool call ID and returns its typed details in source order, or `None`
/// to keep the stream's row. The first detail keeps the native call ID and key; later ones get
/// `:file:N` on both (and on a running row's observation), so a running placeholder is
/// replaced when the paths arrive. Events that
/// are not tool-call rows are kept in order.
pub fn replace_rows(
    events: &mut VecDeque<AgentTurnEvent>,
    start: usize,
    mut rows_for: impl FnMut(&str) -> Option<Vec<FileRow>>,
) {
    let tail: Vec<_> = events.drain(start..).collect();
    for event in tail {
        let (AgentTurnEvent::Timeline(entry) | AgentTurnEvent::Progress { entry, .. }) = &event
        else {
            events.push_back(event);
            continue;
        };
        let rows = (entry.item["type"] == "tool_call")
            .then(|| entry.item["callId"].as_str().and_then(&mut rows_for))
            .flatten()
            .filter(|rows| !rows.is_empty());
        let Some(rows) = rows else {
            events.push_back(event);
            continue;
        };
        for (index, row) in rows.into_iter().take(MAX_ROWS).enumerate() {
            events.push_back(with_row(&event, index, row));
        }
    }
}

fn with_row(event: &AgentTurnEvent, index: usize, row: FileRow) -> AgentTurnEvent {
    let mut event = event.clone();
    if let AgentTurnEvent::Progress { observation, .. } = &mut event
        && index > 0
    {
        // The runtime keys progress by observation and rejects two different entries.
        *observation = format!("{observation}:file:{index}");
    }
    if let AgentTurnEvent::Timeline(entry) | AgentTurnEvent::Progress { entry, .. } = &mut event {
        if index > 0 {
            let id = entry.item["callId"].as_str().unwrap_or_default();
            entry.item["callId"] = json!(format!("{id}:file:{index}"));
            entry.key = format!("{}:file:{index}", entry.key);
        }
        if row.failed && entry.item["status"] != "running" {
            entry.item["status"] = json!("failed");
            entry.item["error"] = json!({"message":"The change was not applied"});
        }
        entry.item["detail"] = row.detail;
    }
    event
}
