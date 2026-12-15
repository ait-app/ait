//! Shared read-only hydration for paged display history. Writers never acquire the page lock.

use std::sync::Arc;

use model::ErrorCode;
use tokio::sync::Mutex;

use super::{AgentManager, HistoryState, PersistedAgentRuntimeRecord, controls, execution, titles};
use crate::protocol::timeline::{Direction, FetchRequest};
use crate::storage::timeline::pagination::Checkpoint;

impl AgentManager {
    /// Whether `record` may page outside its native writer lane.
    pub(crate) fn pages_history(&self, record: &PersistedAgentRuntimeRecord) -> bool {
        record.observation.is_none()
            && !controls::replacement_pending(record)
            && self
                .clients
                .get(&record.provider)
                .is_some_and(|client| client.supports_history_pages())
    }

    /// Fetch a missing tail or the preceding window only at the cached boundary.
    /// Returns whether the newest window was verified in this process.
    /// # Errors
    /// A failed or stale read leaves the durable cursor and displayed rows unchanged.
    pub(crate) async fn prepare_page(&self, request: &FetchRequest) -> Result<bool, ErrorCode> {
        let id = &request.agent_id;
        if self.history_loaded(id) {
            return Ok(true);
        }
        let record = self
            .registry
            .get(id)
            .map_err(|_| ErrorCode::AgentIo)?
            .ok_or(ErrorCode::AgentNotFound)?;
        if !self.pages_history(&record) {
            return Ok(false);
        }
        let gate = match self
            .histories()
            .entry(id.clone())
            .or_insert_with(|| HistoryState::Paging(Arc::default()))
        {
            HistoryState::Loaded => return Ok(true),
            HistoryState::Paging(gate) => gate.clone(),
        };
        let timeline = self
            .timeline
            .as_ref()
            .ok_or(ErrorCode::UnsupportedCapability)?;
        let cached = timeline.checkpoint(id)?;
        if cached.first != 0
            && !at_frontier(request, &cached)
            && (request.allow_cached == Some(true) || inside_cache(request, &cached))
        {
            return Ok(gate.try_lock().is_ok_and(|ready| *ready));
        }
        let mut ready = gate.lock().await;
        let saved = timeline.checkpoint(id)?;
        let older = at_frontier(request, &saved) && saved.older.as_deref() != Some("");
        if !older && (*ready || inside_cache(request, &saved)) {
            return Ok(*ready);
        }
        let handle = record
            .persistence
            .as_ref()
            .ok_or(ErrorCode::UnsupportedCapability)?;
        let client = self
            .clients
            .get(&record.provider)
            .ok_or(ErrorCode::UnsupportedCapability)?;
        let _permit = self
            .history_budget
            .acquire()
            .await
            .map_err(|_| ErrorCode::AgentIo)?;
        let page = execution::native(
            &record.provider,
            "history_page",
            client.history_page(
                handle,
                &record.cwd,
                if older { saved.older.as_deref() } else { None },
            ),
        )
        .await
        .map_err(|_| ErrorCode::AgentIo)?;
        self.verify_history(&record, &saved.epoch)
            .map_err(|_| ErrorCode::AgentIo)?;
        if !self.current_reader(id, &gate) {
            return Err(ErrorCode::CatalogBusy);
        }
        if older {
            timeline.cache_older(id, &record.provider, &saved, &page)?;
        } else {
            timeline.cache_tail(id, &record.provider, &saved, &page)?;
            *ready = true;
        }
        if page.older.is_none() && titles::missing(&record) {
            self.fill_missing_title(id, titles::from_entries(&page.entries))?;
        }
        Ok(*ready)
    }

    fn current_reader(&self, id: &str, gate: &Arc<Mutex<bool>>) -> bool {
        matches!(self.histories().get(id), Some(HistoryState::Paging(current)) if Arc::ptr_eq(current, gate))
    }
}

fn at_frontier(request: &FetchRequest, saved: &Checkpoint) -> bool {
    request.direction == Some(Direction::Before)
        && saved.older.is_some()
        && request
            .cursor
            .as_ref()
            .is_some_and(|cursor| cursor.epoch == saved.epoch && cursor.seq == saved.first)
}

fn inside_cache(request: &FetchRequest, saved: &Checkpoint) -> bool {
    request.direction == Some(Direction::Before)
        && saved.first != 0
        && request
            .cursor
            .as_ref()
            .is_some_and(|cursor| cursor.epoch == saved.epoch && cursor.seq > saved.first)
}
