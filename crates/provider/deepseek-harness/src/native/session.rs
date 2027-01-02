//! Coordinate one native interactive session through existing Ait session ports.
use std::borrow::Cow;
use std::collections::BTreeMap;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig, StoredAgentRuntimeInfo};
use serde_json::{Value, json};
use tokio::task::JoinSet;

use super::super::{DeepSeekHarnessClient, PROVIDER};
use super::{
    config::{self, Selection},
    input::{Input, Withdrawal},
    interactions::Pending,
    presets,
    runtime::Runtime,
};
use provider_core::{
    ports::agent_session::{AgentSession, AgentSessionError, AgentSessionSpec, AgentTurnEvent},
    protocol::{prompt::AgentPrompt, provider::Details},
};
use provider_native::acp_config::text;
use provider_native::acp_streaming::Stream;

#[derive(Debug)]
pub(crate) struct Session {
    runtime: Runtime,
    /// MCP servers the Host was started with; they cannot change for a live session.
    mcp_servers: Option<BTreeMap<String, Value>>,
    id: String,
    cwd: String,
    selection: Selection,
    stream: Stream,
    cursor: i64,
    active: Option<String>,
    native_turn: Option<u64>,
    /// The prompt `active` stands for; `None` while a turn the Host opened by itself is active.
    input: Option<Input>,
    permissions: BTreeMap<String, Pending>,
    tools: BTreeMap<String, Value>,
    waiting_approvals: BTreeMap<String, Value>,
    /// Running tool calls made by a `run_code` program, by sub-call id. Only approvals use them:
    /// the timeline shows the program itself.
    program_calls: BTreeMap<String, Value>,
    delegations: JoinSet<Result<Value, AgentSessionError>>,
    closed: bool,
    images: provider_native::images::ImageStore,
    hydration: JoinSet<Result<Value, AgentSessionError>>,
    account: Result<super::quota::credentials::Context, AgentSessionError>,
}

/// Open or adopt one durable native session and verify its cwd before admitting work.
pub(crate) async fn open(
    client: &DeepSeekHarnessClient,
    spec: &AgentSessionSpec,
    handle: Option<&AgentPersistenceHandle>,
) -> Result<Session, AgentSessionError> {
    validate_identity(spec, handle)?;
    let client = client.pinned().await?;
    let account = super::quota::credentials::Context::capture(&client, &spec.cwd).await;
    let overlay = super::mcp::Overlay::write(&spec.config)?;
    let mut runtime =
        Runtime::open_with(&client, &spec.cwd, spec.workspace_id.as_deref(), overlay).await?;
    let catalog = runtime.api.model_catalog().await?;
    let presets = runtime.api.call("agentPresets/list", json!({})).await?;
    let mut request = json!({"cwd":spec.cwd});
    if let Some(mode) = spec
        .config
        .mode_id
        .as_deref()
        .filter(|id| id.starts_with(presets::PREFIX))
    {
        if handle.is_none()
            && !presets::modes(&presets)?
                .iter()
                .any(|option| option["id"] == mode)
        {
            return Err(AgentSessionError::Rejected);
        }
        request["agentPreset"] = json!(mode.strip_prefix(presets::PREFIX));
    }
    let mut started = false;
    if let Some(handle) = handle {
        // Validate the durable root identity read-only before addressing it as a writer.
        let summary = super::history::root_summary(&runtime, &handle.session_id, &spec.cwd).await?;
        started = summary["blank"] == false;
        request["sessionId"] = json!(handle.session_id);
    }
    let id = match handle {
        // Since DSH 0.2.1 `session/create` reuses only blank sessions and answers a started
        // one with a new, unrelated session. The activating follow below resumes it instead.
        Some(handle) if started => handle.session_id.clone(),
        _ => {
            let created = runtime
                .api
                .call("session/create", json!({"request":request}))
                .await?;
            text(&created, "sessionId")?.to_owned()
        }
    };
    if handle.is_some_and(|handle| handle.session_id != id) {
        return Err(AgentSessionError::Failed);
    }
    let snapshot = follow_snapshot(&mut runtime, &id, &spec.cwd).await?;
    let values = &snapshot["projections"]["values"];
    let selected = values["modelSelection"]["next"].as_object().map_or_else(
        || catalog["default"].clone(),
        |value| Value::Object(value.clone()),
    );
    let mut selection = Selection {
        presets,
        preset: values["agentPreset"].as_str().map(str::to_owned),
        catalog,
        permissions: config::permission_selection(&runtime.api, &values["permissions"]).await?,
        model: selected,
    };
    selection.apply(&runtime.api, &id, &spec.config).await?;
    runtime
        .subscribe("control", "session/control", json!({}))
        .await?;
    Ok(Session {
        runtime,
        mcp_servers: provider_native::acp_config::launched_servers(&spec.config).cloned(),
        id,
        cwd: spec.cwd.clone(),
        selection,
        stream: Stream::new(client.images.clone()),
        cursor: snapshot["cursor"]
            .as_i64()
            .ok_or(AgentSessionError::Failed)?,
        active: None,
        native_turn: None,
        input: None,
        permissions: BTreeMap::new(),
        tools: BTreeMap::new(),
        waiting_approvals: BTreeMap::new(),
        program_calls: BTreeMap::new(),
        delegations: JoinSet::new(),
        closed: false,
        images: client.images.clone(),
        hydration: JoinSet::new(),
        account,
    })
}

/// Open the writer's activating follow and verify its snapshot identity before admission.
async fn follow_snapshot(
    runtime: &mut Runtime,
    id: &str,
    cwd: &str,
) -> Result<Value, AgentSessionError> {
    runtime
        .subscribe(
            "history",
            "session/follow",
            json!({"request":{"address":{"kind":"session","sessionId":id},"maxMessages":1,"activate":true}}),
        )
        .await?;
    let snapshot = loop {
        let frame = runtime.next().await?;
        if frame["streamId"] == "history" {
            if frame["type"] != "item" || frame["value"]["type"] != "snapshot" {
                return Err(AgentSessionError::Failed);
            }
            break frame["value"].clone();
        }
        if frame["streamId"] != "events"
            || frame["type"] != "item"
            || frame["value"]["type"] != "emit"
        {
            return Err(AgentSessionError::Failed);
        }
    };
    if snapshot["header"]["id"] != id
        || snapshot["header"]["cwd"] != cwd
        || snapshot["header"]["origin"] == "subagent"
    {
        return Err(AgentSessionError::Failed);
    }
    Ok(snapshot)
}

/// Validate a launch spec and, when given, that a durable handle names a DSH session recorded
/// for the same working directory. Returns `Rejected` for any mismatch.
pub(super) fn validate_identity(
    spec: &AgentSessionSpec,
    handle: Option<&AgentPersistenceHandle>,
) -> Result<(), AgentSessionError> {
    config::validate(&spec.config)?;
    if spec.provider != PROVIDER
        || !std::path::Path::new(&spec.cwd).is_absolute()
        || !std::path::Path::new(&spec.cwd).is_dir()
    {
        return Err(AgentSessionError::Rejected);
    }
    if let Some(handle) = handle
        && (handle.provider != PROVIDER
            || handle.session_id.is_empty()
            || handle.session_id.len() > 1024
            || handle
                .metadata
                .as_ref()
                .and_then(|metadata| metadata.get("cwd"))
                .and_then(Value::as_str)
                != Some(&spec.cwd))
    {
        return Err(AgentSessionError::Rejected);
    }
    Ok(())
}

impl Session {
    pub(crate) fn details(&self) -> Result<Details, AgentSessionError> {
        self.selection.details()
    }

    async fn start(
        &mut self,
        prompt: &AgentPrompt,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        if self.closed
            || self.active.is_some()
            || !self.permissions.is_empty()
            || prompt.output_schema.is_some()
            || provider_native::acp_config::launched_servers(config) != self.mcp_servers.as_ref()
        {
            return Err(AgentSessionError::Rejected);
        }
        self.runtime.diagnostics.clear();
        let content = super::content::prompt(prompt)?;
        self.selection
            .apply(&self.runtime.api, &self.id, config)
            .await?;
        let turn = uuid::Uuid::new_v4().to_string();
        let request_id = prompt.client_message_id.as_deref().unwrap_or(&turn);
        self.stream.begin(turn.clone());
        self.tools.clear();
        self.native_turn = None;
        self.active = Some(turn.clone());
        self.input = Some(Input::new(request_id));
        let result=self.runtime.api.call("session/prompt",json!({"request":{"sessionId":self.id,"requestId":request_id,"mode":"queue","content":content}})).await;
        if result.as_ref().is_err() || result.as_ref().is_ok_and(|value| value["accepted"] != true)
        {
            // Admission may have succeeded before transport failure. Never resend this input.
            let _ = self.runtime.close().await;
            self.closed = true;
            return Err(AgentSessionError::Failed);
        }
        self.stream.events.push_back(AgentTurnEvent::RuntimeInfo(
            self.selection.runtime(&self.id),
        ));
        Ok(turn)
    }

    fn consume(&mut self, frame: &Value) -> Result<(), AgentSessionError> {
        if frame["type"] != "item" {
            return Err(AgentSessionError::Failed);
        }
        match frame["streamId"].as_str() {
            Some("events") => self.interaction(&frame["value"]),
            Some("control") => {
                let frame = &frame["value"];
                let value = if frame["type"] == "baseline" {
                    &frame["value"]["projections"][&self.id]["values"]["contextPressure"]
                } else if frame["type"] == "projection"
                    && frame["sessionId"] == self.id
                    && frame["key"] == "contextPressure"
                {
                    &frame["value"]
                } else {
                    return Ok(());
                };
                if let Some(usage) = super::usage::context(value)? {
                    self.stream.events.push_back(AgentTurnEvent::Usage(usage));
                }
                Ok(())
            }
            Some("history") => {
                let value = &frame["value"];
                if value["type"] != "event" {
                    return Err(AgentSessionError::Failed);
                }
                let event = &value["event"];
                let seq = event["seq"].as_i64().ok_or(AgentSessionError::Failed)?;
                if seq != self.cursor + 1 {
                    return Err(AgentSessionError::Failed);
                }
                self.cursor = seq;
                if self.active.is_none() && event["type"] == "turn/start" {
                    self.adopt_autonomous();
                }
                if self.active.is_some()
                    || matches!(
                        event["type"].as_str(),
                        Some("user/message" | "compaction/start" | "compaction/end")
                    )
                {
                    self.history(event)?;
                }
                Ok(())
            }
            _ => Err(AgentSessionError::Failed),
        }
    }

    fn interaction(&mut self, frame: &Value) -> Result<(), AgentSessionError> {
        match frame["type"].as_str() {
            Some("emit") => Ok(()),
            Some("cancel") => {
                if let Some(id) = frame["eventId"].as_str() {
                    self.waiting_approvals.remove(id);
                }
                if let Some(id) = self
                    .permissions
                    .iter()
                    .find(|(_, pending)| frame["eventId"] == pending.event_id)
                    .map(|(id, _)| id.clone())
                {
                    self.permissions.remove(&id);
                    self.stream
                        .events
                        .push_back(AgentTurnEvent::PermissionResolved(id));
                }
                Ok(())
            }
            Some("waterfall") => {
                if frame["agentId"] != self.id
                    || !matches!(
                        frame["event"].as_str(),
                        Some("user-questions/request" | "approval/request")
                    )
                {
                    let api = self.runtime.api.clone();
                    let args = json!({"clientId":self.runtime.client_id,"eventId":text(frame,"eventId")?,"outcome":{"kind":"next"}});
                    if self.delegations.len() >= 128 {
                        return Err(AgentSessionError::Failed);
                    }
                    self.delegations
                        .spawn(async move { api.call("$events/result", args).await });
                    return Ok(());
                }
                if self.permissions.len() + self.waiting_approvals.len() >= 128
                    || self.waiting_approvals.contains_key(text(frame, "eventId")?)
                    || self
                        .permissions
                        .values()
                        .any(|pending| frame["eventId"] == pending.event_id)
                {
                    return Err(AgentSessionError::Failed);
                }
                let tool = frame["request"]["callId"]
                    .as_str()
                    .and_then(|id| self.tools.get(id).or_else(|| self.program_calls.get(id)));
                if frame["event"] == "approval/request"
                    && frame["request"]["callId"].is_string()
                    && tool.is_none()
                {
                    self.waiting_approvals
                        .insert(text(frame, "eventId")?.into(), frame.clone());
                    return Ok(());
                }
                if self.active.is_none() {
                    return Err(AgentSessionError::Failed);
                }
                let pending = Pending::capture(frame, tool)?;
                let id = text(&pending.request, "id")?.to_owned();
                self.stream
                    .events
                    .push_back(AgentTurnEvent::PermissionRequested(pending.request.clone()));
                self.permissions.insert(id, pending);
                Ok(())
            }
            _ => Err(AgentSessionError::Failed),
        }
    }

    /// Report a turn the Host opened while Ait had none, such as the follow-up to a background
    /// subagent, so its output, approvals and result reach the user.
    fn adopt_autonomous(&mut self) {
        let turn = format!("autonomous:{}", uuid::Uuid::new_v4());
        self.runtime.diagnostics.clear();
        self.native_turn = None;
        self.input = None;
        self.active = Some(turn.clone());
        self.stream.events.push_back(AgentTurnEvent::Started(turn));
    }

    fn history(&mut self, event: &Value) -> Result<(), AgentSessionError> {
        super::projection::apply(&mut self.stream, &mut self.tools, event, &self.id)?;
        let data = &event["data"];
        match event["type"].as_str() {
            Some("turn/start") => {
                if self.native_turn.is_some() {
                    return Err(AgentSessionError::Failed);
                }
                self.native_turn = Some(data["turn"].as_u64().ok_or(AgentSessionError::Failed)?);
                if let Some(input) = &mut self.input {
                    input.turn_started();
                }
            }
            Some("user/message") => {
                if let Some(input) = &mut self.input {
                    input.admitted(data);
                }
            }
            Some("agent/inbox/spliced") => {
                if let Some(input) = &mut self.input
                    && input.spliced(data)?
                    && self.native_turn.is_none()
                {
                    let event = match input.withdrawal() {
                        Withdrawal::Cancelled => AgentTurnEvent::Cancelled,
                        Withdrawal::Failed => AgentTurnEvent::Failed,
                    };
                    self.finish(event);
                }
            }
            Some("tool/call") => self.release_approvals(text(data, "callId")?)?,
            Some("tool/ptc-dispatch-start") => {
                let id = text(data, "subCallId")?;
                self.program_calls.insert(
                    id.to_owned(),
                    json!({"name":text(data, "name")?,"input":data["arguments"]}),
                );
                self.release_approvals(id)?;
            }
            Some("tool/ptc-dispatch") => {
                self.program_calls.remove(text(data, "subCallId")?);
            }
            Some("turn/end") => self.turn_ended(data)?,
            _ => {}
        }
        Ok(())
    }

    /// Publish the approvals that arrived before the record of the call they ask about.
    fn release_approvals(&mut self, call: &str) -> Result<(), AgentSessionError> {
        let ready: Vec<_> = self
            .waiting_approvals
            .iter()
            .filter(|(_, frame)| frame["request"]["callId"] == call)
            .map(|(key, _)| key.clone())
            .collect();
        for key in ready {
            if let Some(frame) = self.waiting_approvals.remove(&key) {
                self.interaction(&frame)?;
            }
        }
        Ok(())
    }

    fn turn_ended(&mut self, data: &Value) -> Result<(), AgentSessionError> {
        if data["turn"].as_u64() != self.native_turn || self.native_turn.is_none() {
            return Err(AgentSessionError::Failed);
        }
        self.stream.flush();
        self.waiting_approvals.clear();
        self.program_calls.clear();
        for id in std::mem::take(&mut self.permissions).into_keys() {
            self.stream
                .events
                .push_back(AgentTurnEvent::PermissionResolved(id));
        }
        let reason = data["reason"]["kind"].as_str();
        if !matches!(
            reason,
            Some("completed" | "max-tokens" | "aborted" | "interrupted")
        ) {
            self.runtime
                .diagnostics
                .observe_native(&data["reason"], "result", "turn");
        }
        if self.input.as_ref().is_some_and(Input::is_foreign_turn) {
            self.native_turn = None;
            // The Host goes on to the waiting prompt only after a turn that ended normally.
            match reason {
                Some("completed" | "max-tokens") => {}
                Some("aborted" | "interrupted") => self.withdraw(Withdrawal::Cancelled),
                _ => self.withdraw(Withdrawal::Failed),
            }
            return Ok(());
        }
        let event = match reason {
            Some("completed" | "max-tokens") => {
                AgentTurnEvent::Completed(self.stream.last_message.clone())
            }
            Some("aborted" | "interrupted") => AgentTurnEvent::Cancelled,
            _ => AgentTurnEvent::Failed,
        };
        self.finish(event);
        Ok(())
    }

    /// Report the terminal event of the active turn.
    fn finish(&mut self, event: AgentTurnEvent) {
        self.stream.events.push_back(event);
        self.active = None;
        self.native_turn = None;
        self.input = None;
    }

    /// Remove a prompt the Host left waiting, so it neither hangs nor runs with a later one.
    /// The inbox event that confirms the removal ends the turn.
    fn withdraw(&mut self, withdrawal: Withdrawal) {
        let Some(item) = self
            .input
            .as_mut()
            .and_then(|input| input.withdraw(withdrawal))
        else {
            return;
        };
        let request =
            json!({"request":{"sessionId":self.id,"itemId":item,"action":{"kind":"remove"}}});
        let api = self.runtime.api.clone();
        self.delegations.spawn(async move {
            // The Host refuses when a turn has just taken the prompt; that turn then ends it.
            let _ = api.call("session/updateQueue", request).await;
            Ok(Value::Null)
        });
    }
}

// `accepts_images` keeps its `false` default. The Host refuses pictures for a text-only model,
// which costs `start` the session, and the model catalog does not say which models those are.
#[async_trait::async_trait]
impl AgentSession for Session {
    fn validate_config_update(&self, config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        config::validate(config)?;
        // MCP servers are plugins of the Host process started for this session.
        if provider_native::acp_config::launched_servers(config) != self.mcp_servers.as_ref() {
            return Err(AgentSessionError::Rejected);
        }
        self.selection.validate_controls(config).map(|_| ())
    }

    fn control_settings(&self, config: &StoredAgentConfig) -> Option<Value> {
        let mut details = self.selection.details().ok()?;
        // A composed session exposes its identity, not choices that would replace its plugins.
        let mode = self.selection.runtime(&self.id).mode_id;
        details
            .modes
            .retain(|option| option["id"].as_str() == mode.as_deref());
        if let Some(value) = config
            .feature_values
            .as_ref()
            .and_then(|values| values.get(presets::PERMISSION))
            && let Some(feature) = details.features.first_mut()
        {
            feature["value"] = value.clone();
        }
        Some(json!({"availableModes":details.modes,"features":details.features}))
    }

    async fn account_usage(&self) -> Result<Value, AgentSessionError> {
        if self.closed {
            return Err(AgentSessionError::Unavailable);
        }
        super::quota::query(&self.runtime.api, &self.account).await
    }

    async fn prepare_account_usage(
        &self,
    ) -> Result<provider_core::ports::account_usage::PreparedUsage<'_>, AgentSessionError> {
        if self.closed {
            return Err(AgentSessionError::Unavailable);
        }
        super::quota::prepare(&self.runtime.api, &self.account).await
    }

    fn failure_diagnostic(&self) -> Option<provider_core::ports::diagnostics::Diagnostic> {
        self.runtime.diagnostics.failure()
    }

    fn failure_message(&self) -> Option<Cow<'_, str>> {
        self.runtime.diagnostics.message().map(Cow::Owned)
    }

    fn provider(&self) -> &'static str {
        PROVIDER
    }
    async fn runtime_info(&mut self) -> Result<StoredAgentRuntimeInfo, AgentSessionError> {
        Ok(self.selection.runtime(&self.id))
    }
    fn persistence(&self) -> Option<AgentPersistenceHandle> {
        Some(AgentPersistenceHandle {
            provider: PROVIDER.into(),
            session_id: self.id.clone(),
            native_handle: None,
            metadata: Some(BTreeMap::from([
                ("cwd".into(), json!(self.cwd)),
                ("transport".into(), json!("native-host")),
            ])),
        })
    }
    async fn start_turn(
        &mut self,
        text: &str,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        self.start(&AgentPrompt::text(text), config).await
    }
    async fn start_input(
        &mut self,
        prompt: &AgentPrompt,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        self.start(prompt, config).await
    }
    fn poll_turn(&mut self) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        if let Some(event) = self.stream.events.pop_front() {
            return Ok(Some(event));
        }
        while let Some(result) = self.delegations.try_join_next() {
            result.map_err(|_| AgentSessionError::Failed)??;
        }
        if !self.hydration.is_empty() {
            if let Some(result) = self.hydration.try_join_next() {
                self.consume(&result.map_err(|_| AgentSessionError::Failed)??)?;
                return Ok(self.stream.events.pop_front());
            }
            return Ok(None);
        }
        for _ in 0..128 {
            let Some(frame) = self.runtime.poll()? else {
                return Ok(None);
            };
            if super::content::has_images(&frame) {
                let api = self.runtime.api.clone();
                let id = self.id.clone();
                let images = self.images.clone();
                self.hydration
                    .spawn(async move { super::content::hydrate(frame, &api, &id, &images).await });
                return Ok(None);
            }
            self.consume(&frame)?;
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
        let pending = self
            .permissions
            .get(id)
            .ok_or(AgentSessionError::Rejected)?;
        let outcome = pending.resolve(response)?;
        self.runtime.api.call("$events/result",json!({"clientId":self.runtime.client_id,"eventId":pending.event_id,"outcome":outcome})).await?;
        self.permissions.remove(id);
        self.stream
            .events
            .push_back(AgentTurnEvent::PermissionResolved(id.into()));
        if response["behavior"] == "deny" && response["interrupt"] == true {
            self.runtime
                .api
                .call("session/cancel", json!({"request":{"sessionId":self.id}}))
                .await?;
        }
        Ok(())
    }
    async fn cancel_turn(&mut self, id: &str) -> Result<(), AgentSessionError> {
        if self.active.as_deref() != Some(id) {
            return Err(AgentSessionError::Rejected);
        }
        self.runtime
            .api
            .call("session/cancel", json!({"request":{"sessionId":self.id}}))
            .await?;
        Ok(())
    }
    async fn close(&mut self) -> Result<(), AgentSessionError> {
        if self.closed {
            return Ok(());
        }
        self.closed = true;
        self.delegations.abort_all();
        self.hydration.abort_all();
        self.runtime.close().await
    }
}
