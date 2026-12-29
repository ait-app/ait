use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

use chrono::Utc;
use serde_json::{Value, json};

use super::acp_config::text;
use super::acp_permissions::Pending;
use super::acp_transport;
use super::diagnostics::Diagnostics;
use super::tool_detail::{MARKER, truncate};
use provider_core::ports::agent_session::{AgentSessionError, AgentTurnEvent};
use provider_core::protocol::{timeline::NativeItem, usage::AgentUsage};

const MAX_TEXT: usize = 128 * 1024;
const MAX_ITEMS: usize = 4096;

#[derive(Debug)]
struct Text {
    source: Option<String>,
    entry: NativeItem,
    buffer: String,
}

/// Project native ACP notifications into bounded AIT timeline and progress events.
#[derive(Debug, Default)]
pub struct Stream {
    /// Events waiting for the owning session to deliver to its host.
    pub events: VecDeque<AgentTurnEvent>,
    current: Option<Text>,
    tools: BTreeMap<String, Value>,
    completed_tools: BTreeSet<String>,
    turn: String,
    sequence: usize,
    observation: usize,
    has_todos: bool,
    native_todos: bool,
    /// Most recently completed assistant text in the current turn.
    pub last_message: Option<String>,
    images: crate::images::ImageStore,
    compactions: crate::compaction::Compactions,
    /// Opening identity for older journals whose compaction end omits a native ID.
    pub native_compaction: Option<String>,
}

impl Stream {
    /// Create an empty projection using `images` for durable native image references.
    #[must_use]
    pub fn new(images: crate::images::ImageStore) -> Self {
        Self {
            images,
            ..Self::default()
        }
    }

    /// Settle the active ACP prompt from its correlated JSON-RPC `response`.
    ///
    /// Flushes buffered output, closes open compactions, records a native error in
    /// `diagnostics` and queues a resolution for every outstanding permission in `pending`.
    ///
    /// # Returns
    ///
    /// The terminal turn event for the caller to queue: `Cancelled`, `Completed` for an
    /// ordinary end, refusal or token/turn limit, and `Failed` otherwise.
    pub fn settle(
        &mut self,
        response: &Value,
        pending: &mut BTreeMap<String, Pending>,
        diagnostics: &Diagnostics,
    ) -> AgentTurnEvent {
        self.flush();
        self.finish_compactions();
        if let Some(error) = response.get("error") {
            diagnostics.observe_native(error, "rpc", "session/prompt");
        }
        let event = match acp_transport::response(response) {
            Ok(result) => match result["stopReason"].as_str() {
                Some("cancelled") => AgentTurnEvent::Cancelled,
                Some("end_turn" | "max_tokens" | "max_turn_requests" | "refusal") => {
                    AgentTurnEvent::Completed(self.last_message.clone())
                }
                _ => AgentTurnEvent::Failed,
            },
            Err(_) => AgentTurnEvent::Failed,
        };
        self.events.extend(
            std::mem::take(pending)
                .into_keys()
                .map(AgentTurnEvent::PermissionResolved),
        );
        event
    }

    /// Reset per-turn state to `turn`, preserving events already queued for the host.
    pub fn begin(&mut self, turn: String) {
        self.turn = turn;
        self.sequence = 0;
        self.observation = 0;
        self.last_message = None;
        self.current = None;
        self.tools.clear();
        self.completed_tools.clear();
        self.compactions = crate::compaction::Compactions::default();
        self.native_compaction = None;
        self.native_todos = false;
    }

    /// Queue events from one native `update`; malformed or oversized content fails.
    ///
    /// # Errors
    ///
    /// Returns [`AgentSessionError::Failed`] for malformed or oversized content.
    pub fn update(&mut self, update: &Value) -> Result<(), AgentSessionError> {
        match update["sessionUpdate"].as_str() {
            Some("agent_message_chunk") => self.chunk("assistant_message", update),
            Some("agent_thought_chunk") => self.chunk("reasoning", update),
            Some("tool_call" | "tool_call_update") => self.tool(update),
            Some("plan") => self.todos(&update["entries"]),
            Some("compaction_update") => {
                let status = match update["status"].as_str() {
                    Some("in_progress") => "loading",
                    Some("completed") => "completed",
                    Some("failed" | "cancelled") => "failed",
                    _ => return Ok(()),
                };
                self.compaction(text(update, "compactionId")?, status, None)
            }
            Some("usage_update") => {
                let usage = AgentUsage {
                    context_window_used_tokens: Some(
                        update["used"].as_u64().ok_or(AgentSessionError::Failed)?,
                    ),
                    context_window_max_tokens: Some(
                        update["size"].as_u64().ok_or(AgentSessionError::Failed)?,
                    ),
                    ..AgentUsage::default()
                };
                if !usage.is_valid() {
                    return Err(AgentSessionError::Failed);
                }
                self.events.push_back(AgentTurnEvent::Usage(usage));
                Ok(())
            }
            // Unknown extension notifications
            // have no authority over the host's lifecycle or execution policy.
            _ => Ok(()),
        }
    }

    /// Queue a complete native task list, retaining empty snapshots as explicit clears.
    ///
    /// # Errors
    ///
    /// Returns [`AgentSessionError::Failed`] for malformed or oversized entries, or too many
    /// display items in the current turn. Entries use the native `content`/`status` shape.
    pub fn todos(&mut self, entries: &Value) -> Result<(), AgentSessionError> {
        let item = crate::todo::snapshot(entries)?;
        self.native_todos = true;
        self.todo_snapshot(item)
    }

    fn todo_snapshot(&mut self, item: Value) -> Result<(), AgentSessionError> {
        self.flush();
        self.sequence += 1;
        if self.sequence > MAX_ITEMS {
            return Err(AgentSessionError::Failed);
        }
        self.has_todos = item["items"]
            .as_array()
            .is_some_and(|items| !items.is_empty());
        let entry = self.entry(format!("native:{}:plan:{}", self.turn, self.sequence), item);
        self.events.push_back(AgentTurnEvent::Timeline(entry));
        Ok(())
    }

    /// Clear a preceding native task list when its provider resets task ownership.
    ///
    /// # Errors
    ///
    /// Returns [`AgentSessionError::Failed`] if the current turn's display item limit is hit.
    pub fn clear_todos(&mut self) -> Result<(), AgentSessionError> {
        if self.has_todos {
            self.todos(&json!([]))?;
        }
        Ok(())
    }

    /// Publish one bounded, deduplicated native compaction lifecycle marker.
    /// `id` identifies the marker; `status` and optional `trigger` describe its transition.
    /// Invalid marker identities or metadata return a protocol error.
    ///
    /// # Errors
    ///
    /// Returns [`AgentSessionError::Failed`] for an invalid marker identity or metadata.
    pub fn compaction(
        &mut self,
        id: &str,
        status: &'static str,
        trigger: Option<&str>,
    ) -> Result<(), AgentSessionError> {
        self.flush();
        if let Some(item) = self.compactions.marker(id, status, trigger)? {
            let entry = self.entry(
                format!("native:{}:compaction:{id}:{status}", self.turn),
                item,
            );
            self.events.push_back(AgentTurnEvent::Timeline(entry));
        }
        Ok(())
    }

    /// Stop pending loading markers when native execution ends without closing them.
    ///
    /// # Panics
    ///
    /// Panics if a pending marker lacks its `compactionId`, which [`Self::compaction`] always
    /// records.
    pub fn finish_compactions(&mut self) {
        for item in self.compactions.fail_pending() {
            let id = item["compactionId"]
                .as_str()
                .expect("native compaction identity");
            let entry = self.entry(format!("native:{}:compaction:{id}:failed", self.turn), item);
            self.events.push_back(AgentTurnEvent::Timeline(entry));
        }
    }

    fn chunk(&mut self, kind: &str, update: &Value) -> Result<(), AgentSessionError> {
        let delta = match update["content"]["type"].as_str() {
            Some("text") => Cow::Borrowed(
                update["content"]["text"]
                    .as_str()
                    .ok_or(AgentSessionError::Failed)?,
            ),
            Some("image") if kind == "assistant_message" => {
                Cow::Owned(self.images.render(&update["content"])?)
            }
            _ => return Err(AgentSessionError::Failed),
        };
        if delta.is_empty() {
            return Ok(());
        }
        let source = update
            .get("messageId")
            .map(|_| text(update, "messageId").map(str::to_owned))
            .transpose()?;
        if self
            .current
            .as_ref()
            .is_some_and(|current| current.source != source || current.entry.item["type"] != kind)
        {
            self.flush();
        }
        if self.current.is_none() {
            self.sequence += 1;
            if self.sequence > MAX_ITEMS {
                return Err(AgentSessionError::Failed);
            }
            let key = format!("native:{}:text:{}", self.turn, self.sequence);
            let mut item = json!({"type":kind,"text":""});
            if kind == "assistant_message" {
                item["messageId"] = json!(key);
            }
            self.current = Some(Text {
                source,
                entry: self.entry(key, item),
                buffer: String::new(),
            });
        }
        let current = self.current.as_mut().ok_or(AgentSessionError::Failed)?;
        if current.buffer.len().saturating_add(delta.len()) > MAX_TEXT {
            return Err(AgentSessionError::Failed);
        }
        // Keep the accumulated text separate from the transmitted delta: progress is appended
        // by the existing timeline store, while the completed item replaces that progress.
        current.buffer.push_str(&delta);
        let mut progress = current.entry.clone();
        progress.item["text"] = json!(delta);
        self.observation += 1;
        self.events.push_back(AgentTurnEvent::Progress {
            observation: format!("{}:{}", self.turn, self.observation),
            entry: progress,
        });
        Ok(())
    }

    fn tool(&mut self, update: &Value) -> Result<(), AgentSessionError> {
        self.flush();
        let id = text(update, "toolCallId")?;
        if !self.tools.contains_key(id)
            && (self.tools.len() >= 128
                || self.tools.len() + self.completed_tools.len() >= MAX_ITEMS)
        {
            return Err(AgentSessionError::Failed);
        }
        if self.completed_tools.contains(id) {
            return Err(AgentSessionError::Failed);
        }
        let snapshot = self
            .tools
            .entry(id.to_owned())
            .or_insert_with(|| json!({"title":id,"status":"pending"}));
        let fields = snapshot.as_object_mut().ok_or(AgentSessionError::Failed)?;
        for key in [
            "title",
            "kind",
            "status",
            "content",
            "locations",
            "rawInput",
            "rawOutput",
        ] {
            if let Some(value) = update.get(key) {
                let projected = if key == "content" {
                    tool_content(&self.images, value)?
                } else {
                    preview(value)
                };
                fields.insert(key.to_owned(), projected);
            }
        }
        let status = match snapshot["status"].as_str() {
            Some("pending" | "in_progress") => "running",
            Some("completed") => "completed",
            Some("failed") => "failed",
            Some("cancelled" | "canceled") => "canceled",
            _ => return Err(AgentSessionError::Failed),
        };
        let item = json!({"type":"tool_call","callId":id,"name":snapshot["title"],"status":status,
            "detail":{"type":"unknown","input":snapshot["rawInput"],
                "output":snapshot.get("rawOutput").unwrap_or(&snapshot["content"])},
            "metadata":{"kind":snapshot["kind"],"title":snapshot["title"]},
            "error":if status == "failed" { json!({"message":"Provider tool failed"}) } else { Value::Null }});
        let todo = (status == "completed" && !self.native_todos)
            .then(|| crate::todo::tool_input(snapshot["title"].as_str()?, &snapshot["rawInput"]))
            .flatten();
        let entry = self.entry(format!("native:{}:tool:{id}", self.turn), item);
        if status == "running" {
            self.observation += 1;
            self.events.push_back(AgentTurnEvent::Progress {
                observation: format!("{}:{}", self.turn, self.observation),
                entry,
            });
        } else {
            self.events.push_back(AgentTurnEvent::Timeline(entry));
            self.tools.remove(id);
            self.completed_tools.insert(id.to_owned());
        }
        if let Some(item) = todo {
            self.todo_snapshot(item)?;
        }
        Ok(())
    }

    /// Finish buffered text as a durable timeline event and retain the last assistant message.
    pub fn flush(&mut self) {
        if let Some(mut current) = self.current.take() {
            current.entry.item["text"] = json!(current.buffer);
            if current.entry.item["type"] == "assistant_message" {
                self.last_message = current.entry.item["text"].as_str().map(str::to_owned);
            }
            self.events
                .push_back(AgentTurnEvent::Timeline(current.entry));
        }
    }

    fn entry(&self, key: String, item: Value) -> NativeItem {
        NativeItem {
            key,
            turn_id: Some(self.turn.clone()),
            timestamp: Utc::now().to_rfc3339(),
            item,
        }
    }
}

/// Retain `value` within the display budget; text keeps its own characters when shortened.
fn preview(value: &Value) -> Value {
    const MAX_PREVIEW: usize = 32 * 1024;
    let encoded = value
        .as_str()
        .map_or_else(|| Cow::Owned(value.to_string()), Cow::Borrowed);
    match truncate(&encoded, MAX_PREVIEW, MARKER) {
        Cow::Borrowed(_) => value.clone(),
        Cow::Owned(text) => Value::String(text),
    }
}

fn tool_content(
    images: &crate::images::ImageStore,
    value: &Value,
) -> Result<Value, AgentSessionError> {
    let blocks = value.as_array().ok_or(AgentSessionError::Failed)?;
    let rendered = blocks.iter().map(|block| {
        if block["type"] == "content" && block["content"]["type"] == "image" {
            Ok(json!({"type":"content","content":{"type":"text","text":images.render(&block["content"])?}}))
        } else { Ok(block.clone()) }
    }).collect::<Result<Vec<_>, AgentSessionError>>()?;
    Ok(preview(&Value::Array(rendered)))
}

#[cfg(test)]
mod tests;
