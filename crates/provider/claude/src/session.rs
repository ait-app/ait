use std::borrow::Cow;
use std::collections::BTreeMap;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig, StoredAgentRuntimeInfo};
use serde_json::{Value, json};
use uuid::Uuid;

mod commands;

use super::{ClaudeClient, config, history, permissions, streaming, transport::Transport};
use provider_core::ports::agent_session::{
    AgentResumePurpose, AgentSession, AgentSessionError, AgentSessionSpec, AgentTurnEvent,
};
use provider_core::ports::diagnostics::{Category, Diagnostic, SubscriptionLimit};

#[derive(Debug)]
struct ClaudeSession {
    client: ClaudeClient,
    spec: AgentSessionSpec,
    id: String,
    history_only: bool,
    closed: bool,
    transport: Option<Transport>,
    diagnostics: provider_native::diagnostics::Diagnostics,
    active: Option<String>,
    rejected_window: Option<SubscriptionLimit>,
    info: StoredAgentRuntimeInfo,
    permissions: BTreeMap<String, permissions::Pending>,
    stream: streaming::Stream,
    usage: provider_native::usage::ClaudeUsage,
    /// Live per-request usage of the active turn; replayed history never feeds it.
    requests: provider_native::usage::requests::ClaudeRequests,
    output_schema: Option<Value>,
    unread_steers: std::collections::BTreeSet<String>,
    compacting: bool,
    metadata: Option<BTreeMap<String, Value>>,
    children: super::subagents::live::Live,
    notes: provider_native::notes::Notes,
    inputs: super::inputs::Inputs,
    anchors: super::rewind::Anchors,
    /// Latest main-chain record UUID observed or submitted, used to anchor unabsorbed prompts.
    last_anchor: Option<String>,
    /// Native session whose existing transcript passed identity and cwd validation.
    validated: Option<String>,
}

pub(super) async fn open(
    client: &ClaudeClient,
    spec: &AgentSessionSpec,
    resume: Option<(&AgentPersistenceHandle, AgentResumePurpose)>,
) -> Result<Box<dyn AgentSession>, AgentSessionError> {
    provider_core::ports::agent_session::AgentClient::validate_selection(client, spec).await?;
    config::validate_spec(spec)?;
    let (id, history_only) = match resume {
        Some((handle, purpose)) => {
            history::validate_handle(handle)?;
            // Launching validates the transcript itself; only history views read it here.
            if purpose == AgentResumePurpose::History
                && super::read_history(client, handle, &spec.cwd)
                    .await?
                    .is_none()
            {
                return Err(AgentSessionError::Unavailable);
            }
            (
                handle.session_id.clone(),
                purpose == AgentResumePurpose::History,
            )
        }
        None => (Uuid::new_v4().to_string(), false),
    };
    let mut session = ClaudeSession {
        client: client.clone(),
        spec: spec.clone(),
        id: id.clone(),
        history_only,
        closed: false,
        transport: None,
        diagnostics: provider_native::diagnostics::Diagnostics::new("claude"),
        active: None,
        rejected_window: None,
        permissions: BTreeMap::new(),
        stream: streaming::Stream::new(client.images.clone()),
        usage: provider_native::usage::ClaudeUsage::default(),
        requests: provider_native::usage::requests::ClaudeRequests::default(),
        output_schema: None,
        unread_steers: std::collections::BTreeSet::default(),
        compacting: false,
        children: super::subagents::live::Live::new(client.images.clone()),
        notes: provider_native::notes::Notes::restore(
            resume
                .and_then(|(handle, _)| handle.metadata.as_ref())
                .and_then(|metadata| metadata.get("controlNotes")),
        )?,
        inputs: super::inputs::Inputs::restore(
            resume
                .and_then(|(handle, _)| handle.metadata.as_ref())
                .and_then(|metadata| metadata.get("clientMessageIds")),
        )?,
        anchors: super::rewind::Anchors::restore(
            resume
                .and_then(|(handle, _)| handle.metadata.as_ref())
                .and_then(|metadata| metadata.get(super::rewind::ANCHORS)),
        )?,
        last_anchor: None,
        metadata: resume.map_or_else(
            || Some(super::rewind::fresh(&id, spec).resume_metadata),
            |(handle, _)| handle.metadata.clone(),
        ),
        info: StoredAgentRuntimeInfo {
            provider: "claude".to_owned(),
            session_id: Some(id),
            model: spec.config.model.clone(),
            thinking_option_id: spec.config.thinking_option_id.clone(),
            mode_id: Some(
                spec.config
                    .mode_id
                    .clone()
                    .unwrap_or_else(|| "auto".to_owned()),
            ),
            extra: None,
        },
        validated: None,
    };
    if !history_only {
        session.launch().await?;
    }
    Ok(Box::new(session))
}

impl ClaudeSession {
    fn restore_observations(&mut self, records: &[Value]) -> Result<(), AgentSessionError> {
        for record in records {
            if record["isSidechain"] == true || record["parent_tool_use_id"].is_string() {
                continue;
            }
            if let Some(uuid) = super::rewind::anchor_uuid(record) {
                self.last_anchor = Some(uuid.to_owned());
            }
            self.inputs.recent(record);
            self.usage.observe(record);
            if self.stream.tasks.observe(record).is_err() {
                self.stream.tasks = super::tasks::Tasks::default();
            }
        }
        if let Some(saved) = self
            .metadata
            .as_ref()
            .and_then(|metadata| metadata.get("lastUsage"))
        {
            self.usage = provider_native::usage::ClaudeUsage::restore(Some(saved))?;
        }
        if let Some(saved) = self.usage.saved() {
            self.info
                .extra
                .get_or_insert_with(BTreeMap::new)
                .insert("lastUsage".to_owned(), saved);
        }
        Ok(())
    }

    async fn launch(&mut self) -> Result<(), AgentSessionError> {
        let existing = history::project_dir(&self.client, &self.spec.cwd)?
            .join(format!("{}.jsonl", self.id))
            .is_file();
        // Reading validates the cwd as well as the identity before claiming a native writer.
        // An existing transcript validated earlier keeps both, so relaunches skip re-parsing it;
        // a missing one is always re-read so a lost accepted conversation is never recreated.
        if !existing || self.validated.as_deref() != Some(self.id.as_str()) {
            let (client, handle, cwd) = (self.client.clone(), self.handle(), self.spec.cwd.clone());
            let restore_children = self.validated.is_none();
            let (observations, children) = super::blocking(move || {
                let records = history::windows::resume(&client, &handle, &cwd)?;
                // Child cards are optional. Install only a fully verified tree and
                // never re-read the parent transcript on the async runtime.
                let children = records
                    .as_ref()
                    .filter(|_| restore_children)
                    .and_then(|parent| {
                        let mut live = super::subagents::live::Live::new(client.images.clone());
                        live.restore(&client, &handle.session_id, &cwd, parent)
                            .ok()
                            .map(|()| live)
                    });
                Ok((records, children))
            })
            .await?;
            if let Some(children) = children {
                self.children = children;
            }
            if existing != observations.is_some() {
                return Err(AgentSessionError::Unavailable);
            }
            if let Some(records) = observations {
                self.restore_observations(&records)?;
                self.validated = Some(self.id.clone());
            }
        }
        if existing && let Some(metadata) = &mut self.metadata {
            metadata.remove(super::rewind::FRESH);
        }
        let mut transport = Transport::spawn(
            &self.client,
            &self.spec,
            Some((&self.id, existing)),
            self.output_schema.as_ref(),
        )?;
        self.diagnostics = transport.diagnostics.clone();
        let initialized = match transport.initialize().await {
            Ok(initialized) => initialized,
            Err(error) => {
                let _ = transport.close().await;
                return Err(error);
            }
        };
        if provider_native::configuration::claude_keeps(&self.spec.config) {
            // Claude has no strict mode that keeps a server: check what actually loaded.
            let checked = match transport.request(json!({"subtype":"mcp_status"})).await {
                Ok(status) => {
                    provider_native::configuration::claude_mcp_check(&self.spec.config, &status)
                }
                Err(error) => Err(error),
            };
            if let Err(error) = checked {
                let _ = transport.close().await;
                return Err(error);
            }
        }
        let selected = self.spec.config.model.as_deref().unwrap_or("default");
        self.client.remember_models(&initialized)?;
        self.info.model = initialized["models"]
            .as_array()
            .and_then(|models| models.iter().find(|model| model["value"] == selected))
            .and_then(|model| model["resolvedModel"].as_str())
            .map(str::to_owned)
            .or_else(|| self.spec.config.model.clone());
        self.transport = Some(transport);
        Ok(())
    }

    fn handle(&self) -> AgentPersistenceHandle {
        let mut metadata = self.metadata.clone().unwrap_or_default();
        if let Some(saved) = self.usage.saved() {
            metadata.insert("lastUsage".to_owned(), saved);
        }
        if let Some(saved) = self.inputs.saved() {
            metadata.insert("clientMessageIds".to_owned(), saved);
        }
        if let Some(saved) = self.notes.saved() {
            metadata.insert("controlNotes".to_owned(), saved);
        }
        if let Some(saved) = self.anchors.saved() {
            metadata.insert(super::rewind::ANCHORS.to_owned(), saved);
        } else {
            metadata.remove(super::rewind::ANCHORS);
        }
        AgentPersistenceHandle {
            provider: "claude".to_owned(),
            session_id: self.id.clone(),
            native_handle: None,
            metadata: (!metadata.is_empty()).then_some(metadata),
        }
    }

    fn observe_failure(&self, message: &Value) {
        if let Some(transport) = &self.transport {
            // Claude emits API failures as assistant.error plus text blocks, even when
            // the later result contains only an empty errors array.
            if message["type"] == "assistant" {
                transport.diagnostics.observe_native(
                    &json!({"type":message["error"]}),
                    "assistant",
                    "turn",
                );
                if let Some(blocks) = message["message"]["content"].as_array() {
                    for block in blocks
                        .iter()
                        .take(32)
                        .filter(|block| block["type"] == "text")
                    {
                        transport.diagnostics.observe_native(
                            &json!({"type":message["error"],"message":block["text"]}),
                            "assistant",
                            "turn",
                        );
                    }
                }
                return;
            }
            if let Some(errors) = message["errors"].as_array() {
                for error in errors.iter().take(32) {
                    transport
                        .diagnostics
                        .observe_native(error, "result", "turn");
                }
            }
            transport
                .diagnostics
                .observe_native(&message["error"], "result", "turn");
            if let Some(result) = message.get("result").filter(|result| result.is_string()) {
                transport
                    .diagnostics
                    .observe_native(result, "result", "turn");
            }
        }
    }

    fn observe_error(&self, message: &Value) {
        if message["type"] == "assistant" && message["error"].is_string() {
            self.observe_failure(message);
        }
        if message["type"] == "stream_event" && message["event"]["type"] == "error" {
            self.diagnostics
                .observe_native(&message["event"]["error"], "stream", "turn");
        }
    }

    fn consume(&mut self, message: &Value) -> Result<(), AgentSessionError> {
        self.capture_identity(message)?;
        self.stream
            .events
            .extend(self.children.observe(message, &self.id, &self.spec.cwd)?);
        let child = message["parent_tool_use_id"].is_string()
            && matches!(
                message["type"].as_str(),
                Some("assistant" | "user" | "stream_event" | "result")
            );
        if !child {
            self.adopt_autonomous(message);
        }
        self.observe_request(message);
        if child {
            return Ok(());
        }
        self.observe_error(message);
        if let Some(usage) = self.usage.observe(message) {
            self.stream.events.push_back(AgentTurnEvent::Usage(usage));
        }
        self.observe_input(message);
        match message["type"].as_str() {
            Some("rate_limit_event")
                if self.active.is_some() && message["parent_tool_use_id"].is_null() =>
            {
                let info = &message["rate_limit_info"];
                self.rejected_window = (info["status"] == "rejected").then(|| SubscriptionLimit {
                    resets_at: info["resetsAt"].as_i64(),
                    window: match info["rateLimitType"].as_str() {
                        Some("five_hour") => Some("5h"),
                        Some("seven_day" | "seven_day_opus" | "seven_day_sonnet") => Some("7d"),
                        _ => None,
                    },
                });
            }
            Some("control_request") => {
                if self.closed || self.history_only || self.permissions.len() >= 32 {
                    return Err(AgentSessionError::Failed);
                }
                let bypass = self.info.mode_id.as_deref() == Some("bypassPermissions");
                let pending = permissions::capture(message, bypass)?;
                if self
                    .permissions
                    .values()
                    .any(|old| old.native_id == pending.native_id)
                {
                    return Err(AgentSessionError::Failed);
                }
                let id = config::text(&pending.request, "id")?.to_owned();
                self.stream
                    .events
                    .push_back(AgentTurnEvent::PermissionRequested(pending.request.clone()));
                self.permissions.insert(id, pending);
            }
            Some("control_cancel_request") => self.withdraw_permission(message)?,
            Some("system") if message["subtype"] == "init" => {
                if let Some(model) = message["model"].as_str() {
                    self.info.model = Some(model.to_owned());
                    self.stream
                        .events
                        .push_back(AgentTurnEvent::RuntimeInfo(self.info.clone()));
                }
            }
            Some("result") if self.active.is_some() => self.settle(message)?,
            // Predicted after the turn's `result`; one that a later turn overtook is stale.
            Some("prompt_suggestion") if self.active.is_none() => {
                if let Some(suggestion) = message["suggestion"].as_str() {
                    self.stream
                        .events
                        .push_back(AgentTurnEvent::PromptSuggestion(suggestion.to_owned()));
                }
            }
            Some("control_response") => return Err(AgentSessionError::Failed),
            _ if self.active.is_some()
                || matches!(
                    message["type"].as_str(),
                    Some("assistant" | "user" | "stream_event")
                ) =>
            {
                self.stream.record(message)?;
            }
            _ => {}
        }
        Ok(())
    }

    /// Settle the active turn on a foreground `result`, after queueing its request segments.
    ///
    /// # Arguments
    ///
    /// * `message` - Foreground native `result` frame of the active turn
    ///
    /// # Errors
    ///
    /// Returns `AgentSessionError::Failed` when the active turn disappeared, and propagates
    /// failures to project the result text or to record its timeline notes. A result that
    /// arrives after the terminal event or while a steer is unread queues nothing terminal.
    fn settle(&mut self, message: &Value) -> Result<(), AgentSessionError> {
        if self.stream.events.iter().any(|event| {
            matches!(
                event,
                AgentTurnEvent::Completed(_) | AgentTurnEvent::Failed | AgentTurnEvent::Cancelled
            )
        }) {
            return Ok(());
        }
        self.finish_requests(Some(message));
        let success = message["subtype"] == "success"
            && message["is_error"] != true
            && self
                .permissions
                .values()
                .all(|pending| pending.agent_id.is_some())
            && self.stream.tools.is_empty();
        let result = if success {
            self.rejected_window = None;
            self.diagnostics.clear();
            // A previous result may already be in flight when a steer enters stdin.
            // Its native echo/lifecycle must be observed before this turn can finish.
            if !self.unread_steers.is_empty() {
                return Ok(());
            }
            let pending = self.stream.events.len();
            let text = self.stream.result_text(
                message,
                self.active.as_deref().ok_or(AgentSessionError::Failed)?,
            )?;
            for event in self.stream.events.iter().skip(pending) {
                if let AgentTurnEvent::Timeline(entry) = event {
                    self.notes.push(entry.clone())?;
                }
            }
            AgentTurnEvent::Completed(text)
        } else {
            self.observe_failure(message);
            self.stream.events.extend(self.children.fail_all());
            AgentTurnEvent::Failed
        };
        self.stream.events.push_back(result);
        self.requests.settle();
        Ok(())
    }

    /// Queue the request segment that `message` closes for the active turn, if any.
    fn observe_request(&mut self, message: &Value) {
        if let Some(turn) = &self.active
            && let Some(request) = self.requests.observe(message, turn)
        {
            self.stream
                .events
                .push_back(AgentTurnEvent::RequestUsage(request));
        }
    }

    /// Queue every open request segment before the active turn's terminal event.
    fn finish_requests(&mut self, result: Option<&Value>) {
        if let Some(turn) = &self.active {
            let requests = self.requests.finish(turn, result);
            self.stream
                .events
                .extend(requests.into_iter().map(AgentTurnEvent::RequestUsage));
        }
    }

    fn withdraw_permission(&mut self, message: &Value) -> Result<(), AgentSessionError> {
        let native = config::text(message, "request_id")?;
        let removed: Vec<_> = self
            .permissions
            .iter()
            .filter(|(_, pending)| pending.native_id == native)
            .map(|(id, _)| id.clone())
            .collect();
        for id in removed {
            self.permissions.remove(&id);
            self.stream
                .events
                .push_back(AgentTurnEvent::PermissionResolved(id));
        }
        Ok(())
    }

    fn adopt_autonomous(&mut self, message: &Value) {
        if self.active.is_some()
            || self.closed
            || self.history_only
            || self.stream.observed_assistant(message)
        {
            return;
        }
        // Claude brackets a main-session turn with `system/init` and `result`. Once the
        // task protocol is active, background children can emit assistant/stream frames without
        // a parent_tool_use_id; those frames must stay in the child scope instead of creating a
        // phantom autonomous turn. Older Claude releases have no task protocol, so retain the
        // legacy frame-based fallback for those sessions.
        let opens_main_turn = message["type"] == "system" && message["subtype"] == "init";
        let legacy_frame = matches!(message["type"].as_str(), Some("assistant" | "stream_event"))
            && !self.children.announces_tasks();
        if !opens_main_turn && !legacy_frame {
            return;
        }
        let id = format!("autonomous:{}", Uuid::new_v4());
        self.rejected_window = None;
        self.active = Some(id.clone());
        self.usage.begin();
        self.requests.begin();
        self.stream.events.push_back(AgentTurnEvent::Started(id));
    }

    fn capture_identity(&mut self, message: &Value) -> Result<(), AgentSessionError> {
        if message
            .get("parent_tool_use_id")
            .is_some_and(|id| !id.is_null())
        {
            return Ok(());
        }
        let Some(id) = message["session_id"].as_str().filter(|id| *id != self.id) else {
            return Ok(());
        };
        if Uuid::parse_str(id).is_err()
            || !(message["type"] == "system" && message["subtype"] == "init"
                || matches!(message["type"].as_str(), Some("assistant" | "result")))
        {
            return Err(AgentSessionError::Failed);
        }
        let old = std::mem::replace(&mut self.id, id.to_owned());
        self.info.session_id = Some(self.id.clone());
        self.anchors.clear();
        self.last_anchor = None;
        if let Some(metadata) = &mut self.metadata {
            metadata.remove(super::rewind::FRESH);
            metadata.remove(super::rewind::ANCHORS);
        }
        self.stream.events.push_back(AgentTurnEvent::Timeline(streaming::entry(&format!("session:{id}"),
            json!({"type":"notification","level":"info","message":format!("Claude changed native session: {old} -> {id}")}), message)));
        Ok(())
    }

    fn observe_input(&mut self, message: &Value) {
        if let Some(uuid) = super::rewind::anchor_uuid(message) {
            self.last_anchor = Some(uuid.to_owned());
        } else if message["type"] == "command_lifecycle"
            && matches!(message["state"].as_str(), Some("started" | "completed"))
            && let Some(uuid) = message["command_uuid"]
                .as_str()
                .filter(|id| Uuid::parse_str(id).is_ok())
        {
            self.last_anchor = Some(uuid.to_owned());
        }
        let id = match message["type"].as_str() {
            Some("user") => message["uuid"].as_str(),
            Some("command_lifecycle")
                if matches!(message["state"].as_str(), Some("started" | "completed")) =>
            {
                message["command_uuid"].as_str()
            }
            _ => None,
        };
        if let Some(id) = id {
            self.unread_steers.remove(id);
            self.anchors.confirm(id);
        }
        if message["type"] == "system" {
            if message["subtype"] == "status" {
                self.compacting = message["status"] == "compacting";
            }
            if message["subtype"] == "compact_boundary" {
                self.compacting = false;
            }
        }
    }

    async fn submit_steer(
        &mut self,
        turn: &str,
        prompt: &provider_core::protocol::prompt::AgentPrompt,
    ) -> Result<(), AgentSessionError> {
        prompt.validate()?;
        // Consume already available native frames before checking the target turn; preserve every
        // display event for the manager. There is no replay after a failed/partial stdin write.
        for _ in 0..128 {
            let Some(message) = self
                .transport
                .as_mut()
                .ok_or(AgentSessionError::Rejected)?
                .poll()?
            else {
                break;
            };
            self.consume(&message)?;
        }
        if self.closed
            || self.history_only
            || self.active.as_deref() != Some(turn)
            || self.compacting
            || !self.permissions.is_empty()
            || self.unread_steers.len() >= 32
            || prompt.text.starts_with('/')
            || prompt.output_schema.is_some()
            || self.stream.events.iter().any(|event| {
                matches!(
                    event,
                    AgentTurnEvent::Completed(_)
                        | AgentTurnEvent::Cancelled
                        | AgentTurnEvent::Failed
                )
            })
        {
            return Err(AgentSessionError::Rejected);
        }
        let id = self.inputs.admit(prompt.client_message_id.as_deref())?;
        let message = json!({"type":"user","uuid":id,"session_id":self.id,"priority":"next",
            "parent_tool_use_id":null,"message":{"role":"user","content":prompt.claude_content()?}});
        self.transport
            .as_mut()
            .ok_or(AgentSessionError::Failed)?
            .send(&message)
            .await?;
        self.anchors.record(id.clone(), self.last_anchor.clone());
        self.last_anchor = Some(id.clone());
        self.unread_steers.insert(id);
        self.stream.record(&message)?;
        Ok(())
    }
}

#[async_trait::async_trait]
impl AgentSession for ClaudeSession {
    fn failure_diagnostic(&self) -> Option<Diagnostic> {
        let failure = self.diagnostics.failure();
        if self.rejected_window.is_none() {
            return failure;
        }
        let mut diagnostic =
            failure.unwrap_or_else(|| Diagnostic::new(Category::Quota, "rate_limit_event"));
        if matches!(
            diagnostic.category,
            Category::Quota | Category::RateLimit | Category::Unknown
        ) {
            diagnostic.category = Category::Quota;
            diagnostic.subscription_limit = true;
        }
        Some(diagnostic)
    }

    fn rejected_window(&self) -> Option<SubscriptionLimit> {
        self.rejected_window
    }

    fn is_plan_window(&self, window: &Value) -> bool {
        matches!(window["id"].as_str(), Some("five_hour" | "weekly"))
    }

    fn failure_message(&self) -> Option<Cow<'_, str>> {
        self.diagnostics.message().map(Cow::Owned)
    }

    fn reports_token_usage(&self) -> bool {
        true
    }

    async fn prepare_account_usage(
        &self,
    ) -> Result<provider_core::ports::account_usage::PreparedUsage<'_>, AgentSessionError> {
        self.client.prepare_native_usage().await
    }

    async fn account_usage(&self) -> Result<Value, AgentSessionError> {
        self.client.native_usage().await
    }

    fn subagents(&self) -> Vec<provider_core::ports::controls::NativeSubagent> {
        self.children.children()
    }

    fn provider(&self) -> &'static str {
        "claude"
    }

    async fn runtime_info(&mut self) -> Result<StoredAgentRuntimeInfo, AgentSessionError> {
        Ok(self.info.clone())
    }

    fn persistence(&self) -> Option<AgentPersistenceHandle> {
        Some(self.handle())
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
        let pending = self
            .permissions
            .get(id)
            .ok_or(AgentSessionError::Rejected)?;
        let reply = permissions::resolve(pending, response)?;
        self.transport
            .as_mut()
            .ok_or(AgentSessionError::Failed)?
            .send(&reply)
            .await?;
        self.permissions.remove(id);
        Ok(())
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
        !self.closed && !self.history_only
    }

    async fn start_input(
        &mut self,
        prompt: &provider_core::protocol::prompt::AgentPrompt,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        provider_core::ports::agent_session::AgentClient::validate_config(&self.client, config)?;
        prompt.validate()?;
        if self.closed || self.history_only || self.active.is_some() {
            return Err(AgentSessionError::Rejected);
        }
        if commands::is_rewind(&prompt.text) {
            return self.start_rewind(prompt).await;
        }
        if &self.spec.config != config || self.output_schema != prompt.output_schema {
            if let Some(mut transport) = self.transport.take() {
                transport.close().await?;
            }
            self.spec.config = config.clone();
            self.output_schema.clone_from(&prompt.output_schema);
        }
        if self.transport.is_none() {
            self.launch().await?;
        }
        let id = self.inputs.admit(prompt.client_message_id.as_deref())?;
        let message = json!({"type":"user","uuid":id,"session_id":self.id,
                "parent_tool_use_id":null,"message":{"role":"user","content":prompt.claude_content()?}});
        // Once a native input write is attempted, a missing transcript is no longer an
        // intentional empty branch. Never silently recreate a lost accepted conversation.
        if let Some(metadata) = &mut self.metadata {
            metadata.remove(super::rewind::FRESH);
        }
        if let Some(transport) = &self.transport {
            transport.diagnostics.clear();
        }
        self.transport
            .as_mut()
            .ok_or(AgentSessionError::Failed)?
            .send(&message)
            .await?;
        self.anchors.record(id.clone(), self.last_anchor.clone());
        self.last_anchor = Some(id.clone());
        self.stream.next_turn();
        self.unread_steers.clear();
        self.compacting = false;
        self.usage.begin();
        self.requests.begin();
        // The CLI does not echo every submitted prompt. Use its supplied native UUID.
        self.stream.record(&message)?;
        self.rejected_window = None;
        self.active = Some(id.clone());
        self.info
            .thinking_option_id
            .clone_from(&config.thinking_option_id);
        self.info.mode_id = Some(config.mode_id.clone().unwrap_or_else(|| "auto".to_owned()));
        Ok(id)
    }

    async fn steer_turn(&mut self, turn: &str, text: &str) -> Result<(), AgentSessionError> {
        self.submit_steer(
            turn,
            &provider_core::protocol::prompt::AgentPrompt::text(text),
        )
        .await
    }

    async fn steer_input(
        &mut self,
        turn: &str,
        prompt: &provider_core::protocol::prompt::AgentPrompt,
    ) -> Result<(), AgentSessionError> {
        self.submit_steer(turn, prompt).await
    }

    async fn cancel_turn(&mut self, turn: &str) -> Result<(), AgentSessionError> {
        if self.active.as_deref() != Some(turn) {
            return Err(AgentSessionError::Rejected);
        }
        let transport = self.transport.as_mut().ok_or(AgentSessionError::Failed)?;
        transport.request(json!({"subtype":"interrupt"})).await?;
        // Reap the interrupted query so stale results cannot finish a subsequent turn.
        transport.close().await?;
        self.transport = None;
        self.permissions.clear();
        self.finish_requests(None);
        self.requests.settle();
        // The direct stream transport kills the Claude process after an interrupt. Unlike
        // Paseo's persistent SDK query, no background task can remain alive behind this session,
        // so terminalize every child instead of leaving an unobservable running descriptor.
        self.stream.events.extend(self.children.cancel_all());
        self.stream.events.push_back(AgentTurnEvent::Cancelled);
        Ok(())
    }

    fn poll_turn(&mut self) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        for _ in 0..128 {
            if let Some(mut event) = self.stream.events.pop_front() {
                if let AgentTurnEvent::Timeline(entry) = &mut event {
                    self.inputs.decorate(entry);
                }
                if matches!(
                    event,
                    AgentTurnEvent::Completed(_)
                        | AgentTurnEvent::Cancelled
                        | AgentTurnEvent::Failed
                ) {
                    self.active = None;
                    self.permissions
                        .retain(|_, pending| pending.agent_id.is_some());
                }
                return Ok(Some(event));
            }
            let Some(transport) = &mut self.transport else {
                return Ok(None);
            };
            let Some(message) = transport.poll()? else {
                return Ok(None);
            };
            self.consume(&message)?;
        }
        Ok(None)
    }

    async fn close(&mut self) -> Result<(), AgentSessionError> {
        self.closed = true;
        if let Some(transport) = &mut self.transport {
            transport.close().await?;
        }
        self.transport = None;
        self.active = None;
        self.permissions.clear();
        self.stream = streaming::Stream::new(self.client.images.clone());
        self.children.cancel_all();
        Ok(())
    }
}
