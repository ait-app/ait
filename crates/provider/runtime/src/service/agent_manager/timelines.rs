//! Agent timelines: loading, replay before input, and the Bot's view of their messages.

use crate::service::bot_execution::TimelineCursor;

use super::{
    AgentManager, AgentManagerError, BotMessages, TimelinePurpose, controls, execution,
    is_host_entry, map_registry, map_session, map_timeline, titles,
};

impl AgentManager {
    /// Return the installed display projection, independent of live session ownership.
    #[must_use]
    pub(crate) fn timeline(&self) -> Option<crate::storage::timeline::Timeline> {
        self.timeline.clone()
    }

    /// Read the visible assistant messages produced after a Bot turn's cursor.
    ///
    /// When native history reconciliation replaces the timeline epoch, resolves the native turn
    /// identity recorded for `after.client_message_id` and returns an updated cursor for the new
    /// epoch once that turn's rows appear.
    ///
    /// # Errors
    /// Returns missing timeline, storage, or `BotConflict` when the turn's ownership in the new
    /// epoch cannot be confirmed.
    pub(crate) fn bot_messages(
        &self,
        agent_id: &str,
        after: &TimelineCursor,
    ) -> Result<BotMessages, model::ErrorCode> {
        let timeline = self.timeline.as_ref().ok_or(model::ErrorCode::AgentIo)?;
        let (epoch, rows) = timeline.since(agent_id, after.seq)?;
        if epoch == after.epoch {
            return Ok(BotMessages {
                messages: crate::timeline_projection::assistant_messages(&rows, after.seq),
                cursor: None,
                replaced: false,
            });
        }
        let Some(client_message_id) = after.client_message_id.as_deref() else {
            return Err(model::ErrorCode::BotConflict);
        };
        let Some(native_turn_id) = timeline.input_turn_id(agent_id, client_message_id)? else {
            return Err(model::ErrorCode::BotConflict);
        };
        let (turn_epoch, turn_rows) = timeline.turn_rows(agent_id, &native_turn_id)?;
        let native_rows: Vec<_> = turn_rows
            .into_iter()
            .filter(|row| !is_host_entry(&row.entry))
            .collect();
        if native_rows.is_empty() {
            if self.active_turn(agent_id) == Some(native_turn_id.as_str()) {
                return Ok(BotMessages {
                    messages: Vec::new(),
                    cursor: None,
                    replaced: true,
                });
            }
            return Err(model::ErrorCode::BotConflict);
        }
        let updated = TimelineCursor {
            epoch: turn_epoch,
            seq: native_rows[0].seq.saturating_sub(1),
            client_message_id: after.client_message_id.clone(),
        };
        Ok(BotMessages {
            messages: crate::timeline_projection::assistant_messages(&native_rows, 0),
            cursor: Some(updated),
            replaced: true,
        })
    }

    /// Load native history without claiming a writer, once per Agent in this process.
    /// # Errors
    /// Returns unavailable history, missing Agent, or durable projection failures.
    pub(crate) async fn load_timeline(&mut self, agent_id: &str) -> Result<(), model::ErrorCode> {
        self.replay_timeline(agent_id, TimelinePurpose::Read)
            .await
            .map_err(|error| map_timeline(&error))
    }

    /// Prepare input on `agent_id`. Independent display readers never delay its native writer.
    /// # Errors
    /// Returns identity, pending replacement or required replay failures.
    pub(crate) async fn prepare_input_timeline(
        &mut self,
        agent_id: &str,
    ) -> Result<(), model::ErrorCode> {
        self.replay_timeline(agent_id, TimelinePurpose::Input)
            .await
            .map_err(|error| map_timeline(&error))
    }

    pub(super) async fn replay_timeline(
        &mut self,
        agent_id: &str,
        purpose: TimelinePurpose,
    ) -> Result<(), AgentManagerError> {
        if self.history_loaded(agent_id) {
            return Ok(());
        }
        let timeline = self
            .timeline
            .as_ref()
            .ok_or_else(|| AgentManagerError::ProviderUnavailable("timeline".to_owned()))?;
        let record = self
            .registry
            .get(agent_id)
            .map_err(map_registry)?
            .ok_or_else(|| AgentManagerError::NotFound(agent_id.to_owned()))?;
        if record.observation.is_some() {
            return self
                .load_observed(agent_id)
                .await
                .map_err(|_| AgentManagerError::Session);
        }
        let generation = timeline
            .generation(agent_id)
            .map_err(|_| AgentManagerError::Registry)?;
        let handle = record
            .persistence
            .as_ref()
            .ok_or_else(|| AgentManagerError::MissingPersistence(agent_id.to_owned()))?;
        if controls::replacement_pending(&record) {
            let history = self
                .inspect_native(handle, &record.cwd)
                .await
                .map_err(|_| AgentManagerError::Session)?;
            self.verify_history(&record, &generation)?;
            self.finish_replacement(agent_id, &history)
                .map_err(|_| AgentManagerError::Registry)?;
            self.mark_history_loaded(agent_id);
            return Ok(());
        }
        let client = self
            .clients
            .get(&record.provider)
            .ok_or_else(|| AgentManagerError::ProviderUnavailable(record.provider.clone()))?;
        if !client.supports_history_replay() {
            self.mark_history_loaded(agent_id);
            return Ok(());
        }
        if purpose == TimelinePurpose::Input && client.supports_history_pages() {
            return timeline
                .reserve_history(agent_id)
                .map_err(|_| AgentManagerError::Registry);
        }
        let _history = self
            .history_budget
            .acquire()
            .await
            .map_err(|_| AgentManagerError::Session)?;
        let entries = execution::native(
            &record.provider,
            "history",
            client.history(handle, &record.cwd),
        )
        .await
        .map_err(map_session)?;
        self.verify_history(&record, &generation)?;
        timeline
            .reconcile(agent_id, &record.provider, &entries)
            .map_err(|_| AgentManagerError::Registry)?;
        if titles::missing(&record) {
            self.fill_missing_title(agent_id, titles::from_entries(&entries))
                .map_err(|_| AgentManagerError::Registry)?;
        }
        self.mark_history_loaded(agent_id);
        Ok(())
    }
}
