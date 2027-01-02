//! Bounded observation of AGY root background tasks and waiting-for-background state.
//!
//! Projects native `StreamAgentStateUpdates` (`status`, `fullyIdle`, `backgroundTasksUpdate`) into
//! the provider-agnostic `runtimeInfo.extra.backgroundTasks` snapshot so clients can show active
//! timers/background commands and clarify when a turn is waiting on background work.

use serde_json::{Value, json};

const MAX_SLOTS: usize = 64;
const MAX_PUBLISHED_TASKS: usize = 32;
const MAX_ID_CHARS: usize = 256;
const MAX_SUMMARY_CHARS: usize = 160;
const MAX_DESCRIPTION_CHARS: usize = 256;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum RunStatus {
    #[default]
    Unknown,
    Running,
    Idle,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct BackgroundTask {
    id: String,
    kind: &'static str,
    summary: String,
    description: Option<String>,
    is_daemon: bool,
    started_at: Option<String>,
}

/// Incremental tracker for one root conversation's active background tasks.
#[derive(Debug, Default)]
pub(super) struct Observation {
    conversation: Option<String>,
    run_status: RunStatus,
    fully_idle: bool,
    slots: Vec<Option<BackgroundTask>>,
    published: Option<Value>,
}

impl Observation {
    /// Apply one `StreamAgentStateUpdates` frame or `GetCascadeTrajectory` snapshot.
    ///
    /// Returns `Some(value)` only when the projected `backgroundTasks` payload changes
    /// (`Value::Null` means no active background tasks remain).
    pub(super) fn update(&mut self, value: &Value) -> Option<Value> {
        let update = value.get("update").unwrap_or(value);
        if let Some(conversation) = update["conversationId"]
            .as_str()
            .or_else(|| {
                value
                    .pointer("/trajectory/cascadeId")
                    .and_then(Value::as_str)
            })
            .filter(|id| !id.is_empty() && id.len() <= MAX_ID_CHARS)
        {
            if self
                .conversation
                .as_deref()
                .is_some_and(|known| known != conversation)
            {
                return None;
            }
            self.conversation
                .get_or_insert_with(|| conversation.to_owned());
        }

        match update["status"].as_str() {
            Some("CASCADE_RUN_STATUS_RUNNING") => {
                self.run_status = RunStatus::Running;
                self.fully_idle = false;
            }
            Some("CASCADE_RUN_STATUS_IDLE") => {
                self.run_status = RunStatus::Idle;
                self.fully_idle = update["fullyIdle"] == true;
            }
            _ => {
                if update.get("fullyIdle").is_some() {
                    self.fully_idle = update["fullyIdle"] == true;
                }
            }
        }

        if self.fully_idle {
            self.slots.clear();
        } else if let Some(patch) = update
            .get("backgroundTasksUpdate")
            .and_then(Value::as_object)
        {
            self.apply_patch(patch);
        } else if let Some(items) = update.get("backgroundTasks").and_then(Value::as_array) {
            self.slots.clear();
            for item in items.iter().take(MAX_SLOTS) {
                self.slots.push(parse_task(item));
            }
        }

        self.publish()
    }

    /// Clear observed background tasks after disconnect so stale tasks are not displayed.
    pub(super) fn clear(&mut self) -> Option<Value> {
        self.run_status = RunStatus::Unknown;
        self.fully_idle = false;
        self.slots.clear();
        self.publish()
    }

    fn apply_patch(&mut self, patch: &serde_json::Map<String, Value>) {
        let total = patch
            .get("totalLength")
            .and_then(Value::as_u64)
            .and_then(|len| usize::try_from(len).ok())
            .unwrap_or(0)
            .min(MAX_SLOTS);
        if total == 0 {
            self.slots.clear();
            return;
        }
        self.slots.resize(total, None);
        if let (Some(indices), Some(items)) = (
            patch.get("indices").and_then(Value::as_array),
            patch.get("backgroundTasks").and_then(Value::as_array),
        ) {
            for (index, item) in indices.iter().zip(items) {
                if let Some(slot) = index
                    .as_u64()
                    .and_then(|value| usize::try_from(value).ok())
                    .filter(|&slot| slot < self.slots.len())
                {
                    self.slots[slot] = parse_task(item);
                }
            }
        }
    }

    fn publish(&mut self) -> Option<Value> {
        let tasks: Vec<&BackgroundTask> = self
            .slots
            .iter()
            .flatten()
            .take(MAX_PUBLISHED_TASKS)
            .collect();
        let waiting = !self.fully_idle
            && self.run_status == RunStatus::Idle
            && tasks.iter().any(|task| !task.is_daemon);
        let next = if tasks.is_empty() && !waiting {
            Value::Null
        } else {
            json!({
                "waiting": waiting,
                "tasks": tasks.iter().map(|task| task.to_value()).collect::<Vec<_>>(),
            })
        };
        if self.published.as_ref() == Some(&next) {
            return None;
        }
        if self.published.is_none() && next.is_null() {
            return None;
        }
        self.published = Some(next.clone());
        Some(next)
    }
}

impl BackgroundTask {
    fn to_value(&self) -> Value {
        let mut entry = json!({
            "id": self.id,
            "kind": self.kind,
            "summary": self.summary,
            "isDaemon": self.is_daemon,
        });
        if let Some(description) = &self.description {
            entry["description"] = json!(description);
        }
        if let Some(started_at) = &self.started_at {
            entry["startedAt"] = json!(started_at);
        }
        entry
    }
}

fn parse_task(value: &Value) -> Option<BackgroundTask> {
    let snapshot = value.get("taskSnapshot").unwrap_or(value);
    let id = clean_text(snapshot.get("taskId")?, MAX_ID_CHARS)?;
    let tool_name = snapshot["toolName"].as_str().unwrap_or_default();
    let kind = match tool_name {
        "schedule" => "schedule",
        "run_command" => "shell",
        _ => "task",
    };
    let description = snapshot
        .get("description")
        .and_then(|raw| clean_text(raw, MAX_DESCRIPTION_CHARS));
    let summary = snapshot
        .get("toolSummary")
        .and_then(|raw| clean_text(raw, MAX_SUMMARY_CHARS))
        .or_else(|| {
            description
                .as_deref()
                .map(|text| truncate_chars(text, MAX_SUMMARY_CHARS))
        })
        .unwrap_or_else(|| match kind {
            "schedule" => "Scheduled timer".to_owned(),
            "shell" => "Background command".to_owned(),
            _ => "Background task".to_owned(),
        });
    let description = description.filter(|text| text != &summary);
    let started_at = snapshot
        .get("startTime")
        .and_then(Value::as_str)
        .filter(|raw| chrono::DateTime::parse_from_rfc3339(raw).is_ok())
        .map(str::to_owned);
    Some(BackgroundTask {
        id,
        kind,
        summary,
        description,
        is_daemon: snapshot["isDaemon"] == true,
        started_at,
    })
}

fn clean_text(value: &Value, max_chars: usize) -> Option<String> {
    let raw = value.as_str()?;
    let cleaned: String = raw
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(truncate_chars(trimmed, max_chars))
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    text.chars().take(max_chars).collect()
}

#[cfg(test)]
mod tests;
