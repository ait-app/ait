//! Map a whole embedded run (possibly many tool rounds) to one AIT turn.

use std::collections::{HashMap, VecDeque};

use chrono::Utc;
use pi_agent::AgentEvent;
use pi_ai::{AssistantMessageEvent, Message};
use pi_embedded::{EventPayload, SessionEvent, ToolInvocation};
use provider_core::ports::agent_session::AgentTurnEvent as Event;
use provider_core::ports::usage_ledger::{RequestUsage, UsageBoundary};
use provider_core::protocol::prompt::AgentPrompt;
use provider_core::protocol::timeline::NativeItem;
use serde_json::{Value, json};
use uuid::Uuid;

use super::PROVIDER;

#[derive(Default)]
pub(super) struct Events {
    pub(super) queue: VecDeque<Event>,
    pub(super) pending: HashMap<String, (String, Value)>,
    cwd: String,
    message: u64,
    tools: HashMap<String, NativeItem>,
}

fn item(turn: &str, key: String, item: Value) -> NativeItem {
    NativeItem {
        key,
        turn_id: Some(turn.into()),
        timestamp: Utc::now().to_rfc3339(),
        item,
    }
}

fn detail(name: &str, args: &Value, cwd: &str) -> Value {
    let path = args["path"].as_str().unwrap_or(".");
    match name {
        "search_files" => json!({"type":"search","query":args["query"]}),
        "find" => {
            json!({"type":"search","toolName":"glob","query":args["pattern"].as_str().unwrap_or_default()})
        }
        "ls" | "read_file" => json!({"type":"read","filePath":path}),
        "bash" => {
            json!({"type":"shell","command":args["command"].as_str().unwrap_or_default(),"cwd":cwd})
        }
        _ => json!({"type":"write","filePath":args["path"],"content":args["text"]}),
    }
}

fn add_result(item: &mut Value, result: &Value) {
    match item["name"].as_str() {
        Some("bash") if result["output"].is_string() => {
            item["detail"]["output"] = result["output"].clone();
            item["detail"]["exitCode"] = result["exitCode"].clone();
        }
        Some("find") if result["matches"].is_array() => {
            item["detail"]["filePaths"] = result["matches"].clone();
            item["detail"]["truncated"] = result["truncated"].clone();
        }
        Some("ls") => {
            if let Some(entries) = result["entries"].as_array() {
                let mut content = entries
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join("\n");
                if result["truncated"] == true {
                    content.push_str("\n[Listing truncated]");
                }
                item["detail"]["content"] = json!(content);
            }
        }
        _ => {}
    }
}

impl Events {
    pub(super) fn new(turn: &str, input: &AgentPrompt, cwd: String) -> Self {
        // Pi does not echo the submitted user input. Only the first chunk reconciles the
        // optimistic client row. Keep each display entry below the timeline frame budget.
        let mut events = Self {
            cwd,
            ..Self::default()
        };
        let mut text = input.text.as_str();
        while !text.is_empty() {
            let index = events.queue.len();
            let key = format!("native:{PROVIDER}:{turn}:user:{index}");
            let (part, rest) = text.split_at(text.floor_char_boundary(96 * 1024));
            let mut row = json!({"type":"user_message","messageId":key,"text":part});
            if index == 0
                && let Some(id) = &input.client_message_id
            {
                row["clientMessageId"] = json!(id);
            }
            events
                .queue
                .push_back(Event::Timeline(item(turn, key, row)));
            text = rest;
        }
        events
    }

    pub(super) fn receive(&mut self, turn: &str, model: &str, ev: &SessionEvent) {
        let observation = format!("{PROVIDER}:{turn}:{}", ev.sequence);
        match &ev.payload {
            EventPayload::Agent { event } => self.agent(turn, observation, event),
            EventPayload::Approval { invocation } => self.approval(invocation),
            EventPayload::ApprovalDecision { invocation_id, .. } => {
                if let Some((id, _)) = self.pending.remove(invocation_id) {
                    self.queue.push_back(Event::PermissionResolved(id));
                }
            }
            EventPayload::Usage { usage }
                if usage.input > 0
                    || usage.output > 0
                    || usage.cache_read > 0
                    || usage.cache_write > 0 =>
            {
                self.queue.push_back(Event::RequestUsage(RequestUsage {
                    segment_id: observation,
                    parent: None,
                    model: Some(model.into()),
                    boundary: UsageBoundary::Request,
                    input_tokens: usage.input,
                    output_tokens: usage.output,
                    cache_read_tokens: usage.cache_read,
                    cache_write_tokens: usage.cache_write,
                    cache_write_1h_tokens: usage.cache_write_1h,
                    reasoning_tokens: usage.reasoning,
                    cost_usd_reported: None,
                    complete: true,
                }));
            }
            _ => {}
        }
    }

    fn approval(&mut self, invocation: &ToolInvocation) {
        let id = Uuid::new_v4().to_string();
        let args = json!(invocation.args);
        let path = args["path"].as_str().unwrap_or_default();
        let (title, description) = match invocation.name.as_str() {
            "edit_file" => ("Replace file", path),
            "bash" => (
                "Run Bash command on host",
                "This command can access files outside the project and the network. Its output goes to the model.",
            ),
            _ => ("Create file", path),
        };
        let request = json!({"id":id,"provider":PROVIDER,"kind":"tool","name":invocation.name,
            "title":title,"description":description,"detail":detail(&invocation.name,&args,&self.cwd),
            "actions":[{"id":"deny","label":"Deny","behavior":"deny","intent":"dismiss","variant":"danger"},
            {"id":"allow","label":"Approve once","behavior":"allow","variant":"primary"}]});
        self.pending
            .insert(invocation.id.clone(), (id, request.clone()));
        self.queue.push_back(Event::PermissionRequested(request));
    }

    fn agent(&mut self, turn: &str, observation: String, event: &AgentEvent) {
        let key = format!("native:{PROVIDER}:{turn}:message:{}", self.message);
        match event {
            AgentEvent::MessageStart {
                message: Message::Assistant(_),
            } => self.message += 1,
            AgentEvent::MessageUpdate {
                assistant_message_event: AssistantMessageEvent::TextDelta { delta, .. },
                ..
            } if !delta.is_empty() => {
                // A slow consumer must not accumulate one queued event per token.
                if let Some(Event::Progress { entry, .. }) = self.queue.back_mut()
                    && entry.key == key
                    && let Value::String(text) = &mut entry.item["text"]
                {
                    text.push_str(delta);
                    return;
                }
                let entry = item(
                    turn,
                    key.clone(),
                    json!({"type":"assistant_message","messageId":key,"text":delta}),
                );
                self.queue.push_back(Event::Progress { observation, entry });
            }
            AgentEvent::MessageEnd {
                message: Message::Assistant(message),
            } => {
                let text = message.text();
                if !text.is_empty() {
                    self.queue.push_back(Event::Timeline(item(
                        turn,
                        key.clone(),
                        json!({"type":"assistant_message","messageId":key,"text":text}),
                    )));
                }
            }
            AgentEvent::ToolExecutionStart {
                tool_call_id,
                tool_name,
                args,
                ..
            } => {
                let entry = item(
                    turn,
                    format!("native:{observation}"),
                    json!({"type":"tool_call",
                    "callId":observation,"name":tool_name,"status":"running","error":null,"detail":detail(tool_name,args,&self.cwd)}),
                );
                self.tools.insert(tool_call_id.clone(), entry.clone());
                self.queue.push_back(Event::Progress { observation, entry });
            }
            AgentEvent::ToolExecutionEnd {
                tool_call_id,
                result,
                is_error,
                ..
            } => {
                if let Some(mut entry) = self.tools.remove(tool_call_id) {
                    if let Some(details) = &result.details {
                        add_result(&mut entry.item, details);
                    }
                    entry.item["status"] = if *is_error {
                        json!("failed")
                    } else {
                        json!("completed")
                    };
                    if *is_error {
                        entry.item["error"] = match entry.item["detail"]["exitCode"].as_i64() {
                            Some(code) => json!(format!("Bash exited with status {code}")),
                            None => json!("Tool failed or was denied"),
                        };
                    }
                    self.queue.push_back(Event::Timeline(entry));
                }
            }
            _ => {}
        }
    }

    pub(super) fn finish(&mut self, event: Event) {
        for (id, _) in self.pending.drain().map(|(_, pair)| pair) {
            self.queue.push_back(Event::PermissionResolved(id));
        }
        for (_, mut entry) in self.tools.drain() {
            entry.item["status"] = json!("failed");
            entry.item["error"] = json!("Interrupted");
            self.queue.push_back(Event::Timeline(entry));
        }
        self.queue.push_back(event);
    }
}
