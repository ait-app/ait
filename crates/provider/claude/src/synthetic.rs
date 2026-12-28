//! Classify text Claude Code writes as `user` records but no user typed.

use regex::Regex;
use serde_json::{Value, json};
use std::sync::LazyLock;

const TASK_NOTIFICATION_MARKER: &str = "<task-notification>";

static INTERRUPT_PLACEHOLDER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\[Request interrupted by user[^\]]*\]$").expect("valid regex"));
static LOCAL_COMMAND_STDOUT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\s*<local-command-stdout>[\s\S]*</local-command-stdout>\s*$")
        .expect("valid regex")
});

/// A background task finished; Claude Code wakes the model with a `<task-notification>` prompt.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct TaskNotification {
    pub(super) task_id: Option<String>,
    pub(super) tool_use_id: Option<String>,
    status: Option<String>,
    summary: Option<String>,
    output_file: Option<String>,
    raw: String,
}

impl TaskNotification {
    pub(super) fn parse(text: &str) -> Option<Self> {
        // Claude Code writes the notification as the whole record; a prompt that merely quotes
        // the marker is still the user's text.
        if !text.trim_start().starts_with(TASK_NOTIFICATION_MARKER) {
            return None;
        }
        Some(Self {
            task_id: tag(text, "task-id"),
            tool_use_id: tag(text, "tool-use-id").or_else(|| tag(text, "tool_use_id")),
            status: tag(text, "status"),
            summary: tag(text, "summary"),
            output_file: tag(text, "output-file").or_else(|| tag(text, "output_file")),
            raw: text.trim().to_owned(),
        })
    }

    /// Projects the notification as a completed tool row instead of a user bubble.
    pub(super) fn tool_call(&self, call: &str) -> Value {
        let status = self.status.as_deref().map(str::to_ascii_lowercase);
        let (status, error) = match status.as_deref() {
            Some("failed" | "error") => (
                "failed",
                json!({"message": self.summary.as_deref().unwrap_or("Background task failed")}),
            ),
            Some("canceled" | "cancelled" | "stopped" | "killed") => ("canceled", Value::Null),
            _ => ("completed", Value::Null),
        };
        let label = self.summary.clone().unwrap_or_else(|| {
            self.status.as_deref().map_or_else(
                || "Background task notification".to_owned(),
                |status| format!("Background task {}", status.to_ascii_lowercase()),
            )
        });
        let mut metadata = json!({"synthetic":true,"source":"claude_task_notification"});
        for (key, value) in [
            ("taskId", &self.task_id),
            ("toolUseId", &self.tool_use_id),
            ("status", &self.status),
            ("outputFile", &self.output_file),
        ] {
            if let Some(value) = value {
                metadata[key] = json!(value);
            }
        }
        json!({
            "type":"tool_call",
            "callId":call,
            "name":"task_notification",
            "status":status,
            "error":error,
            "detail":{"type":"plain_text","label":label,"icon":"wrench","text":self.raw},
            "metadata":metadata,
        })
    }
}

/// Claude Code marks `user` records it writes for the model, such as skill bodies and subagent
/// hand-backs, as meta or synthetic. A host that switches the model over the SDK control
/// channel leaves a `/model` command record marked `noCommandRan`, which nobody typed either;
/// Ait sets the model at launch, so only imported sessions hold one.
pub(super) fn injected(record: &Value) -> bool {
    record["isMeta"] == true || record["isSynthetic"] == true || record["noCommandRan"] == true
}

/// Extract `(message_id, prompt_content)` from an absorbed mid-turn user steer attachment.
///
/// Claude Code records mid-turn steers absorbed between tool calls as `attachment` records
/// with `attachment.type == "queued_command"` and `commandMode == "prompt"`, carrying the
/// original stdin UUID in `source_uuid`. Task notifications and subagent peer hand-backs use
/// the same attachment type but set `commandMode`, `origin`, or `isMeta`.
pub(super) fn queued_user_prompt(record: &Value) -> Option<(&str, &Value)> {
    if record["type"] != "attachment"
        || record["isSidechain"] == true
        || record
            .get("parent_tool_use_id")
            .is_some_and(|id| !id.is_null())
        || injected(record)
    {
        return None;
    }
    let attachment = record.get("attachment")?;
    if attachment["type"] != "queued_command"
        || attachment["commandMode"] != "prompt"
        || injected(attachment)
        || attachment
            .get("origin")
            .is_some_and(|origin| !origin.is_null())
    {
        return None;
    }
    let id = attachment["source_uuid"]
        .as_str()
        .or_else(|| record["uuid"].as_str())
        .filter(|id| !id.is_empty() && id.len() <= 1024)?;
    let prompt = attachment.get("prompt")?;
    Some((id, prompt))
}

/// Claude Code closes interrupted tool calls on resume with a synthetic `No response requested.`
/// assistant record; hide that placeholder while keeping API error notices visible.
pub(super) fn synthetic_closing_text(record: &Value, content: &str) -> bool {
    record["message"]["model"] == "<synthetic>"
        && record["isApiErrorMessage"] != true
        && content.trim() == "No response requested."
}

/// Returns the text a user bubble should show, or `None` for transcript noise.
///
/// Slash commands are recorded as `<command-name>`/`<command-args>` XML; they read back as the
/// command the user typed.
pub(super) fn user_text(original: &str) -> Option<String> {
    let text = original.trim();
    if text.is_empty()
        || INTERRUPT_PLACEHOLDER.is_match(text)
        || text == "No response requested."
        || LOCAL_COMMAND_STDOUT.is_match(text)
    {
        return None;
    }
    if !text.contains("<command-message>") && !text.contains("<command-name>") {
        return Some(original.to_owned());
    }
    // Prompts that mention the tags without a complete command record stay verbatim.
    let Some(command) = tag(text, "command-name").or_else(|| tag(text, "command-message")) else {
        return Some(original.to_owned());
    };
    let command = if command.starts_with('/') {
        command
    } else {
        format!("/{command}")
    };
    Some(match tag(text, "command-args") {
        Some(args) => format!("{command} {args}"),
        None => command,
    })
}

fn tag(text: &str, name: &str) -> Option<String> {
    let start = text.find(&format!("<{name}>"))? + name.len() + 2;
    let end = start + text[start..].find(&format!("</{name}>"))?;
    Some(text[start..end].trim())
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
mod tests;
