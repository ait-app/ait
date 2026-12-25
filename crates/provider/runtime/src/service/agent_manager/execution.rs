use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;

use model::ErrorCode;
use serde_json::Value;
use tokio::sync::OwnedSemaphorePermit;

use super::{AgentManager, AgentManagerError, HistoryState, ownership::Owner};
use crate::storage::timeline::Timeline;

impl AgentManager {
    pub(super) fn verify_history(
        &self,
        expected: &domain::agent_runtime::PersistedAgentRuntimeRecord,
        generation: &str,
    ) -> Result<(), AgentManagerError> {
        let current = self
            .registry
            .get(&expected.id)
            .map_err(super::map_registry)?
            .ok_or_else(|| AgentManagerError::NotFound(expected.id.clone()))?;
        if current.provider != expected.provider
            || current.cwd != expected.cwd
            || current.persistence != expected.persistence
            || current.archived_at != expected.archived_at
            || self
                .timeline
                .as_ref()
                .ok_or_else(|| AgentManagerError::ProviderUnavailable("timeline".to_owned()))?
                .generation(&expected.id)
                .map_err(|_| AgentManagerError::Registry)?
                != generation
        {
            return Err(AgentManagerError::Session);
        }
        Ok(())
    }
    /// Share factories and durable services while retaining separate live session ownership.
    pub(crate) fn fork(&self, owner: Option<Owner>) -> Self {
        Self {
            mcp: self.mcp.clone(),
            registry: self.registry.clone(),
            clients: self.clients.clone(),
            live: BTreeMap::new(),
            preset_refreshes: BTreeMap::new(),
            preset_ready: BTreeMap::new(),
            start_retries: self.start_retries.clone(),
            events: self.events.clone(),
            // An owning lane holds its events back until its observations are committed.
            timeline: if owner.is_some() {
                self.timeline.as_ref().map(Timeline::scoped)
            } else {
                self.timeline.clone()
            },
            side_store: self.side_store.clone(),
            side_runners: BTreeMap::new(),
            side_dirty: BTreeSet::new(),
            side_specs: BTreeMap::new(),
            side_budget: self.side_budget.clone(),
            side_permits: BTreeMap::new(),
            side_activity: BTreeMap::new(),
            launch_environments: self.launch_environments.clone(),
            catalog: self.catalog.clone(),
            creations: self.creations.clone(),
            history_states: self.history_states.clone(),
            session_budget: self.session_budget.clone(),
            history_budget: self.history_budget.clone(),
            owner,
            generated_titles: super::generated_titles::Titles::default(),
            turn_changes: self.turn_changes.clone(),
            workspace_names: self.workspace_names.clone(),
            workspaces: self.workspaces.clone(),
            usage_cache: self.usage_cache.clone(),
            usage_ledger: self.usage_ledger.clone(),
            auto_archives: super::auto_archive::AutoArchives::default(),
            presets: self.presets.clone(),
            daemon_config: self.daemon_config.clone(),
            data_directory: self.data_directory.clone(),
        }
    }

    /// Return the globally owned catalog for routing and shutdown.
    pub(crate) fn catalog(&self) -> super::super::provider_catalog::Catalog {
        self.catalog.clone()
    }

    /// Read a snapshot without holding a session lane during discovery.
    /// # Errors
    /// Returns invalid scopes, unsupported providers and discovery admission failures.
    pub(crate) async fn read_providers(
        &self,
        query: crate::service::provider_catalog::Query,
        params: Value,
    ) -> Result<Value, ErrorCode> {
        self.catalog
            .read(&self.clients, &self.events, query, params)
            .await
    }

    /// Whether the native history has been reconciled in this daemon generation.
    pub(crate) fn history_loaded(&self, id: &str) -> bool {
        matches!(self.histories().get(id), Some(HistoryState::Loaded))
    }

    /// Whether `id` has a committed page that may be served before native revalidation.
    /// Returns missing Agent or storage errors; unfinished native replacement is excluded.
    pub(crate) fn can_read_cached_timeline(&self, id: &str) -> Result<bool, ErrorCode> {
        let record = self
            .registry
            .get(id)
            .map_err(|_| ErrorCode::AgentIo)?
            .ok_or(ErrorCode::AgentNotFound)?;
        if super::controls::replacement_pending(&record) {
            return Ok(false);
        }
        self.timeline
            .as_ref()
            .ok_or(ErrorCode::UnsupportedCapability)?
            .has_entries(
                &record
                    .observation
                    .as_ref()
                    .map_or_else(|| id.to_owned(), super::observed::scope),
            )
    }

    pub(super) fn mark_history_loaded(&self, id: &str) {
        self.histories().insert(id.to_owned(), HistoryState::Loaded);
    }

    /// Discard the display history, input receipts and hydration marker of a deleted Agent,
    /// so a later Agent reusing its ID starts empty.
    /// # Errors
    /// Returns timeline storage failures.
    pub(crate) fn forget(&self, id: &str) -> Result<(), ErrorCode> {
        if let Some(timeline) = &self.timeline {
            timeline.forget(id)?;
        }
        if let Some(store) = &self.side_store {
            store.forget(id)?;
        }
        self.launch_environments
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(id);
        self.invalidate_history(id);
        Ok(())
    }

    pub(super) fn invalidate_history(&self, id: &str) {
        self.histories().remove(id);
    }

    /// Lock the process-wide replay state shared by session owners and timeline readers.
    pub(super) fn histories(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, HistoryState>> {
        self.history_states
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Reserve global native capacity before a factory can allocate a child process.
    pub(super) fn reserve_session(&self) -> Result<OwnedSemaphorePermit, AgentManagerError> {
        let permit = self
            .session_budget
            .clone()
            .try_acquire_owned()
            .map_err(|_| AgentManagerError::Busy)?;
        tracing::debug!(
            active = 32 - self.session_budget.available_permits(),
            "provider.session.admitted"
        );
        Ok(permit)
    }

    /// Whether this manager is the writer owner rather than an independent reader.
    pub(crate) fn owns_runtime(&self, id: &str) -> bool {
        self.owner.as_ref().is_some_and(|owner| owner.owns(id))
    }

    /// Return identities whose post-commit observations belong to this lane.
    pub(crate) fn owned_agents(&self) -> Vec<String> {
        self.owner.as_ref().map_or_else(Vec::new, Owner::agents)
    }

    /// Publish placement before starting a native child.
    /// # Errors
    /// Returns poisoned routing state failures.
    pub(crate) fn place_workspace(&self, workspace: &str) -> Result<(), ErrorCode> {
        if let Some(owner) = &self.owner {
            owner.place(workspace)?;
        }
        Ok(())
    }

    /// Hold this lane's Agent events until [`Self::release_events`], so that independent reads,
    /// which see only committed observations, already show what an event reports.
    pub(crate) fn hold_events(&self) {
        if let Some(timeline) = &self.timeline {
            timeline.events().hold();
        }
    }

    /// Deliver the events held since [`Self::hold_events`], in order.
    pub(crate) fn release_events(&self) {
        if let Some(timeline) = &self.timeline {
            timeline.events().release();
        }
    }

    /// Whether a live session handled anything but streamed progress since the last call or still
    /// has an event to settle. Always true with a side runner, whose state no event reports here.
    pub(crate) fn take_unobserved(&mut self) -> bool {
        let side_questions = !self.side_runners.is_empty();
        self.live
            .values_mut()
            .fold(side_questions, |unobserved, agent| {
                std::mem::take(&mut agent.observation) == super::Observation::Stale
                    || agent.pending.is_some()
                    || unobserved
            })
    }

    /// Forget routing aliases only after every native resource has been released.
    pub(crate) fn release_owner(&self) {
        if !self.has_sessions()
            && let Some(owner) = &self.owner
        {
            owner.release();
        }
    }

    /// Whether the lane retains native resources that must be polled or reaped.
    pub(crate) fn has_sessions(&self) -> bool {
        !self.live.is_empty() || !self.side_runners.is_empty()
    }

    /// Whether a live session has accepted native work whose events need low-latency draining.
    pub(crate) fn has_active_turns(&self) -> bool {
        if !self.side_permits.is_empty() || !self.preset_refreshes.is_empty() {
            return true;
        }
        self.live.values().any(|agent| {
            agent.turn.is_some()
                || agent.pending.is_some()
                || agent.session.pending_foreground()
                || agent.session.realtime_active()
        })
    }
}

pub(super) async fn native<T>(
    provider: &str,
    operation: &'static str,
    future: impl Future<Output = Result<T, provider_core::ports::agent_session::AgentSessionError>>,
) -> Result<T, provider_core::ports::agent_session::AgentSessionError> {
    let started = std::time::Instant::now();
    let result = future.await;
    if let Err(error) = &result {
        tracing::warn!(provider, operation, error = ?error, "Native provider operation failed");
    }
    tracing::debug!(
        provider,
        operation,
        elapsed_ms = started.elapsed().as_millis(),
        failed = result.is_err(),
        "provider.native.operation"
    );
    result
}
