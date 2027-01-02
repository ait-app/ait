//! One actor owns observations and serial child controls for one ACP writer.
mod recovery;

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::agent_runtime::StoredAgentRuntimeInfo;
use provider_core::ports::agent_session::{AgentSessionError, AgentTurnEvent};
use provider_core::ports::controls::{
    ChildControlFailure, ChildControlOutcome, ChildControlReceipt, ChildGuideOutcome,
    ChildStopOutcome, NativeSubagent, SubagentEvent,
};
use serde_json::Value;
use tokio::{
    sync::{mpsc, watch},
    task::JoinSet,
};

use super::{CascadeConfig, Client, SteerInput, background, children, orchestration};

const MAX_SEEN_EXECUTIONS: usize = 4096;
const MAX_EXECUTION_ID_BYTES: usize = 512;
const BASELINE_WAIT: Duration = Duration::from_secs(2);

#[derive(Debug)]
struct ActiveTurn {
    id: u64,
    baseline: BTreeSet<String>,
    baseline_ready: bool,
    step_baseline: usize,
    step_baseline_ready: bool,
    config: Option<CascadeConfig>,
}

#[derive(Debug, Default)]
struct State {
    children: BTreeMap<String, NativeSubagent>,
    orchestration: Option<Value>,
    background: Option<Value>,
    connected: bool,
    calls: BTreeMap<String, BTreeSet<String>>,
    root_seen_executions: BTreeSet<String>,
    root_executor_offset: usize,
    root_baseline_ready: bool,
    root_seen_steps: usize,
    root_step_baseline_ready: bool,
    root_turn_seq: u64,
    root_turn: Option<ActiveTurn>,
    child_configs: BTreeMap<String, CascadeConfig>,
}

#[derive(Debug)]
enum StreamMessage {
    Update(Value),
    Skipped { size: usize },
    Failed(AgentSessionError),
}

#[derive(Debug)]
struct Control {
    id: String,
    token: String,
    message: Option<String>,
}

/// Owned by the ACP session; dropping it aborts every observer and pending control.
#[derive(Debug)]
pub(crate) struct Bridge {
    client: Client,
    state: Arc<Mutex<State>>,
    baseline: watch::Receiver<Option<bool>>,
    controls: mpsc::Sender<Control>,
    pub(crate) events: mpsc::Receiver<AgentTurnEvent>,
    task: tokio::task::JoinHandle<()>,
    control_task: tokio::task::JoinHandle<()>,
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.task.abort();
        self.control_task.abort();
    }
}

impl Bridge {
    /// Subscribe before accepting observations; no second native process is created.
    pub(crate) async fn open(
        client: Client,
        cwd: String,
        runtime: StoredAgentRuntimeInfo,
        history_source: Option<(PathBuf, PathBuf)>,
        resumed: bool,
    ) -> Result<Self, AgentSessionError> {
        let stream = client.subscribe(&client.root).await?;
        let (updates, incoming) = mpsc::channel(16);
        let (events, receiver) = mpsc::channel(256);
        let (controls, commands) = mpsc::channel(16);
        let (baseline_tx, baseline_rx) = watch::channel((!resumed).then_some(true));
        let (root_seen_steps, root_step_baseline_ready) = if resumed {
            client
                .initial_num_steps
                .map_or((0, false), |count| (count, true))
        } else {
            (0, true)
        };
        let state = Arc::new(Mutex::new(State {
            connected: true,
            root_baseline_ready: !resumed,
            root_seen_steps,
            root_step_baseline_ready,
            ..State::default()
        }));
        let bridge_client = client.clone();
        let control_client = client.clone();
        let control_state = state.clone();
        let control_events = events.clone();
        let mut actor = Actor {
            client,
            cwd,
            runtime,
            state: state.clone(),
            events,
            updates,
            streams: JoinSet::new(),
            orchestration: orchestration::Observation::default(),
            background: background::Observation::default(),
            children: children::Projection::default(),
            history_source,
            resumed,
            baseline_tx,
        };
        actor.listen(actor.client.root.clone(), stream);
        let task = tokio::spawn(actor.run(incoming));
        let control_task = tokio::spawn(run_controls(
            control_client,
            control_state,
            control_events,
            commands,
        ));
        Ok(Self {
            client: bridge_client,
            state,
            baseline: baseline_rx,
            controls,
            events: receiver,
            task,
            control_task,
        })
    }

    /// Last confirmed descendants, including recursive children, without opening a writer.
    pub(crate) fn children(&self) -> Vec<NativeSubagent> {
        self.state
            .lock()
            .expect("harness state lock poisoned")
            .children
            .values()
            .cloned()
            .collect()
    }

    /// Merge observed facts without changing the user's selected native configuration.
    pub(crate) fn runtime(&self, runtime: &mut StoredAgentRuntimeInfo) {
        let state = self.state.lock().expect("harness state lock poisoned");
        if let Some(value) = &state.orchestration {
            runtime
                .extra
                .get_or_insert_default()
                .insert("orchestration".into(), value.clone());
        }
        if let Some(value) = &state.background {
            runtime
                .extra
                .get_or_insert_default()
                .insert("backgroundTasks".into(), value.clone());
        }
    }

    /// Whether the owned observation channel can currently validate control targets.
    pub(crate) fn connected(&self) -> bool {
        self.state
            .lock()
            .expect("harness state lock poisoned")
            .connected
            && !self.task.is_finished()
    }

    /// Whether observed harness events are still queued for host polling.
    pub(crate) fn has_pending_events(&self) -> bool {
        !self.events.is_empty()
    }

    /// Whether any verified native child is still observed as running.
    pub(crate) fn has_running_children(&self) -> bool {
        self.state
            .lock()
            .expect("harness state lock poisoned")
            .children
            .values()
            .any(|child| {
                child.descriptor["status"] == "running"
                    && child.descriptor["observationState"] != "unknown"
                    && child.descriptor["observationStale"] != true
            })
    }

    /// Whether the root conversation still reports active background tasks or wait state.
    pub(crate) fn has_active_background_tasks(&self) -> bool {
        self.state
            .lock()
            .expect("harness state lock poisoned")
            .background
            .is_some()
    }

    /// Resolve only a native-prefixed tool call independently observed in a verified child.
    pub(crate) fn requester(
        &self,
        call: &str,
    ) -> provider_core::ports::controls::PermissionRequester {
        use provider_core::ports::controls::PermissionRequester;
        let Some((child, native_call)) = call
            .split_once(':')
            .filter(|(id, _)| super::valid_id(id).is_ok())
        else {
            return PermissionRequester::Session;
        };
        let state = self.state.lock().expect("harness state lock poisoned");
        if state.connected
            && state.children.get(child).is_some_and(|child| {
                child.descriptor["observationState"] != "unknown"
                    && child.descriptor["observationStale"] != true
            })
            && state
                .calls
                .get(child)
                .is_some_and(|calls| calls.contains(native_call))
        {
            PermissionRequester::Child(child.to_owned())
        } else {
            PermissionRequester::Unknown
        }
    }

    /// Snapshot pre-turn executions before `session/prompt` so steering only forwards
    /// the authoritative `cascadeConfig` built by AGY's ACP server for this turn.
    pub(crate) async fn begin_turn(&self) {
        if self.baseline.borrow().is_none() {
            let mut baseline = self.baseline.clone();
            let _ = tokio::time::timeout(BASELINE_WAIT, baseline.wait_for(Option::is_some)).await;
        }
        let mut state = self.state.lock().expect("harness state lock poisoned");
        state.root_turn_seq = state.root_turn_seq.wrapping_add(1);
        let id = state.root_turn_seq;
        let baseline = state.root_seen_executions.clone();
        let baseline_ready = state.root_baseline_ready;
        let step_baseline = state.root_seen_steps;
        let step_baseline_ready = state.root_step_baseline_ready;
        state.root_turn = Some(ActiveTurn {
            id,
            baseline,
            baseline_ready,
            step_baseline,
            step_baseline_ready,
            config: None,
        });
    }

    /// Clear the active turn's pinned `cascadeConfig` once the ACP prompt finishes or cancels.
    pub(crate) fn end_turn(&self) {
        let mut state = self.state.lock().expect("harness state lock poisoned");
        state.root_turn = None;
    }

    /// Deliver one text or media steering message to the root conversation via the owned harness.
    /// Returns `Busy` when the harness is disconnected or the active turn's ACP `cascadeConfig`
    /// has not been observed yet so the host leaves the message safely queued.
    pub(crate) async fn steer_root(&self, input: &SteerInput<'_>) -> Result<(), AgentSessionError> {
        if !self.connected() {
            return Err(AgentSessionError::Busy);
        }
        let config = self.resolve_root_turn_config().await?;
        self.client.steer_root(input, &config).await
    }

    async fn resolve_root_turn_config(&self) -> Result<CascadeConfig, AgentSessionError> {
        let (turn_id, baseline, baseline_ready, step_baseline, step_baseline_ready, offset) = {
            let state = self.state.lock().expect("harness state lock poisoned");
            let Some(turn) = &state.root_turn else {
                return Err(AgentSessionError::Busy);
            };
            if let Some(config) = &turn.config {
                return Ok(config.clone());
            }
            if !turn.baseline_ready && !turn.step_baseline_ready {
                tracing::warn!(
                    "Antigravity root steering deferred: pre-turn execution baseline unavailable"
                );
                return Err(AgentSessionError::Busy);
            }
            (
                turn.id,
                turn.baseline.clone(),
                turn.baseline_ready,
                turn.step_baseline,
                turn.step_baseline_ready,
                state.root_executor_offset,
            )
        };
        if baseline_ready {
            let (executors, from_paged_rpc) = match self
                .client
                .executor_metadatas(&self.client.root, offset)
                .await
            {
                Ok(result) => result,
                Err(error) => {
                    tracing::warn!(
                        reason = %error,
                        "Antigravity root steering deferred: failed to read active cascadeConfig"
                    );
                    return Err(AgentSessionError::Busy);
                }
            };
            let next_offset = from_paged_rpc.then_some(offset.saturating_add(executors.len()));
            let observed = extract_executor_configs_from_slice(&executors);
            let found = {
                let mut state = self.state.lock().expect("harness state lock poisoned");
                if let Some(next_offset) = next_offset {
                    state.root_executor_offset = state.root_executor_offset.max(next_offset);
                }
                for executor in &executors {
                    if let Some(execution_id) = valid_execution_id(executor) {
                        record_seen_execution(&mut state.root_seen_executions, execution_id);
                    }
                }
                if let Some(turn) = &state.root_turn
                    && turn.id == turn_id
                    && let Some(config) = &turn.config
                {
                    return Ok(config.clone());
                }
                let selected = observed
                    .into_iter()
                    .find(|(execution_id, _)| !baseline.contains(execution_id))
                    .map(|(_, config)| config);
                if let Some(config) = &selected
                    && let Some(turn) = &mut state.root_turn
                    && turn.id == turn_id
                {
                    return Ok(turn.config.get_or_insert_with(|| config.clone()).clone());
                }
                selected
            };
            if let Some(config) = found {
                return Ok(config);
            }
        }
        if step_baseline_ready
            && let Some(config) = self
                .resolve_root_turn_step_config(turn_id, step_baseline)
                .await?
        {
            return Ok(config);
        }
        tracing::warn!(
            "Antigravity root steering deferred: active turn cascadeConfig not yet available"
        );
        Err(AgentSessionError::Busy)
    }

    /// AGY 1.6.4 populates `executorMetadatas` only after an execution terminates, whereas the
    /// active turn's `CORTEX_STEP_TYPE_USER_INPUT` step carries ACP's `userConfig` immediately.
    async fn resolve_root_turn_step_config(
        &self,
        turn_id: u64,
        step_baseline: usize,
    ) -> Result<Option<CascadeConfig>, AgentSessionError> {
        let steps = match self
            .client
            .try_steps(&self.client.root, step_baseline)
            .await
        {
            Ok(Some(steps)) => steps,
            Ok(None) => return Ok(None),
            Err(error) => {
                tracing::warn!(
                    reason = %error,
                    "Antigravity root steering deferred: failed to read active step userConfig"
                );
                return Err(AgentSessionError::Busy);
            }
        };
        let end_steps = step_baseline.saturating_add(steps.len());
        let selected = steps.iter().find_map(extract_user_input_config);
        let mut state = self.state.lock().expect("harness state lock poisoned");
        state.root_seen_steps = state.root_seen_steps.max(end_steps);
        if let Some(turn) = &state.root_turn
            && turn.id == turn_id
            && let Some(config) = &turn.config
        {
            return Ok(Some(config.clone()));
        }
        if let Some(config) = &selected
            && let Some(turn) = &mut state.root_turn
            && turn.id == turn_id
        {
            return Ok(Some(
                turn.config.get_or_insert_with(|| config.clone()).clone(),
            ));
        }
        Ok(selected)
    }

    /// Enqueue once; admission is separate from the eventual native receipt and termination.
    pub(crate) fn control(
        &self,
        id: &str,
        message: Option<&str>,
    ) -> Result<ChildControlReceipt, AgentSessionError> {
        if !self.connected() {
            return Err(AgentSessionError::Unavailable);
        }
        if message.is_some_and(|text| text.trim().is_empty() || text.len() > 64 * 1024) {
            return Err(AgentSessionError::Rejected);
        }
        let state = self.state.lock().expect("harness state lock poisoned");
        let child = state.children.get(id).ok_or(AgentSessionError::Rejected)?;
        if child.descriptor["status"] != "running"
            || child.descriptor["observationState"] == "unknown"
            || child.descriptor["observationStale"] == true
        {
            return Err(AgentSessionError::Rejected);
        }
        let token = uuid::Uuid::new_v4().to_string();
        self.controls
            .try_send(Control {
                id: id.into(),
                token: token.clone(),
                message: message.map(str::to_owned),
            })
            .map_err(|_| AgentSessionError::Busy)?;
        Ok(ChildControlReceipt { token })
    }
}

struct Actor {
    client: Client,
    cwd: String,
    runtime: StoredAgentRuntimeInfo,
    state: Arc<Mutex<State>>,
    events: mpsc::Sender<AgentTurnEvent>,
    updates: mpsc::Sender<(String, StreamMessage)>,
    streams: JoinSet<()>,
    orchestration: orchestration::Observation,
    background: background::Observation,
    children: children::Projection,
    history_source: Option<(PathBuf, PathBuf)>,
    resumed: bool,
    baseline_tx: watch::Sender<Option<bool>>,
}

impl Actor {
    fn listen(&mut self, id: String, mut stream: super::stream::Events) {
        let updates = self.updates.clone();
        // Spawn results may reveal a child after its tools have already completed. The native
        // stream starts at subscription time, so recover its trajectory before draining queued
        // updates. This also sends nested spawn results through the ordinary discovery path.
        let snapshot = (id != self.client.root).then(|| self.client.clone());
        self.streams.spawn(async move {
            if let Some(client) = snapshot {
                let message = match client.trajectory(&id).await {
                    Ok(snapshot) => StreamMessage::Update(snapshot),
                    Err(error) => StreamMessage::Failed(error),
                };
                let failed = matches!(message, StreamMessage::Failed(_));
                if updates.send((id.clone(), message)).await.is_err() || failed {
                    return;
                }
            }
            loop {
                let message = match stream.next().await {
                    Ok(super::stream::Frame::Value(update)) => StreamMessage::Update(update),
                    Ok(super::stream::Frame::Skipped { size }) => StreamMessage::Skipped { size },
                    Err(error) => StreamMessage::Failed(error),
                };
                let failed = matches!(message, StreamMessage::Failed(_));
                if updates.send((id.clone(), message)).await.is_err() || failed {
                    break;
                }
            }
        });
    }

    async fn run(mut self, mut incoming: mpsc::Receiver<(String, StreamMessage)>) {
        // Loading a snapshot after subscribing closes the discovery/recovery race.
        // Run SQLite history loading concurrently with the initial fetch so resumed sessions
        // publish their pre-turn execution baseline via the lightweight executor-metadata RPC
        // without waiting on disk I/O or failing when full trajectories exceed `MAX_BODY`.
        let root = self.client.root.clone();
        let state = self.state.clone();
        let baseline_tx = self.baseline_tx.clone();
        let resumed = self.resumed;
        let fetch_initial = async {
            if resumed {
                match self.client.try_executor_metadatas(&root, 0).await {
                    Ok(Some(executors)) => {
                        record_baseline_executors(&state, &executors, true);
                        let _ = baseline_tx.send(Some(true));
                        return self.client.trajectory(&root).await;
                    }
                    Ok(None) => {
                        let result = self.client.trajectory(&root).await;
                        if let Ok(snapshot) = &result {
                            record_baseline_snapshot(&state, snapshot);
                        }
                        let _ = baseline_tx.send(Some(result.is_ok()));
                        return result;
                    }
                    Err(error) => {
                        tracing::warn!(
                            reason = %error,
                            "Antigravity harness initial executor metadata snapshot failed"
                        );
                        let _ = baseline_tx.send(Some(false));
                        return Err(error);
                    }
                }
            }
            self.client.trajectory(&root).await
        };
        let (restored, initial_snapshot) = tokio::join!(self.load_history(), fetch_initial);
        self.apply_history(restored).await;
        match initial_snapshot {
            Ok(snapshot) => {
                let root = self.client.root.clone();
                self.observe(&root, &snapshot).await;
            }
            Err(error) => {
                tracing::warn!(
                    reason = %error,
                    "Antigravity harness initial trajectory snapshot failed"
                );
            }
        }
        loop {
            tokio::select! {
                update = incoming.recv() => match update {
                    Some((id, StreamMessage::Update(update))) => self.observe(&id, &update).await,
                    Some((id, StreamMessage::Skipped { size })) => {
                        tracing::warn!(
                            conversation_id = %id,
                            size,
                            is_root = (id == self.client.root),
                            "Skipped oversized Antigravity harness stream frame; keeping stream connected"
                        );
                        if id == self.client.root {
                            self.sync_root_executors().await;
                            self.sync_root_steps().await;
                        }
                    }
                    Some((id, StreamMessage::Failed(error))) => {
                        tracing::warn!(
                            conversation_id = %id,
                            reason = %error,
                            is_root = (id == self.client.root),
                            "Antigravity harness stream failed; disabling affected extensions"
                        );
                        self.disconnected(&id).await;
                    }
                    None => break,
                },
                Some(_) = self.streams.join_next(), if !self.streams.is_empty() => {},
            }
        }
    }

    async fn sync_root_executors(&self) {
        let offset = self
            .state
            .lock()
            .expect("harness state lock poisoned")
            .root_executor_offset;
        let Ok((executors, from_paged_rpc)) = self
            .client
            .executor_metadatas(&self.client.root, offset)
            .await
        else {
            return;
        };
        let next_offset = from_paged_rpc.then_some(offset.saturating_add(executors.len()));
        let mut state = self.state.lock().expect("harness state lock poisoned");
        if let Some(next_offset) = next_offset {
            state.root_executor_offset = state.root_executor_offset.max(next_offset);
        }
        for executor in &executors {
            if let Some(execution_id) = valid_execution_id(executor) {
                record_seen_execution(&mut state.root_seen_executions, execution_id);
                if let Some(turn) = &mut state.root_turn
                    && turn.baseline_ready
                    && turn.config.is_none()
                    && !turn.baseline.contains(execution_id)
                    && let Some(config) = CascadeConfig::from_value(&executor["cascadeConfig"])
                {
                    turn.config = Some(config);
                }
            }
        }
    }

    async fn sync_root_steps(&self) {
        let Some((turn_id, step_baseline)) = ({
            let state = self.state.lock().expect("harness state lock poisoned");
            state.root_turn.as_ref().and_then(|turn| {
                (turn.step_baseline_ready && turn.config.is_none())
                    .then_some((turn.id, turn.step_baseline))
            })
        }) else {
            return;
        };
        let Ok(Some(steps)) = self
            .client
            .try_steps(&self.client.root, step_baseline)
            .await
        else {
            return;
        };
        let end_steps = step_baseline.saturating_add(steps.len());
        let selected = steps.iter().find_map(extract_user_input_config);
        let mut state = self.state.lock().expect("harness state lock poisoned");
        state.root_seen_steps = state.root_seen_steps.max(end_steps);
        if let Some(config) = selected
            && let Some(turn) = &mut state.root_turn
            && turn.id == turn_id
            && turn.config.is_none()
        {
            turn.config = Some(config);
        }
    }

    async fn observe(&mut self, id: &str, update: &Value) {
        if id == self.client.root {
            record_root_executor_configs(&self.state, update);
            record_root_step_user_configs(&self.state, update);
            if let Some(value) = self.orchestration.update(update)
                && relevant(&value, &self.runtime)
            {
                self.publish_runtime(value).await;
            }
            if let Some(value) = self.background.update(update) {
                self.publish_background(value).await;
            }
            for entry in self.orchestration.handoffs() {
                let _ = self.events.send(AgentTurnEvent::Timeline(entry)).await;
            }
        } else {
            record_child_executor_config(&self.state, id, update);
            let events = self.children.update(id, update);
            self.state
                .lock()
                .expect("harness state lock poisoned")
                .calls
                .insert(id.into(), self.children.calls(id));
            for event in events {
                if let SubagentEvent::Upsert(child) = &event {
                    self.state
                        .lock()
                        .expect("harness state lock poisoned")
                        .children
                        .insert(id.into(), child.clone());
                }
                let _ = self.events.send(AgentTurnEvent::Subagent(event)).await;
            }
        }
        for (child_id, title) in children::discover(update) {
            if self.children.contains(&child_id) || self.children.len() >= 256 {
                continue;
            }
            let Ok(metadata) = self.client.metadata(&child_id).await else {
                continue;
            };
            let Ok(child) = children::descriptor(
                &child_id,
                children::Parent {
                    id,
                    root: &self.client.root,
                    cwd: &self.cwd,
                },
                &title,
                &metadata,
            ) else {
                continue;
            };
            let Ok(stream) = self.client.subscribe(&child_id).await else {
                continue;
            };
            self.children.insert(child.clone());
            self.state
                .lock()
                .expect("harness state lock poisoned")
                .children
                .insert(child_id.clone(), child.clone());
            let _ = self
                .events
                .send(AgentTurnEvent::Subagent(SubagentEvent::Upsert(child)))
                .await;
            self.listen(child_id, stream);
        }
    }

    async fn publish_runtime(&mut self, value: Value) {
        self.state
            .lock()
            .expect("harness state lock poisoned")
            .orchestration = Some(value.clone());
        self.runtime
            .extra
            .get_or_insert_default()
            .insert("orchestration".into(), value);
        let _ = self
            .events
            .send(AgentTurnEvent::RuntimeInfo(self.runtime.clone()))
            .await;
    }

    async fn publish_background(&mut self, value: Value) {
        let next = (!value.is_null()).then_some(value);
        self.state
            .lock()
            .expect("harness state lock poisoned")
            .background
            .clone_from(&next);
        match next {
            Some(snapshot) => {
                self.runtime
                    .extra
                    .get_or_insert_default()
                    .insert("backgroundTasks".into(), snapshot);
            }
            None => {
                if let Some(extra) = &mut self.runtime.extra {
                    extra.remove("backgroundTasks");
                    if extra.is_empty() {
                        self.runtime.extra = None;
                    }
                }
            }
        }
        let _ = self
            .events
            .send(AgentTurnEvent::RuntimeInfo(self.runtime.clone()))
            .await;
    }

    async fn disconnected(&mut self, id: &str) {
        if id == self.client.root {
            {
                let mut state = self.state.lock().expect("harness state lock poisoned");
                state.connected = false;
                state.root_turn = None;
                state.child_configs.clear();
            }
            self.restore_history().await;
            if let Some(value) = self.orchestration.unknown() {
                self.publish_runtime(value).await;
            }
            if let Some(value) = self.background.clear() {
                self.publish_background(value).await;
            }
        } else {
            self.state
                .lock()
                .expect("harness state lock poisoned")
                .child_configs
                .remove(id);
        }
        let targets = if id == self.client.root {
            self.state
                .lock()
                .expect("harness state lock poisoned")
                .children
                .keys()
                .cloned()
                .collect()
        } else {
            vec![id.to_owned()]
        };
        for event in targets
            .iter()
            .flat_map(|id| self.children.disconnect(id))
            .collect::<Vec<_>>()
        {
            if let SubagentEvent::Upsert(child) = &event {
                self.state
                    .lock()
                    .expect("harness state lock poisoned")
                    .children
                    .insert(child.id.clone(), child.clone());
            }
            let _ = self.events.send(AgentTurnEvent::Subagent(event)).await;
        }
    }
}

/// Execute serialized child controls off the observation actor loop so slow HTTP requests
/// never stall state updates, orchestration refresh or root `cascadeConfig` capture.
async fn run_controls(
    client: Client,
    state: Arc<Mutex<State>>,
    events: mpsc::Sender<AgentTurnEvent>,
    mut commands: mpsc::Receiver<Control>,
) {
    while let Some(command) = commands.recv().await {
        let outcome = if let Some(message) = command.message {
            match resolve_child_config(&client, &state, &command.id).await {
                Ok(config) => ChildControlOutcome::Guide(
                    client
                        .guide(&command.id, &message, &config)
                        .await
                        .inspect_err(|error| {
                            tracing::warn!(
                                conversation_id = %command.id,
                                reason = %error,
                                "Antigravity harness child control failed"
                            );
                        })
                        .map(|()| ChildGuideOutcome::Accepted)
                        .map_err(control_failure),
                ),
                Err(error) => ChildControlOutcome::Guide(Err(control_failure(error))),
            }
        } else {
            ChildControlOutcome::Stop(
                client
                    .stop(&command.id)
                    .await
                    .inspect_err(|error| {
                        tracing::warn!(
                            conversation_id = %command.id,
                            reason = %error,
                            "Antigravity harness child control failed"
                        );
                    })
                    .map(|()| ChildStopOutcome::Cancelled)
                    .map_err(control_failure),
            )
        };
        let _ = events
            .send(AgentTurnEvent::ChildControl {
                token: command.token,
                outcome,
            })
            .await;
    }
}

async fn resolve_child_config(
    client: &Client,
    state: &Arc<Mutex<State>>,
    child_id: &str,
) -> Result<CascadeConfig, AgentSessionError> {
    if let Some(config) = state
        .lock()
        .expect("harness state lock poisoned")
        .child_configs
        .get(child_id)
        .cloned()
    {
        return Ok(config);
    }
    let (executors, _) = client
        .executor_metadatas(child_id, 0)
        .await
        .map_err(|error| {
            tracing::warn!(
                conversation_id = %child_id,
                reason = %error,
                "Antigravity child guidance rejected: failed to read child cascadeConfig"
            );
            AgentSessionError::Rejected
        })?;
    let Some((_, config)) = extract_executor_configs_from_slice(&executors)
        .into_iter()
        .next()
    else {
        tracing::warn!(
            conversation_id = %child_id,
            "Antigravity child guidance rejected: child cascadeConfig not yet available"
        );
        return Err(AgentSessionError::Rejected);
    };
    state
        .lock()
        .expect("harness state lock poisoned")
        .child_configs
        .entry(child_id.to_owned())
        .or_insert_with(|| config.clone());
    Ok(config)
}

fn record_baseline_executors(state: &Arc<Mutex<State>>, executors: &[Value], advance_offset: bool) {
    let mut state = state.lock().expect("harness state lock poisoned");
    if advance_offset {
        state.root_executor_offset = state.root_executor_offset.max(executors.len());
    }
    for executor in executors {
        if let Some(execution_id) = valid_execution_id(executor) {
            record_seen_execution(&mut state.root_seen_executions, execution_id);
        }
    }
    state.root_baseline_ready = true;
}

fn record_baseline_snapshot(state: &Arc<Mutex<State>>, snapshot: &Value) {
    let executors = snapshot
        .get("trajectory")
        .and_then(|trajectory| trajectory["executorMetadatas"].as_array())
        .map_or(&[][..], Vec::as_slice);
    record_baseline_executors(state, executors, false);
    if let Some(count) = snapshot_step_count(snapshot) {
        let mut state = state.lock().expect("harness state lock poisoned");
        state.root_seen_steps = state.root_seen_steps.max(count);
        state.root_step_baseline_ready = true;
    }
}

fn snapshot_step_count(snapshot: &Value) -> Option<usize> {
    let total = snapshot
        .get("numTotalSteps")
        .and_then(Value::as_u64)
        .and_then(|count| usize::try_from(count).ok());
    let array_len = snapshot
        .get("trajectory")
        .and_then(|trajectory| trajectory["steps"].as_array())
        .map(Vec::len);
    match (total, array_len) {
        (Some(left), Some(right)) => Some(left.max(right)),
        (Some(count), None) | (None, Some(count)) => Some(count),
        (None, None) => None,
    }
}

fn record_root_step_user_configs(state: &Arc<Mutex<State>>, update: &Value) {
    let total = snapshot_step_count(update);
    let steps = extract_indexed_step_configs(update);
    if total.is_none() && steps.is_empty() {
        return;
    }
    let mut state = state.lock().expect("harness state lock poisoned");
    if let Some(count) = total {
        state.root_seen_steps = state.root_seen_steps.max(count);
        state.root_step_baseline_ready = true;
    }
    for (step_index, config) in steps {
        state.root_seen_steps = state.root_seen_steps.max(step_index.saturating_add(1));
        if let Some(config) = config
            && let Some(turn) = &mut state.root_turn
            && turn.step_baseline_ready
            && turn.config.is_none()
            && step_index >= turn.step_baseline
        {
            turn.config = Some(config);
        }
    }
}

fn extract_indexed_step_configs(value: &Value) -> Vec<(usize, Option<CascadeConfig>)> {
    let mut entries = Vec::new();
    if let Some(steps) = value
        .get("trajectory")
        .and_then(|trajectory| trajectory["steps"].as_array())
    {
        for (index, step) in steps.iter().enumerate() {
            entries.push((index, extract_user_input_config(step)));
        }
        return entries;
    }
    let update = value.get("update").unwrap_or(value);
    let steps_update = &update["mainTrajectoryUpdate"]["stepsUpdate"];
    if let (Some(indices), Some(steps)) = (
        steps_update["indices"].as_array(),
        steps_update["steps"].as_array(),
    ) && indices.len() == steps.len()
    {
        let mut indexed: Vec<(usize, &Value)> = indices
            .iter()
            .zip(steps)
            .filter_map(|(index, step)| {
                index
                    .as_u64()
                    .and_then(|value| usize::try_from(value).ok())
                    .map(|index| (index, step))
            })
            .collect();
        indexed.sort_by_key(|(index, _)| *index);
        for (index, step) in indexed {
            entries.push((index, extract_user_input_config(step)));
        }
    }
    entries
}

fn extract_user_input_config(step: &Value) -> Option<CascadeConfig> {
    if step["type"] != "CORTEX_STEP_TYPE_USER_INPUT" {
        return None;
    }
    CascadeConfig::from_value(&step["userInput"]["userConfig"])
}

fn valid_execution_id(executor: &Value) -> Option<&str> {
    executor
        .get("executionId")
        .and_then(Value::as_str)
        .filter(|id| {
            !id.is_empty()
                && id.len() <= MAX_EXECUTION_ID_BYTES
                && !id.chars().any(char::is_control)
        })
}

fn record_root_executor_configs(state: &Arc<Mutex<State>>, update: &Value) {
    let observed = extract_executor_configs(update);
    if observed.is_empty() {
        return;
    }
    let mut state = state.lock().expect("harness state lock poisoned");
    for (execution_id, config) in observed {
        record_seen_execution(&mut state.root_seen_executions, &execution_id);
        if let Some(turn) = &mut state.root_turn
            && turn.baseline_ready
            && turn.config.is_none()
            && !turn.baseline.contains(&execution_id)
        {
            turn.config = Some(config);
        }
    }
}

fn record_child_executor_config(state: &Arc<Mutex<State>>, child_id: &str, update: &Value) {
    let config = extract_executor_configs(update)
        .into_iter()
        .map(|(_, config)| config)
        .next()
        .or_else(|| {
            extract_indexed_step_configs(update)
                .into_iter()
                .find_map(|(_, config)| config)
        });
    let Some(config) = config else {
        return;
    };
    let mut state = state.lock().expect("harness state lock poisoned");
    state
        .child_configs
        .entry(child_id.to_owned())
        .or_insert(config);
}

fn record_seen_execution(seen: &mut BTreeSet<String>, execution_id: &str) {
    if seen.len() < MAX_SEEN_EXECUTIONS {
        seen.insert(execution_id.to_owned());
    }
}

fn extract_executor_configs_from_slice(executors: &[Value]) -> Vec<(String, CascadeConfig)> {
    let mut entries = Vec::new();
    for executor in executors {
        push_executor_config(&mut entries, executor);
    }
    entries
}

fn extract_executor_configs(value: &Value) -> Vec<(String, CascadeConfig)> {
    let mut entries = Vec::new();
    if let Some(snapshot) = value.get("trajectory") {
        if let Some(executors) = snapshot["executorMetadatas"].as_array() {
            for executor in executors {
                push_executor_config(&mut entries, executor);
            }
        }
        return entries;
    }
    let update = value.get("update").unwrap_or(value);
    let metadatas_update = &update["mainTrajectoryUpdate"]["executorMetadatasUpdate"];
    if let (Some(indices), Some(executors)) = (
        metadatas_update["indices"].as_array(),
        metadatas_update["executorMetadatas"].as_array(),
    ) && indices.len() == executors.len()
    {
        let mut indexed: Vec<(u64, &Value)> = indices
            .iter()
            .zip(executors)
            .filter_map(|(index, executor)| index.as_u64().map(|index| (index, executor)))
            .collect();
        indexed.sort_by_key(|(index, _)| *index);
        for (_, executor) in indexed {
            push_executor_config(&mut entries, executor);
        }
    }
    push_executor_config(&mut entries, &update["executorMetadata"]);
    entries
}

fn push_executor_config(entries: &mut Vec<(String, CascadeConfig)>, executor: &Value) {
    let Some(execution_id) = valid_execution_id(executor) else {
        return;
    };
    let Some(config) = CascadeConfig::from_value(&executor["cascadeConfig"]) else {
        return;
    };
    entries.push((execution_id.to_owned(), config));
}

fn relevant(value: &Value, runtime: &StoredAgentRuntimeInfo) -> bool {
    value["configuration"].is_object()
        || runtime
            .extra
            .as_ref()
            .is_some_and(|extra| extra.contains_key("orchestration"))
        || matches!(
            runtime.model.as_deref(),
            Some(
                "gemini-pro-orchestrator-neon"
                    | "gemini-pro-orchestrator"
                    | "gemini-pro-orchestrator-argon"
            )
        )
}

fn control_failure(error: AgentSessionError) -> ChildControlFailure {
    if error == AgentSessionError::Rejected {
        ChildControlFailure::Rejected
    } else {
        ChildControlFailure::Uncertain
    }
}

#[cfg(test)]
mod tests;
