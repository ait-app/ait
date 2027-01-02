//! The Codex Agent session: turn observation, configuration, relaunch and the `AgentSession` contract.

use super::{
    CodexClient, async_questions, commands, controls, discovery, hooks, native_config,
    native_sessions, permissions, plans, prediction, realtime, realtime_timeline, sandbox,
    streaming, subagents, terminal, timing, transport, validate_config, workflows,
};
use crate::transport::Transport;
use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig, StoredAgentRuntimeInfo};
use domain::workspace::sandbox::WriteConfinement;
use provider_core::ports::agent_session::{
    AgentResumePurpose, AgentSession, AgentSessionError, AgentTurnEvent,
};
use serde_json::{Value, json};
use std::borrow::Cow;
use std::time::Duration;

#[derive(Debug)]
pub(super) struct CodexSession {
    pub(super) transport: Option<Transport>,
    pub(super) sandbox: sandbox::Sandbox,
    pub(super) id: String,
    pub(super) info: StoredAgentRuntimeInfo,
    pub(super) realtime: Option<realtime::Realtime>,
    pub(super) voice_timeline: realtime_timeline::Timeline,
    pub(super) active_turn: Option<String>,
    pub(super) stop: Stop,
    /// The thread has had no turn, so Codex has not saved it ([`native_sessions::UNSAVED`]).
    pub(super) unsaved: bool,
    pub(super) last_message: Option<String>,
    pub(super) last_failure: Option<String>,
    /// Why a hook kept the active turn's prompt from the model ([`hooks::refusal`]).
    pub(super) refused_prompt: Option<String>,
    pub(super) history: bool,
    pub(super) cwd: String,
    pub(super) confinement: Option<WriteConfinement>,
    /// Workspace exported to every relaunched app-server of this session.
    pub(super) workspace_id: Option<String>,
    pub(super) permissions: std::collections::BTreeMap<String, permissions::Pending>,
    pub(super) questions: async_questions::Questions,
    pub(super) pending_plan: Option<plans::Plan>,
    pub(super) latest_plan: Option<plans::Plan>,
    pub(super) children: subagents::Live,
    pub(super) notes: provider_native::notes::Notes,
    /// Occurrences of each turn's non-plan-mode progress snapshots, so identical
    /// content restores distinct durable keys instead of reviving an earlier row.
    pub(super) plan_updates: std::collections::BTreeMap<String, u64>,
    pub(super) last_anchor: Option<String>,
    pub(super) manual_compactions: u8,
    pub(super) pending_goal_start: bool,
    /// Live per-request usage deduplicated by the thread's running token total.
    pub(super) requests: provider_native::usage::requests::CodexRequests,
    pub(super) timing: timing::ContentTiming,
    /// Live per-request usage of each sub-agent thread, keyed by its thread id.
    pub(super) child_requests:
        std::collections::BTreeMap<String, provider_native::usage::requests::CodexRequests>,
    /// The next prompts Codex predicts after this session's turns.
    pub(super) prediction: prediction::Prediction,
    pub(super) stream: streaming::Stream,
    pub(super) terminal: terminal::Terminal,
    pub(super) config: StoredAgentConfig,
    pub(super) client: CodexClient,
}

impl CodexSession {
    fn observe_children(&mut self, method: &str, params: &Value) -> Result<(), AgentSessionError> {
        let events = self
            .children
            .observe(method, params, (&self.id, &self.cwd), &self.client.images)
            .inspect_err(|_| {
                if let Some(transport) = &mut self.transport {
                    transport.observe_error(
                        &json!({"message":"Codex sub-agent event could not be processed."}),
                        provider_core::ports::diagnostics::Diagnostic::new(
                            provider_core::ports::diagnostics::Category::Protocol,
                            "subagent_event",
                        ),
                        "observe",
                    );
                }
            })?;
        self.stream.events.extend(events);
        Ok(())
    }

    /// Record a native `error` notification of the active `turn`.
    ///
    /// While Codex is still retrying, returns a chat notice, because a retry can hold the turn
    /// for minutes without any other event. Its key carries the host failure prefix, so the
    /// runtime keeps the notice when it reconciles native history; Codex does not identify the
    /// error, so every notice gets its own key.
    /// Observe an `error` or `hook/completed` notification of the active turn, returning the
    /// notice to show for an error Codex retries. A hook that refuses the prompt is kept for
    /// [`Self::finish_turn`].
    fn observe_turn_signal(
        &mut self,
        method: &str,
        params: &Value,
        turn: Option<&str>,
    ) -> Option<AgentTurnEvent> {
        if method == "hook/completed" {
            if let Some(reason) = hooks::refusal(params) {
                self.refused_prompt = Some(reason);
            }
            return None;
        }
        self.observe_turn_error(params, turn)
    }

    fn observe_turn_error(&mut self, params: &Value, turn: Option<&str>) -> Option<AgentTurnEvent> {
        let error = &params["error"];
        let mut diagnostic = provider_native::diagnostics::native(error, "notification");
        diagnostic.will_retry = params["willRetry"].as_bool();
        if let Some(transport) = &mut self.transport {
            transport.observe_error(error, diagnostic, "turn");
        }
        (diagnostic.will_retry == Some(true)).then(|| {
            let message =
                provider_native::diagnostics::failure::retry_notice("Codex", error, diagnostic);
            AgentTurnEvent::Timeline(provider_core::protocol::timeline::NativeItem {
                key: format!("host:provider-failure:retry:{}", uuid::Uuid::new_v4()),
                turn_id: turn.map(str::to_owned),
                timestamp: discovery::timestamp(),
                item: json!({"type":"error","message":message}),
            })
        })
    }

    fn finish_turn(&mut self, params: &Value) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        if params["turn"]["status"] == "failed"
            && !params["turn"]["error"].is_null()
            && let Some(transport) = &mut self.transport
        {
            transport.observe_error(
                &params["turn"]["error"],
                provider_native::diagnostics::native(&params["turn"]["error"], "result"),
                "turn",
            );
        }
        if let Some(turn) = &self.active_turn {
            self.stream.finish_compactions(turn)?;
        }
        self.last_anchor.clone_from(&self.active_turn);
        self.active_turn = None;
        if self.stop != Stop::Retired {
            self.stop = Stop::Idle;
        }
        self.permissions
            .retain(|_, pending| pending.request["input"]["threadId"] != self.id);
        let queued = std::mem::take(&mut self.stream.events);
        self.stream = streaming::Stream::default();
        self.stream.events = queued;
        self.manual_compactions = 0;
        let refused = self.refused_prompt.take();
        let terminal = match params.pointer("/turn/status").and_then(Value::as_str) {
            // Codex reports a turn whose prompt a hook refused as completed, with no items.
            Some("completed") if refused.is_some() => {
                self.last_failure = refused;
                AgentTurnEvent::Failed
            }
            Some("completed") => AgentTurnEvent::Completed(self.last_message.take()),
            Some("interrupted") => AgentTurnEvent::Cancelled,
            _ => AgentTurnEvent::Failed,
        };
        if matches!(terminal, AgentTurnEvent::Cancelled) {
            for request in self.questions.pending() {
                let id = request["id"].as_str().ok_or(AgentSessionError::Failed)?;
                let entry = self.questions.resolve(id, &json!({"behavior":"deny"}))?;
                self.stream
                    .events
                    .push_back(AgentTurnEvent::Timeline(entry));
                self.stream
                    .events
                    .push_back(AgentTurnEvent::PermissionResolved(id.to_owned()));
            }
        }
        let completed = matches!(terminal, AgentTurnEvent::Completed(_));
        self.finish_plan(completed)?;
        // A prediction follows a turn that completed without leaving the user a question.
        let completed_turn = (completed && self.pending_permissions().is_empty())
            .then(|| {
                self.last_anchor
                    .as_deref()
                    .or_else(|| params.pointer("/turn/id").and_then(Value::as_str))
            })
            .flatten();
        self.prediction.turn_ended(completed_turn);
        self.stream.events.push_back(terminal);
        Ok(self.stream.events.pop_front())
    }

    fn observe_interaction(&mut self, item: &Value, turn: &str) -> Result<(), AgentSessionError> {
        if item["type"] == "plan"
            && self
                .config
                .feature_values
                .as_ref()
                .is_some_and(|features| features.get("plan_mode") == Some(&json!(true)))
        {
            self.latest_plan = plans::Plan::receive(item, turn)?;
        }
        if async_questions::is_question(item)
            && let Some(request) = self.questions.receive(item)?
        {
            self.stream
                .events
                .push_back(AgentTurnEvent::PermissionRequested(request));
        }
        Ok(())
    }

    fn queue_completed_item(&mut self, item: &Value, turn: &str) -> Result<(), AgentSessionError> {
        if item["type"] == "agentMessage" && !async_questions::is_question(item) {
            self.last_message = item["text"].as_str().map(str::to_owned);
        }
        self.observe_interaction(item, turn)?;
        if self.realtime.is_some() || !self.voice_timeline.promoted.is_empty() {
            self.voice_timeline.ordinary(turn, item)?;
        }
        let entries =
            discovery::timeline_items(item, turn, &discovery::timestamp(), &self.client.images)?;
        if let Some(entry) = entries.last() {
            self.questions.observe(entry);
        }
        self.stream
            .events
            .extend(entries.into_iter().filter_map(|mut entry| {
                self.voice_timeline
                    .retain_handoff(&mut entry)
                    .then_some(AgentTurnEvent::Timeline(entry))
            }));
        Ok(())
    }

    async fn apply_configuration(
        &mut self,
        config: &StoredAgentConfig,
    ) -> Result<(), AgentSessionError> {
        if self.stop != Stop::Retired
            && self.config.provider_options == config.provider_options
            && self.config.mcp_servers == config.mcp_servers
            && self.config.tool_policy == config.tool_policy
            && self.config.system_prompt == config.system_prompt
            && provider_native::configuration::codex_computer_use_auto_approval(&self.config)
                == provider_native::configuration::codex_computer_use_auto_approval(config)
        {
            return Ok(());
        }
        if self.realtime.is_some() {
            return Err(AgentSessionError::Rejected);
        }
        self.relaunch(config).await
    }

    /// Start a new app-server and resume this thread in it under `config`.
    ///
    /// An unsaved thread that Codex no longer knows is replaced, updating the session's native
    /// identity; a saved thread or any other error still fails.
    ///
    /// # Errors
    /// Returns the close, launch or resume failure; the session then has no app-server and a
    /// retired one stays retired, so the next prompt tries again.
    async fn relaunch(&mut self, config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        if let Some(mut transport) = self.transport.take() {
            transport.close().await?;
        }
        // Thread-level MCP/config changes require a new native process; resuming an
        // already-loaded thread can return its cached configuration unchanged.
        let confined = self.confinement.is_some();
        let mut transport = self.client.launch_confined(transport::Launch {
            cwd: &self.cwd,
            goals: self.client.goals(),
            confinement: self.confinement.as_ref(),
            workspace_id: self.workspace_id.as_deref(),
        })?;
        let handle = self.persistence();
        let resume = handle
            .as_ref()
            .map(|handle| (handle, AgentResumePurpose::Interactive));
        let result = async {
            transport.initialize().await?;
            let mut resolved_sandbox =
                sandbox::Sandbox::load(&mut transport, &self.cwd, confined).await?;
            let (approval, sandbox, _) = controls::policy(config, confined);
            let native = native_config(&mut transport, config, &self.cwd).await?;
            let (response, replaced) = native_sessions::open_thread(
                &mut transport,
                "thread/resume",
                json!({"threadId":self.id,
                "cwd":self.cwd,"model":config.model,"approvalPolicy":approval,"sandbox":sandbox,
                "config":native,
                "approvalsReviewer":workflows::reviewer(config),
                "developerInstructions":config.system_prompt}),
                resume,
            )
            .await?;
            let id = native_sessions::text(&response["thread"], "id")?.to_owned();
            // A resume keeps the requested thread; a replacement must have a new identity.
            if (replaced && id == self.id) || (!replaced && id != self.id) {
                return Err(AgentSessionError::Failed);
            }
            resolved_sandbox.observe(&response);
            Ok((resolved_sandbox, replaced.then_some(id)))
        }
        .await;
        let (sandbox, replacement) = match result {
            Ok(state) => state,
            Err(error) => {
                let _ = transport.close().await;
                return Err(error);
            }
        };
        self.sandbox = sandbox;
        if let Some(id) = replacement {
            self.id.clone_from(&id);
            self.info.session_id = Some(id);
        }
        self.transport = Some(transport);
        self.stop = Stop::Idle;
        // The new process may restart the thread's running total; ledger ids stay idempotent.
        self.requests = provider_native::usage::requests::CodexRequests::default();
        self.child_requests.clear();
        self.prediction.reset_transport();
        Ok(())
    }

    /// Bring back the app-server a stop retired, for work that does not start a turn.
    ///
    /// # Errors
    /// Returns the launch or resume failure of [`Self::relaunch`].
    async fn revive(&mut self) -> Result<(), AgentSessionError> {
        if self.stop != Stop::Retired {
            return Ok(());
        }
        let config = self.config.clone();
        self.relaunch(&config).await
    }

    /// Settle the active turn as cancelled without its native terminal event, closing the
    /// app-server that did not deliver one.
    ///
    /// The thread stays saved in Codex; [`Self::relaunch`] resumes it before the next prompt.
    ///
    /// # Errors
    /// Returns an error when the process exit cannot be confirmed; polling then fails the turn.
    async fn retire_turn(&mut self, turn: &str) -> Result<(), AgentSessionError> {
        tracing::warn!(
            provider = "codex",
            operation = "interrupt",
            "Codex turn did not settle after its interruption; closing its app-server"
        );
        if let Some(transport) = &mut self.transport {
            transport.close().await?;
        }
        self.transport = None;
        self.stop = Stop::Retired;
        self.realtime = None;
        self.voice_timeline = realtime_timeline::Timeline::default();
        self.pending_goal_start = false;
        // Requests and sub-agents of the closed process can no longer be answered or observed.
        let resolved = std::mem::take(&mut self.permissions).into_keys();
        self.stream
            .events
            .extend(resolved.map(AgentTurnEvent::PermissionResolved));
        self.children.stopped();
        self.terminal = terminal::Terminal::default();
        let settled = json!({"turn":{"id":turn,"status":"interrupted"}});
        if let Some(event) = self.finish_turn(&settled)? {
            self.stream.events.push_front(event);
        }
        Ok(())
    }
}

/// How long a stopped turn may stay unsettled before another stop closes its app-server.
///
/// Codex answers `turn/interrupt` once it has aborted the turn, so the terminal notification
/// normally arrives with the answer and a repeated stop inside this window only repeats the
/// interruption.
pub(super) const STOP_GRACE: Duration = Duration::from_secs(2);

/// How far stopping the active turn has gone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Stop {
    /// No stop of the active turn was answered, or no turn is active.
    Idle,
    /// The first stop of the active turn was answered at this time, whatever the answer.
    Answered(tokio::time::Instant),
    /// A stop closed the app-server of a turn that would not settle; the next native request
    /// starts a new one and resumes this thread in it.
    Retired,
}

#[async_trait::async_trait]
impl AgentSession for CodexSession {
    async fn start_realtime(
        &mut self,
        endpoint: model::realtime::Endpoint,
    ) -> Result<(), AgentSessionError> {
        self.revive().await?;
        self.open_realtime(endpoint).await
    }

    fn realtime_active(&self) -> bool {
        self.realtime.is_some()
    }

    async fn service_realtime(&mut self) -> Result<(), AgentSessionError> {
        self.drive_realtime().await?;
        self.service_prediction().await;
        Ok(())
    }

    fn failure_message(&self) -> Option<Cow<'_, str>> {
        self.transport
            .as_ref()
            .and_then(|transport| transport.failure.message())
            .or(self.last_failure.as_deref())
            .map(Cow::Borrowed)
    }

    fn failure_diagnostic(&self) -> Option<provider_core::ports::diagnostics::Diagnostic> {
        self.transport
            .as_ref()
            .and_then(|transport| transport.diagnostics.failure())
    }

    fn is_plan_window(&self, window: &Value) -> bool {
        matches!(
            window["id"].as_str(),
            Some("codex:primary" | "codex:secondary")
        )
    }

    async fn prepare_account_usage(
        &self,
    ) -> Result<provider_core::ports::account_usage::PreparedUsage<'_>, AgentSessionError> {
        self.client.prepare_native_usage_in(&self.cwd).await
    }

    async fn account_usage(&self) -> Result<Value, AgentSessionError> {
        self.client.native_usage_in(&self.cwd).await
    }

    fn pending_foreground(&self) -> bool {
        self.pending_goal_start || self.manual_compactions > 0
    }

    fn reports_token_usage(&self) -> bool {
        true
    }

    async fn cancel_pending(&mut self) -> Result<(), AgentSessionError> {
        if self.pending_goal_start {
            self.transport
                .as_mut()
                .ok_or(AgentSessionError::Failed)?
                .request(
                    "thread/goal/set",
                    json!({"threadId":self.id,"status":"paused"}),
                )
                .await?;
            self.pending_goal_start = false;
        }
        Ok(())
    }

    async fn out_of_band(
        &mut self,
        prompt: &provider_core::protocol::prompt::AgentPrompt,
    ) -> Result<(), AgentSessionError> {
        self.revive().await?;
        self.execute_command(prompt).await
    }
    fn subagents(&self) -> Vec<provider_core::ports::controls::NativeSubagent> {
        self.children.children()
    }
    fn prepare_permission_response(
        &self,
        id: &str,
        response: &Value,
    ) -> Result<Option<provider_core::protocol::prompt::AgentPrompt>, AgentSessionError> {
        if self.questions.contains(id) {
            self.questions.prepare(id, response)
        } else if let Some(plan) = self
            .pending_plan
            .as_ref()
            .filter(|plan| plan.request_id() == id)
        {
            let mut notes = self.notes.clone();
            notes.push(plan.resolution(response)?)?;
            plan.prepare(response)
        } else {
            Ok(None)
        }
    }

    fn permission_config_patch(
        &self,
        id: &str,
        response: &Value,
    ) -> Result<Option<provider_core::protocol::agent_config::ConfigPatch>, AgentSessionError> {
        self.plan_patch(id, response)
    }

    fn pending_permissions(&self) -> Vec<Value> {
        self.permissions
            .values()
            .map(|pending| pending.request.clone())
            .chain(self.questions.pending())
            .chain(self.pending_plan.as_ref().map(plans::Plan::request))
            .collect()
    }

    async fn respond_permission(
        &mut self,
        id: &str,
        response: &Value,
    ) -> Result<(), AgentSessionError> {
        if self.questions.contains(id) {
            let entry = self.questions.resolve(id, response)?;
            self.stream
                .events
                .push_back(AgentTurnEvent::Timeline(entry));
            return Ok(());
        }
        if self
            .pending_plan
            .as_ref()
            .is_some_and(|plan| plan.request_id() == id)
        {
            return self.resolve_plan(response);
        }
        self.answer_permission(id, response).await
    }

    fn provider(&self) -> &'static str {
        "codex"
    }

    async fn runtime_info(&mut self) -> Result<StoredAgentRuntimeInfo, AgentSessionError> {
        if self.client.goals()
            && self.active_turn.is_none()
            && !self.history
            && self.stop != Stop::Retired
        {
            let response = self
                .transport
                .as_mut()
                .ok_or(AgentSessionError::Failed)?
                .request("thread/goal/get", json!({"threadId":self.id}))
                .await;
            if let Ok(response) = response
                && let Some(goal) = response.get("goal")
            {
                self.observe_goal(goal);
            }
        }
        Ok(self.info.clone())
    }

    fn persistence(&self) -> Option<AgentPersistenceHandle> {
        let mut metadata = std::collections::BTreeMap::new();
        if let Some(plan) = &self.pending_plan {
            metadata.insert("pendingPlan".to_owned(), json!(plan));
        }
        if let Some(saved) = self.questions.saved() {
            metadata.insert("asyncQuestions".to_owned(), saved);
        }
        if let Some(saved) = self.notes.saved() {
            metadata.insert("controlNotes".to_owned(), saved);
        }
        if !self.plan_updates.is_empty() {
            metadata.insert("planUpdates".to_owned(), json!(self.plan_updates));
        }
        if self.unsaved {
            metadata.insert(native_sessions::UNSAVED.to_owned(), json!(true));
        }
        Some(AgentPersistenceHandle {
            provider: "codex".to_owned(),
            session_id: self.id.clone(),
            native_handle: None,
            metadata: (!metadata.is_empty()).then_some(metadata),
        })
    }

    fn validate_config_update(&self, config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        validate_config(config)?;
        let models = self
            .client
            .model_catalog
            .read()
            .map_err(|_| AgentSessionError::Failed)?;
        controls::validate_session_model(config, &models)
    }

    async fn start_turn(
        &mut self,
        text: &str,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        self.start_input(
            &provider_core::protocol::prompt::AgentPrompt::text(text),
            config,
        )
        .await
    }

    fn accepts_images(&self) -> bool {
        !self.history
    }

    async fn start_input(
        &mut self,
        prompt: &provider_core::protocol::prompt::AgentPrompt,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        self.validate_config_update(config)?;
        prompt.validate()?;
        if self.history || self.active_turn.is_some() {
            return Err(AgentSessionError::Failed);
        }
        self.preflight_plan(prompt)?;
        self.last_failure = None;
        self.refused_prompt = None;
        if let Some(transport) = &mut self.transport {
            transport.diagnostics.clear();
            transport.failure.clear();
        }

        self.apply_configuration(config).await?;
        self.prediction.invalidate();
        self.cancel_prediction().await;
        let (approval, _, _) = controls::policy(config, self.confinement.is_some());
        let sandbox = self.sandbox.policy(config);
        let transport = self.transport.as_mut().ok_or(AgentSessionError::Failed)?;
        let input = commands::input(transport, &self.cwd, prompt, &self.client.environment).await?;
        let collaboration = workflows::collaboration(
            transport,
            config,
            self.info.model.as_deref(),
            self.config
                .feature_values
                .as_ref()
                .is_some_and(|values| values.contains_key("plan_mode")),
        )
        .await?;
        let mut params = json!({"threadId":self.id,"input":input,
                "model":config.model,"effort":config.thinking_option_id,"approvalPolicy":approval,
                "clientUserMessageId":prompt.client_message_id,"outputSchema":prompt.output_schema,
                "approvalsReviewer":workflows::reviewer(config),
                "sandboxPolicy":sandbox,"serviceTier":self.client.service_tier(config)});
        if let Some(collaboration) = collaboration {
            params["collaborationMode"] = collaboration;
        }
        let response = transport.request("turn/start", params).await?;
        let id = response
            .pointer("/turn/id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .ok_or(AgentSessionError::Failed)?
            .to_owned();
        self.dismiss_plan_for(prompt)?;
        self.latest_plan = None;
        self.active_turn = Some(id.clone());
        self.stop = Stop::Idle;
        self.unsaved = false;
        if config.model.is_some() {
            self.info.model.clone_from(&config.model);
        }
        self.info.mode_id = Some(config.mode_id.clone().unwrap_or_else(|| "auto".to_owned()));
        if config.thinking_option_id.is_some()
            || self.config.thinking_option_id.is_some()
            || config.model != self.config.model
        {
            self.info
                .thinking_option_id
                .clone_from(&config.thinking_option_id);
        }
        self.config = config.clone();
        self.last_message = None;
        let queued = std::mem::take(&mut self.stream.events);
        self.stream = streaming::Stream::default();
        self.stream.events = queued;
        Ok(id)
    }

    async fn steer_turn(&mut self, turn_id: &str, text: &str) -> Result<(), AgentSessionError> {
        self.steer_input(
            turn_id,
            &provider_core::protocol::prompt::AgentPrompt::text(text),
        )
        .await
    }

    async fn steer_input(
        &mut self,
        turn_id: &str,
        prompt: &provider_core::protocol::prompt::AgentPrompt,
    ) -> Result<(), AgentSessionError> {
        prompt.validate()?;
        if self.history
            || self.active_turn.as_deref() != Some(turn_id)
            || prompt.text.starts_with('/')
            || prompt.output_schema.is_some()
            || !self.permissions.is_empty()
        {
            return Err(AgentSessionError::Rejected);
        }
        let response = self
            .transport
            .as_mut()
            .ok_or(AgentSessionError::Failed)?
            .request(
                "turn/steer",
                json!({"threadId":self.id,"expectedTurnId":turn_id,
                    "clientUserMessageId":prompt.client_message_id,"input":prompt.codex_input()?}),
            )
            .await?;
        if response
            .get("turnId")
            .or_else(|| response.pointer("/turn/id"))
            .and_then(Value::as_str)
            != Some(turn_id)
        {
            return Err(AgentSessionError::Failed);
        }
        Ok(())
    }

    async fn cancel_turn(&mut self, turn_id: &str) -> Result<(), AgentSessionError> {
        if self.active_turn.as_deref() != Some(turn_id) {
            return Err(AgentSessionError::Failed);
        }
        // An earlier stop was answered and the turn is still open after the grace period:
        // asking again would not settle it.
        if matches!(self.stop, Stop::Answered(answered) if answered.elapsed() >= STOP_GRACE) {
            return self.retire_turn(turn_id).await;
        }
        let interrupted = self
            .transport
            .as_mut()
            .ok_or(AgentSessionError::Failed)?
            .request(
                "turn/interrupt",
                json!({"threadId":self.id,"turnId":turn_id}),
            )
            .await;
        match interrupted {
            // The request closed its app-server (no answer in time, or the process is gone),
            // so no terminal notification can follow: the stop settles the turn itself.
            Err(AgentSessionError::Failed) => self.retire_turn(turn_id).await,
            answer => {
                if self.stop == Stop::Idle {
                    self.stop = Stop::Answered(tokio::time::Instant::now());
                }
                answer.map(drop)
            }
        }
    }

    fn poll_turn(&mut self) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        if self.transport.is_none() {
            // A retired app-server leaves the events that settled its turn.
            return Ok(self.stream.events.pop_front());
        }
        // Bound per-session work so an output-heavy provider cannot starve other Agents.
        for _ in 0..128 {
            if let Some(event) = self.stream.events.pop_front() {
                return Ok(Some(event));
            }
            let Some(message) = self
                .transport
                .as_mut()
                .ok_or(AgentSessionError::Failed)?
                .poll()?
            else {
                return Ok(None);
            };
            if self.observe_prediction_response(&message)? {
                continue;
            }
            let method = message
                .get("method")
                .and_then(Value::as_str)
                .ok_or(AgentSessionError::Failed)?;
            if method == "server/unsupportedRequest" {
                return Err(AgentSessionError::Unavailable);
            }
            if message.get("id").is_some() {
                let event = self.capture_permission(&message)?;
                if let AgentTurnEvent::PermissionRequested(request) = &event
                    && self.approve_computer_use(
                        request["id"].as_str().ok_or(AgentSessionError::Failed)?,
                    )?
                {
                    continue;
                }
                return Ok(Some(event));
            }
            let params = &message["params"];
            self.observe_children(method, params)?;
            if method == "serverRequest/resolved"
                && params["threadId"]
                    .as_str()
                    .is_some_and(|id| id == self.id || self.children.contains(id))
            {
                if let Some(id) = self.resolve_native_permission(&params["requestId"]) {
                    return Ok(Some(AgentTurnEvent::PermissionResolved(id)));
                }
                continue;
            }
            if params.get("threadId").and_then(Value::as_str) != Some(&self.id) {
                if method == "thread/tokenUsage/updated" {
                    self.child_token_usage(params);
                }
                continue;
            }
            if method.starts_with("thread/realtime/") {
                self.observe_realtime(method, params)?;
                continue;
            }
            if let Some(event) = self.control_event(method, params)? {
                return Ok(Some(event));
            }
            let turn_id = params
                .get("turnId")
                .or_else(|| params.pointer("/turn/id"))
                .and_then(Value::as_str);
            let Some(turn) = turn_id.filter(|id| Some(*id) == self.active_turn.as_deref()) else {
                continue;
            };
            self.timing.observe(turn, method, &message);
            if matches!(method, "error" | "hook/completed") {
                if let Some(notice) = self.observe_turn_signal(method, params, turn_id) {
                    return Ok(Some(notice));
                }
                continue;
            }
            if let Some(event) = self.terminal.observe(method, params)? {
                return Ok(Some(event));
            }
            if let Some(event) = self.stream.progress(method, params)? {
                if let AgentTurnEvent::Progress { entry, .. } = &event {
                    self.questions.observe(entry);
                }
                return Ok(Some(event));
            }
            if method == "item/completed" && !self.stream.complete(&params["item"])? {
                continue;
            }
            if method == "item/completed" {
                let turn = turn_id.ok_or(AgentSessionError::Failed)?;
                self.queue_completed_item(&params["item"], turn)?;
                if let Some(event) = self.stream.events.pop_front() {
                    return Ok(Some(event));
                }
            }
            if method == "turn/completed" {
                return self.finish_turn(params);
            }
        }
        Ok(None)
    }

    async fn close(&mut self) -> Result<(), AgentSessionError> {
        let usage_closed = self.client.usage_connection.close().await;
        if let Some(transport) = &mut self.transport {
            if let Some(message) = transport.failure.take_message() {
                self.last_failure = Some(message);
            }
            transport.close().await?;
        }
        self.transport = None;
        self.stop = Stop::Idle;
        self.realtime = None;
        self.active_turn = None;
        self.permissions.clear();
        self.children.stopped();
        self.stream = streaming::Stream::default();
        usage_closed
    }
}
