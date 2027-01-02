use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex};

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig, StoredAgentRuntimeInfo};
use serde_json::{Value, json};

use crate::service::agent_execution::AgentExecution;
use crate::test_support::worker_with_client;
use crate::testing::request;
use provider_codex::testing::Fixture;
use provider_core::ports::agent_session::{
    AgentClient, AgentResumePurpose, AgentSession, AgentSessionError, AgentSessionSpec,
    AgentTurnEvent,
};
use provider_core::ports::controls::{NativeSubagent, SubagentEvent};
use provider_core::ports::native_history::{SessionDescriptor, SessionHistory};
use provider_core::protocol::prompt::AgentPrompt;
use provider_core::protocol::timeline::NativeItem;

const NOW: &str = "2026-10-31T00:00:00Z";

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) enum CommandOwnership {
    #[default]
    Unsupported,
    Supported,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) enum ChildOutput {
    #[default]
    Immediate,
    Deferred,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) enum TurnSettlement {
    #[default]
    Manual,
    AutoComplete,
}

#[derive(Debug, Default)]
pub(super) struct State {
    pub(super) cancellations: usize,
    pub(super) closes: usize,
    pub(super) start_calls: usize,
    pub(super) release_idle_calls: usize,
    pub(super) release_at_turns: Vec<usize>,
    pub(super) turn_settlement: TurnSettlement,
    pub(super) history_reads: usize,
    pub(super) child_output: ChildOutput,
    events: VecDeque<AgentTurnEvent>,
    child: Option<NativeSubagent>,
    pub(super) child_controls: Vec<(String, String)>,
    pub(super) control_admitted: Arc<tokio::sync::Notify>,
    pub(super) control_test: bool,
    pub(super) release_control: bool,
    pub(super) permission_pending: bool,
    pub(super) permission_answers: usize,
    pub(super) command_ownership: CommandOwnership,
    pub(super) command_catalog: Option<Vec<Value>>,
    pub(super) command_probes: usize,
    pub(super) command_error: Option<AgentSessionError>,
}

pub(super) struct Harness {
    pub(super) execution: AgentExecution,
    pub(super) state: Arc<Mutex<State>>,
    pub(super) id: String,
    pub(super) created: Value,
    _files: Fixture,
}

impl Harness {
    pub(super) async fn new() -> Self {
        let files = Fixture::new();
        let state = Arc::new(Mutex::new(State::default()));
        let (execution, _) = worker_with_client(
            &files,
            model::creation::Creations::default(),
            Box::new(Client(state.clone())),
        );
        let created = request(
            &execution,
            "agent.create.request",
            json!({"config":{
                "provider":"contract", "cwd":files.cwd, "title":"Contract session"
            }}),
        )
        .await;
        Self {
            id: created["agentId"].as_str().unwrap().to_owned(),
            created,
            execution,
            state,
            _files: files,
        }
    }

    pub(super) async fn send(&self) {
        let sent = request(
            &self.execution,
            "agent.message.send.request",
            json!({
                "agentId":self.id, "text":"keep running"
            }),
        )
        .await;
        assert_eq!(sent["accepted"], true);
    }

    pub(super) async fn snapshot(&self) -> Value {
        request(
            &self.execution,
            "agent.get.request",
            json!({"agentId":self.id}),
        )
        .await
    }
}

#[derive(Debug)]
struct Client(Arc<Mutex<State>>);

#[async_trait::async_trait]
impl AgentClient for Client {
    fn provider(&self) -> &'static str {
        "contract"
    }

    fn commands_include_ownership(&self) -> bool {
        self.0.lock().unwrap().command_ownership == CommandOwnership::Supported
    }

    async fn commands(&self, _: &AgentSessionSpec) -> Result<Vec<Value>, AgentSessionError> {
        let mut state = self.0.lock().unwrap();
        state.command_probes += 1;
        if let Some(error) = state.command_error {
            return Err(error);
        }
        Ok(vec![
            json!({"name":"probe","description":"probe", "argumentHint":"", "source":"extension"}),
        ])
    }

    fn supports_history_replay(&self) -> bool {
        false
    }

    fn validate_config(&self, _: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        Ok(())
    }

    fn settings(&self, _: &StoredAgentConfig) -> Value {
        json!({"availableModes":[], "features":[], "capabilities":{
            "supportsRewindConversation":false, "supportsRewindFiles":false,
            "supportsRewindBoth":false, "supportsChildGuide":true, "supportsChildStop":true
        }})
    }

    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        Ok(true)
    }

    async fn create_session(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        Ok(Box::new(Session {
            state: self.0.clone(),
            cwd: spec.cwd.clone(),
        }))
    }

    async fn resume_session(
        &self,
        _: &AgentPersistenceHandle,
        spec: &AgentSessionSpec,
        _: AgentResumePurpose,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        self.create_session(spec).await
    }

    async fn inspect_session(
        &self,
        handle: &AgentPersistenceHandle,
        cwd: &str,
    ) -> Result<SessionHistory, AgentSessionError> {
        self.0.lock().unwrap().history_reads += 1;
        Ok(SessionHistory {
            resume_metadata: BTreeMap::new(),
            parent_id: Some("native-root".to_owned()),
            descriptor: SessionDescriptor {
                provider_id: "contract".to_owned(),
                provider_label: "Contract".to_owned(),
                provider_handle_id: handle.session_id.clone(),
                cwd: cwd.to_owned(),
                title: None,
                first_prompt_preview: None,
                last_prompt_preview: None,
                last_activity_at: NOW.to_owned(),
            },
            created_at: NOW.to_owned(),
            config: StoredAgentConfig::default(),
            active: true,
            // The native file intentionally lags behind the child's live output.
            entries: Vec::new(),
        })
    }
}

#[derive(Debug)]
struct Session {
    state: Arc<Mutex<State>>,
    cwd: String,
}

#[async_trait::async_trait]
impl AgentSession for Session {
    fn command_catalog(&self) -> Option<Vec<Value>> {
        self.state.lock().unwrap().command_catalog.clone()
    }

    fn begin_child_guide(
        &mut self,
        id: &str,
        message: &str,
    ) -> Result<provider_core::ports::controls::ChildControlReceipt, AgentSessionError> {
        let mut state = self.state.lock().unwrap();
        state
            .child_controls
            .push((id.to_owned(), message.to_owned()));
        state.control_admitted.notify_one();
        Ok(provider_core::ports::controls::ChildControlReceipt {
            token: "control-token".to_owned(),
        })
    }

    fn pending_permissions(&self) -> Vec<Value> {
        if self.state.lock().unwrap().permission_pending {
            vec![json!({"id":"permission-1", "toolName":"fixture"})]
        } else {
            Vec::new()
        }
    }

    async fn respond_permission(&mut self, id: &str, _: &Value) -> Result<(), AgentSessionError> {
        let mut state = self.state.lock().unwrap();
        if id != "permission-1" || !state.permission_pending {
            return Err(AgentSessionError::Rejected);
        }
        state.permission_pending = false;
        state.permission_answers += 1;
        Ok(())
    }
    fn provider(&self) -> &'static str {
        "contract"
    }

    fn persistence(&self) -> Option<AgentPersistenceHandle> {
        Some(AgentPersistenceHandle {
            provider: "contract".to_owned(),
            session_id: "native-root".to_owned(),
            native_handle: None,
            metadata: None,
        })
    }

    async fn runtime_info(&mut self) -> Result<StoredAgentRuntimeInfo, AgentSessionError> {
        Ok(StoredAgentRuntimeInfo {
            provider: "contract".to_owned(),
            session_id: Some("native-root".to_owned()),
            model: None,
            thinking_option_id: None,
            mode_id: None,
            extra: None,
        })
    }

    fn control_settings(&self, config: &StoredAgentConfig) -> Option<Value> {
        let supports_live_controls = config.model.as_deref() != Some("fast");
        Some(json!({
            "availableModes":[{"id":"native", "label":"Native mode"}],
            "features":[{"id":"fastMode", "value":!supports_live_controls}],
            "capabilities":{
                "supportsSteer":supports_live_controls,
                "supportsChildGuide":supports_live_controls
            }
        }))
    }

    async fn start_input(
        &mut self,
        prompt: &AgentPrompt,
        _: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        prompt.validate()?;
        let child = NativeSubagent {
            persistence: None,
            id: "native-child".to_owned(),
            parent_id: "native-root".to_owned(),
            cwd: self.cwd.clone(),
            descriptor: json!({"id":"native-child", "status":"running", "updatedAt":NOW}),
        };
        let mut state = self.state.lock().unwrap();
        state.start_calls += 1;
        if state.turn_settlement == TurnSettlement::AutoComplete {
            if prompt.text != "hang" {
                state
                    .events
                    .push_back(AgentTurnEvent::Completed(Some(format!(
                        "Echo: {}",
                        prompt.text
                    ))));
            }
            return Ok(format!("native-turn-{}", state.start_calls));
        }
        state.child = Some(child.clone());
        state
            .events
            .push_back(AgentTurnEvent::Subagent(SubagentEvent::Upsert(child)));
        if state.control_test {
            state.permission_pending = true;
            state.events.push_back(AgentTurnEvent::PermissionRequested(
                json!({"id":"permission-1", "toolName":"fixture"}),
            ));
        }
        if state.child_output == ChildOutput::Deferred {
            return Ok("native-turn".to_owned());
        }
        state.events.push_back(AgentTurnEvent::Subagent(SubagentEvent::Progress {
            id:"native-child".to_owned(), observation:"child-progress".to_owned(),
            entry:NativeItem { key:"native:child:answer".to_owned(), turn_id:Some("child-turn".to_owned()), timestamp:NOW.to_owned(),
                item:json!({"type":"assistant_message", "messageId":"child-answer", "text":"Live child output"}) },
        }));
        Ok("native-turn".to_owned())
    }

    fn subagents(&self) -> Vec<NativeSubagent> {
        self.state.lock().unwrap().child.iter().cloned().collect()
    }

    fn poll_turn(&mut self) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        let mut state = self.state.lock().unwrap();
        if state.release_control {
            state.release_control = false;
            return Ok(Some(AgentTurnEvent::ChildControl {
                token: "control-token".to_owned(),
                outcome: provider_core::ports::controls::ChildControlOutcome::Guide(Ok(
                    provider_core::ports::controls::ChildGuideOutcome::Accepted,
                )),
            }));
        }
        Ok(state.events.pop_front())
    }

    async fn cancel_turn(&mut self, _: &str) -> Result<(), AgentSessionError> {
        let mut state = self.state.lock().unwrap();
        state.cancellations += 1;
        state.events.push_back(AgentTurnEvent::Cancelled);
        Ok(())
    }

    async fn release_idle(&mut self) -> Result<(), AgentSessionError> {
        let mut state = self.state.lock().unwrap();
        state.release_idle_calls += 1;
        let turns = state.start_calls;
        state.release_at_turns.push(turns);
        Ok(())
    }

    async fn close(&mut self) -> Result<(), AgentSessionError> {
        self.state.lock().unwrap().closes += 1;
        Ok(())
    }
}
