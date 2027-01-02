use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use domain::agent_runtime::PersistedAgentRuntimeRecord;
use serde_json::{Value, json};
use tokio::time::Instant;

use super::{ErrorCode, ExecutionState};
use crate::service::agent_manager::ownership::{Owner, Published};

/// Longest a streaming lane goes without comparing complete observations, matching the cadence
/// of idle lanes. It bounds changes that no event reports, such as refreshed provider settings.
const OBSERVE_WITHIN: Duration = Duration::from_millis(250);

/// The cheap facts behind a complete publication of a lane's observations.
#[derive(Debug)]
pub(crate) struct Observed {
    at: Instant,
    agents: Vec<Facts>,
}

/// Facts of one owned Agent that can change without a native event.
#[derive(Debug)]
struct Facts {
    id: String,
    /// Registry records are immutable, so the same allocation means an unchanged record.
    record: Option<Arc<PersistedAgentRuntimeRecord>>,
    turn: Option<String>,
    live: bool,
    interrupting: bool,
    retiring: bool,
}

impl PartialEq for Facts {
    fn eq(&self, other: &Self) -> bool {
        let same_record = match (&self.record, &other.record) {
            (Some(record), Some(other)) => Arc::ptr_eq(record, other),
            (None, None) => true,
            _ => false,
        };
        same_record
            && self.id == other.id
            && self.turn == other.turn
            && (self.live, self.interrupting, self.retiring)
                == (other.live, other.interrupting, other.retiring)
    }
}

impl ExecutionState {
    /// Clone shared services while allocating no native session or per-Agent thread.
    pub(crate) fn fork(&self, owner: Option<Owner>) -> Self {
        Self {
            manager: self.manager.fork(owner),
            preset_lookups: Vec::new(),
            pending_voices: Vec::new(),
            pending_creations: Vec::new(),
            pending_preparations: Vec::new(),
            // A forked lane owns its own dispatches; answers never cross lane boundaries.
            child_controls: BTreeMap::new(),
            observed: None,
            owners: self.owners.clone(),
            message_observers: BTreeMap::new(),
            directory: self.directory.clone(),
            registry: self.registry.clone(),
            workspaces: self.workspaces.clone(),
            projects: self.projects.clone(),
            import_directory: self.import_directory.clone(),
            workspace_automation: self.workspace_automation.clone(),
        }
    }

    /// Retain completion text before a poll can finish and auto-archive its native writer.
    pub(crate) fn observe_messages(&mut self) {
        for id in self.manager.owned_agents() {
            if let Some(observer) = self.manager.observe_last_message(&id) {
                self.message_observers.insert(id, observer);
            }
        }
    }

    /// [Publish](Self::publish) the observations, delivering the Agent events held since
    /// [`AgentManager::hold_events`](crate::service::agent_manager::AgentManager::hold_events)
    /// after independent readers can see what they report and before waiters wake. Held events
    /// are delivered even when publication fails, so none is lost.
    /// # Errors
    /// Returns registry, timeline or shared observation failures.
    pub(crate) fn commit(&mut self) -> Result<(), ErrorCode> {
        let mut published = Vec::new();
        let stored = self.store(&mut published);
        self.manager.release_events();
        self.owners.wake(&published);
        stored
    }

    /// [Commit](Self::commit) a background drain, rebuilding the observations only when they can
    /// have changed: streamed text and tool progress alone do not change them. `fenced` reports
    /// an Agent whose queued input marked its observation busy, which only a publication clears.
    /// # Errors
    /// Returns registry, timeline or shared observation failures.
    pub(crate) fn commit_drain(&mut self, fenced: bool) -> Result<(), ErrorCode> {
        let unobserved = self.manager.take_unobserved();
        // Unreadable facts force a publication, which reports the failure and releases the events.
        let agents = self.facts().ok();
        if !fenced
            && !unobserved
            && let (Some(observed), Some(agents)) = (&self.observed, &agents)
            && observed.at.elapsed() < OBSERVE_WITHIN
            && observed.agents == *agents
        {
            self.manager.release_events();
            return Ok(());
        }
        self.observed = None;
        self.commit()?;
        self.observed = agents.map(|agents| Observed {
            at: Instant::now(),
            agents,
        });
        Ok(())
    }

    /// Read the facts of every owned Agent.
    /// # Errors
    /// Returns registry failures.
    fn facts(&self) -> Result<Vec<Facts>, ErrorCode> {
        self.manager
            .owned_agents()
            .into_iter()
            .map(|id| {
                Ok(Facts {
                    record: self
                        .registry
                        .get_shared(&id)
                        .map_err(|_| ErrorCode::AgentIo)?,
                    turn: self.manager.active_turn(&id).map(str::to_owned),
                    live: self.manager.live_snapshot(&id).is_some(),
                    interrupting: self.manager.interruption_pending(&id),
                    retiring: self.owners.retiring(&id),
                    id,
                })
            })
            .collect()
    }

    /// Publish only state that has passed the manager's durable commit boundary.
    /// # Errors
    /// Returns registry, timeline or shared observation failures.
    pub(crate) fn publish(&mut self) -> Result<(), ErrorCode> {
        let mut published = Vec::new();
        let stored = self.store(&mut published);
        self.owners.wake(&published);
        stored
    }

    /// Store each owned Agent's committed observation, collecting those whose waiters to wake.
    fn store(&mut self, published: &mut Vec<Published>) -> Result<(), ErrorCode> {
        self.observe_messages();
        for id in self.manager.owned_agents() {
            self.owners
                .publish_child_permissions(&id, self.manager.child_permission_snapshots(&id)?);
            let mut result = match self.wait_result(&id) {
                Ok(value) => value,
                Err(ErrorCode::AgentNotFound) => json!({"status":"error","final":null,
                    "error":"Agent not found","lastMessage":null}),
                Err(error) => return Err(error),
            };
            result["busy"] = json!(self.owners.retiring(&id));
            result["live"] = json!(self.manager.live_snapshot(&id).is_some());
            result["completionText"] = json!(
                self.message_observers
                    .get(&id)
                    .and_then(|observer| observer.borrow().clone())
            );
            published.extend(self.owners.publish(&id, result)?);
        }
        Ok(())
    }

    /// Compute a completion observation without polling unrelated sessions.
    /// # Errors
    /// Returns missing identity, registry or queued-input storage errors.
    pub(crate) fn wait_result(&self, id: &str) -> Result<Value, ErrorCode> {
        let snapshot = self.snapshot(id)?;
        let status = if !self.manager.interruption_pending(id)
            && (snapshot["attentionReason"] == "permission"
                || snapshot["pendingPermissions"]
                    .as_array()
                    .is_some_and(|items| !items.is_empty()))
        {
            "permission"
        } else if self.manager.active_turn(id).is_some() || self.manager.has_pending_input(id)? {
            "running"
        } else if snapshot["status"] == "error" || snapshot["status"] == "running" {
            "error"
        } else {
            "idle"
        };
        let error = (status == "error").then(|| {
            snapshot["lastError"]
                .as_str()
                .filter(|message| !message.trim().is_empty())
                .unwrap_or("Provider execution failed")
        });
        Ok(json!({"status":status,"final":snapshot,
            "error":error,
            "lastMessage":self.manager.last_message(id)}))
    }
}
