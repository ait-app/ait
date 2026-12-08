//! The next prompt Codex predicts after a completed turn of the session.
//!
//! Codex samples the loaded source thread through `thread/sample` with `effort: "low"` and the
//! `composer_predictions` source metadata, reusing the conversation's prompt cache without
//! creating another thread, mutating history, or executing tools. The request runs in the
//! background on the session's transport; starting a new turn cancels any in-flight sample with
//! `thread/sample/cancel` and discards stale replies.

use std::collections::VecDeque;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::time::Instant;

use super::CodexSession;
use provider_core::ports::agent_session::{AgentSession, AgentTurnEvent};

/// Sentinel returned by the model when the user has ended the conversation.
const NO_PREDICTION: &str = "NO_PREDICTION";
/// Codex bounds a sample at 30 s itself; this covers a reply that never comes.
const SAMPLE_TIMEOUT: Duration = Duration::from_secs(45);
/// Instruction sent to `thread/sample`; Codex has no built-in prediction prompt.
const PREDICTION_PROMPT: &str = "Do not call any tools and do not continue the task. \
Write the message the user is most likely to send you next, worded the way they write to \
you: a short, direct request of at most 20 words. Prefer a concrete next step that follows \
from your last reply. Reply with only that message, no quotes or preamble. \
Reply NO_PREDICTION only if the user has said they are done.";

/// Maximum number of dispatched `thread/sample` request ids remembered for late refusal detection.
const MAX_TRACKED_SAMPLES: usize = 8;

/// One `thread/sample` request currently awaiting a response on the session's transport.
#[derive(Debug)]
struct InFlight {
    request_id: u64,
    turn_id: String,
    started_at: Instant,
}

/// The predictions of one session.
#[derive(Debug, Default)]
pub(super) struct Prediction {
    /// Whether the session was opened to predict prompts.
    enabled: bool,
    /// Whether the running Codex process refused `thread/sample` as unsupported.
    unsupported: bool,
    /// Completed turn waiting for its `thread/sample` request to be dispatched.
    due: Option<String>,
    /// In-flight `thread/sample` request for the latest completed turn.
    in_flight: Option<InFlight>,
    /// Dispatched `thread/sample` request ids whose late method refusal still disables sampling.
    sample_ids: VecDeque<u64>,
    /// Superseded `thread/sample` request awaiting `thread/sample/cancel`.
    pending_cancel: Option<u64>,
}

impl Prediction {
    /// The predictions of a session that `enabled` says was opened to predict.
    pub(super) fn new(enabled: bool) -> Self {
        Self {
            enabled,
            ..Self::default()
        }
    }

    /// A turn of the session ended. When `completed_turn_id` is `Some`, a completed turn left
    /// nothing to answer and is followed by a sample; any older sample becomes stale.
    pub(super) fn turn_ended(&mut self, completed_turn_id: Option<&str>) {
        self.cancel_in_flight();
        self.due = completed_turn_id
            .filter(|id| self.enabled && !self.unsupported && !id.is_empty())
            .map(str::to_owned);
    }

    /// Invalidate any pending or in-flight prediction because the session is no longer idle.
    pub(super) fn invalidate(&mut self) {
        self.due = None;
        self.cancel_in_flight();
    }

    /// Clear process-scoped prediction state when the transport is replaced by a fresh process.
    pub(super) fn reset_transport(&mut self) {
        self.unsupported = false;
        self.due = None;
        self.in_flight = None;
        self.sample_ids.clear();
        self.pending_cancel = None;
    }

    fn cancel_in_flight(&mut self) {
        if let Some(flight) = self.in_flight.take() {
            self.pending_cancel = Some(flight.request_id);
        }
    }

    /// Take a `thread/sample` request id that needs `thread/sample/cancel`, including a sample
    /// that exceeded [`SAMPLE_TIMEOUT`].
    fn take_cancel(&mut self, now: Instant) -> Option<u64> {
        if let Some(request_id) = self.pending_cancel.take() {
            return Some(request_id);
        }
        if self.in_flight.as_ref().is_some_and(|flight| {
            now.saturating_duration_since(flight.started_at) >= SAMPLE_TIMEOUT
        }) {
            return self.in_flight.take().map(|flight| flight.request_id);
        }
        None
    }

    /// Take the completed turn id due for sampling, which only an `idle` session dispatches.
    fn take_due(&mut self, idle: bool) -> Option<String> {
        let due = self.due.take();
        due.filter(|_| self.enabled && !self.unsupported && idle)
    }

    /// Record the dispatched `thread/sample` request.
    fn requested(&mut self, request_id: u64, turn_id: String, now: Instant) {
        if self.sample_ids.len() == MAX_TRACKED_SAMPLES {
            self.sample_ids.pop_front();
        }
        self.sample_ids.push_back(request_id);
        self.in_flight = Some(InFlight {
            request_id,
            turn_id,
            started_at: now,
        });
    }

    /// Handle one background JSON-RPC response for `request_id`.
    ///
    /// Returns the predicted prompt when it belongs to the active sample, the session is still
    /// `idle`, and the response carries a usable suggestion.
    fn observe_response(
        &mut self,
        request_id: u64,
        message: &Value,
        idle: bool,
        now: Instant,
    ) -> Option<String> {
        let was_sample = self.sample_ids.contains(&request_id);
        self.sample_ids.retain(|&tracked| tracked != request_id);
        let active = self
            .in_flight
            .as_ref()
            .is_some_and(|flight| flight.request_id == request_id);
        if let Some(error) = message.get("error") {
            if active {
                self.in_flight = None;
            }
            if was_sample && is_method_refusal(error) {
                self.unsupported = true;
                self.due = None;
            }
            return None;
        }
        if !active {
            return None;
        }
        let flight = self.in_flight.take()?;
        if !idle || now.saturating_duration_since(flight.started_at) >= SAMPLE_TIMEOUT {
            return None;
        }
        read_sample_text(&message["result"], &flight.turn_id)
    }
}

/// Whether `error` indicates this Codex process does not implement `thread/sample`.
fn is_method_refusal(error: &Value) -> bool {
    match error["code"].as_i64() {
        Some(-32601) => true,
        Some(-32600) => error["message"].as_str().is_some_and(|message| {
            message.contains("unknown variant `thread/sample`")
                || message.contains("Method not found")
        }),
        _ => false,
    }
}

/// Extract a usable suggestion from a `ThreadSampleResponse` for `expected_turn_id`.
fn read_sample_text(result: &Value, expected_turn_id: &str) -> Option<String> {
    let response_id = result["responseId"].as_str()?;
    if response_id.is_empty() {
        return None;
    }
    if let Some(source_turn_id) = result["sourceTurnId"].as_str()
        && source_turn_id != expected_turn_id
    {
        return None;
    }
    let text = result["text"].as_str()?.trim();
    if text.is_empty() || text == NO_PREDICTION {
        return None;
    }
    Some(text.to_owned())
}

impl CodexSession {
    /// Cancel any superseded or expired `thread/sample` request on the transport.
    pub(super) async fn cancel_prediction(&mut self) {
        let Some(request_id) = self.prediction.take_cancel(Instant::now()) else {
            return;
        };
        if let Some(transport) = &mut self.transport {
            let _ = transport
                .send_background("thread/sample/cancel", json!({"requestId": request_id}))
                .await;
        }
    }

    /// Dispatch pending cancellations and any `thread/sample` due after the latest completed turn.
    pub(super) async fn service_prediction(&mut self) {
        self.cancel_prediction().await;
        let idle = self.active_turn.is_none() && self.pending_permissions().is_empty();
        let Some(turn_id) = self.prediction.take_due(idle) else {
            return;
        };
        let Some(transport) = &mut self.transport else {
            return;
        };
        let params = json!({
            "threadId": self.id,
            "expectedTurnId": turn_id,
            "prompt": PREDICTION_PROMPT,
            "effort": "low",
            "threadSource": "composer_predictions",
            "turnTrigger": "composer_predictions",
            "responsesapiClientMetadata": { "generation_trigger": "composer_prediction" },
        });
        if let Ok(request_id) = transport.send_background("thread/sample", params).await {
            self.prediction
                .requested(request_id, turn_id, Instant::now());
        }
    }

    /// Consume a background response arriving on the transport and queue any valid prediction.
    ///
    /// # Errors
    /// Returns `Failed` when a response frame has no numeric request id.
    pub(super) fn observe_prediction_response(
        &mut self,
        message: &Value,
    ) -> Result<bool, provider_core::ports::agent_session::AgentSessionError> {
        if message.get("method").is_some() {
            return Ok(false);
        }
        let id = message
            .get("id")
            .and_then(Value::as_u64)
            .ok_or(provider_core::ports::agent_session::AgentSessionError::Failed)?;
        if let Some(transport) = &mut self.transport {
            transport.finish_background(id);
        }
        let idle = self.active_turn.is_none() && self.pending_permissions().is_empty();
        if let Some(text) = self
            .prediction
            .observe_response(id, message, idle, Instant::now())
        {
            self.stream
                .events
                .push_back(AgentTurnEvent::PromptSuggestion(text));
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests;
