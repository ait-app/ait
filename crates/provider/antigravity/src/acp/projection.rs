//! AGY tool semantics layered on the shared bounded ACP stream projection.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::{Arc, Mutex};

use provider_core::{
    ports::agent_session::{AgentSessionError, AgentTurnEvent},
    protocol::{prompt::PROMPT_TEXT_BYTES, timeline::NativeItem},
};
use provider_native::{
    acp_streaming::Stream,
    images::ImageStore,
    tool_detail::{MARKER, truncate},
};
use serde_json::{Value, json};

use super::daemons::{Daemon, DaemonKind, DaemonState, Daemons};

/// Byte budget for each text field copied from a tool's full arguments into its card.
const FIELD_BYTES: usize = 32 * 1024;
/// Byte budget for the replacement text of all `Edits` of one call, and for the diff built from it.
const EDITS_BYTES: usize = 64 * 1024;
/// The header line that opens each replacement's hunk in a synthesized diff.
const HUNK_HEADER: &str = "@@ @@\n";

#[derive(Debug)]
struct ActiveTool {
    entry: NativeItem,
    daemon: Option<Daemon>,
}

/// Pending mid-turn steering prompt awaiting native `user_message_chunk` confirmation.
#[derive(Debug, Clone)]
pub(super) struct PendingSteer {
    pub(super) client_message_id: Option<String>,
    pub(super) text: String,
    pub(super) image_sources: Vec<String>,
}

pub(super) type PendingSteers = Arc<Mutex<VecDeque<PendingSteer>>>;

/// Shared streaming projection plus the still-running AGY tool cards to settle on failure.
#[derive(Debug)]
pub(super) struct Projection {
    /// Shared text, images, compactions and context occupancy.
    pub(super) stream: Stream,
    /// Only releases with verified native background-work completion avoid compatibility notices.
    pub(super) completion_fixes: bool,
    /// True once the host has requested `session/cancel` for this turn.
    pub(super) cancelling: bool,
    tools: BTreeMap<String, ActiveTool>,
    cancelled_ids: BTreeSet<String>,
    /// Processes and cron schedules explicitly allowed to outlive their prompt on this connection.
    pub(super) daemons: Daemons,
    /// Bounded card arguments of still-running tools, built from the full native `rawInput`.
    pub(super) inputs: BTreeMap<String, Value>,
    turn: String,
    session_id: Option<String>,
    pending_assistant_key: Option<String>,
    pending_steers: PendingSteers,
    steer_buffer: String,
    steer_seq: usize,
    warned_background: bool,
}

impl Projection {
    /// Whether the native completion left tool work unfinished.
    pub(super) fn has_running_tools(&self) -> bool {
        !self.tools.is_empty()
    }

    /// Start a bounded projection for one native prompt, with durable image previews.
    pub(super) fn new(turn: &str, images: ImageStore) -> Self {
        let mut stream = Stream::new(images);
        stream.begin(turn.to_owned());
        Self {
            stream,
            completion_fixes: true,
            cancelling: false,
            tools: BTreeMap::new(),
            cancelled_ids: BTreeSet::new(),
            daemons: Daemons::default(),
            inputs: BTreeMap::new(),
            turn: turn.to_owned(),
            session_id: None,
            pending_assistant_key: None,
            pending_steers: Arc::new(Mutex::new(VecDeque::new())),
            steer_buffer: String::new(),
            steer_seq: 0,
            warned_background: false,
        }
    }

    /// Attach the native session ID so live and replayed items share canonical keys.
    pub(super) fn with_session(mut self, session_id: &str) -> Self {
        self.session_id = Some(session_id.to_owned());
        self
    }

    /// Share the active turn's pending mid-turn steering queue for `user_message_chunk` matching.
    pub(super) fn with_pending_steers(mut self, steers: PendingSteers) -> Self {
        self.pending_steers = steers;
        self
    }

    /// Preserve native names and enrich file, shell and subagent events without inventing IDs.
    pub(super) fn update(&mut self, update: &Value) -> Result<(), AgentSessionError> {
        if update["sessionUpdate"] == "user_message_chunk" {
            self.handle_user_chunk(update);
            return Ok(());
        }
        if self.daemons.observe(update, &mut self.stream.events)? {
            return Ok(());
        }
        if !self.completion_fixes
            && !self.warned_background
            && update["sessionUpdate"] == "tool_call"
            && matches!(
                update["name"].as_str(),
                Some("invoke_subagent" | "run_command")
            )
        {
            self.stream.events.push_back(notice(&self.turn, "background", "当前 AGY 版本可能在子代理或后台命令完成前结束回复，完成状态和用量可能不完整。升级 AGY 到 1.5.15 或更新版本可获得原生修复；命令和子代理仍按原生规则执行。"));
            self.warned_background = true;
        }
        let first = self.stream.events.len();
        self.apply_stream_update(update)?;
        self.postprocess_events(first, update)
    }

    fn apply_stream_update(&mut self, update: &Value) -> Result<(), AgentSessionError> {
        if matches!(
            update["sessionUpdate"].as_str(),
            Some("tool_call" | "tool_call_update")
        ) {
            let mut update = update.clone();
            if update.get("rawInput").is_none()
                && let Some(args) = update.get_mut("args")
            {
                update["rawInput"] = args.take();
            }
            if let Some(name) = update["name"].as_str() {
                update["title"] = json!(name);
            }
            unwrap_mcp_call(&mut update);
            // When `session/cancel` is in flight, AGY closes open tools with synthetic
            // `status: "failed"` (or `status: "completed"` for cancelled `schedule` timers)
            // updates carrying no output before returning `stopReason: "cancelled"`.
            // Project them as neutral `"canceled"` cards and remember their IDs so late post-cancel
            // settlement updates on a reused connection are absorbed cleanly.
            let call_id = update["toolCallId"].as_str().map(str::to_owned);
            let cancelling_schedule = self.cancelling
                && update["status"] == "completed"
                && call_id.as_deref().is_some_and(|id| {
                    self.tools
                        .get(id)
                        .is_some_and(|tool| tool.entry.item["name"] == "schedule")
                });
            if self.cancelling
                && update["sessionUpdate"] == "tool_call_update"
                && (update["status"] == "failed" || cancelling_schedule)
                && update.get("rawOutput").is_none_or(Value::is_null)
                && call_id
                    .as_deref()
                    .is_some_and(|id| self.tools.contains_key(id))
            {
                update["status"] = json!("cancelled");
            }
            if matches!(update["status"].as_str(), Some("cancelled" | "canceled"))
                && let Some(id) = call_id.as_ref()
            {
                self.cancelled_ids.insert(id.clone());
            }
            // The shared stream previews rawInput within 32 KiB; keep the full arguments'
            // card fields.
            if let (Some(id), Some(raw)) = (call_id.as_deref(), update.get("rawInput")) {
                self.inputs.insert(id.to_owned(), bounded_input(raw));
            }
            self.stream.update(&update)
        } else {
            self.stream.update(update)
        }
    }

    fn postprocess_events(
        &mut self,
        first: usize,
        update: &Value,
    ) -> Result<(), AgentSessionError> {
        let incoming_msg_id = (update["sessionUpdate"] == "agent_message_chunk")
            .then(|| update["messageId"].as_str())
            .flatten()
            .filter(|id| !id.is_empty());
        for event in self.stream.events.iter_mut().skip(first) {
            match event {
                AgentTurnEvent::Timeline(entry) if entry.item["type"] == "assistant_message" => {
                    if let Some(key) = self.pending_assistant_key.take() {
                        entry.key.clone_from(&key);
                        entry.item["messageId"] = json!(key);
                    }
                }
                AgentTurnEvent::Progress { entry, .. }
                    if entry.item["type"] == "assistant_message" =>
                {
                    if let (Some(session_id), Some(msg_id)) = (&self.session_id, incoming_msg_id) {
                        let key = format!("native:antigravity:{session_id}:{msg_id}");
                        self.pending_assistant_key = Some(key.clone());
                        entry.key.clone_from(&key);
                        entry.item["messageId"] = json!(key);
                    } else {
                        self.pending_assistant_key = None;
                    }
                }
                AgentTurnEvent::Timeline(entry) | AgentTurnEvent::Progress { entry, .. }
                    if entry.item["type"] == "tool_call" =>
                {
                    let id = entry.item["callId"]
                        .as_str()
                        .ok_or(AgentSessionError::Failed)?
                        .to_owned();
                    enrich(entry, self.inputs.get(&id));
                    if entry.item["status"] == "running" {
                        let previous = self.tools.get(&id).and_then(|tool| tool.daemon);
                        let daemon = Daemon::track(previous, update);
                        self.tools.insert(
                            id,
                            ActiveTool {
                                entry: entry.clone(),
                                daemon,
                            },
                        );
                    } else {
                        self.tools.remove(&id);
                        self.inputs.remove(&id);
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn handle_user_chunk(&mut self, update: &Value) {
        let Some(text) = update["content"]["text"].as_str() else {
            return;
        };
        if text.is_empty() {
            return;
        }
        let direct = self.take_matching_steer(text.trim());
        if let Some(steer) = direct {
            self.steer_buffer.clear();
            self.emit_steered_user_message(
                text,
                &steer.image_sources,
                steer.client_message_id.as_deref(),
                update["messageId"].as_str(),
            );
            return;
        }
        let has_pending = self
            .pending_steers
            .lock()
            .is_ok_and(|queue| !queue.is_empty());
        if !has_pending {
            self.steer_buffer.clear();
            return;
        }
        if self.steer_buffer.len().saturating_add(text.len()) > PROMPT_TEXT_BYTES {
            self.steer_buffer.clear();
        }
        self.steer_buffer.push_str(text);
        if let Some(steer) = self.take_matching_steer(self.steer_buffer.trim()) {
            let body = std::mem::take(&mut self.steer_buffer);
            self.emit_steered_user_message(
                &body,
                &steer.image_sources,
                steer.client_message_id.as_deref(),
                update["messageId"].as_str(),
            );
            return;
        }
        if !self.matches_any_steer_prefix(self.steer_buffer.trim()) {
            self.steer_buffer.clear();
            if text.len() <= PROMPT_TEXT_BYTES && self.matches_any_steer_prefix(text.trim()) {
                self.steer_buffer.push_str(text);
            }
        }
    }

    fn take_matching_steer(&self, candidate: &str) -> Option<PendingSteer> {
        let mut queue = self.pending_steers.lock().ok()?;
        let pos = queue
            .iter()
            .position(|steer| steer.text.trim() == candidate)?;
        queue.remove(pos)
    }

    fn matches_any_steer_prefix(&self, candidate: &str) -> bool {
        !candidate.is_empty()
            && self.pending_steers.lock().is_ok_and(|queue| {
                queue
                    .iter()
                    .any(|steer| steer.text.trim().starts_with(candidate))
            })
    }

    /// Commit an admitted mid-turn steer after flushing preceding assistant output.
    pub(super) fn emit_steered_user_message(
        &mut self,
        text: &str,
        image_sources: &[String],
        client_message_id: Option<&str>,
        message_id: Option<&str>,
    ) {
        self.flush_with_assistant_key();
        self.steer_seq += 1;
        let session = self.session_id.as_deref().unwrap_or(&self.turn);
        self.stream.events.extend(crate::input::steered(
            session,
            &self.turn,
            text,
            image_sources,
            client_message_id,
            message_id,
            self.steer_seq,
        ));
    }

    /// Commit buffered text under the same native step key as its streamed chunks.
    pub(super) fn flush_with_assistant_key(&mut self) {
        let first = self.stream.events.len();
        self.stream.flush();
        for event in self.stream.events.iter_mut().skip(first) {
            if let AgentTurnEvent::Timeline(entry) = event
                && entry.item["type"] == "assistant_message"
                && let Some(key) = self.pending_assistant_key.take()
            {
                entry.key.clone_from(&key);
                entry.item["messageId"] = json!(key);
            }
        }
    }

    /// Display a refused approval without changing the native prompt's outcome.
    pub(super) fn permission_denied(&mut self, request: &Value) {
        if let Some(id) = request["metadata"]["toolCallId"].as_str()
            && let Some(tool) = self.tools.get_mut(id)
        {
            tool.daemon = None;
        }
        self.flush_with_assistant_key();
        self.stream
            .events
            .push_back(AgentTurnEvent::Timeline(NativeItem {
                key: format!("native:{}:permission:{}", self.turn, request["id"]),
                turn_id: Some(self.turn.clone()),
                timestamp: chrono::Utc::now().to_rfc3339(),
                item: json!({
                    "type":"notification", "level":"info",
                    "message":"AGY tool permission was denied. The tool was not run.",
                    "metadata":{"toolCallId":request["metadata"]["toolCallId"]}
                }),
            }));
    }

    /// A normal prompt end acknowledges only the launch of a running daemon shell or cron
    /// schedule. Keep every unresolved card for failure cleanup if this connection cannot be
    /// reused.
    pub(super) fn detach_daemons(&mut self) {
        let can_detach = |tool: &ActiveTool| match tool.daemon {
            Some(Daemon {
                kind: DaemonKind::Shell,
                state: DaemonState::Running,
            }) => tool.entry.item["detail"]["type"] == "shell",
            Some(Daemon {
                kind: DaemonKind::Schedule,
                state: DaemonState::Running,
            }) => tool.entry.item["name"] == "schedule",
            _ => false,
        };
        if self.tools.len() > self.daemons.remaining_capacity()
            || !self.tools.values().all(can_detach)
        {
            return;
        }
        for (id, tool) in std::mem::take(&mut self.tools) {
            let Some(daemon) = tool.daemon else {
                continue;
            };
            let launch = self.daemons.launch(&self.turn, id, daemon.kind, tool.entry);
            self.stream
                .events
                .push_back(AgentTurnEvent::Timeline(launch));
        }
    }

    /// Flush partial output and settle every still-running tool before the single turn terminal.
    pub(super) fn finish(&mut self, cancelled: bool) {
        self.flush_with_assistant_key();
        self.stream.finish_compactions();
        self.inputs.clear();
        self.steer_buffer.clear();
        for (id, ActiveTool { mut entry, .. }) in std::mem::take(&mut self.tools) {
            if cancelled {
                self.cancelled_ids.insert(id);
                entry.item["status"] = json!("canceled");
                entry.item["error"] = Value::Null;
            } else {
                entry.item["status"] = json!("failed");
                entry.item["error"] =
                    json!({"message": "AGY tool ended without a completion update"});
            }
            self.stream
                .events
                .push_back(AgentTurnEvent::Timeline(entry));
        }
        let cancelled_ids = std::mem::take(&mut self.cancelled_ids);
        if cancelled {
            self.daemons.retire_cancelled(cancelled_ids);
        }
    }
}

/// Show an MCP call as the tool it runs instead of AGY's shared `call_mcp_tool` wrapper.
///
/// AGY sends `{ServerName, ToolName, Arguments}` for every MCP tool. The card takes the
/// `mcp__<server>__<tool>` name that clients recognize and the tool's own arguments. A wrapper
/// without both names is left unchanged, and an update without input keeps the card's name.
fn unwrap_mcp_call(update: &mut Value) {
    if update["name"] != "call_mcp_tool" {
        return;
    }
    if update["sessionUpdate"] == "tool_call_update" && update.get("rawInput").is_none() {
        if let Some(fields) = update.as_object_mut() {
            fields.remove("title");
        }
        return;
    }
    let raw = &update["rawInput"];
    let (Some(server), Some(tool)) = (
        raw["ServerName"].as_str().filter(|name| !name.is_empty()),
        raw["ToolName"].as_str().filter(|name| !name.is_empty()),
    ) else {
        return;
    };
    update["title"] = json!(format!("mcp__{server}__{tool}"));
    update["rawInput"] = match update["rawInput"]["Arguments"].take() {
        Value::Null => json!({}),
        arguments => arguments,
    };
}

/// Copy the card fields of a native `rawInput`, each text bounded, so large arguments keep their
/// card. Anything else is left to the stream's preview.
fn bounded_input(raw: &Value) -> Value {
    let mut out = serde_json::Map::new();
    let Some(raw) = raw.as_object() else {
        return Value::Null;
    };
    for key in [
        "Path",
        "AbsolutePath",
        "TargetFile",
        "Content",
        "Target",
        "Replacement",
        "CommandLine",
        "Cwd",
        "Prompt",
        "TypeName",
    ] {
        if let Some(text) = raw.get(key).and_then(Value::as_str) {
            out.insert(key.to_owned(), json!(truncate(text, FIELD_BYTES, MARKER)));
        }
    }
    if let Some(edits) = raw.get("Edits").and_then(Value::as_array) {
        // The first edit (two fields cut to FIELD_BYTES plus its header) always fits.
        let mut budget = EDITS_BYTES + HUNK_HEADER.len();
        let mut kept = Vec::new();
        for edit in edits {
            let mut bounded = serde_json::Map::new();
            // Charge each hunk header too, so empty edits cannot be kept without bound.
            let mut size = HUNK_HEADER.len();
            for key in ["Target", "Replacement"] {
                if let Some(text) = edit.get(key).and_then(Value::as_str) {
                    let text = truncate(text, FIELD_BYTES, MARKER);
                    size += text.len();
                    bounded.insert(key.to_owned(), json!(text));
                }
            }
            if size > budget {
                out.insert("EditsTruncated".to_owned(), json!(true));
                break;
            }
            budget -= size;
            kept.push(Value::Object(bounded));
        }
        out.insert("Edits".to_owned(), Value::Array(kept));
    }
    Value::Object(out)
}

fn enrich(entry: &mut NativeItem, full: Option<&Value>) {
    let preview = &entry.item["detail"]["input"];
    let input = full.unwrap_or(preview);
    let output = &entry.item["detail"]["output"];
    let path = input["Path"]
        .as_str()
        .or_else(|| input["AbsolutePath"].as_str())
        .or_else(|| input["TargetFile"].as_str());
    let detail = match entry.item["name"].as_str() {
        Some("read_file" | "view_file") if path.is_some() => {
            let mut detail = json!({"type":"read","filePath":path});
            if output.is_string() {
                detail["content"] = output.clone();
            }
            detail
        }
        Some("write_file" | "write_to_file") if path.is_some() => {
            let mut detail = json!({"type":"write","filePath":path});
            if let Some(content) = input["Content"].as_str() {
                detail["content"] = json!(content);
            }
            detail
        }
        Some("replace_file_content" | "multi_replace_file_content" | "edit_file")
            if path.is_some() =>
        {
            edit_detail(path, input)
        }
        Some("run_command") if input["CommandLine"].is_string() => {
            let mut detail = json!({"type":"shell","command":input["CommandLine"]});
            if input["Cwd"].is_string() {
                detail["cwd"] = input["Cwd"].clone();
            }
            shell_output(&mut detail, output);
            detail
        }
        Some("invoke_subagent") => json!({"type":"sub_agent","log":"","actions":[],
            "description":input["Prompt"].as_str().unwrap_or_default(),
            "subAgentType":input["TypeName"].as_str().unwrap_or_default()}),
        _ => return,
    };
    let preview = preview.clone();
    entry.item["metadata"]["nativeInput"] = preview;
    entry.item["detail"] = detail;
}

/// Copy a bounded command result, including a native nonzero exit code when provided.
pub(super) fn shell_output(detail: &mut Value, output: &Value) {
    if let Some(output) = output.as_str().or_else(|| output["output"].as_str()) {
        detail["output"] = json!(truncate(output, FIELD_BYTES, MARKER));
    }
    if let Some(code) = output["exit_code"].as_i64() {
        detail["exitCode"] = json!(code);
    }
}

/// Build an edit card from AGY's native `Target`/`Replacement` arguments.
///
/// One replacement (top level or a one-element `Edits`) maps to `oldString`/`newString`; several
/// become a `unifiedDiff`. Missing or malformed arguments yield the path-only card, never
/// invented text.
fn edit_detail(path: Option<&str>, input: &Value) -> Value {
    let mut detail = json!({"type":"edit","filePath":path});
    let replacements = match input["Edits"].as_array() {
        Some(edits) => edits.iter().map(replacement).collect::<Option<Vec<_>>>(),
        None => replacement(input).map(|pair| vec![pair]),
    };
    match replacements.as_deref() {
        None | Some([]) => {}
        Some([(old, new)]) if input["EditsTruncated"] != true => {
            detail["oldString"] = json!(old);
            detail["newString"] = json!(new);
        }
        Some(pairs) => {
            let mut diff = replacements_diff(pairs);
            if input["EditsTruncated"] == true {
                diff.push_str(MARKER);
            }
            detail["unifiedDiff"] = json!(truncate(&diff, EDITS_BYTES, MARKER));
        }
    }
    detail
}

/// The `(Target, Replacement)` strings of one native edit, when both are present.
fn replacement(edit: &Value) -> Option<(&str, &str)> {
    Some((edit["Target"].as_str()?, edit["Replacement"].as_str()?))
}

/// One `@@ @@` hunk per replacement. Lines shared at the start and end of `Target` and
/// `Replacement` (AGY repeats its anchor lines) are context; unchanged lines between two changes
/// in one replacement still appear as removed and added.
fn replacements_diff(pairs: &[(&str, &str)]) -> String {
    let mut diff = String::new();
    for (old, new) in pairs {
        let old: Vec<&str> = old.lines().collect();
        let new: Vec<&str> = new.lines().collect();
        let shorter = old.len().min(new.len());
        let prefix = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
        let suffix = old
            .iter()
            .rev()
            .zip(new.iter().rev())
            .take_while(|(a, b)| a == b)
            .count()
            .min(shorter - prefix);
        diff.push_str(HUNK_HEADER);
        let mut push = |marker: char, lines: &[&str]| {
            for line in lines {
                diff.push(marker);
                diff.push_str(line);
                diff.push('\n');
            }
        };
        push(' ', &old[..prefix]);
        push('-', &old[prefix..old.len() - suffix]);
        push('+', &new[prefix..new.len() - suffix]);
        push(' ', &old[old.len() - suffix..]);
    }
    diff
}

/// A display-only feature notice; never submitted to the native model as instructions.
pub(super) fn notice(turn: &str, feature: &str, message: &str) -> AgentTurnEvent {
    AgentTurnEvent::Timeline(NativeItem {
        key: format!("native:{turn}:upgrade:{feature}"),
        turn_id: Some(turn.to_owned()),
        timestamp: chrono::Utc::now().to_rfc3339(),
        item: json!({"type":"notification","level":"warning","message":message}),
    })
}
