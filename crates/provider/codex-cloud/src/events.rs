//! Read the subset that Cloud forwards through exec JSONL. A completed item is not a terminal.

use provider_core::ports::diagnostics::Category;
use provider_core::protocol::timeline::NativeItem;
use provider_core::protocol::usage::AgentUsage;
use provider_native::json_lines::{End, JsonLines};
use serde_json::{Value, json};
use tokio::io::AsyncRead;
use tokio::sync::mpsc::Sender;
use uuid::Uuid;

pub(super) const LOST: &str =
    "Codex Cloud connection lost. Check the Cloud thread before sending the task again.";
pub(super) const INVALID: &str = "Codex Cloud returned an invalid or mismatched response.";
pub(super) const APPROVAL: &str =
    "Codex Cloud needs approval or user input. Open this thread in Codex to continue.";
const MODEL_UNAVAILABLE: &str =
    "Codex Cloud cannot use this model. Choose Cloud default or another model for a new thread.";

pub(super) enum Update {
    Thread { id: Uuid, preparing: bool },
    Message(NativeItem),
    Usage(AgentUsage),
    Completed(String),
    Failed(&'static str),
    Cancelled,
}

pub(super) fn message(turn: &str, id: &str, mut item: Value) -> Update {
    let key = format!("cloud:{turn}:{id}");
    if item["type"] != "notification" {
        item["messageId"] = json!(key);
    }
    Update::Message(NativeItem {
        key,
        timestamp: chrono::Utc::now().to_rfc3339(),
        turn_id: Some(turn.to_owned()),
        item,
    })
}

pub(super) fn classify(text: &str) -> Option<&'static str> {
    if text.contains("waiting for approval or user input") {
        Some(APPROVAL)
    } else if text.contains("Sign in with ChatGPT") || text.contains("ChatGPT credential expired") {
        Some("Sign in to Codex CLI with ChatGPT to access Codex Cloud.")
    } else if text.contains("environment")
        && (text.contains("not found")
            || text.contains("unavailable")
            || text.contains("access denied"))
    {
        Some("Check the saved Cloud environment ID and the signed-in account's access.")
    } else if text.contains("already has an active turn") {
        Some("This Cloud thread is already running. Check it in Codex before sending more input.")
    } else if text.contains("Check Cloud thread") || text.contains("disconnected") {
        Some(LOST)
    } else if text.contains("unexpected argument '--effort'") {
        Some("Update Codex CLI to use --effort or select the default reasoning level.")
    } else if text.contains("unexpected argument '--model'") {
        Some("Update Codex CLI to use --model or choose Cloud default.")
    } else if text.contains("model is not supported") || text.contains("unsupported_model") {
        Some(MODEL_UNAVAILABLE)
    } else {
        match provider_native::diagnostics::classify(text) {
            Category::Model => Some(MODEL_UNAVAILABLE),
            Category::Unknown => None,
            category => Some(category.message()),
        }
    }
}

pub(super) struct Stream<'a> {
    pub(super) expected: Option<Uuid>,
    pub(super) preparing: bool,
    pub(super) turn: &'a str,
    pub(super) tx: &'a Sender<Update>,
}

impl Stream<'_> {
    pub(super) async fn read(
        &self,
        stdout: impl AsyncRead + Unpin,
    ) -> Result<(Uuid, String), &'static str> {
        let mut lines = JsonLines::new(stdout, 4 * 1024 * 1024);
        let mut thread = None;
        let mut answer = None;
        let mut complete = false;
        let mut failure = None;
        loop {
            let frame = match lines.next().await {
                Ok(frame) => frame.value,
                Err(End::Closed) => break,
                Err(End::Read | End::Decode) => return Err(INVALID),
            };
            let kind = frame["type"].as_str().ok_or(INVALID)?;
            match kind {
                "thread.started" if thread.is_none() => {
                    let id = Uuid::parse_str(frame["thread_id"].as_str().ok_or(INVALID)?)
                        .map_err(|_| INVALID)?;
                    if self.expected.is_some_and(|expected| expected != id) {
                        return Err(INVALID);
                    }
                    thread = Some(id);
                    self.tx
                        .send(Update::Thread {
                            id,
                            preparing: self.preparing,
                        })
                        .await
                        .map_err(|_| LOST)?;
                }
                "turn.failed" | "error" => {
                    let error = frame["error"]["message"]
                        .as_str()
                        .or(frame["message"].as_str());
                    failure = Some(
                        error
                            .and_then(classify)
                            .unwrap_or("Codex Cloud turn failed."),
                    );
                }
                "thread.started" => return Err(INVALID),
                _ if thread.is_none() || complete => return Err(INVALID),
                "item.completed" if frame["item"]["type"] == "agent_message" => {
                    let item = &frame["item"];
                    let text = item["text"].as_str().ok_or(INVALID)?;
                    if !self.preparing {
                        let id = item["id"]
                            .as_str()
                            .filter(|s| !s.is_empty() && s.len() <= 256)
                            .ok_or(INVALID)?;
                        self.tx
                            .send(message(
                                self.turn,
                                id,
                                json!({
                                    "type":"assistant_message", "text":text
                                }),
                            ))
                            .await
                            .map_err(|_| LOST)?;
                    }
                    if !text.trim().is_empty() && item["phase"] != "commentary" {
                        answer = Some(text.to_owned());
                    }
                }
                "turn.completed" => {
                    complete = true;
                    if let Some(usage) =
                        provider_native::usage::codex(&json!({"last":frame["usage"]}))
                        && (usage.input_tokens > Some(0) || usage.output_tokens > Some(0))
                    {
                        self.tx.send(Update::Usage(usage)).await.map_err(|_| LOST)?;
                    }
                }
                _ => {}
            }
        }
        if let Some(error) = failure {
            return Err(error);
        }
        if !complete {
            return Err(LOST);
        }
        Ok((
            thread.ok_or(INVALID)?,
            answer.ok_or("Codex Cloud returned no final reply.")?,
        ))
    }
}
