use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

use chrono::Utc;
use serde_json::{Value, json};
use uuid::Uuid;

use super::config::text;
use provider_core::ports::agent_session::{AgentSessionError, AgentTurnEvent};
use provider_core::protocol::timeline::NativeItem;

const MAX_ITEMS: usize = 4096;
const MAX_TEXT: usize = 192 * 1024;
/// Since Claude Code 2.1.271 an auto-mode subagent hands its report to the caller through this
/// tool instead of its final text, so the report is shown as the subagent's final message.
pub(super) const SUBAGENT_HANDBACK: &str = "SubagentHandback";

#[derive(Debug)]
struct StreamBlock {
    kind: String,
    ordinal: usize,
    has_delta: bool,
}

#[derive(Debug, Default)]
pub(super) struct Stream {
    images: provider_native::images::ImageStore,
    pub(super) events: VecDeque<AgentTurnEvent>,
    pub(super) last_message: Option<String>,
    pub(super) tools: BTreeMap<String, Value>,
    pub(super) tasks: super::tasks::Tasks,
    completed: BTreeSet<String>,
    messages: BTreeMap<String, usize>,
    partial_bytes: BTreeMap<String, usize>,
    message_id: Option<String>,
    blocks: BTreeMap<u64, StreamBlock>,
    next_block: usize,
    blocks_without_delta: usize,
    suppress_progress: bool,
    /// Identity of the compaction whose start was reported and whose boundary is still due.
    compacting: Option<String>,
    /// Subagent launches; their completion notices belong to the child, not the parent timeline.
    agent_calls: BTreeSet<String>,
    /// Handback calls shown as messages; their acknowledgements stay hidden.
    handbacks: BTreeSet<String>,
    /// Item ids each assistant record of this turn produced, by record uuid, so output that
    /// Claude Code discards and retries can be withdrawn.
    produced: BTreeMap<String, Vec<String>>,
    /// Whole-transcript replay: completed items span every turn, so the transcript's own size and
    /// record limits bound them instead of the per-turn item cap.
    replay: bool,
}

impl Stream {
    pub(super) fn observed_assistant(&self, record: &Value) -> bool {
        record["uuid"]
            .as_str()
            .is_some_and(|id| self.completed.contains(&format!("record:{id}")))
    }

    pub(super) fn new(images: provider_native::images::ImageStore) -> Self {
        Self {
            images,
            ..Self::default()
        }
    }

    /// Replay a complete native transcript, whose completed items may exceed one turn's cap.
    pub(super) fn replay(images: provider_native::images::ImageStore) -> Self {
        Self {
            images,
            replay: true,
            ..Self::default()
        }
    }

    /// Start a new turn while keeping undelivered events and session-scoped background state:
    /// running tasks, subagent launches and handbacks can complete in a later turn.
    pub(super) fn next_turn(&mut self) {
        *self = Self {
            images: self.images.clone(),
            events: std::mem::take(&mut self.events),
            tasks: std::mem::take(&mut self.tasks),
            agent_calls: std::mem::take(&mut self.agent_calls),
            handbacks: std::mem::take(&mut self.handbacks),
            ..Self::default()
        };
    }

    pub(super) fn result_text(
        &mut self,
        record: &Value,
        turn: &str,
    ) -> Result<Option<String>, AgentSessionError> {
        let structured = record
            .get("structured_output")
            .filter(|output| !output.is_null());
        let text = if let Some(output) = structured {
            Some(format!(
                "```json\n{}\n```",
                serde_json::to_string_pretty(output).map_err(|_| AgentSessionError::Failed)?
            ))
        } else {
            record["result"]
                .as_str()
                .filter(|text| !text.is_empty())
                .map(str::to_owned)
        };
        if let Some(text) = &text
            && (structured.is_some() || self.last_message.is_none())
        {
            let id = format!("result:{}", record["uuid"].as_str().unwrap_or(turn));
            self.complete(
                &id,
                json!({"type":"assistant_message","messageId":id,"text":text}),
                record,
            )?;
        }
        Ok(text.or_else(|| self.last_message.take()))
    }

    pub(super) fn record(&mut self, record: &Value) -> Result<(), AgentSessionError> {
        // Child transcripts belong to the provider, not to the parent's assistant output.
        if record
            .get("parent_tool_use_id")
            .is_some_and(|id| !id.is_null())
            || record["isSidechain"] == true
        {
            return Ok(());
        }
        if self.events.len() >= MAX_ITEMS
            || (!self.replay && self.completed.len() >= MAX_ITEMS)
            || self.tools.len() >= MAX_ITEMS
        {
            return Err(AgentSessionError::Failed);
        }
        for (id, snapshot) in self.tasks.observe(record)? {
            self.complete(&id, snapshot, record)?;
        }
        self.retract(record);
        match record["type"].as_str() {
            Some("stream_event") => self.partial(&record["event"]),
            Some("assistant") => self.assistant(record),
            Some("user") => self.user(record),
            Some("attachment") => self.attachment(record),
            Some("system") if record["subtype"] == "status" && record["status"] == "compacting" => {
                if self.compacting.is_none() {
                    let operation = record["uuid"]
                        .as_str()
                        .map_or_else(|| Uuid::new_v4().to_string(), str::to_owned);
                    self.complete(
                        &format!("compaction-start:{operation}"),
                        json!({"type":"compaction","compactionId":operation,"status":"loading"}),
                        record,
                    )?;
                    self.compacting = Some(operation);
                }
                Ok(())
            }
            Some("system") if record["subtype"] == "compact_boundary" => {
                let id = text(record, "uuid")?;
                let mut item = json!({"type":"compaction","status":"completed"});
                // The start and the boundary are separate rows, which a client can receive on
                // different timeline pages; only a shared identity lets it close the loading
                // marker then. A transcript replay has boundaries alone and adds none.
                if let Some(operation) = self.compacting.take() {
                    item["compactionId"] = json!(operation);
                }
                self.complete(id, item, record)
            }
            _ => Ok(()),
        }
    }

    fn partial(&mut self, event: &Value) -> Result<(), AgentSessionError> {
        match event["type"].as_str() {
            Some("message_start") => {
                let message = text(&event["message"], "id")?;
                if self.message_id.as_deref() != Some(message) {
                    self.message_id = Some(message.to_owned());
                    self.blocks.clear();
                    self.next_block = self.messages.get(message).copied().unwrap_or_default();
                    self.blocks_without_delta = 0;
                    // A snapshot received first cannot be matched to a later stream block.
                    self.suppress_progress = self.next_block != 0;
                }
            }
            Some("content_block_start") => {
                if self.blocks.len() >= MAX_ITEMS {
                    return Err(AgentSessionError::Failed);
                }
                let index = event["index"].as_u64().ok_or(AgentSessionError::Failed)?;
                let kind = text(&event["content_block"], "type")?;
                if let Some(block) = self.blocks.get(&index) {
                    if block.kind != kind {
                        return Err(AgentSessionError::Failed);
                    }
                } else {
                    // A block without text deltas may be absent from the assistant snapshot.
                    // Its ordinal is therefore ambiguous until the snapshot arrives.
                    self.suppress_progress |= self.blocks_without_delta != 0;
                    let message = self.message_id.as_ref().ok_or(AgentSessionError::Failed)?;
                    let ordinal = self
                        .next_block
                        .max(self.messages.get(message).copied().unwrap_or_default());
                    self.next_block = ordinal.saturating_add(1);
                    self.blocks_without_delta += 1;
                    self.blocks.insert(
                        index,
                        StreamBlock {
                            kind: kind.to_owned(),
                            ordinal,
                            has_delta: false,
                        },
                    );
                }
            }
            Some("content_block_delta") => {
                let index = event["index"].as_u64().ok_or(AgentSessionError::Failed)?;
                let block = self
                    .blocks
                    .get_mut(&index)
                    .ok_or(AgentSessionError::Failed)?;
                let field = match (block.kind.as_str(), event["delta"]["type"].as_str()) {
                    ("text", Some("text_delta")) => "text",
                    ("thinking", Some("thinking_delta")) => "thinking",
                    _ => return Ok(()),
                };
                let delta = event["delta"][field]
                    .as_str()
                    .ok_or(AgentSessionError::Failed)?;
                if delta.is_empty() {
                    return Ok(());
                }
                if !block.has_delta {
                    block.has_delta = true;
                    self.blocks_without_delta -= 1;
                }
                if self.suppress_progress {
                    return Ok(());
                }
                let message = self.message_id.as_ref().ok_or(AgentSessionError::Failed)?;
                let id = format!("{message}:{}", block.ordinal);
                if self.completed.contains(&id) {
                    return Ok(());
                }
                if self.partial_bytes.len() >= MAX_ITEMS && !self.partial_bytes.contains_key(&id) {
                    return Err(AgentSessionError::Failed);
                }
                let bytes = self.partial_bytes.entry(id.clone()).or_default();
                *bytes = bytes.saturating_add(delta.len());
                if *bytes > MAX_TEXT {
                    return Err(AgentSessionError::Failed);
                }
                let mut item = json!({"type":if field=="text" {"assistant_message"} else {"reasoning"},"text":delta});
                if field == "text" {
                    item["messageId"] = json!(id);
                }
                self.events.push_back(AgentTurnEvent::Progress {
                    observation: Uuid::new_v4().to_string(),
                    entry: entry(&id, item, &Value::Null),
                });
            }
            _ => {}
        }
        Ok(())
    }

    fn assistant(&mut self, record: &Value) -> Result<(), AgentSessionError> {
        let uuid = text(record, "uuid")?;
        if !self.completed.insert(format!("record:{uuid}")) {
            return Ok(());
        }
        let message = &record["message"];
        let id = text(message, "id")?;
        let blocks = message["content"]
            .as_array()
            .filter(|blocks| blocks.len() <= MAX_ITEMS)
            .ok_or(AgentSessionError::Failed)?;
        let mut produced = Vec::with_capacity(blocks.len());
        for block in blocks {
            let index = self.messages.entry(id.to_owned()).or_default();
            let key = format!("{id}:{index}");
            *index += 1;
            produced.push(key.clone());
            match block["type"].as_str() {
                Some("text" | "thinking") => {
                    let thinking = block["type"] == "thinking";
                    let content = block[if thinking { "thinking" } else { "text" }]
                        .as_str()
                        .ok_or(AgentSessionError::Failed)?;
                    if !thinking && super::synthetic::synthetic_closing_text(record, content) {
                        continue;
                    }
                    self.text(&key, content, thinking, record)?;
                }
                Some("tool_use") if block["name"] == SUBAGENT_HANDBACK => {
                    self.handbacks.insert(text(block, "id")?.to_owned());
                    if let Some(report) = block["input"]["message"]
                        .as_str()
                        .filter(|report| !report.trim().is_empty())
                    {
                        self.text(&key, report, false, record)?;
                    }
                }
                Some("tool_use") => {
                    let call = text(block, "id")?;
                    let item = json!({"type":"tool_call","callId":call,"name":text(block,"name")?,
                        "status":"running","error":null,"detail":provider_native::tool_detail::claude(text(block,"name")?, &block["input"])});
                    if matches!(text(block, "name")?, "Agent" | "Task") {
                        self.agent_calls.insert(call.to_owned());
                    }
                    if self.tools.insert(call.to_owned(), item.clone()).is_some() {
                        return Err(AgentSessionError::Failed);
                    }
                    let tool = format!("tool:{call}");
                    self.events.push_back(AgentTurnEvent::Progress {
                        observation: Uuid::new_v4().to_string(),
                        entry: entry(&tool, item, record),
                    });
                    produced.push(tool);
                }
                Some("image") => {
                    let image = self.images.render(block)?;
                    self.complete_image(&key, &image, record)?;
                }
                // Signatures and redacted thinking are not user-visible content.
                _ => {}
            }
        }
        self.produced.insert(uuid.to_owned(), produced);
        Ok(())
    }

    /// Withdraw the items of assistant records that Claude Code discarded.
    ///
    /// When a reply fails to parse, Claude Code drops it from its transcript and retries; the
    /// retry prompt names the dropped records in `retracted_message_uuids` and the next reply
    /// repeats them in `supersedes`. Unknown or already withdrawn records are ignored.
    fn retract(&mut self, record: &Value) {
        let field = match record["type"].as_str() {
            Some("user") => "retracted_message_uuids",
            Some("assistant") => "supersedes",
            _ => return,
        };
        let Some(uuids) = record[field].as_array() else {
            return;
        };
        let mut keys = Vec::new();
        for uuid in uuids.iter().filter_map(Value::as_str) {
            for id in self.produced.remove(uuid).into_iter().flatten() {
                if let Some(call) = id.strip_prefix("tool:") {
                    self.tools.remove(call);
                }
                self.partial_bytes.remove(&id);
                keys.push(native_key(&id));
            }
        }
        if !keys.is_empty() {
            // The discarded reply was the latest output, so it cannot stand as the turn's answer.
            self.last_message = None;
            self.events.push_back(AgentTurnEvent::Retracted(keys));
        }
    }

    fn text(
        &mut self,
        key: &str,
        content: &str,
        thinking: bool,
        record: &Value,
    ) -> Result<(), AgentSessionError> {
        if content.len() > MAX_TEXT {
            return Err(AgentSessionError::Failed);
        }
        let mut item =
            json!({"type":if thinking {"reasoning"} else {"assistant_message"},"text":content});
        if !thinking {
            item["messageId"] = json!(key);
            self.last_message = Some(content.to_owned());
        }
        self.complete(key, item, record)
    }

    fn attachment(&mut self, record: &Value) -> Result<(), AgentSessionError> {
        let Some((id, prompt)) = super::synthetic::queued_user_prompt(record) else {
            return Ok(());
        };
        let (messages, sources) = self.collect_prompt_parts(prompt)?;
        self.emit_user_message(id, messages, &sources, record)
    }

    fn user(&mut self, record: &Value) -> Result<(), AgentSessionError> {
        let content = &record["message"]["content"];
        // Injected prompts such as skill bodies and subagent hand-backs; tool results still apply.
        let injected = super::synthetic::injected(record);
        if let Some(blocks) = content.as_array() {
            for block in blocks {
                if block["type"] == "tool_result" {
                    let call = text(block, "tool_use_id")?;
                    let key = format!("tool:{call}");
                    if self.handbacks.remove(call) || self.completed.contains(&key) {
                        continue;
                    }
                    let mut item = self.tools.remove(call).ok_or(AgentSessionError::Failed)?;
                    let failed = block["is_error"] == true;
                    item["status"] = json!(if failed { "failed" } else { "completed" });
                    item["error"] = json!(failed.then_some("Native tool failed"));
                    let (content, images) = self.images.split(&block["content"])?;
                    provider_native::tool_detail::claude_result(&mut item["detail"], &content);
                    // Live records name the exact patch `tool_use_result`;
                    // transcripts `toolUseResult`.
                    if let Some(result) = record
                        .get("toolUseResult")
                        .or_else(|| record.get("tool_use_result"))
                    {
                        provider_native::tool_detail::claude_patch(&mut item["detail"], result);
                    }
                    self.complete(&key, item, record)?;
                    for (index, image) in images.iter().enumerate() {
                        self.complete_image(&format!("{key}:image:{index}"), image, record)?;
                    }
                }
            }
        }
        if injected {
            return Ok(());
        }
        let (messages, sources) = self.collect_prompt_parts(content)?;
        if messages.is_empty() && sources.is_empty() {
            return Ok(());
        }
        let id = text(record, "uuid")?;
        self.emit_user_message(id, messages, &sources, record)
    }

    fn collect_prompt_parts<'a>(
        &self,
        content: &'a Value,
    ) -> Result<(Vec<&'a str>, Vec<Cow<'a, str>>), AgentSessionError> {
        let mut messages = Vec::new();
        let mut sources = Vec::new();
        if let Some(content) = content.as_str() {
            messages.push(content);
        }
        if let Some(blocks) = content.as_array() {
            for block in blocks {
                if block["type"] == "text" {
                    messages.push(block["text"].as_str().ok_or(AgentSessionError::Failed)?);
                } else if block["type"] == "image" {
                    match self.images.source(block) {
                        Ok(source) => sources.push(source),
                        // Images referenced by file id or of an unknown format have no preview.
                        Err(_) => messages.push(provider_native::images::UNAVAILABLE_IMAGE),
                    }
                }
            }
        }
        Ok((messages, sources))
    }

    fn emit_user_message(
        &mut self,
        id: &str,
        messages: Vec<&str>,
        sources: &[Cow<'_, str>],
        record: &Value,
    ) -> Result<(), AgentSessionError> {
        if messages.is_empty() && sources.is_empty() {
            return Ok(());
        }
        let joined = messages.join("\n");
        if let Some(notification) = super::synthetic::TaskNotification::parse(&joined) {
            if notification
                .tool_use_id
                .as_ref()
                .is_some_and(|call| self.agent_calls.contains(call))
            {
                return Ok(());
            }
            let call = format!("task_notification_{id}");
            return self.complete(&call, notification.tool_call(&call), record);
        }
        let messages: Vec<_> = messages
            .into_iter()
            .filter_map(super::synthetic::user_text)
            .collect();
        if messages.is_empty() && sources.is_empty() {
            return Ok(());
        }
        let mut item = json!({"type":"user_message","messageId":id,"text":messages.join("\n")});
        if !sources.is_empty() {
            item["imageSources"] = json!(sources);
        }
        self.complete(id, item, record)
    }

    fn complete_image(
        &mut self,
        id: &str,
        image: &str,
        record: &Value,
    ) -> Result<(), AgentSessionError> {
        self.complete(
            id,
            json!({"type":"assistant_message","messageId":id,"text":image}),
            record,
        )
    }

    fn complete(&mut self, id: &str, item: Value, record: &Value) -> Result<(), AgentSessionError> {
        if serde_json::to_vec(&item)
            .map_err(|_| AgentSessionError::Failed)?
            .len()
            > MAX_TEXT
        {
            return Err(AgentSessionError::Failed);
        }
        if self.completed.insert(id.to_owned()) {
            self.partial_bytes.remove(id);
            self.events
                .push_back(AgentTurnEvent::Timeline(entry(id, item, record)));
        }
        Ok(())
    }
}

pub(super) fn entry(id: &str, item: Value, record: &Value) -> NativeItem {
    NativeItem {
        key: native_key(id),
        turn_id: None,
        timestamp: record["timestamp"]
            .as_str()
            .map_or_else(|| Utc::now().to_rfc3339(), str::to_owned),
        item,
    }
}

/// Timeline key of the Claude item `id`.
fn native_key(id: &str) -> String {
    format!("native:claude:{id}")
}
