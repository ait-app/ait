//! Stable routing aliases and committed observations shared by independent session owners.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};

use crate::rpc::ErrorCode;
use domain::agent_runtime::{
    AgentPersistenceHandle, PersistedAgentRuntimeRecord, StoredAgentConfig, StoredAgentRuntimeInfo,
};
use serde_json::{Value, json};
use tokio::sync::{Notify, watch};
use tokio_util::sync::CancellationToken;

use super::auto_archive::Retirement;
use crate::service::agent_runtime::PARENT_AGENT_ID_LABEL;

/// Committed control fields overlaid on independent directory reads.
pub(crate) const RUNTIME_OVERLAY_FIELDS: [&str; 8] = [
    "status",
    "requiresAttention",
    "attentionReason",
    "lastError",
    "activeTurn",
    "providerUnavailable",
    "pendingPermissions",
    "inputQueue",
];

/// A stored snapshot whose waiters [`Owners::wake`] has yet to notify.
#[derive(Debug)]
pub(crate) struct Published {
    sender: watch::Sender<Value>,
    snapshot_changed: bool,
}

#[derive(Debug)]
struct PendingRetirement {
    action: Retirement,
    running: bool,
}

#[derive(Debug, Default)]
struct Routes {
    agents: BTreeMap<String, String>,
    native: BTreeMap<(String, String), String>,
    scopes: BTreeMap<String, BTreeSet<String>>,
}

#[derive(Clone, PartialEq)]
struct PersistenceKey {
    provider: String,
    session_id: String,
    native_handle: Option<Value>,
}

impl PersistenceKey {
    fn from_handle(handle: &AgentPersistenceHandle) -> Self {
        Self {
            provider: handle.provider.clone(),
            session_id: handle.session_id.clone(),
            native_handle: handle.native_handle.clone(),
        }
    }
}

#[derive(Clone, PartialEq)]
struct RuntimeControlsKey {
    provider: String,
    session_id: Option<String>,
    model: Option<String>,
    thinking_option_id: Option<String>,
    mode_id: Option<String>,
    available_modes: Option<Value>,
}

impl RuntimeControlsKey {
    fn from_runtime(info: &StoredAgentRuntimeInfo) -> Self {
        Self {
            provider: info.provider.clone(),
            session_id: info.session_id.clone(),
            model: info.model.clone(),
            thinking_option_id: info.thinking_option_id.clone(),
            mode_id: info.mode_id.clone(),
            available_modes: info
                .extra
                .as_ref()
                .and_then(|extra| extra.get("availableModes"))
                .cloned(),
        }
    }
}

#[derive(Clone)]
struct ControlSnapshot {
    provider: String,
    persistence: Option<PersistenceKey>,
    config: Option<StoredAgentConfig>,
    runtime: Option<RuntimeControlsKey>,
    internal: bool,
    archived: bool,
    modes: Value,
    features: Value,
    capabilities: Option<Value>,
}

#[derive(Clone, PartialEq)]
struct ChildApprovalSnapshot {
    provider: String,
    source: domain::agent_runtime::observation::ObservedAgent,
    permissions: Vec<Value>,
}

impl std::fmt::Debug for ChildApprovalSnapshot {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ChildApprovalSnapshot")
            .finish_non_exhaustive()
    }
}

impl std::fmt::Debug for ControlSnapshot {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ControlSnapshot")
            .finish_non_exhaustive()
    }
}

impl ControlSnapshot {
    fn matches(&self, record: &PersistedAgentRuntimeRecord) -> bool {
        self.provider == record.provider
            && self.persistence == record.persistence.as_ref().map(PersistenceKey::from_handle)
            && self.config == record.config
            && self.runtime
                == record
                    .runtime_info
                    .as_ref()
                    .map(RuntimeControlsKey::from_runtime)
            && self.internal == record.internal
            && self.archived == record.archived_at.is_some()
    }
}

/// Routing and post-commit observations; these locks never cover native I/O.
#[derive(Debug, Clone, Default)]
pub(crate) struct Owners {
    routes: Arc<Mutex<Routes>>,
    observations: Arc<Mutex<BTreeMap<String, watch::Sender<Value>>>>,
    controls: Arc<Mutex<BTreeMap<String, ControlSnapshot>>>,
    child_approvals: Arc<Mutex<BTreeMap<String, BTreeMap<String, ChildApprovalSnapshot>>>>,
    barriers: Arc<Mutex<BTreeMap<String, Vec<CancellationToken>>>>,
    retirements: Arc<Mutex<BTreeMap<String, PendingRetirement>>>,
    retired: Arc<Notify>,
    /// Agents of this process that will be archived when their current turn ends: a readable
    /// mirror of each lane's own automatic archive registrations.
    auto_archiving: Arc<Mutex<BTreeSet<String>>>,
    changes: Option<model::changes::Changes>,
}

/// A metadata mutation fences existing lanes and delays newly admitted related lanes.
#[derive(Debug)]
pub(crate) struct Barrier {
    shared: Owners,
    scopes: Vec<String>,
    release: CancellationToken,
}

impl Drop for Barrier {
    fn drop(&mut self) {
        self.release.cancel();
        if let Ok(mut barriers) = self.shared.barriers.lock() {
            for scope in &self.scopes {
                if let Some(tokens) = barriers.get_mut(scope) {
                    tokens.retain(|token| !token.is_cancelled());
                    if tokens.is_empty() {
                        barriers.remove(scope);
                    }
                }
            }
        }
    }
}

/// One lane's exclusive session ownership and input scope.
#[derive(Debug, Clone)]
pub(crate) struct Owner {
    shared: Owners,
    lane: String,
}

impl Owners {
    /// Publish verified approvals from one live owner for independent observed-Agent reads.
    /// Empty entries revoke that owner's previous projection; no native authority is cached.
    pub(crate) fn publish_child_permissions(
        &self,
        owner: &str,
        entries: Vec<(PersistedAgentRuntimeRecord, Vec<Value>)>,
    ) {
        let next = entries
            .into_iter()
            .filter_map(|(record, permissions)| {
                let source = record.observation?;
                (source.root_agent_id == owner && !permissions.is_empty()).then_some((
                    record.id,
                    ChildApprovalSnapshot {
                        provider: record.provider,
                        source,
                        permissions,
                    },
                ))
            })
            .collect::<BTreeMap<_, _>>();
        let mut approvals = self
            .child_approvals
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let changed = if next.is_empty() {
            approvals.remove(owner).is_some()
        } else if approvals.get(owner) == Some(&next) {
            false
        } else {
            approvals.insert(owner.to_owned(), next);
            true
        };
        drop(approvals);
        if changed && let Some(changes) = &self.changes {
            changes.notify();
        }
    }

    /// Read only the exact child binding that the original live owner last published.
    /// Callers also validate current ancestry; responses always recheck the writer's pending ID.
    pub(crate) fn child_permissions(&self, record: &PersistedAgentRuntimeRecord) -> Vec<Value> {
        let Some(source) = &record.observation else {
            return Vec::new();
        };
        let approvals = self
            .child_approvals
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        approvals
            .get(&source.root_agent_id)
            .and_then(|children| children.get(&record.id))
            .filter(|entry| entry.provider == record.provider && &entry.source == source)
            .map_or_else(Vec::new, |entry| entry.permissions.clone())
    }

    /// Retain the owner's safe control projection with its exact configuration and runtime facts.
    /// Configuration is private in-memory state and never added to a response or event.
    pub(crate) fn publish_controls(&self, record: &PersistedAgentRuntimeRecord, snapshot: &Value) {
        let capabilities = snapshot
            .get("capabilities")
            .filter(|value| value.is_object())
            .cloned();
        let mut controls = self
            .controls
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if controls.get(&record.id).is_some_and(|controls| {
            controls.matches(record)
                && controls.modes == snapshot["availableModes"]
                && controls.features == snapshot["features"]
                && controls.capabilities == capabilities
        }) {
            return;
        }
        controls.insert(
            record.id.clone(),
            ControlSnapshot {
                provider: record.provider.clone(),
                persistence: record.persistence.as_ref().map(PersistenceKey::from_handle),
                config: record.config.clone(),
                runtime: record
                    .runtime_info
                    .as_ref()
                    .map(RuntimeControlsKey::from_runtime),
                internal: record.internal,
                archived: record.archived_at.is_some(),
                modes: snapshot["availableModes"].clone(),
                features: snapshot["features"].clone(),
                capabilities,
            },
        );
    }

    /// Restore controls only for the same persisted inputs; stale discovery must not mask changes.
    pub(crate) fn restore_controls(
        &self,
        record: &PersistedAgentRuntimeRecord,
        snapshot: &mut Value,
    ) {
        let controls = self
            .controls
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(controls) = controls
            .get(&record.id)
            .filter(|controls| controls.matches(record))
        {
            snapshot["availableModes"] = controls.modes.clone();
            snapshot["features"] = controls.features.clone();
            if let Some(capabilities) = &controls.capabilities {
                snapshot["capabilities"] = capabilities.clone();
            }
        }
    }

    /// Wake directory observers after the runtime overlay becomes coherently visible.
    pub(crate) fn with_changes(mut self, changes: Option<model::changes::Changes>) -> Self {
        self.changes = changes;
        self
    }

    /// Take unstarted automatic retirements; failed actions remain retryable.
    /// # Errors
    /// Returns Agent I/O errors if retirement state is poisoned.
    pub(crate) fn retirements(&self) -> Result<Vec<Retirement>, ErrorCode> {
        let mut retirements = self.retirements.lock().map_err(|_| ErrorCode::AgentIo)?;
        Ok(retirements
            .values_mut()
            .filter_map(|pending| {
                if pending.running {
                    return None;
                }
                pending.running = true;
                Some(pending.action.clone())
            })
            .collect())
    }

    /// Whether an unstarted automatic retirement is waiting for the scheduler.
    pub(crate) fn has_idle_retirements(&self) -> bool {
        self.retirements
            .lock()
            .is_ok_and(|retirements| retirements.values().any(|pending| !pending.running))
    }

    /// Resolve after an owner queues a retirement; a wakeup sent before awaiting is retained.
    pub(crate) async fn retired(&self) {
        self.retired.notified().await;
    }

    /// Record that Agent `id` will be archived when its current turn ends.
    pub(crate) fn arm_auto_archive(&self, id: &str) {
        if let Ok(mut armed) = self.auto_archiving.lock() {
            armed.insert(id.to_owned());
        }
    }

    /// Whether Agent `id` will be archived when its current turn ends.
    pub(crate) fn auto_archiving(&self, id: &str) -> bool {
        self.auto_archiving
            .lock()
            .is_ok_and(|armed| armed.contains(id))
    }

    /// Forget the automatic archive of Agent `id`, once it ran or the Agent is already gone.
    fn disarm_auto_archive(&self, id: &str) {
        if let Ok(mut armed) = self.auto_archiving.lock() {
            armed.remove(id);
        }
    }

    /// Complete a retirement or make its close/cleanup failure eligible for retry.
    pub(crate) fn finish_retirement(&self, id: &str, success: bool) {
        if let Ok(mut retirements) = self.retirements.lock() {
            if success {
                retirements.remove(id);
            } else if let Some(pending) = retirements.get_mut(id) {
                pending.running = false;
            }
        }
        if success {
            self.disarm_auto_archive(id);
        }
        if success
            && let Ok(observations) = self.observations.lock()
            && let Some(sender) = observations.get(id)
        {
            sender.send_modify(|value| value["busy"] = json!(false));
        }
    }

    /// Keep completion pending until native close and automatic worktree cleanup finish.
    pub(crate) fn retiring(&self, id: &str) -> bool {
        self.retirements
            .lock()
            .is_ok_and(|retirements| retirements.contains_key(id))
    }

    /// Register placement before native creation can wait on external I/O.
    /// # Errors
    /// Returns Agent I/O errors if routing state is poisoned.
    pub(crate) fn place(&self, lane: &str, scope: String) -> Result<(), ErrorCode> {
        self.routes
            .lock()
            .map_err(|_| ErrorCode::AgentIo)?
            .scopes
            .entry(lane.to_owned())
            .or_default()
            .insert(scope);
        Ok(())
    }

    /// Return existing lanes affected by a Workspace or parent lifecycle mutation.
    /// # Errors
    /// Returns Agent I/O errors if routing state is poisoned.
    pub(crate) fn related(&self, scopes: &BTreeSet<String>) -> Result<BTreeSet<String>, ErrorCode> {
        let routes = self.routes.lock().map_err(|_| ErrorCode::AgentIo)?;
        Ok(routes
            .scopes
            .iter()
            .filter(|(_, placed)| !placed.is_disjoint(scopes))
            .map(|(lane, _)| lane.clone())
            .collect())
    }

    /// Prevent new related lanes from executing until the durable mutation and closes finish.
    /// # Errors
    /// Returns Agent I/O errors if barrier state is poisoned.
    pub(crate) fn freeze(&self, scopes: Vec<String>) -> Result<Barrier, ErrorCode> {
        let release = CancellationToken::new();
        let mut barriers = self.barriers.lock().map_err(|_| ErrorCode::AgentIo)?;
        for scope in &scopes {
            barriers
                .entry(scope.clone())
                .or_default()
                .push(release.clone());
        }
        Ok(Barrier {
            shared: self.clone(),
            scopes,
            release,
        })
    }

    /// Capture startup barriers at admission, before later metadata operations can fence the lane.
    /// # Errors
    /// Returns Agent I/O errors if routing or barrier state is poisoned.
    pub(crate) fn startup(&self, lane: &str) -> Result<Vec<CancellationToken>, ErrorCode> {
        let mut scopes = self
            .routes
            .lock()
            .map_err(|_| ErrorCode::AgentIo)?
            .scopes
            .get(lane)
            .cloned()
            .unwrap_or_default();
        scopes.insert(format!("lane:{lane}"));
        let barriers = self.barriers.lock().map_err(|_| ErrorCode::AgentIo)?;
        Ok(scopes
            .iter()
            .filter_map(|scope| barriers.get(scope))
            .flatten()
            .cloned()
            .collect())
    }

    /// Release inactive aliases after a lane has reaped all of its sessions.
    /// Observations of unowned Agents are dropped once no waiter holds them; their committed
    /// state is already durable, so a later wait or read rebuilds it from the registry.
    pub(crate) fn release(&self, lane: &str) {
        if let Ok(mut routes) = self.routes.lock() {
            let mut controls = self
                .controls
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            routes.agents.retain(|id, owner| {
                if owner == lane {
                    controls.remove(id);
                    self.child_approvals
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .remove(id);
                    false
                } else {
                    true
                }
            });
            routes.native.retain(|_, owner| owner != lane);
            routes.scopes.remove(lane);
            self.observations
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .retain(|id, sender| routes.agents.contains_key(id) || sender.receiver_count() > 0);
        }
    }

    /// Drop the cached controls and unobserved completion snapshot of a deleted Agent.
    pub(crate) fn forget(&self, id: &str) {
        self.child_approvals
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(id);
        self.controls
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(id);
        let mut observations = self
            .observations
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if observations
            .get(id)
            .is_some_and(|sender| sender.receiver_count() == 0)
        {
            observations.remove(id);
        }
    }
    /// Fence completion reads while a queued writer operation is being admitted.
    /// # Errors
    /// Returns Agent I/O errors if the observation registry is poisoned.
    pub(crate) fn pending(&self, ids: &[String]) -> Result<(), ErrorCode> {
        let mut observations = self.observations.lock().map_err(|_| ErrorCode::AgentIo)?;
        for id in ids {
            let sender = observations.entry(id.clone()).or_insert_with(|| watch::channel(
                json!({"status":"running","final":null,"error":null,"lastMessage":null,"live":false,"busy":true})
            ).0);
            sender.send_if_modified(|value| {
                if value["busy"] == true {
                    return false;
                }
                value["busy"] = json!(true);
                true
            });
        }
        Ok(())
    }

    /// Look up the current lane for a canonical Agent `id` without claiming ownership.
    /// # Errors
    /// Returns Agent I/O errors if shared routing state is poisoned.
    pub(crate) fn existing_lane(&self, id: &str) -> Result<Option<String>, ErrorCode> {
        let routes = self.routes.lock().map_err(|_| ErrorCode::AgentIo)?;
        Ok(routes.agents.get(id).cloned())
    }

    /// Resolve an Agent to its existing owner, including imported native aliases.
    /// # Errors
    /// Returns Agent I/O errors if shared routing state is poisoned.
    pub(crate) fn agent(&self, id: &str) -> Result<String, ErrorCode> {
        let mut routes = self.routes.lock().map_err(|_| ErrorCode::AgentIo)?;
        Ok(routes
            .agents
            .entry(id.to_owned())
            .or_insert_with(|| format!("agent:{id}"))
            .clone())
    }

    /// Serialize unknown imports and resumes by their provider-owned identity.
    /// # Errors
    /// Returns Agent I/O errors if shared routing state is poisoned.
    pub(crate) fn native(&self, provider: &str, session: &str) -> Result<String, ErrorCode> {
        let mut routes = self.routes.lock().map_err(|_| ErrorCode::AgentIo)?;
        let key = (provider.to_owned(), session.to_owned());
        Ok(routes
            .native
            .entry(key)
            .or_insert_with(|| format!("native:{}", json!([provider, session])))
            .clone())
    }

    /// Bind a runtime record before publishing its durable registration.
    /// # Errors
    /// Rejects an identity already owned by another lane.
    pub(crate) fn bind(
        &self,
        lane: &str,
        record: &PersistedAgentRuntimeRecord,
    ) -> Result<(), ErrorCode> {
        let mut routes = self.routes.lock().map_err(|_| ErrorCode::AgentIo)?;
        let mut native = Vec::new();
        if let Some(handle) = &record.persistence {
            native.push((handle.provider.clone(), handle.session_id.clone()));
            if let Some(alias) = handle.native_handle.as_ref().and_then(Value::as_str) {
                native.push((handle.provider.clone(), alias.to_owned()));
            }
        }
        if routes
            .agents
            .get(&record.id)
            .is_some_and(|owner| owner != lane)
            || native
                .iter()
                .any(|key| routes.native.get(key).is_some_and(|owner| owner != lane))
        {
            return Err(ErrorCode::CatalogBusy);
        }
        routes.agents.insert(record.id.clone(), lane.to_owned());
        for key in native {
            routes.native.insert(key, lane.to_owned());
        }
        let scopes = routes.scopes.entry(lane.to_owned()).or_default();
        if let Some(workspace) = &record.workspace_id {
            scopes.insert(format!("workspace:{workspace}"));
        }
        if let Some(parent) = record.labels.get(PARENT_AGENT_ID_LABEL) {
            scopes.insert(format!("parent:{parent}"));
        }
        Ok(())
    }

    /// Construct the exclusive owner attached to one lane's manager.
    pub(crate) fn owner(&self, lane: String) -> Owner {
        Owner {
            shared: self.clone(),
            lane,
        }
    }

    /// Observe a committed completion snapshot without submitting a command.
    /// # Errors
    /// Returns Agent I/O errors if the observation registry is poisoned.
    pub(crate) fn observe(
        &self,
        id: &str,
        initial: Value,
    ) -> Result<watch::Receiver<Value>, ErrorCode> {
        let mut observations = self.observations.lock().map_err(|_| ErrorCode::AgentIo)?;
        Ok(observations
            .entry(id.to_owned())
            .or_insert_with(|| watch::channel(initial).0)
            .subscribe())
    }

    /// Store a changed, fully committed snapshot for independent readers without waking its
    /// waiters, which [`Self::wake`] does once the events it covers are delivered.
    /// # Errors
    /// Returns Agent I/O errors if the observation registry is poisoned.
    pub(crate) fn publish(&self, id: &str, value: Value) -> Result<Option<Published>, ErrorCode> {
        let mut observations = self.observations.lock().map_err(|_| ErrorCode::AgentIo)?;
        let sender = observations
            .entry(id.to_owned())
            .or_insert_with(|| watch::channel(Value::Null).0);
        let mut snapshot_changed = None;
        // Returning `false` keeps the stored value but notifies no receiver yet.
        sender.send_if_modified(|current| {
            if *current != value {
                snapshot_changed = Some(current["final"] != value["final"]);
                *current = value;
            }
            false
        });
        Ok(snapshot_changed.map(|snapshot_changed| Published {
            sender: sender.clone(),
            snapshot_changed,
        }))
    }

    /// Wake the waiters of `published` snapshots and the directory observers of changed ones.
    pub(crate) fn wake(&self, published: &[Published]) {
        for published in published {
            published.sender.send_modify(|_| {});
        }
        if published.iter().any(|published| published.snapshot_changed)
            && let Some(changes) = &self.changes
        {
            changes.notify();
        }
    }

    /// Return the last committed runtime overlay for an independent reader.
    pub(crate) fn snapshot(&self, id: &str) -> Option<Value> {
        let sender = {
            let observations = self.observations.lock().ok()?;
            observations.get(id)?.clone()
        };
        let value = sender.borrow();
        let committed = value.get("final").filter(|value| value.is_object())?;
        Some(Value::Object(
            RUNTIME_OVERLAY_FIELDS
                .into_iter()
                .filter_map(|field| {
                    committed
                        .get(field)
                        .map(|value| (field.to_owned(), value.clone()))
                })
                .collect(),
        ))
    }
}

impl Owner {
    /// Wake directory readers after independent side-conversation state is committed.
    pub(super) fn side_changed(&self) {
        if let Some(changes) = &self.shared.changes {
            changes.notify();
        }
    }

    /// Forget the automatic archive of Agent `id`, found already archived or removed.
    pub(super) fn disarm_auto_archive(&self, id: &str) {
        self.shared.disarm_auto_archive(id);
    }

    /// Queue automatic retirement without closing another owner's native resources.
    pub(super) fn retire(&self, action: Retirement) -> Result<(), ErrorCode> {
        self.shared
            .retirements
            .lock()
            .map_err(|_| ErrorCode::AgentIo)?
            .entry(action.id.clone())
            .or_insert(PendingRetirement {
                action,
                running: false,
            });
        self.shared.retired.notify_one();
        Ok(())
    }
    /// Fence observations before publishing a newly registered native writer.
    pub(super) fn admitting(&self, id: &str) -> Result<(), ErrorCode> {
        self.shared.publish_child_permissions(id, Vec::new());
        let mut observations = self
            .shared
            .observations
            .lock()
            .map_err(|_| ErrorCode::AgentIo)?;
        let sender = observations.entry(id.to_owned()).or_insert_with(|| {
            watch::channel(
                json!({"status":"running","final":null,"error":null,"lastMessage":null,
                "live":true,"busy":true}),
            )
            .0
        });
        sender.send_if_modified(|value| {
            if value["busy"] == true && value["live"] == true {
                return false;
            }
            value["busy"] = json!(true);
            value["live"] = json!(true);
            true
        });
        Ok(())
    }
    /// Claim placement before launch, rejecting a newly discovered retiring Workspace.
    pub(super) fn place(&self, workspace: &str) -> Result<(), ErrorCode> {
        let scope = format!("workspace:{workspace}");
        let added = self
            .shared
            .routes
            .lock()
            .map_err(|_| ErrorCode::AgentIo)?
            .scopes
            .entry(self.lane.clone())
            .or_default()
            .insert(scope.clone());
        // A placement discovered after admission must not launch a writer into a retiring scope.
        if added
            && self
                .shared
                .barriers
                .lock()
                .map_err(|_| ErrorCode::AgentIo)?
                .get(&scope)
                .is_some_and(|tokens| tokens.iter().any(|token| !token.is_cancelled()))
        {
            if let Some(scopes) = self
                .shared
                .routes
                .lock()
                .map_err(|_| ErrorCode::AgentIo)?
                .scopes
                .get_mut(&self.lane)
            {
                scopes.remove(&scope);
            }
            return Err(ErrorCode::CatalogBusy);
        }
        Ok(())
    }

    /// Release inactive routing aliases after native cleanup.
    pub(super) fn release(&self) {
        self.shared.release(&self.lane);
    }
    /// Bind both host and native identities to this single writer owner.
    pub(super) fn bind(&self, record: &PersistedAgentRuntimeRecord) -> Result<(), ErrorCode> {
        self.shared.bind(&self.lane, record)
    }

    /// Whether an identity's mutable session state belongs to this lane.
    pub(super) fn owns(&self, id: &str) -> bool {
        self.shared
            .routes
            .lock()
            .is_ok_and(|routes| routes.agents.get(id) == Some(&self.lane))
    }

    /// Return this lane's identities for input filtering and committed publication.
    pub(crate) fn agents(&self) -> Vec<String> {
        self.shared
            .routes
            .lock()
            .map(|routes| {
                routes
                    .agents
                    .iter()
                    .filter(|(_, lane)| **lane == self.lane)
                    .map(|(id, _)| id.clone())
                    .collect()
            })
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests;
