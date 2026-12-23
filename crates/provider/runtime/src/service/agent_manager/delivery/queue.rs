//! Host-owned queue mutations (`edit`, `remove`, `steer`) over durable input receipts.

use domain::agent_runtime::AgentRuntimeStatus;
use model::ErrorCode;
use provider_core::protocol::prompt::AgentPrompt;

use super::super::{AgentManager, AgentManagerError, map_registry, recovery};
use crate::protocol::agent_execution::{QueueUpdateAction, QueueUpdateRequest};
use crate::storage::timeline::inbox::{self, InputQueueSnapshot, Receipt};

const MAX_PENDING_STEERS: usize = 32;

/// Outcome of an `agent.queue.update.request` mutation, including the latest queue snapshot.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QueueUpdateOutcome {
    pub(crate) accepted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) code: Option<&'static str>,
    pub(crate) error: Option<String>,
    pub(crate) queue: InputQueueSnapshot,
}

impl QueueUpdateOutcome {
    fn accepted(queue: InputQueueSnapshot) -> Self {
        Self {
            accepted: true,
            code: None,
            error: None,
            queue,
        }
    }

    fn rejected(code: &'static str, error: &str, queue: InputQueueSnapshot) -> Self {
        Self {
            accepted: false,
            code: Some(code),
            error: Some(error.to_owned()),
            queue,
        }
    }
}

impl AgentManager {
    /// Record a steered input awaiting canonical confirmation, keeping the list bounded.
    pub(super) fn record_pending_steer(
        &mut self,
        agent: &str,
        message: &str,
        prompt: &AgentPrompt,
        created_at: Option<String>,
    ) -> Result<(), ErrorCode> {
        let summary = inbox::summarize(message, prompt, created_at)?;
        if let Some(live) = self.live.get_mut(agent) {
            if live.pending_steers.len() >= MAX_PENDING_STEERS {
                live.pending_steers.remove(0);
            }
            live.pending_steers.push(summary);
        }
        self.publish_queue_updated(agent);
        Ok(())
    }

    /// Apply one mutation to a queued next-turn input without losing FIFO ordering.
    ///
    /// # Errors
    /// Returns ownership, archive, validation, storage, or uncertain steering failures.
    pub(crate) async fn update_queue(
        &mut self,
        agent: &str,
        request: QueueUpdateRequest,
    ) -> Result<QueueUpdateOutcome, ErrorCode> {
        self.require_managed(agent)
            .map_err(|_| ErrorCode::UnsupportedCapability)?;
        let record = self
            .registry
            .get(agent)
            .map_err(|_| ErrorCode::AgentIo)?
            .ok_or(ErrorCode::AgentNotFound)?;
        if record.archived_at.is_some() {
            return Err(ErrorCode::CatalogBusy);
        }
        if request.message_id.is_empty()
            || request.message_id.len() > 128
            || request.message_id.chars().any(char::is_control)
        {
            return Err(ErrorCode::InvalidMessage);
        }
        match request.action {
            QueueUpdateAction::Remove => {
                if request.text.is_some() {
                    return Err(ErrorCode::InvalidMessage);
                }
                self.remove_queued(agent, &request.message_id)
            }
            QueueUpdateAction::Edit => {
                let text = request.text.ok_or(ErrorCode::InvalidMessage)?;
                self.edit_queued(agent, &request.message_id, text)
            }
            QueueUpdateAction::Steer => {
                if request.text.is_some() {
                    return Err(ErrorCode::InvalidMessage);
                }
                Box::pin(self.steer_queued(agent, &request.message_id)).await
            }
        }
    }

    fn remove_queued(
        &mut self,
        agent: &str,
        message_id: &str,
    ) -> Result<QueueUpdateOutcome, ErrorCode> {
        let timeline = self.timeline.clone().ok_or(ErrorCode::AgentIo)?;
        if !timeline.remove_queued_input(agent, message_id, recovery::RESTART_INPUT_PREFIX)? {
            return Ok(QueueUpdateOutcome::rejected(
                "queue-item-not-found",
                "Queued message was not found or has already started",
                self.input_queue(agent)?,
            ));
        }
        self.start_retries.clear_if_message(agent, message_id);
        if self.active_turn(agent).is_none() && !timeline.has_queued_input(agent)? {
            let committed = self
                .registry
                .update(agent, &|current| {
                    let mut next = current.clone();
                    if next.last_status == AgentRuntimeStatus::Running {
                        next.last_status = AgentRuntimeStatus::Idle;
                    }
                    next
                })
                .map_err(map_registry)
                .map_err(|_| ErrorCode::AgentIo)?;
            if let (Some(committed), Some(live)) = (committed, self.live.get_mut(agent)) {
                live.record = committed;
            }
        }
        self.publish_queue_updated(agent);
        Ok(QueueUpdateOutcome::accepted(self.input_queue(agent)?))
    }

    fn edit_queued(
        &self,
        agent: &str,
        message_id: &str,
        text: String,
    ) -> Result<QueueUpdateOutcome, ErrorCode> {
        let timeline = self.timeline.as_ref().ok_or(ErrorCode::AgentIo)?;
        match timeline.edit_queued_input(agent, message_id, text, recovery::RESTART_INPUT_PREFIX) {
            Ok(true) => {
                self.publish_queue_updated(agent);
                Ok(QueueUpdateOutcome::accepted(self.input_queue(agent)?))
            }
            Ok(false) => Ok(QueueUpdateOutcome::rejected(
                "queue-item-not-found",
                "Queued message was not found or has already started",
                self.input_queue(agent)?,
            )),
            Err(ErrorCode::InvalidMessage) => Ok(QueueUpdateOutcome::rejected(
                "invalid-input",
                "Message text is invalid or empty",
                self.input_queue(agent)?,
            )),
            Err(ErrorCode::ResourceExhausted) => Ok(QueueUpdateOutcome::rejected(
                "invalid-input",
                "Message exceeds queue capacity",
                self.input_queue(agent)?,
            )),
            Err(error) => Err(error),
        }
    }

    async fn steer_queued(
        &mut self,
        agent: &str,
        message_id: &str,
    ) -> Result<QueueUpdateOutcome, ErrorCode> {
        let _ = self.poll().await;
        let timeline = self.timeline.clone().ok_or(ErrorCode::AgentIo)?;
        let Some((queued, created_at)) =
            timeline.queued_input_by_id(agent, message_id, recovery::RESTART_INPUT_PREFIX)?
        else {
            return Ok(QueueUpdateOutcome::rejected(
                "queue-item-not-found",
                "Queued message was not found or has already started",
                self.input_queue(agent)?,
            ));
        };
        if self.active_turn(agent).is_none()
            || self.live.get(agent).is_some_and(|live| live.exclusive)
        {
            return Ok(QueueUpdateOutcome::rejected(
                "steer-unavailable",
                "No active turn can accept steering right now",
                self.input_queue(agent)?,
            ));
        }
        timeline.claim_input(agent, message_id)?;
        match Box::pin(self.steer_input(agent, &queued.prompt)).await {
            Ok(()) => {
                timeline.finish_input_with_delivery(
                    agent,
                    message_id,
                    Receipt::Accepted,
                    Some("steering"),
                )?;
                self.record_pending_steer(agent, message_id, &queued.prompt, created_at)?;
                Ok(QueueUpdateOutcome::accepted(self.input_queue(agent)?))
            }
            Err(AgentManagerError::Busy) => {
                timeline.requeue_input(agent, message_id)?;
                Ok(QueueUpdateOutcome::rejected(
                    "steer-unavailable",
                    "The active turn could not accept steering right now",
                    self.input_queue(agent)?,
                ))
            }
            Err(_) => {
                timeline.finish_input(agent, message_id, Receipt::Uncertain)?;
                self.publish_queue_updated(agent);
                Err(ErrorCode::AgentIo)
            }
        }
    }
}
