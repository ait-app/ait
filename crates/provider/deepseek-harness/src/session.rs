use std::borrow::Cow;
use std::collections::BTreeMap;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig, StoredAgentRuntimeInfo};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{DeepSeekHarnessClient, PROVIDER, config, transport};
use provider_core::ports::agent_session::{
    AgentSession, AgentSessionError, AgentSessionSpec, AgentTurnEvent,
};
use provider_core::protocol::prompt::AgentPrompt;
use provider_native::acp_config;
use provider_native::acp_permissions;
use provider_native::acp_session;
use provider_native::acp_streaming::Stream;
use provider_native::acp_transport::Transport;

#[derive(Debug)]
pub(super) struct Session {
    transport: Transport,
    id: String,
    cwd: String,
    initial_config: StoredAgentConfig,
    pub(super) options: Value,
    capabilities: Value,
    active: Option<(String, String)>,
    stream: Stream,
    /// Native name and complete arguments of each unsettled file-tool call, for typed rows.
    calls: BTreeMap<String, (String, Value)>,
    permissions: BTreeMap<String, acp_permissions::Pending>,
    closed: bool,
}

pub(super) async fn open(
    client: &DeepSeekHarnessClient,
    spec: &AgentSessionSpec,
    handle: Option<&AgentPersistenceHandle>,
) -> Result<Session, AgentSessionError> {
    config::validate_spec(spec)?;
    if handle.is_some_and(|handle| !acp_session::resumable(handle, PROVIDER, &spec.cwd)) {
        return Err(AgentSessionError::Rejected);
    }
    let mut transport = transport::spawn(client, &spec.cwd, spec.workspace_id.as_deref()).await?;
    let acp_session::Opened {
        capabilities,
        result,
        id,
        ..
    } = acp_session::open(&mut transport, json!({}), spec, handle).await?;
    let mut session = Session {
        transport,
        id,
        cwd: spec.cwd.clone(),
        initial_config: spec.config.clone(),
        options: acp_config::state(&result)?,
        capabilities,
        active: None,
        stream: Stream::new(client.images.clone()),
        calls: BTreeMap::new(),
        permissions: BTreeMap::new(),
        closed: false,
    };
    if let Err(error) = config::apply(
        &mut session.transport,
        &session.id,
        &mut session.options,
        &spec.config,
    )
    .await
    {
        let _ = session.close().await;
        return Err(error);
    }
    Ok(session)
}

impl Session {
    async fn start(
        &mut self,
        prompt: &AgentPrompt,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        if self.closed
            || self.active.is_some()
            || !self.permissions.is_empty()
            || config.mcp_servers != self.initial_config.mcp_servers
            || prompt.output_schema.is_some()
            || (!prompt.images.is_empty() && !self.accepts_images())
        {
            return Err(AgentSessionError::Rejected);
        }
        let blocks = prompt.blocks()?;
        self.transport.diagnostics.clear();
        config::apply(&mut self.transport, &self.id, &mut self.options, config).await?;
        let turn = Uuid::new_v4().to_string();
        let rpc_id = self
            .transport
            .begin(
                "session/prompt",
                json!({"sessionId":self.id,"prompt":blocks}),
            )
            .await?;
        self.stream.begin(turn.clone());
        self.active = Some((turn.clone(), rpc_id));
        self.stream
            .events
            .push_back(AgentTurnEvent::RuntimeInfo(config::runtime(
                &self.id,
                &self.options,
            )));
        Ok(turn)
    }

    /// Answer every unanswered permission with ACP's `cancelled` outcome, then ask the agent
    /// to cancel the running prompt. The correlated prompt response still settles the turn.
    async fn cancel_prompt(&mut self) -> Result<(), AgentSessionError> {
        acp_session::cancel(
            &mut self.transport,
            &self.id,
            &mut self.permissions,
            &mut self.stream.events,
        )
        .await
    }

    /// Replace the tool rows `update` produced with typed file rows, from its unbounded input.
    fn file_rows(&mut self, update: &Value, first: usize) {
        if let (Some(id), Some(name)) = (update["toolCallId"].as_str(), update["title"].as_str())
            && update["sessionUpdate"] == "tool_call"
            && crate::file_tools::is_file_tool(name)
            && self.calls.len() < 4096
        {
            self.calls
                .insert(id.to_owned(), (name.to_owned(), update["rawInput"].clone()));
        }
        let settled = matches!(
            update["status"].as_str(),
            Some("completed" | "failed" | "cancelled")
        );
        let calls = &self.calls;
        crate::file_tools::enrich(
            &mut self.stream.events,
            first,
            |id| calls.get(id).cloned(),
            None,
            "",
        );
        if settled && let Some(id) = update["toolCallId"].as_str() {
            self.calls.remove(id);
        }
    }

    fn consume(&mut self, message: &Value) -> Result<(), AgentSessionError> {
        match message["method"].as_str() {
            Some("session/update") => {
                if message["params"]["sessionId"] != self.id {
                    return Err(AgentSessionError::Failed);
                }
                let update = &message["params"]["update"];
                if update["sessionUpdate"] == "config_option_update" {
                    self.options = acp_config::state(update)?;
                    self.stream
                        .events
                        .push_back(AgentTurnEvent::RuntimeInfo(config::runtime(
                            &self.id,
                            &self.options,
                        )));
                } else if self.active.is_some() {
                    let first = self.stream.events.len();
                    self.stream.update(update)?;
                    self.file_rows(update, first);
                }
            }
            Some("session/request_permission") => {
                let request = acp_permissions::admit(
                    message,
                    &self.id,
                    self.active.is_some(),
                    &mut self.permissions,
                    |message| acp_permissions::capture(message, PROVIDER),
                )?;
                self.stream
                    .events
                    .push_back(AgentTurnEvent::PermissionRequested(request));
            }
            None => {
                let (_, id) = self.active.as_ref().ok_or(AgentSessionError::Failed)?;
                if message["id"] != *id {
                    return Err(AgentSessionError::Failed);
                }
                let event =
                    self.stream
                        .settle(message, &mut self.permissions, &self.transport.diagnostics);
                self.stream.events.push_back(event);
                self.active = None;
                self.calls.clear();
            }
            Some(_) if message.get("id").is_some() => return Err(AgentSessionError::Failed),
            Some(_) => {}
        }
        Ok(())
    }
}

#[async_trait::async_trait]
impl AgentSession for Session {
    async fn account_usage(&self) -> Result<Value, AgentSessionError> {
        Ok(super::native::quota::acp_unavailable())
    }

    fn failure_diagnostic(&self) -> Option<provider_core::ports::diagnostics::Diagnostic> {
        self.transport.diagnostics.failure()
    }

    fn failure_message(&self) -> Option<Cow<'_, str>> {
        self.transport.diagnostics.message().map(Cow::Owned)
    }

    fn provider(&self) -> &'static str {
        PROVIDER
    }

    async fn runtime_info(&mut self) -> Result<StoredAgentRuntimeInfo, AgentSessionError> {
        Ok(config::runtime(&self.id, &self.options))
    }

    fn persistence(&self) -> Option<AgentPersistenceHandle> {
        Some(acp_session::persistence(PROVIDER, &self.id, &self.cwd))
    }

    async fn start_turn(
        &mut self,
        text: &str,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        self.start(&AgentPrompt::text(text), config).await
    }

    fn accepts_images(&self) -> bool {
        !self.closed && self.capabilities["promptCapabilities"]["image"] == true
    }

    async fn start_input(
        &mut self,
        prompt: &AgentPrompt,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        self.start(prompt, config).await
    }

    async fn cancel_turn(&mut self, turn_id: &str) -> Result<(), AgentSessionError> {
        if self.closed || self.active.as_ref().is_none_or(|(turn, _)| turn != turn_id) {
            return Err(AgentSessionError::Rejected);
        }
        self.cancel_prompt().await
    }

    fn poll_turn(&mut self) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        if let Some(event) = self.stream.events.pop_front() {
            return Ok(Some(event));
        }
        for _ in 0..128 {
            let Some(message) = self.transport.poll()? else {
                return Ok(None);
            };
            self.consume(&message)?;
            if let Some(event) = self.stream.events.pop_front() {
                return Ok(Some(event));
            }
        }
        Ok(None)
    }

    fn pending_permissions(&self) -> Vec<Value> {
        self.permissions
            .values()
            .map(|pending| pending.request.clone())
            .collect()
    }

    async fn respond_permission(
        &mut self,
        id: &str,
        response: &Value,
    ) -> Result<(), AgentSessionError> {
        acp_session::respond(
            &mut self.transport,
            &mut self.permissions,
            &mut self.stream.events,
            id,
            response,
        )
        .await?;
        if response["behavior"] == "deny" && response["interrupt"] == true {
            self.cancel_prompt().await?;
        }
        Ok(())
    }

    async fn close(&mut self) -> Result<(), AgentSessionError> {
        if self.closed {
            return Ok(());
        }
        let result = acp_session::close(&mut self.transport, &self.id, &self.capabilities).await;
        self.closed = true;
        result
    }
}
