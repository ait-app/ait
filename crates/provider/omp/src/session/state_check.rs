//! Reconciling the session with OMP's own state: the periodic `get_state` check, the current
//! model and the native Goal.

use provider_core::ports::agent_session::{AgentSessionError, AgentTurnEvent};
use provider_core::ports::diagnostics::{Category, Diagnostic};
use serde_json::Value;
use tokio::{sync::oneshot, time::Instant};
use uuid::Uuid;

use crate::{LABEL, config, history};

use super::{Cancellation, Model, STATE_CHECK_INTERVAL, Session, StateCheck, Todos, TurnPhase};

pub(super) fn state_is_settled(state: &Value) -> bool {
    state["isSettled"] == true
        && state["isStreaming"] != true
        && state["isCompacting"] != true
        && state["hasPendingAsyncWork"] != true
        && state["queuedMessageCount"]
            .as_u64()
            .is_none_or(|count| count == 0)
}

impl Session {
    pub(super) fn invalidate_state_check(&mut self) {
        if let Some(check) = &mut self.state_check {
            check.turn = None;
            check.goal_start = None;
        }
        self.idle_without_outcome = None;
    }

    pub(super) fn checked_state(&mut self, event: &Value) -> Result<(), AgentSessionError> {
        let check = self.state_check.take().ok_or(AgentSessionError::Failed)?;
        self.next_state_check = Instant::now() + STATE_CHECK_INTERVAL;
        if check.goal_start.is_some()
            && check.goal_start == self.pending_goal_start
            && event["success"] == true
            && event["command"] == "get_state"
            && event["data"]["sessionId"] == self.state["sessionId"]
            && state_is_settled(&event["data"])
        {
            self.pending_goal_start = None;
            if let Some(goal) = event["data"].get("goal") {
                self.observe_goal(goal);
            }
        }
        // An extension command can start or switch OMP's session; follow it, as a read
        // through `runtime_info` does.
        if event["success"] == true && event["data"]["sessionId"] != self.state["sessionId"] {
            self.adopt_session(event["data"].clone())?;
            // A read after `model_changed` publishes the facts itself.
            if !check.model
                && let Ok(info) = self.runtime()
            {
                self.stream
                    .events
                    .push_back(AgentTurnEvent::RuntimeInfo(info));
            }
        }
        if check.model {
            self.model_state(event);
        }
        if check.after_turn {
            // A todo tool result of new work would show the same list again.
            if self.active.is_none()
                && event["success"] == true
                && event["data"]["sessionId"] == self.state["sessionId"]
            {
                self.stream.state_todos(&event["data"]);
            }
            return Ok(());
        }
        if check.turn.is_none() || self.active != check.turn {
            return Ok(());
        }
        if event["command"] != "get_state" {
            return Err(AgentSessionError::Failed);
        }
        // Older native profiles may omit settlement facts; absence never means idle.
        let state = &event["data"];
        if event["success"] != true || !state_is_settled(state) {
            self.idle_without_outcome = None;
            return Ok(());
        }
        if self.cancellation != Cancellation::None {
            self.stream.aborted = true;
            self.stream.pending_inputs.clear();
        } else if self.phase != TurnPhase::AwaitingSettlement {
            // A state response can beat the correlated result on the native event loop.
            let idle_since = self.idle_without_outcome.get_or_insert_with(Instant::now);
            if idle_since.elapsed() < STATE_CHECK_INTERVAL {
                return Ok(());
            }
            self.stream.failed = true;
            self.transport.diagnostics.observe_failure(
                Diagnostic::new(Category::Protocol, "missing_prompt_result"),
                "OMP became idle without reporting this prompt's outcome.",
                "get_state",
            );
        }
        self.finish();
        Ok(())
    }

    /// Adopt the state read after `model_changed` and publish its runtime facts, as Paseo
    /// does (M9). A refused or foreign read leaves the last state in place.
    pub(super) fn model_state(&mut self, event: &Value) {
        let state = &event["data"];
        if event["success"] != true || state["sessionId"] != self.state["sessionId"] {
            tracing::debug!(
                provider = LABEL,
                "OMP state unavailable after a model change"
            );
            return;
        }
        let previous = std::mem::replace(&mut self.state, state.clone());
        if let Ok(info) = self.runtime() {
            self.config.model.clone_from(&info.model);
            self.stream
                .events
                .push_back(AgentTurnEvent::RuntimeInfo(info));
        } else {
            tracing::debug!(
                provider = LABEL,
                "OMP reported an invalid model after a change"
            );
            self.state = previous;
        }
    }

    /// Follow OMP to the native session `state` names: its history, children and identity
    /// lookups start afresh, while queued events and the active turn carry across. The
    /// previous session's open tools are closed, as their results cannot arrive.
    ///
    /// # Errors
    ///
    /// Returns `AgentSessionError::Failed` for a session id that is no UUID.
    pub(super) fn adopt_session(&mut self, state: Value) -> Result<(), AgentSessionError> {
        let id = config::text(&state, "sessionId")?;
        Uuid::parse_str(id).map_err(|_| AgentSessionError::Failed)?;
        let blobs = history::paths::blobs(&self.client, Some(&self.cwd))?;
        self.release_identities();
        self.stream.terminalize();
        self.stream.switch_session(id.to_owned());
        if let Some(host) = &mut self.vibe {
            host.reparent(id, config::text(&state, "sessionFile")?);
        }
        self.children = crate::subagents::Children::default().with_blobs(blobs);
        self.created_at = chrono::Utc::now().to_rfc3339();
        self.submitted = false;
        self.state = state;
        Ok(())
    }

    /// Cache confirmed native Goal facts and publish their runtime projection.
    pub(super) fn observe_goal(&mut self, goal: &Value) {
        if let Some(snapshot) = provider_native::goal::snapshot(goal, false) {
            // Buffered facts from an earlier pause/drop cannot release a new admission
            // before its own response has been processed.
            let awaiting_answer = self
                .pending_goal_start
                .as_ref()
                .is_some_and(|id| self.pending.contains_key(id));
            if snapshot["status"] != "active" && !awaiting_answer {
                self.pending_goal_start = None;
            }
            self.state["goal"] = goal.clone();
            if let Ok(info) = self.runtime() {
                self.stream
                    .events
                    .push_back(AgentTurnEvent::RuntimeInfo(info));
            }
        }
    }

    pub(super) fn poll_state_check(&mut self) -> Result<(), AgentSessionError> {
        if let Some(check) = &mut self.state_check
            && let Some(written) = &mut check.written
        {
            match written.try_recv() {
                Ok(Ok(())) => check.written = None,
                Err(oneshot::error::TryRecvError::Empty) => {}
                Ok(Err(_)) | Err(oneshot::error::TryRecvError::Closed) => {
                    self.transport.diagnostics.observe_failure(
                        Diagnostic::new(Category::Closed, "state_write"),
                        "Ait could not write an OMP state check.",
                        "get_state",
                    );
                    return Err(AgentSessionError::Failed);
                }
            }
        }
        if let Some(check) = self
            .state_check
            .take_if(|check| Instant::now() >= check.deadline)
        {
            // A lost or unanswered read must not stop settlement checks; its late answer is
            // an uncorrelated response. What it was asked for is asked again.
            tracing::debug!(provider = LABEL, "OMP did not answer a state check in time");
            if check.after_turn {
                self.todos = Todos::Stale;
            }
            if check.model {
                self.model = Model::Changed;
            }
        }
        if self.state_check.is_some() {
            return Ok(());
        }
        // After a turn, read OMP's todo state once, as Paseo shows it with a live history.
        let after_turn = self.active.is_none() && self.todos == Todos::Stale && !self.closed;
        let model = self.model == Model::Changed && !self.closed;
        let turn = self.active.as_ref().filter(|_| {
            matches!(
                self.phase,
                TurnPhase::Running | TurnPhase::AwaitingSettlement
            )
        });
        if !after_turn
            && !model
            && ((turn.is_none() && self.pending_goal_start.is_none())
                || Instant::now() < self.next_state_check)
        {
            return Ok(());
        }
        let (id, written) = match self.transport.background("get_state") {
            Ok(check) => check,
            Err(AgentSessionError::Busy) => return Ok(()),
            Err(error) => return Err(error),
        };
        if after_turn {
            self.todos = Todos::Current;
        }
        if model {
            self.model = Model::Current;
        }
        self.state_check = Some(StateCheck {
            id,
            turn: turn.cloned(),
            goal_start: self.pending_goal_start.clone(),
            written: Some(written),
            after_turn,
            model,
            deadline: Instant::now() + self.transport.timeouts().request,
        });
        Ok(())
    }
}
