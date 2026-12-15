//! Native ACP identities drive both streaming and authoritative history replay.
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet, VecDeque},
};

use serde_json::{Value, json};

use provider_core::{
    ports::agent_session::{AgentSessionError, AgentTurnEvent},
    protocol::{timeline::NativeItem, usage::AgentUsage},
};
use provider_native::images::ImageStore;
use provider_native::{acp_config, tool_detail};

// JSON can expand each control byte to six bytes; leave room for entry metadata.
const TEXT_BYTES: usize = 96 * 1024;
const PREVIEW_BYTES: usize = 32 * 1024;

#[derive(Debug)]
struct Text {
    source: String,
    entry: NativeItem,
    buffer: String,
    segment: usize,
}

/// Bounded native projections, sharing identities across live updates and history replay.
#[derive(Debug, Default)]
pub(super) struct Stream {
    pub(super) links: super::subagents::Links,
    pub(super) child_frames: Vec<Value>,
    pub(super) events: VecDeque<AgentTurnEvent>,
    pub(super) last_message: Option<String>,
    pub(super) clients: BTreeMap<String, String>,
    pub(super) users: Vec<String>,
    /// Input and compaction IDs in ACP replay order, independent of retained display rows.
    pub(super) replay_ids: Vec<String>,
    /// A partial projection cannot replace the complete local timeline.
    pub(super) partial: bool,
    /// Keys already shown for the current input, before authoritative settlement.
    pub(super) provisional: BTreeSet<String>,
    current: Option<Text>,
    last_source: Option<String>,
    segments: BTreeMap<String, usize>,
    tools: BTreeMap<String, Value>,
    turn: Option<String>,
    foreground_turn: Option<String>,
    observation: u64,
    plan_sequence: u64,
    native_plan: bool,
    images: ImageStore,
    cwd: Option<String>,
    compactions: provider_native::compaction::Compactions,
}

impl Stream {
    /// Use the supplied private image store for native embedded image content.
    pub(super) fn new(images: ImageStore) -> Self {
        Self {
            images,
            ..Self::default()
        }
    }

    /// Resolve relative tool file paths against the session directory `cwd`.
    pub(super) fn with_cwd(mut self, cwd: &str) -> Self {
        self.cwd = Some(cwd.to_owned());
        self
    }

    /// Drop a completed or unprojectable prefix while preserving native identities.
    pub(super) fn discard_projection(&mut self) {
        let mut fresh = Self::new(self.images.clone());
        fresh.cwd = self.cwd.take();
        fresh.replay_ids = std::mem::take(&mut self.replay_ids);
        fresh.child_frames = std::mem::take(&mut self.child_frames);
        *self = fresh;
    }

    /// Associate live ACP updates with the accepted input while native user IDs are unavailable.
    pub(super) fn for_turn(images: ImageStore, turn: String) -> Self {
        Self {
            foreground_turn: Some(turn),
            ..Self::new(images)
        }
    }

    /// Project submitted input before its reply; authoritative replay replaces these display rows.
    /// Image materialization and invalid content errors are returned before native submission.
    pub(super) fn submitted(
        images: ImageStore,
        turn: &str,
        blocks: &[Value],
    ) -> Result<Vec<NativeItem>, AgentSessionError> {
        let id = format!("submitted:{turn}");
        let mut stream = Self::for_turn(images, turn.to_owned());
        stream.clients.insert(id.clone(), turn.to_owned());
        for block in blocks {
            stream.chunk("user_message", &id, block)?;
        }
        stream.flush();
        Ok(stream
            .events
            .into_iter()
            .filter_map(|event| {
                if let AgentTurnEvent::Timeline(entry) = event {
                    Some(entry)
                } else {
                    None
                }
            })
            .collect())
    }

    /// Consume one ACP update; malformed supported content and resource excesses fail.
    pub(super) fn update(&mut self, update: &Value) -> Result<(), AgentSessionError> {
        match update["sessionUpdate"].as_str() {
            Some("user_message_chunk") => self.chunk(
                "user_message",
                acp_config::text(update, "messageId")?,
                &update["content"],
            ),
            Some("agent_message_chunk") => self.chunk(
                "assistant_message",
                acp_config::text(update, "messageId")?,
                &update["content"],
            ),
            Some("agent_thought_chunk") => self.chunk(
                "reasoning",
                acp_config::text(update, "messageId")?,
                &update["content"],
            ),
            Some("tool_call" | "tool_call_update") => self.tool(update),
            Some("plan") => {
                let item = provider_native::todo::snapshot(&update["entries"])?;
                self.native_plan = true;
                self.flush();
                self.plan_sequence += 1;
                let turn = self.foreground_turn.as_ref().or(self.turn.as_ref());
                let entry = self.entry(
                    &format!(
                        "plan:{}:{}",
                        turn.map_or("session", String::as_str),
                        self.plan_sequence
                    ),
                    item,
                );
                self.events.push_back(AgentTurnEvent::Timeline(entry));
                Ok(())
            }
            Some("session_info_update")
                if update
                    .pointer("/_meta/opencode~1compaction")
                    .is_some_and(Value::is_object) =>
            {
                let marker = &update["_meta"]["opencode/compaction"];
                let status = match marker["status"].as_str() {
                    Some("started") => "loading",
                    Some("completed") => "completed",
                    Some("failed") => "failed",
                    _ => return Ok(()),
                };
                self.compaction(
                    acp_config::text(marker, "messageId")?,
                    status,
                    marker["reason"].as_str(),
                )
            }
            Some("usage_update") => {
                let usage = AgentUsage {
                    // Native ACP can report an aborted placeholder's zero counters instead of
                    // the preceding model request. Zero does not establish an empty context.
                    context_window_used_tokens: update["used"].as_u64().filter(|used| *used > 0),
                    context_window_max_tokens: update["size"].as_u64(),
                    total_cost_usd: if update["cost"]["currency"] == "USD" {
                        update["cost"]["amount"].as_f64()
                    } else {
                        None
                    },
                    ..AgentUsage::default()
                };
                if !usage.is_valid() {
                    return Err(AgentSessionError::Failed);
                }
                self.events.push_back(AgentTurnEvent::Usage(usage));
                Ok(())
            }
            _ => Ok(()),
        }
    }

    fn compaction(
        &mut self,
        id: &str,
        status: &'static str,
        trigger: Option<&str>,
    ) -> Result<(), AgentSessionError> {
        self.flush();
        if let Some(item) = self.compactions.marker(id, status, trigger)? {
            let entry = self.entry(&format!("compaction:{id}:{status}"), item);
            self.events.push_back(AgentTurnEvent::Timeline(entry));
        }
        Ok(())
    }

    /// Stop pending loading markers when native execution ends without closing them.
    pub(super) fn finish_compactions(&mut self) {
        for item in self.compactions.fail_pending() {
            let id = item["compactionId"]
                .as_str()
                .expect("native compaction identity");
            let entry = self.entry(&format!("compaction:{id}:failed"), item);
            self.events.push_back(AgentTurnEvent::Timeline(entry));
        }
    }

    fn chunk(&mut self, kind: &str, id: &str, content: &Value) -> Result<(), AgentSessionError> {
        let delta = match content["type"].as_str() {
            Some("text") => {
                Cow::Borrowed(content["text"].as_str().ok_or(AgentSessionError::Failed)?)
            }
            Some("image") => Cow::Owned(image(&self.images, content)?),
            // Resource links are visible without reading user files on the client's behalf.
            Some("resource_link") => Cow::Owned(format!(
                "[{}]({})",
                content["name"].as_str().unwrap_or("Resource"),
                content["uri"].as_str().ok_or(AgentSessionError::Failed)?
            )),
            _ => return Err(AgentSessionError::Failed),
        };
        if delta.is_empty() {
            return Ok(());
        }
        if self
            .current
            .as_ref()
            .is_some_and(|current| current.source != id || current.entry.item["type"] != kind)
        {
            self.flush();
        }
        if self.current.is_none() {
            if kind == "user_message" {
                self.turn = Some(id.to_owned());
                if self.users.last().is_none_or(|previous| previous != id) {
                    self.users.push(id.to_owned());
                    self.plan_sequence = 0;
                    self.native_plan = false;
                    self.last_message = None;
                    self.last_source = None;
                }
            }
            let source = format!("{id}:{kind}");
            let segment = *self.segments.entry(source).or_default();
            let mut item = json!({"type":kind,"text":"","messageId":id});
            if kind == "user_message" {
                item["clientMessageId"] = json!(self.clients.get(id).map_or(id, String::as_str));
            }
            self.current = Some(Text {
                source: id.to_owned(),
                segment,
                entry: self.entry(&format!("text:{id}:{kind}:{segment}"), item),
                buffer: String::new(),
            });
        }
        // Deterministic UTF-8 chunks keep individual display entries under the timeline budget.
        let mut remaining = delta.as_ref();
        while !remaining.is_empty() {
            let current = self.current.as_mut().ok_or(AgentSessionError::Failed)?;
            let available = TEXT_BYTES - current.buffer.len();
            let count = remaining.floor_char_boundary(available.min(remaining.len()));
            if count == 0 {
                self.split_text()?;
                continue;
            }
            current.buffer.push_str(&remaining[..count]);
            let mut progress = current.entry.clone();
            progress.item["text"] = json!(&remaining[..count]);
            self.observation += 1;
            self.events.push_back(AgentTurnEvent::Progress {
                observation: format!("{}:{}", progress.key, self.observation),
                entry: progress,
            });
            remaining = &remaining[count..];
        }
        Ok(())
    }

    fn split_text(&mut self) -> Result<(), AgentSessionError> {
        let current = self.current.as_ref().ok_or(AgentSessionError::Failed)?;
        let id = current.source.clone();
        let kind = current.entry.item["type"]
            .as_str()
            .ok_or(AgentSessionError::Failed)?
            .to_owned();
        self.flush();
        let segment = *self
            .segments
            .get(&format!("{id}:{kind}"))
            .ok_or(AgentSessionError::Failed)?;
        let mut item = json!({"type":kind,"text":"","messageId":id});
        if kind == "user_message" {
            item["clientMessageId"] =
                json!(self.clients.get(&id).map_or(id.as_str(), String::as_str));
        }
        self.current = Some(Text {
            source: id.clone(),
            segment,
            entry: self.entry(&format!("text:{id}:{kind}:{segment}"), item),
            buffer: String::new(),
        });
        Ok(())
    }

    fn tool(&mut self, update: &Value) -> Result<(), AgentSessionError> {
        self.flush();
        let id = acp_config::text(update, "toolCallId")?;
        if self.tools.len() >= 128 && !self.tools.contains_key(id) {
            return Err(AgentSessionError::Failed);
        }
        let snapshot = self
            .tools
            .entry(id.to_owned())
            .or_insert_with(|| json!({"title":id,"status":"pending"}));
        merge_snapshot(snapshot, update);
        let status = match snapshot["status"].as_str() {
            Some("pending" | "in_progress") => "running",
            Some("completed") => "completed",
            Some("failed") => "failed",
            _ => return Err(AgentSessionError::Failed),
        };
        let details = super::tool::details(snapshot, self.cwd.as_deref());
        let error = if status == "failed" {
            let text = super::tool::content_text(&snapshot["content"])
                .or_else(|| snapshot["rawOutput"]["error"].as_str().map(str::to_owned))
                .unwrap_or_else(|| "OpenCode tool failed".into());
            json!(tool_detail::truncate(
                &text,
                PREVIEW_BYTES,
                tool_detail::MARKER
            ))
        } else {
            Value::Null
        };
        let metadata = json!({
            "kind": snapshot["kind"],
            "title": snapshot["title"],
            "locations": snapshot["locations"],
        });
        let name = snapshot["title"].clone();
        let todo = (status == "completed" && !self.native_plan)
            .then(|| {
                provider_native::todo::tool_input(
                    snapshot["title"].as_str()?,
                    &snapshot["rawInput"],
                )
            })
            .flatten();
        if status != "running" {
            self.tools.remove(id);
        }
        // One row per changed file: the first keeps the native ID, later ones use `:file:N`.
        for (index, detail) in details.into_iter().enumerate() {
            let call = if index == 0 {
                id.to_owned()
            } else {
                format!("{id}:file:{index}")
            };
            let item = json!({"type":"tool_call","callId":call,"name":name,"status":status,
                "detail":detail,"metadata":metadata,"error":error});
            let entry = self.entry(&format!("tool:{call}"), item);
            self.observation += 1;
            self.events.push_back(AgentTurnEvent::Progress {
                observation: format!("{}:{}", entry.key, self.observation),
                entry: entry.clone(),
            });
            if status != "running" {
                self.events.push_back(AgentTurnEvent::Timeline(entry));
            }
        }
        if let Some(item) = todo {
            let entry = self.entry(&format!("tool:{id}:todo"), item);
            self.events.push_back(AgentTurnEvent::Timeline(entry));
        }
        Ok(())
    }

    /// Complete the current deterministic text segment without changing its native identity.
    pub(super) fn flush(&mut self) {
        if let Some(mut current) = self.current.take() {
            if current.buffer.is_empty() {
                return;
            }
            self.segments.insert(
                format!(
                    "{}:{}",
                    current.source,
                    current.entry.item["type"].as_str().unwrap_or_default()
                ),
                current.segment + 1,
            );
            if current.entry.item["type"] == "assistant_message" {
                if self.last_source.as_deref() != Some(&current.source) {
                    self.last_source = Some(current.source.clone());
                    self.last_message = Some(String::new());
                }
                if let Some(message) = &mut self.last_message {
                    let length = current.buffer.floor_char_boundary(
                        (8 * 1024 * 1024 - message.len()).min(current.buffer.len()),
                    );
                    message.push_str(&current.buffer[..length]);
                }
            }
            current.entry.item["text"] = json!(current.buffer);
            self.events
                .push_back(AgentTurnEvent::Timeline(current.entry));
        }
    }

    fn entry(&self, key: &str, item: Value) -> NativeItem {
        NativeItem {
            key: format!("native:opencode:acp-v1:{key}"),
            turn_id: self
                .foreground_turn
                .as_ref()
                .or(self.turn.as_ref())
                .cloned(),
            // ACP omits message timestamps. The host retains the first observation timestamp
            // when this native key is replayed; session/list supplies native activity time.
            timestamp: chrono::Utc::now().to_rfc3339(),
            item,
        }
    }
}

/// Merge an ACP tool update into its snapshot, bounding every field except whole file edits.
fn merge_snapshot(snapshot: &mut Value, update: &Value) {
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
            let whole = matches!(snapshot["kind"].as_str(), Some("edit" | "delete"))
                && matches!(key, "content" | "rawInput" | "rawOutput");
            snapshot[key] = if whole {
                // File cards are typed from the whole update; their fields are bounded later.
                value.clone()
            } else if key == "content"
                && matches!(
                    snapshot["kind"].as_str(),
                    Some("execute" | "read" | "search" | "fetch")
                )
                && let Some(text) = super::tool::content_text(value)
            {
                preview(&json!(text))
            } else {
                preview(
                    if key == "rawOutput"
                        && matches!(
                            snapshot["kind"].as_str(),
                            Some("execute" | "read" | "search" | "fetch")
                        )
                    {
                        super::tool::raw_output(value)
                    } else {
                        value
                    },
                )
            };
        }
    }
}

fn image(images: &ImageStore, content: &Value) -> Result<String, AgentSessionError> {
    if content.get("data").is_none()
        && let Some(uri) = content["uri"].as_str()
    {
        let uri = reqwest::Url::parse(uri).map_err(|_| AgentSessionError::Failed)?;
        if uri.scheme() == "file" {
            let path = uri.to_file_path().map_err(|()| AgentSessionError::Failed)?;
            return images.render(&json!(path.to_string_lossy()));
        }
        return images.render(&json!({"url":uri.as_str()}));
    }
    images.render(content)
}

#[cfg(test)]
mod tests;

/// Bound a display value to the preview budget, stringifying it only when it is over.
pub(super) fn preview(value: &Value) -> Value {
    let text = value
        .as_str()
        .map_or_else(|| Cow::Owned(value.to_string()), Cow::Borrowed);
    match tool_detail::truncate(&text, PREVIEW_BYTES, tool_detail::MARKER) {
        Cow::Borrowed(_) => value.clone(),
        Cow::Owned(truncated) => json!(truncated),
    }
}
