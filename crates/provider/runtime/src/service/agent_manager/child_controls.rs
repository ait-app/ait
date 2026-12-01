//! Parent-owned typed guide/stop for observed native children.
//!
//! Controls execute through the parent's live managed writer; the child stays a read-only
//! observed record and never acquires a writer. Every request is validated against the parent
//! chain, live single-writer ownership and current observation health before any native write.

use std::collections::HashSet;

use domain::agent_runtime::PersistedAgentRuntimeRecord;
use domain::agent_runtime::observation::{ObservationHealth, ObservedStatus};

use super::{AgentManager, AgentManagerError, map_registry, map_session};
use provider_core::ports::agent_session::AgentSessionError;
use provider_core::ports::controls::{ChildControlOutcome, ChildControlReceipt};

/// Bound on child controls awaiting a native answer per parent Agent.
pub(super) const LIVE_CHILD_CONTROLS: usize = 8;

/// A validated native child target resolved from an observed child record.
struct ChildTarget {
    /// Canonical native child identity used by the parent's adapter.
    native_id: String,
}

/// One child control already written to the native runtime, awaiting its typed answer.
///
/// The control leaves this process as a single native command; its outcome is published by the
/// parent's ordinary event drain, so the caller keeps the receipt and the parent lane stays
/// available for queued permissions and polls in the meantime.
pub(crate) struct DispatchedControl {
    /// Adapter receipt token, echoed by the eventual outcome.
    pub(crate) receipt: ChildControlReceipt,
}

impl AgentManager {
    /// Dispatch guidance for one observed native descendant through its root's managed writer.
    ///
    /// # Errors
    /// Rejects a non-live or non-managed parent, a wrong-parent/stale/not-running child, blank
    /// guidance, a provider without native child guidance, or an exhausted pending-control
    /// budget. Never creates a child writer or resubmits uncertain input.
    pub(crate) fn guide_child(
        &mut self,
        parent_id: &str,
        child_id: &str,
        message: &str,
        expected_revision: Option<u64>,
    ) -> Result<DispatchedControl, AgentManagerError> {
        if message.trim().is_empty() || message.len() > 65_536 {
            return Err(AgentManagerError::InvalidRequest);
        }
        let target = self.validate_child_target(parent_id, child_id, expected_revision, true)?;
        let agent = self.control_writer(parent_id)?;
        let receipt = agent
            .session
            .begin_child_guide(&target.native_id, message)
            .map_err(control_error)?;
        Self::track_child_control(agent, receipt)
    }

    /// Dispatch a stop for one observed native descendant through its root's managed writer.
    ///
    /// # Errors
    /// Rejects a non-live or non-managed parent, a wrong-parent/stale child, a provider without
    /// native child stop, or an exhausted pending-control budget. A non-running child yields
    /// `NotRunning` as a typed answer; acceptance is not proof of termination.
    pub(crate) fn stop_child(
        &mut self,
        parent_id: &str,
        child_id: &str,
        expected_revision: Option<u64>,
    ) -> Result<DispatchedControl, AgentManagerError> {
        let target = self.validate_child_target(parent_id, child_id, expected_revision, false)?;
        let agent = self.control_writer(parent_id)?;
        let receipt = agent
            .session
            .begin_child_stop(&target.native_id)
            .map_err(control_error)?;
        Self::track_child_control(agent, receipt)
    }

    /// Borrow the parent's live writer while enforcing the pending-control budget.
    fn control_writer(
        &mut self,
        parent_id: &str,
    ) -> Result<&mut super::LiveAgent, AgentManagerError> {
        let agent = self
            .live
            .get_mut(parent_id)
            .ok_or(AgentManagerError::Busy)?;
        if agent.child_controls.len() >= LIVE_CHILD_CONTROLS {
            return Err(AgentManagerError::Busy);
        }
        Ok(agent)
    }

    /// Retain the deferred answer slot for one dispatched control.
    fn track_child_control(
        agent: &mut super::LiveAgent,
        receipt: ChildControlReceipt,
    ) -> Result<DispatchedControl, AgentManagerError> {
        if receipt.token.is_empty()
            || receipt.token.len() > 256
            || agent.child_controls.contains_key(&receipt.token)
        {
            return Err(AgentManagerError::Session);
        }
        agent.child_controls.insert(receipt.token.clone(), None);
        Ok(DispatchedControl { receipt })
    }

    /// Take every child control answer committed by the parent's event drains.
    ///
    /// Callers poll this from the same lane that dispatched the control, so the reply settles
    /// without holding the writer while the native runtime answers.
    pub(crate) fn take_completed_child_controls(
        &mut self,
    ) -> Vec<(String, String, ChildControlOutcome)> {
        let mut completed = Vec::new();
        for (parent, agent) in &mut self.live {
            let ready = agent
                .child_controls
                .iter()
                .filter(|(_, outcome)| outcome.is_some())
                .map(|(token, _)| token.clone())
                .collect::<Vec<_>>();
            for token in ready {
                if let Some(Some(outcome)) = agent.child_controls.remove(&token) {
                    completed.push((parent.clone(), token, outcome));
                }
            }
        }
        completed
    }

    /// Forget an unanswered receipt after its owner closed or its response deadline elapsed.
    pub(crate) fn forget_child_control(&mut self, parent: &str, token: &str) {
        if let Some(agent) = self.live.get_mut(parent) {
            agent.child_controls.remove(token);
        }
    }

    /// Validate parent ownership and the observed child chain before any native side effect.
    ///
    /// `require_running` gates guidance to running children; stop accepts the native runtime's
    /// own `not_running` fact instead of pre-rejecting a terminal child.
    fn validate_child_target(
        &self,
        parent_id: &str,
        child_id: &str,
        expected_revision: Option<u64>,
        require_running: bool,
    ) -> Result<ChildTarget, AgentManagerError> {
        let parent = self
            .registry
            .get(parent_id)
            .map_err(map_registry)?
            .ok_or_else(|| AgentManagerError::NotFound(parent_id.to_owned()))?;
        let live_parent = self
            .live_snapshot(parent_id)
            .ok_or(AgentManagerError::Busy)?;
        // The parent must be a managed, unarchived session with a live writer in this process.
        if parent.observation.is_some()
            || parent.archived_at.is_some()
            || parent.internal
            || parent.provider != live_parent.provider
        {
            return Err(AgentManagerError::Busy);
        }
        let child = self
            .registry
            .get(child_id)
            .map_err(map_registry)?
            .ok_or_else(|| AgentManagerError::NotFound(child_id.to_owned()))?;
        let observation = child
            .observation
            .as_ref()
            .ok_or(AgentManagerError::InvalidRequest)?;
        if let Some(expected) = expected_revision
            && observation.revision != expected
        {
            return Err(AgentManagerError::Busy);
        }
        if require_running && observation.status != ObservedStatus::Running {
            return Err(AgentManagerError::Busy);
        }
        let nested = observation.parent_agent_id != parent_id;
        let target = ChildTarget {
            native_id: observation.native_id.clone(),
        };
        validate_child_ancestry(self.registry.as_ref(), live_parent, child)?;
        if nested
            && !self
                .live
                .get(parent_id)
                .is_some_and(|agent| agent.session.supports_descendant_controls())
        {
            return Err(AgentManagerError::SessionRejected);
        }
        Ok(target)
    }
}

/// Follow current observed links to the original live owner without opening child writers.
pub(super) fn validate_child_ancestry(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    owner: &PersistedAgentRuntimeRecord,
    mut child: PersistedAgentRuntimeRecord,
) -> Result<(), AgentManagerError> {
    let handle = owner
        .persistence
        .as_ref()
        .filter(|handle| handle.provider == owner.provider)
        .ok_or(AgentManagerError::Busy)?;
    let mut visited = HashSet::new();
    loop {
        let source = child.observation.as_ref().ok_or(AgentManagerError::Busy)?;
        // Every link must retain the original root identity and a current native binding.
        if child.provider != owner.provider
            || child.internal
            || child.archived_at.is_some()
            || source.root_agent_id != owner.id
            || source.root_session_id != handle.session_id
            || !source.ready
            || source.health != ObservationHealth::Current
            || source.native_id.is_empty()
            || source.native_id == handle.session_id
            || !visited.insert(source.native_id.clone())
        {
            return Err(AgentManagerError::Busy);
        }
        if source.parent_agent_id == owner.id {
            return if source.parent_native_id == handle.session_id {
                Ok(())
            } else {
                Err(AgentManagerError::Busy)
            };
        }
        let parent = registry
            .get(&source.parent_agent_id)
            .map_err(map_registry)?
            .ok_or(AgentManagerError::Busy)?;
        if parent
            .observation
            .as_ref()
            .is_none_or(|parent| parent.native_id != source.parent_native_id)
        {
            return Err(AgentManagerError::Busy);
        }
        child = parent;
    }
}

fn control_error(error: AgentSessionError) -> AgentManagerError {
    if matches!(error, AgentSessionError::Unavailable) {
        AgentManagerError::SessionRejected
    } else {
        map_session(error)
    }
}
