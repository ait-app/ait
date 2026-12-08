//! The next prompt Codex predicts after a completed turn of the session.
//!
//! Codex answers `thread/prediction/request` with `-32601`, but predicts in an ephemeral
//! prediction-mode fork of a loaded thread: `thread/fork` with `ephemeral`, `excludeTurns` and
//! `experimentalPredictionMode`, then one turn on the fork that asks for the prediction; that
//! turn runs read-only with `untrusted` approvals, because the fork keeps the parent's tools. The
//! parent must be loaded in the same app-server, so the fork runs on the session's own
//! transport. Its events belong to the fork alone: none reaches the session's stream,
//! timeline, usage or permissions, and a native request it makes is declined.

use std::collections::VecDeque;

use serde_json::{Value, json};

use super::CodexSession;
use provider_core::ports::agent_session::{AgentSessionError, AgentTurnEvent};

/// What the fork's turn asks. Codex has no prediction prompt of its own, so the client supplies
/// it, as the Codex app does.
const INSTRUCTION: &str = "Predict the next message the user will send to their coding agent \
in this conversation. Predict what the user would type, not what you think they should do. For \
example: the task is done, so \"commit this\"; the agent offers options, so the option the user \
would pick; the agent asks whether to continue, so \"yes\" or \"go ahead\"; after an error or a \
misunderstanding, stay silent. Never evaluate (\"thanks\", \"looks good\"), never ask a \
question, never speak as the agent (\"Let me...\"), and add no new ideas. Write one sentence of \
2 to 12 words in the user's language and style. Stay silent when the next step is not obvious or \
the topic is sensitive. Reply with only the message the user would send, without quotes or \
explanation, and use no tools. To stay silent, reply with nothing.";
/// Oldest Codex whose app-server is known to fork in prediction mode.
const PREDICTION_MODE: (u64, u64, u64) = (0, 174, 0);
/// Forks whose late events are still told apart from the session's own; a fork answers within
/// seconds, so older ones have long ended.
const FORKS: usize = 8;

/// The predictions of one session.
#[derive(Debug, Default)]
pub(super) struct Prediction {
    /// Whether the session was opened to predict prompts.
    enabled: bool,
    /// Whether a completed turn still waits for its prediction to be requested.
    due: bool,
    /// The fork predicting for the turn that completed last, and its answer so far.
    wanted: Option<(String, Option<String>)>,
    /// The session's latest forks, oldest first.
    forks: VecDeque<String>,
}

/// What the session does with a message of one of its prediction forks.
#[derive(Debug, Clone, PartialEq)]
enum Routed {
    /// Nothing: the message concerns the fork alone.
    Consumed,
    /// Answer the fork's native request with this reply, which declines it.
    Decline(Value),
    /// Report this prediction.
    Predicted(String),
}

impl Prediction {
    /// The predictions of a session that `enabled` says was opened to predict.
    pub(super) fn new(enabled: bool) -> Self {
        Self {
            enabled,
            ..Self::default()
        }
    }

    /// A turn of the session ended; one that `completed` and left nothing to answer is
    /// followed by a prediction. Whatever a fork still predicts for an earlier turn is stale.
    pub(super) fn turn_ended(&mut self, completed: bool) {
        self.due = self.enabled && completed;
        self.wanted = None;
    }

    /// Take the request of the prediction that is due, which only an `idle` session makes.
    fn take_due(&mut self, idle: bool) -> bool {
        std::mem::take(&mut self.due) && idle
    }

    /// Remember fork `thread`, which predicts for the turn that completed last.
    fn forked(&mut self, thread: &str) {
        if self.forks.len() == FORKS {
            self.forks.pop_front();
        }
        self.forks.push_back(thread.to_owned());
        self.wanted = Some((thread.to_owned(), None));
    }

    /// Take `message` of native `method` when it belongs to one of the session's forks.
    /// `idle` says whether no turn of the session runs, which a prediction requires.
    fn route(&mut self, method: &str, message: &Value, idle: bool) -> Option<Routed> {
        let params = &message["params"];
        let thread = params["threadId"].as_str().or_else(|| {
            params["thread"]["id"]
                .as_str()
                .filter(|_| method == "thread/started")
        })?;
        if !self.forks.iter().any(|fork| fork == thread) {
            return None;
        }
        if message.get("id").is_some() {
            return Some(
                super::permissions::declined(method).map_or(Routed::Consumed, Routed::Decline),
            );
        }
        let Some((_, answer)) = self.wanted.as_mut().filter(|(fork, _)| fork == thread) else {
            return Some(Routed::Consumed);
        };
        match method {
            "item/completed" if params["item"]["type"] == "agentMessage" => {
                *answer = params["item"]["text"].as_str().map(str::to_owned);
            }
            "turn/completed" => {
                let answer = self.wanted.take().and_then(|(_, answer)| answer);
                if let Some(text) = answer.as_deref().map(str::trim).filter(|text| {
                    idle && params["turn"]["status"] == "completed" && !text.is_empty()
                }) {
                    return Some(Routed::Predicted(text.to_owned()));
                }
            }
            _ => {}
        }
        Some(Routed::Consumed)
    }
}

impl CodexSession {
    /// Take `message` of native `method` when it belongs to one of the session's prediction
    /// forks: decline the fork's native request, or queue the prediction its turn completes.
    /// Returns whether the message was the fork's.
    ///
    /// # Errors
    /// Returns `Failed` when the reply to the fork's request cannot be queued.
    pub(super) fn observe_prediction(
        &mut self,
        method: &str,
        message: &Value,
    ) -> Result<bool, AgentSessionError> {
        let idle = self.active_turn.is_none();
        let Some(routed) = self.prediction.route(method, message, idle) else {
            return Ok(false);
        };
        match routed {
            Routed::Consumed => {}
            Routed::Decline(reply) => self
                .transport
                .as_mut()
                .ok_or(AgentSessionError::Failed)?
                .queue_response(&message["id"], reply)?,
            Routed::Predicted(text) => self
                .stream
                .events
                .push_back(AgentTurnEvent::PromptSuggestion(text)),
        }
        Ok(true)
    }

    /// Ask Codex for the prediction due after the turn that completed last, in a fork of the
    /// session's thread. A refusal leaves that turn without one and the session as it was.
    pub(super) async fn request_prediction(&mut self) {
        if !self.prediction.take_due(self.active_turn.is_none()) {
            return;
        }
        let Some(transport) = &mut self.transport else {
            return;
        };
        if transport
            .user_agent
            .as_deref()
            .and_then(super::workflows::version)
            .is_none_or(|version| version < PREDICTION_MODE)
        {
            return;
        }
        let forked = transport
            .request(
                "thread/fork",
                json!({"threadId":self.id,"ephemeral":true,"excludeTurns":true,
                    "experimentalPredictionMode":true,"experimentalDisablePredictionMcp":true}),
            )
            .await;
        let Some(thread) = forked
            .as_ref()
            .ok()
            .and_then(|forked| forked["thread"]["id"].as_str())
            .filter(|thread| !thread.is_empty() && *thread != self.id)
        else {
            return;
        };
        self.prediction.forked(thread);
        // The fork keeps the parent's tools, so its turn runs read-only and asks before any
        // command; `observe_prediction` declines every request it makes.
        let started = transport
            .request(
                "turn/start",
                json!({"threadId":thread,"approvalPolicy":"untrusted",
                    "sandboxPolicy":{"type":"readOnly"},
                    "input":[{"type":"text","text":INSTRUCTION,"text_elements":[]}]}),
            )
            .await;
        if started.is_err() {
            self.prediction.wanted = None;
        }
    }
}

#[cfg(test)]
mod tests;
