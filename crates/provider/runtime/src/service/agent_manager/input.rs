//! Sending input to Agents, cancelling turns and publishing their input queues.

use domain::agent_runtime::AgentRuntimeStatus;

use crate::support::time::now_timestamp;
use provider_core::ports::agent_session::{AgentSessionError, AgentTurnEvent};

use super::{
    AgentManager, AgentManagerError, TimelinePurpose, attention, begin_input_status, map_registry,
    map_session, name_workspace, recovery, restore_command_admission, turn_changes,
};

impl AgentManager {
    /// Start one native text turn. Busy Agents reject additional work explicitly.
    ///
    /// # Errors
    /// Returns resume, provider, storage, or busy/read-only failures.
    #[cfg(any(test, feature = "test-support"))]
    pub(crate) async fn send(
        &mut self,
        agent_id: &str,
        text: &str,
    ) -> Result<(), AgentManagerError> {
        self.send_input(
            agent_id,
            &provider_core::protocol::prompt::AgentPrompt::text(text),
        )
        .await
    }

    pub(super) fn lock_ready_preset(
        &mut self,
        agent_id: &str,
    ) -> Result<Option<tokio::sync::OwnedRwLockReadGuard<()>>, AgentManagerError> {
        if !self
            .ensure_preset_ready(agent_id)
            .map_err(|_| AgentManagerError::Session)?
        {
            return Err(AgentManagerError::PresetPending);
        }
        let selected = self
            .registry
            .get(agent_id)
            .map_err(map_registry)?
            .and_then(|record| record.model_preset.and_then(|state| state.selected))
            .is_some();
        let preset_fence = if selected {
            Some(
                self.presets
                    .as_ref()
                    .ok_or(AgentManagerError::Session)?
                    .fence()
                    .try_read_owned()
                    .map_err(|_| AgentManagerError::PresetPending)?,
            )
        } else {
            None
        };
        // A writer may have completed between the refresh and acquiring this guard.
        if !self
            .ensure_preset_ready(agent_id)
            .map_err(|_| AgentManagerError::Session)?
        {
            return Err(AgentManagerError::PresetPending);
        }
        Ok(preset_fence)
    }

    /// Submit one complete rich prompt while retaining exclusive native-turn admission.
    /// # Errors
    /// Returns invalid input, busy ownership, native admission or persistence failures.
    pub(crate) async fn send_input(
        &mut self,
        agent_id: &str,
        prompt: &provider_core::protocol::prompt::AgentPrompt,
    ) -> Result<(), AgentManagerError> {
        prompt
            .validate()
            .map_err(|_| AgentManagerError::InvalidRequest)?;
        let preset_fence = self.lock_ready_preset(agent_id)?;
        self.preset_ready.remove(agent_id);
        if self.timeline.is_some() {
            self.replay_timeline(agent_id, TimelinePurpose::Input)
                .await?;
        }
        let mut record = self.resume(agent_id).await?;
        if record.archived_at.is_some() || self.active_turn(agent_id).is_some() {
            return Err(AgentManagerError::Busy);
        }
        if let Some(model::share::MessageAuthor::Guest(author)) = prompt.author.as_deref()
            && !self.guest_input_allowed(&record, author)
        {
            return Err(AgentManagerError::SessionRejected);
        }
        let before_admission = Box::new(record.clone());
        let admission_record = Box::new(begin_input_status(
            self.registry.as_ref(),
            agent_id,
            prompt,
        )?);
        let agent = self
            .live
            .get_mut(agent_id)
            .ok_or(AgentManagerError::Session)?;
        let previous_message = agent.last_message.take();
        let previous_observer = agent.last_message_observer.take();
        let mut effective = record.config.take().unwrap_or_default();
        agent.overlay.apply(&mut effective);
        let baseline = turn_changes::begin(self.turn_changes.as_ref(), &record.cwd).await;
        let admission = agent.session.start_input(prompt, &effective).await;
        drop(preset_fence);
        if matches!(admission, Err(AgentSessionError::CommandCatalogChanged)) {
            agent.last_message = previous_message;
            agent.last_message_observer = previous_observer;
            restore_command_admission(
                self.registry.as_ref(),
                agent_id,
                &before_admission,
                &admission_record,
            )?;
            return Err(AgentManagerError::CommandCatalogChanged);
        }
        if let Some(names) = &self.workspace_names {
            name_workspace(
                names.as_ref(),
                self.timeline.as_ref(),
                &record,
                &prompt.text,
            );
        }
        if let Ok(turn) = admission {
            if let (Some(timeline), Some(client_id)) =
                (&self.timeline, prompt.client_message_id.as_deref())
            {
                let _ = timeline.record_input_turn(agent_id, client_id, &turn);
            }
            agent.baseline = baseline;
            let runtime = agent.session.runtime_info().await;
            agent
                .calls
                .begin_input(turn.clone(), &record, runtime.as_ref().ok(), &effective);
            agent.latest_turn = Some(turn.clone());
            agent.turn = Some(turn);
            agent.origin = attention::TurnOrigin::of(&prompt.text);
            match runtime {
                Ok(info) => agent.pending_runtime = Some(info),
                Err(_) => agent.pending = Some(AgentTurnEvent::Failed),
            }
            Ok(())
        } else {
            // Rejected or busy admission can follow applied controls or extension changes.
            // Capture facts before settlement closes the writer and bypasses queued events.
            if matches!(
                admission,
                Err(AgentSessionError::Rejected | AgentSessionError::Busy)
            ) && let Ok(info) = agent.session.runtime_info().await
            {
                agent.pending_runtime = Some(info);
            }
            let token_usage = agent.session.reports_token_usage();
            let runtime = agent.pending_runtime.as_ref();
            agent
                .calls
                .reject(&record, runtime, &effective, token_usage);
            agent.pending = Some(AgentTurnEvent::Failed);
            self.poll().await?;
            Err(AgentManagerError::Session)
        }
    }

    /// Request interruption; completion is acknowledged only by the provider's terminal event.
    ///
    /// # Errors
    /// Returns native interruption failures. An idle Agent is an idempotent success.
    pub(crate) async fn cancel(&mut self, agent_id: &str) -> Result<(), AgentManagerError> {
        self.cancel_with_options(agent_id, false).await
    }

    /// Request interruption, optionally keeping queued next-turn inputs to run afterwards.
    ///
    /// # Errors
    /// Returns native interruption failures. An idle Agent is an idempotent success.
    pub(crate) async fn cancel_with_options(
        &mut self,
        agent_id: &str,
        keep_queue: bool,
    ) -> Result<(), AgentManagerError> {
        self.require_managed(agent_id)?;
        self.discard_preset_refresh(agent_id);
        let mut removed = 0;
        if !keep_queue && let Some(timeline) = &self.timeline {
            removed = timeline
                .cancel_inputs(agent_id)
                .map_err(|_| AgentManagerError::Registry)?;
        }
        let queued = self
            .timeline
            .as_ref()
            .map(|timeline| timeline.has_queued_input(agent_id))
            .transpose()
            .map_err(|_| AgentManagerError::Registry)?
            .unwrap_or(false);
        if self.active_turn(agent_id).is_none() && !queued {
            self.registry
                .update(agent_id, &|current| {
                    let mut next = current.clone();
                    if next.last_status == AgentRuntimeStatus::Running {
                        next.last_status = AgentRuntimeStatus::Idle;
                    }
                    next
                })
                .map_err(map_registry)?;
        }
        if removed > 0 {
            self.publish_queue_updated(agent_id);
        }
        let Some(agent) = self.live.get_mut(agent_id) else {
            return Ok(());
        };
        if let Some(turn) = &agent.turn {
            agent.session.cancel_turn(turn).await.map_err(map_session)?;
            agent.interruption_requested = true;
        }
        agent.session.cancel_pending().await.map_err(map_session)?;
        Ok(())
    }

    /// Build the current host-owned input queue projection for a managed Agent.
    /// # Errors
    /// Returns storage errors while reading queued input summaries.
    pub(crate) fn input_queue(
        &self,
        agent_id: &str,
    ) -> Result<crate::storage::timeline::inbox::InputQueueSnapshot, crate::rpc::ErrorCode> {
        let mut next_turn = self
            .timeline
            .as_ref()
            .map(|timeline| timeline.queued_summaries(agent_id, recovery::RESTART_INPUT_PREFIX))
            .transpose()?
            .unwrap_or_default();
        if let Some(head) = next_turn.first_mut() {
            head.start_retry = self.start_retries.state(agent_id, &head.message_id);
        }
        let next_step = self
            .live
            .get(agent_id)
            .map_or_default(|live| live.pending_steers.clone());
        Ok(crate::storage::timeline::inbox::InputQueueSnapshot {
            next_turn,
            next_step,
        })
    }

    /// Publish the latest committed input queue snapshot to stream observers.
    pub(crate) fn publish_queue_updated(&self, agent_id: &str) {
        let Some(timeline) = &self.timeline else {
            return;
        };
        let Ok(queue) = self.input_queue(agent_id) else {
            return;
        };
        let provider = self
            .live
            .get(agent_id)
            .map(|agent| agent.record.provider.clone())
            .or_else(|| {
                self.registry
                    .get(agent_id)
                    .ok()
                    .flatten()
                    .map(|record| record.provider)
            });
        let Some(provider) = provider else {
            return;
        };
        timeline.events().publish(
            agent_id,
            "agent_stream",
            &serde_json::json!({
                "agentId": agent_id,
                "event": {"type": "queue_updated", "provider": provider, "queue": queue},
                "timestamp": now_timestamp(),
            }),
        );
    }
}
