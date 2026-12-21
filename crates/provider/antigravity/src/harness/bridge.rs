//! One actor owns observations and serial child controls for one ACP writer.
mod recovery;

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use domain::agent_runtime::StoredAgentRuntimeInfo;
use provider_core::ports::agent_session::{AgentSessionError, AgentTurnEvent};
use provider_core::ports::controls::{
    ChildControlFailure, ChildControlOutcome, ChildControlReceipt, ChildGuideOutcome,
    ChildStopOutcome, NativeSubagent, SubagentEvent,
};
use serde_json::Value;
use tokio::{sync::mpsc, task::JoinSet};

use super::{Client, children, orchestration};

#[derive(Debug, Default)]
struct State {
    children: BTreeMap<String, NativeSubagent>,
    orchestration: Option<Value>,
    connected: bool,
    calls: BTreeMap<String, BTreeSet<String>>,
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
    controls: mpsc::Sender<Control>,
    pub(crate) events: mpsc::Receiver<AgentTurnEvent>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Bridge {
    /// Subscribe before accepting observations; no second native process is created.
    pub(crate) async fn open(
        client: Client,
        cwd: String,
        runtime: StoredAgentRuntimeInfo,
        history_source: Option<(PathBuf, PathBuf)>,
    ) -> Result<Self, AgentSessionError> {
        let stream = client.subscribe(&client.root).await?;
        let (updates, incoming) = mpsc::channel(16);
        let (events, receiver) = mpsc::channel(256);
        let (controls, commands) = mpsc::channel(16);
        let state = Arc::new(Mutex::new(State {
            connected: true,
            ..State::default()
        }));
        let bridge_client = client.clone();
        let mut actor = Actor {
            client,
            cwd,
            runtime,
            state: state.clone(),
            events,
            updates,
            streams: JoinSet::new(),
            orchestration: orchestration::Observation::default(),
            children: children::Projection::default(),
            history_source,
        };
        actor.listen(actor.client.root.clone(), stream);
        let task = tokio::spawn(actor.run(incoming, commands));
        Ok(Self {
            client: bridge_client,
            state,
            controls,
            events: receiver,
            task,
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
        if let Some(value) = &self
            .state
            .lock()
            .expect("harness state lock poisoned")
            .orchestration
        {
            runtime
                .extra
                .get_or_insert_default()
                .insert("orchestration".into(), value.clone());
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

    /// Deliver one text-only steering message to the root conversation via the owned harness.
    /// Returns `Busy` when the harness is disconnected so the host can leave the message queued.
    pub(crate) async fn steer_root(
        &self,
        message: &str,
        client_message_id: Option<&str>,
    ) -> Result<(), AgentSessionError> {
        if !self.connected() {
            return Err(AgentSessionError::Busy);
        }
        self.client.steer_root(message, client_message_id).await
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
    updates: mpsc::Sender<(String, Result<Value, AgentSessionError>)>,
    streams: JoinSet<()>,
    orchestration: orchestration::Observation,
    children: children::Projection,
    history_source: Option<(PathBuf, PathBuf)>,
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
                let snapshot = client.trajectory(&id).await;
                let failed = snapshot.is_err();
                if updates.send((id.clone(), snapshot)).await.is_err() || failed {
                    return;
                }
            }
            loop {
                let update = stream.next().await;
                let failed = update.is_err();
                if updates.send((id.clone(), update)).await.is_err() || failed {
                    break;
                }
            }
        });
    }

    async fn run(
        mut self,
        mut incoming: mpsc::Receiver<(String, Result<Value, AgentSessionError>)>,
        mut controls: mpsc::Receiver<Control>,
    ) {
        // Loading a snapshot after subscribing closes the discovery/recovery race.
        self.restore_history().await;
        match self.client.trajectory(&self.client.root).await {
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
                command = controls.recv() => match command {
                    Some(command) => self.control(command).await,
                    None => break,
                },
                update = incoming.recv() => match update {
                    Some((id, Ok(update))) => self.observe(&id, &update).await,
                    Some((id, Err(error))) => {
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

    async fn observe(&mut self, id: &str, update: &Value) {
        if id == self.client.root {
            if let Some(value) = self.orchestration.update(update)
                && relevant(&value, &self.runtime)
            {
                self.publish_runtime(value).await;
            }
            for entry in self.orchestration.handoffs() {
                let _ = self.events.send(AgentTurnEvent::Timeline(entry)).await;
            }
        } else {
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

    async fn disconnected(&mut self, id: &str) {
        if id == self.client.root {
            self.state
                .lock()
                .expect("harness state lock poisoned")
                .connected = false;
            self.restore_history().await;
            if let Some(value) = self.orchestration.unknown() {
                self.publish_runtime(value).await;
            }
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

    async fn control(&mut self, command: Control) {
        let outcome = if let Some(message) = command.message {
            ChildControlOutcome::Guide(
                self.client
                    .guide(&command.id, &message)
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
            )
        } else {
            ChildControlOutcome::Stop(
                self.client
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
        let _ = self
            .events
            .send(AgentTurnEvent::ChildControl {
                token: command.token,
                outcome,
            })
            .await;
    }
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
