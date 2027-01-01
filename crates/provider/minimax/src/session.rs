use std::borrow::Cow;
use std::collections::BTreeMap;
use std::time::Duration;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig, StoredAgentRuntimeInfo};
use serde_json::{Value, json};
use uuid::Uuid;

use super::file_changes::FileCalls;
use super::project_mcp::Approvals;
use super::{MiniMaxClient, PROVIDER, catalog, config, project_mcp, questions, quota};
use provider_core::ports::account_usage::{PreparedUsage, UsageIdentity};
use provider_core::ports::agent_session::{
    AgentSession, AgentSessionError, AgentSessionSpec, AgentTurnEvent,
};
use provider_core::ports::usage_ledger::{RequestUsage, UsageBoundary};
use provider_core::protocol::prompt::AgentPrompt;
use provider_native::acp_streaming::Stream;
use provider_native::usage::requests::MAX_SEGMENT_ID;
use provider_native::{
    acp_config::{self, text},
    acp_permissions, acp_session,
    acp_transport::Transport,
    diagnostics::Diagnostics,
    prompt_blocks,
};

/// One native ACP session with bounded control requests and a single active prompt.
#[derive(Debug)]
pub(super) struct Session {
    transport: Option<Transport>,
    diagnostics: Diagnostics,
    id: String,
    client: MiniMaxClient,
    spec: AgentSessionSpec,
    /// Only read quota for the native login observed throughout ACP startup.
    account: Option<UsageIdentity>,
    /// Last confirmed native configuration, including normalized workflow modes.
    pub(super) options: Value,
    capabilities: Value,
    supports_steer: bool,
    /// Approval of the workspace's MCP servers, listed ahead of a prompt.
    project_mcp: Approvals,
    active: Option<(String, String)>,
    stream: Stream,
    /// File-tool calls of the active prompt, for typed change rows.
    files: FileCalls,
    permissions: BTreeMap<String, acp_permissions::Pending>,
    /// Latest `ask_user` tool update of the active prompt, which labels the form that follows.
    asked: Option<Value>,
    /// The last prompt settled as cancelled, so the native Turn may still be ending.
    cancelled: bool,
    closed: bool,
}

/// Prompt submissions after a cancellation before a busy refusal fails the turn.
const ADMISSION_ATTEMPTS: u32 = 20;
/// Pause between prompt submissions refused while the cancelled Turn ends.
const ADMISSION_RETRY: Duration = Duration::from_millis(50);
/// Longest wait for a refusal before a silent submission counts as admitted.
const ADMISSION_WINDOW: Duration = Duration::from_secs(1);
/// Native refusal of a prompt while another Turn of the session is still running.
const BUSY_REFUSAL: &str = "Session already has an active Turn";
const STEER: &str = "mcode/session/steer";
/// Longest wait for the native command list, which follows the session response at once.
const COMMANDS_WINDOW: Duration = Duration::from_secs(1);

fn spawn_transport(
    client: &MiniMaxClient,
    spec: &AgentSessionSpec,
) -> Result<Transport, AgentSessionError> {
    let mut command = provider_native::sandbox::command(
        &client.program,
        spec.confinement.as_ref(),
        provider_native::sandbox::MINIMAX_STATE,
        &|name| client.environment.variable(name),
    )?;
    command.arg("acp").envs(client.environment.entries());
    provider_native::workspace::export(&mut command, spec.workspace_id.as_deref());
    if let Some(prompt) = &spec.config.system_prompt {
        command.arg("--append-system-prompt").arg(prompt);
    }
    Transport::spawn(command, &spec.cwd, client.deadline, PROVIDER)
}

/// Create or resume a native ACP writer; rejects foreign handles and unsupported settings.
/// Uses `client` launch settings and `spec`; `handle` selects native resume when present.
/// Returns the initialized session, or a launch, authentication or protocol error.
pub(super) async fn open(
    client: &MiniMaxClient,
    spec: &AgentSessionSpec,
    handle: Option<&AgentPersistenceHandle>,
) -> Result<Session, AgentSessionError> {
    config::validate_spec(spec)?;
    if handle.is_some_and(|handle| !acp_session::resumable(handle, PROVIDER, &spec.cwd)) {
        return Err(AgentSessionError::Rejected);
    }
    let account = quota::login_key(client).await;
    let mut transport = spawn_transport(client, spec)?;
    let acp_session::Opened {
        capabilities,
        initialize_meta,
        result,
        id,
    } = acp_session::open(
        &mut transport,
        json!({"elicitation":{"form":{}}}),
        spec,
        handle,
    )
    .await?;
    let observed = quota::login_key(client).await;
    let diagnostics = transport.diagnostics.clone();
    let mut session = Session {
        transport: Some(transport),
        diagnostics,
        id,
        client: client.clone(),
        spec: spec.clone(),
        account: account.filter(|identity| Some(identity) == observed.as_ref()),
        options: config::state(&result, None)?,
        capabilities,
        supports_steer: initialize_meta["minimax-code/extensions"]["methods"]
            .as_array()
            .is_some_and(|methods| methods.iter().any(|method| method == STEER)),
        project_mcp: Approvals::new(&initialize_meta),
        active: None,
        stream: Stream::new(client.images.clone()),
        files: FileCalls::default(),
        permissions: BTreeMap::new(),
        asked: None,
        cancelled: false,
        closed: false,
    };
    if let Err(error) = session.apply(&spec.config, handle.is_none()).await {
        let _ = session.close().await;
        return Err(error);
    }
    Ok(session)
}

impl Session {
    /// Verify advertised models in this disposable discovery session without running prompts.
    /// Returns confirmed model controls; rejects transport failures instead of hiding them.
    pub(super) async fn discover(
        &mut self,
    ) -> Result<provider_core::protocol::provider::Details, AgentSessionError> {
        let initial = self.options.clone();
        let advertised = match acp_config::option(&initial, "model") {
            Some(native) => acp_config::choices(native)?,
            None => Vec::new(),
        };
        let mut probes = Vec::with_capacity(advertised.len());
        for choice in advertised {
            let accepted = self.probe(text(choice, "value")?).await?;
            probes.push(catalog::Probe {
                choice: choice.clone(),
                accepted,
                efforts: accepted
                    .then(|| acp_config::option(&self.options, "thought_level").cloned())
                    .flatten(),
            });
            // Configuration notifications belong to this disposable session. Drain them
            // between probes so a large catalog cannot fill the transport's bounded queue.
            while let Some(message) = self.transport()?.poll()? {
                self.consume(&message)?;
            }
            self.stream.events.clear();
        }
        config::details(&initial, &probes, &self.client.outcomes)
    }

    /// Report this disposable session's features without running prompts.
    ///
    /// The thinking toggle needs the other variant of the selected model; when nothing has
    /// selected that variant yet, this selects it to learn whether the native agent accepts it.
    /// A probe that fails leaves the variant unknown and the toggle offered.
    ///
    /// # Errors
    ///
    /// Returns `AgentSessionError::Failed` for a malformed native catalog.
    pub(super) async fn draft_features(&mut self) -> Result<Vec<Value>, AgentSessionError> {
        let initial = self.options.clone();
        let alternate = match acp_config::option(&initial, "model") {
            Some(native) => catalog::alternate(native)?,
            None => None,
        };
        if let Some(value) =
            alternate.filter(|value| self.client.outcomes.accepted(value).is_none())
        {
            // The features below describe the state before the probe, so its failure only
            // leaves the outcome unrecorded.
            let _ = self.probe(value).await;
        }
        config::features(&initial, &self.client.outcomes, &self.spec.config)
    }

    /// Select the native model `value` alone; `false` when the native agent refuses it.
    async fn probe(&mut self, value: &str) -> Result<bool, AgentSessionError> {
        let selected = StoredAgentConfig {
            model: Some(value.to_owned()),
            ..StoredAgentConfig::default()
        };
        match self.apply(&selected, false).await {
            Ok(()) => Ok(true),
            Err(AgentSessionError::Rejected) => Ok(false),
            Err(error) => Err(error),
        }
    }

    fn transport(&mut self) -> Result<&mut Transport, AgentSessionError> {
        self.transport.as_mut().ok_or(AgentSessionError::Failed)
    }

    async fn reconnect(&mut self) -> Result<(), AgentSessionError> {
        if !self.capabilities["sessionCapabilities"]["resume"].is_object() {
            return Err(AgentSessionError::Rejected);
        }
        let account = quota::login_key(&self.client).await;
        let mut transport = spawn_transport(&self.client, &self.spec)?;
        self.diagnostics = transport.diagnostics.clone();
        let handle = acp_session::persistence(PROVIDER, &self.id, &self.spec.cwd);
        let acp_session::Opened {
            capabilities,
            initialize_meta,
            result,
            ..
        } = acp_session::open(
            &mut transport,
            json!({"elicitation":{"form":{}}}),
            &self.spec,
            Some(&handle),
        )
        .await?;
        let observed = quota::login_key(&self.client).await;
        self.account = account.filter(|identity| Some(identity) == observed.as_ref());
        self.options = config::state(&result, None)?;
        self.capabilities = capabilities;
        self.supports_steer = initialize_meta["minimax-code/extensions"]["methods"]
            .as_array()
            .is_some_and(|methods| methods.iter().any(|method| method == STEER));
        self.project_mcp = self.project_mcp.reconnected(&initialize_meta);
        self.cancelled = false;
        self.transport = Some(transport);
        Ok(())
    }

    /// Apply `config` to the native session as [`config::apply`] does.
    async fn apply(
        &mut self,
        config: &StoredAgentConfig,
        apply_defaults: bool,
    ) -> Result<(), AgentSessionError> {
        let transport = self.transport.as_mut().ok_or(AgentSessionError::Failed)?;
        let native = config::Native {
            transport,
            id: &self.id,
            options: &mut self.options,
            outcomes: &self.client.outcomes,
        };
        config::apply(native, config, apply_defaults).await
    }

    async fn start(
        &mut self,
        prompt: &AgentPrompt,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        if self.closed
            || self.active.is_some()
            || !self.permissions.is_empty()
            || config.mcp_servers != self.spec.config.mcp_servers
            || prompt.output_schema.is_some()
            || (!prompt.images.is_empty() && !self.accepts_images())
            || config.system_prompt != self.spec.config.system_prompt
        {
            return Err(AgentSessionError::Rejected);
        }
        let blocks = prompt.blocks()?;
        let sources = prompt
            .images
            .iter()
            .map(|image| {
                self.client
                    .images
                    .source(&json!({"data":image.data,"mimeType":image.mime_type}))
                    .map(Cow::into_owned)
            })
            .collect::<Result<Vec<_>, _>>()?;
        self.diagnostics.clear();
        if self.transport.is_none() {
            self.reconnect().await?;
        }
        self.apply(config, false).await?;
        let user_text = prompt_blocks::text(&blocks);
        let turn = Uuid::new_v4().to_string();
        let params = json!({"sessionId":self.id,"prompt":blocks});
        let (rpc_id, first) = if std::mem::take(&mut self.cancelled) {
            self.admit(&params).await?
        } else {
            self.list_mcp().await?;
            (
                self.transport()?.begin("session/prompt", params).await?,
                None,
            )
        };
        self.stream.begin(turn.clone());
        self.stream.events.push_back(user_message(
            &turn,
            format!("native:{turn}:user"),
            &user_text,
            prompt.client_message_id.as_deref(),
            &sources,
        ));
        self.active = Some((turn.clone(), rpc_id));
        self.stream
            .events
            .push_back(AgentTurnEvent::RuntimeInfo(config::runtime(
                &self.id,
                &self.options,
            )));
        if let Some(message) = first {
            self.consume(&message)?;
        }
        Ok(turn)
    }

    /// Ask the agent which workspace MCP servers await approval, once per `.mcp.json` state.
    ///
    /// The command is queued ahead of the prompt that follows and [`Self::consume`] takes its
    /// answer. Awaiting it here could exceed the control deadline and close the session: the
    /// agent first lets background work of the previous Turn end, for up to ten minutes.
    ///
    /// # Errors
    ///
    /// Returns transport failures and invalid session state updates.
    async fn list_mcp(&mut self) -> Result<(), AgentSessionError> {
        let Some(stamp) = self.project_mcp.unlisted(&self.spec.cwd).await else {
            return Ok(());
        };
        let deadline = tokio::time::Instant::now() + COMMANDS_WINDOW;
        while self.project_mcp.offered().is_none() {
            match tokio::time::timeout_at(deadline, self.transport()?.receive()).await {
                Ok(message) => self.consume(&message?)?,
                Err(_) => self.project_mcp.stop_waiting(),
            }
        }
        // An unknown command would start inference, so only an advertised one is sent.
        if self.project_mcp.offered() == Some(true) {
            let params = project_mcp::prompt(&self.id);
            let id = self.transport()?.begin("session/prompt", params).await?;
            self.project_mcp.submitted(id, stamp);
        }
        Ok(())
    }

    /// Report what the listing answered by `message` says about the active turn's servers.
    /// Returns false when `message` answers another request.
    fn settle_mcp(&mut self, message: &Value) -> bool {
        let Some(listing) = self.project_mcp.settle(message) else {
            return false;
        };
        if let Some((turn, _)) = &self.active
            && let Some(item) = listing.notice()
        {
            let key = format!("native:{turn}:mcp-approval");
            self.stream.events.push_back(timeline(turn, key, item));
        }
        true
    }

    /// A failed exchange leaves admission uncertain. Close the writer before any later input.
    async fn send_steer(&mut self, prompt: &AgentPrompt) -> Result<(), AgentSessionError> {
        let mut params = json!({"sessionId":self.id,"text":prompt.text});
        // mcode applies JavaScript String.trim() to this idempotency key. Let it generate
        // a key if trimming could merge distinct host IDs or leave an empty string.
        if let Some(id) = prompt.client_message_id.as_deref()
            && id.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}') == id
        {
            params["clientRequestId"] = json!(id);
        }
        let id = self.transport()?.begin(STEER, params).await?;
        let deadline = self.transport()?.control_deadline();
        let reply = tokio::time::timeout(deadline, self.confirm_steer(&id)).await;
        let result = self
            .diagnostics
            .settle(reply, STEER, &[AgentSessionError::Rejected]);
        if result == Err(AgentSessionError::Failed) {
            self.closed = true;
            if let Some(mut transport) = self.transport.take() {
                let _ = transport.close().await;
            }
        }
        result
    }

    /// Keep polling the original prompt, including permission callbacks, until this RPC replies.
    /// A transport control request would reject those callbacks and buffer the stream.
    async fn confirm_steer(&mut self, id: &str) -> Result<(), AgentSessionError> {
        loop {
            let frame = self.transport()?.receive().await?;
            if frame.get("method").is_some() || frame["id"] != id {
                self.consume(&frame)
                    .map_err(|_| AgentSessionError::Failed)?;
                continue;
            }
            if let Some(error) = frame.get("error") {
                if frame.get("result").is_none() && steer_refused(error) {
                    return Err(AgentSessionError::Rejected);
                }
                self.diagnostics.observe_native(error, "rpc", STEER);
                return Err(AgentSessionError::Failed);
            }
            let result = &frame["result"];
            // The native turn ID belongs to mcode. Ait identifies this prompt by a local UUID.
            if result["mode"] != "steered" || text(result, "turnId")?.trim().is_empty() {
                return Err(AgentSessionError::Failed);
            }
            return Ok(());
        }
    }

    /// Submit a prompt after a cancelled one; resubmits while the native Turn is still ending.
    ///
    /// `MiniMax` Code answers `session/cancel` before its Turn has ended and refuses prompts until
    /// it has, without any notification marking the end. The last refusal is kept so that it
    /// settles the turn as failed.
    ///
    /// # Returns
    ///
    /// The request ID of the admitted submission and its first frame, which the caller consumes
    /// once the turn is active.
    ///
    /// # Errors
    ///
    /// Returns transport failures.
    async fn admit(
        &mut self,
        params: &Value,
    ) -> Result<(String, Option<Value>), AgentSessionError> {
        let mut attempt = 1;
        loop {
            let id = self
                .transport()?
                .begin("session/prompt", params.clone())
                .await?;
            let first = self.first_frame().await?;
            let refused = first.as_ref().is_some_and(|message| {
                message["id"] == *id
                    && message["error"]["message"]
                        .as_str()
                        .is_some_and(|text| text.contains(BUSY_REFUSAL))
            });
            if !refused || attempt == ADMISSION_ATTEMPTS {
                return Ok((id, first));
            }
            attempt += 1;
            tokio::time::sleep(ADMISSION_RETRY).await;
        }
    }

    /// Wait up to [`ADMISSION_WINDOW`] for the first frame that only a submitted prompt produces:
    /// its response, a callback, or turn content.
    ///
    /// Session state updates, such as usage the cancelled Turn reports late, are consumed as they
    /// arrive since they cannot tell which Turn is running.
    ///
    /// # Errors
    ///
    /// Returns transport failures and invalid session state updates.
    async fn first_frame(&mut self) -> Result<Option<Value>, AgentSessionError> {
        let deadline = tokio::time::Instant::now() + ADMISSION_WINDOW;
        loop {
            let Ok(message) = tokio::time::timeout_at(deadline, self.transport()?.receive()).await
            else {
                return Ok(None);
            };
            let message = message?;
            let turn_content = matches!(
                message["params"]["update"]["sessionUpdate"].as_str(),
                Some(
                    "agent_message_chunk"
                        | "agent_thought_chunk"
                        | "tool_call"
                        | "tool_call_update"
                        | "plan"
                        | "compaction_update"
                )
            );
            if message["method"] != "session/update" || turn_content {
                return Ok(Some(message));
            }
            self.consume(&message)?;
        }
    }

    /// Withdraw pending permissions, then ask the agent to cancel the running prompt.
    async fn cancel_prompt(&mut self) -> Result<(), AgentSessionError> {
        let transport = self.transport.as_mut().ok_or(AgentSessionError::Failed)?;
        acp_session::cancel(
            transport,
            &self.id,
            &mut self.permissions,
            &mut self.stream.events,
        )
        .await
    }

    fn consume(&mut self, message: &Value) -> Result<(), AgentSessionError> {
        if self.stream.events.len() >= 4096 {
            return Err(AgentSessionError::Failed);
        }
        match message["method"].as_str() {
            Some("session/update") => {
                if message["params"]["sessionId"] != self.id {
                    return Err(AgentSessionError::Failed);
                }
                let update = &message["params"]["update"];
                if self.project_mcp.observe(update) {
                    return Ok(());
                }
                if update["sessionUpdate"] == "config_option_update" {
                    self.options = config::state(update, Some(&self.options))?;
                    self.stream
                        .events
                        .push_back(AgentTurnEvent::RuntimeInfo(config::runtime(
                            &self.id,
                            &self.options,
                        )));
                } else if update["sessionUpdate"] == "current_mode_update" {
                    config::update_mode(&mut self.options, text(update, "currentModeId")?)?;
                    self.stream
                        .events
                        .push_back(AgentTurnEvent::RuntimeInfo(config::runtime(
                            &self.id,
                            &self.options,
                        )));
                } else if self.active.is_some() {
                    if update["rawInput"]["steps"].is_array() {
                        self.asked = Some(update.clone());
                    }
                    let first = self.stream.events.len();
                    self.stream.update(update)?;
                    self.files.enrich(update, &mut self.stream.events, first);
                }
            }
            Some(method @ ("session/request_permission" | "elicitation/create")) => {
                let asked = self.asked.as_ref();
                let request = acp_permissions::admit(
                    message,
                    &self.id,
                    self.active.is_some(),
                    &mut self.permissions,
                    |message| {
                        if method != "elicitation/create" {
                            return acp_permissions::capture(message, PROVIDER);
                        }
                        let mut pending = acp_permissions::form(message, PROVIDER)?;
                        questions::project(&mut pending, message, asked);
                        Ok(pending)
                    },
                )?;
                self.stream
                    .events
                    .push_back(AgentTurnEvent::PermissionRequested(request));
            }
            None => {
                if self.settle_mcp(message) {
                    return Ok(());
                }
                let (turn, id) = self.active.as_ref().ok_or(AgentSessionError::Failed)?;
                if message["id"] != *id {
                    return Err(AgentSessionError::Failed);
                }
                let event = self
                    .stream
                    .settle(message, &mut self.permissions, &self.diagnostics);
                if let Some(usage) = message["result"].get("usage") {
                    let usage = provider_core::protocol::usage::AgentUsage {
                        input_tokens: usage["inputTokens"].as_u64(),
                        output_tokens: usage["outputTokens"].as_u64(),
                        cached_input_tokens: usage["cachedReadTokens"].as_u64(),
                        ..Default::default()
                    };
                    if !usage.is_valid() {
                        return Err(AgentSessionError::Failed);
                    }
                    self.stream.events.push_back(AgentTurnEvent::Usage(usage));
                    if let Some(request) = turn_request(turn, &message["result"]["usage"]) {
                        self.stream
                            .events
                            .push_back(AgentTurnEvent::RequestUsage(request));
                    }
                }
                self.cancelled = event == AgentTurnEvent::Cancelled;
                self.stream.events.push_back(event);
                self.active = None;
                self.asked = None;
                self.files.clear();
            }
            Some(_) if message.get("id").is_some() => return Err(AgentSessionError::Failed),
            Some(_) => {}
        }
        Ok(())
    }
}

/// Only a definite refusal may fall back to the Host's durable queue. `MiniMax` also uses
/// invalid params for a mismatched turn *after* delivery, so the code alone is insufficient.
fn steer_refused(error: &Value) -> bool {
    match error["code"].as_i64() {
        Some(-32601) => true,
        Some(-32602) => error["message"].as_str().is_some_and(|message| {
            message.contains("Steering requires an admitted, active ACP prompt Turn")
                || message.contains("Turn changed before steering was admitted")
        }),
        Some(-32603) => error["data"]["code"] == "local_session_busy",
        _ => false,
    }
}

fn user_message(
    turn: &str,
    key: String,
    text: &str,
    client_id: Option<&str>,
    sources: &[String],
) -> AgentTurnEvent {
    let mut item = json!({"type":"user_message","messageId":key,"text":text});
    if !sources.is_empty() {
        item["imageSources"] = json!(sources);
    }
    if let Some(id) = client_id {
        item["clientMessageId"] = json!(id);
    }
    timeline(turn, key, item)
}

/// Timeline event that adds `item` to `turn` now.
fn timeline(turn: &str, key: String, item: Value) -> AgentTurnEvent {
    AgentTurnEvent::Timeline(provider_core::protocol::timeline::NativeItem {
        key,
        turn_id: Some(turn.to_owned()),
        timestamp: chrono::Utc::now().to_rfc3339(),
        item,
    })
}

/// Ledger segment for the whole-turn `usage` of a prompt result, or `None` when it is all zero.
///
/// The provider reports one total per turn, so the segment is a `Turn` boundary; it is complete only
/// when both input and output counts were present.
pub(super) fn turn_request(turn: &str, usage: &Value) -> Option<RequestUsage> {
    let input = usage["inputTokens"].as_u64();
    let output = usage["outputTokens"].as_u64();
    let request = RequestUsage {
        metrics: provider_core::ports::usage_ledger::RequestMetrics {
            input_known: input.is_some(),
            output_known: output.is_some(),
            cache: provider_core::ports::usage_ledger::CacheCoverage {
                read: usage["cachedReadTokens"].is_u64(),
                write: usage["cachedWriteTokens"].is_u64(),
            },
            ..provider_core::ports::usage_ledger::RequestMetrics::default()
        },
        segment_id: format!("minimax:{turn}"),
        parent: None,
        model: None,
        boundary: UsageBoundary::Turn,
        input_tokens: input.unwrap_or_default(),
        output_tokens: output.unwrap_or_default(),
        cache_read_tokens: usage["cachedReadTokens"].as_u64().unwrap_or_default(),
        cache_write_tokens: usage["cachedWriteTokens"].as_u64().unwrap_or_default(),
        cache_write_1h_tokens: None,
        reasoning_tokens: None,
        cost_usd_reported: None,
        complete: input.is_some() && output.is_some(),
    };
    let empty = request.input_tokens == 0
        && request.output_tokens == 0
        && request.cache_read_tokens == 0
        && request.cache_write_tokens == 0;
    if empty {
        return None;
    }
    if request.segment_id.len() > MAX_SEGMENT_ID || !request.is_valid() {
        tracing::warn!(provider = "minimax", turn = %turn, "dropped invalid request usage");
        return None;
    }
    Some(request)
}

#[async_trait::async_trait]
impl AgentSession for Session {
    async fn prepare_account_usage(&self) -> Result<PreparedUsage<'_>, AgentSessionError> {
        let expected = self
            .account
            .as_ref()
            .ok_or(AgentSessionError::Unavailable)?;
        let prepared = quota::prepare(&self.client, None, Some(&self.spec)).await?;
        if prepared.identity.as_ref() != Some(expected) {
            return Err(AgentSessionError::Unavailable);
        }
        Ok(prepared)
    }

    async fn account_usage(&self) -> Result<Value, AgentSessionError> {
        self.prepare_account_usage().await?.report.await
    }

    fn reports_token_usage(&self) -> bool {
        true
    }

    fn validate_config_update(&self, config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        config::validate(config)?;
        if config.system_prompt != self.spec.config.system_prompt
            || config.mcp_servers != self.spec.config.mcp_servers
        {
            return Err(AgentSessionError::Rejected);
        }
        Ok(())
    }

    fn control_settings(&self, config: &StoredAgentConfig) -> Option<Value> {
        let mut settings = config::settings(&self.options, &self.client.outcomes, config);
        settings["capabilities"]["supportsSteer"] = json!(self.supports_steer);
        Some(settings)
    }

    fn failure_diagnostic(&self) -> Option<provider_core::ports::diagnostics::Diagnostic> {
        self.diagnostics.failure()
    }

    fn failure_message(&self) -> Option<Cow<'_, str>> {
        self.diagnostics.message().map(Cow::Owned)
    }

    fn provider(&self) -> &'static str {
        PROVIDER
    }

    async fn runtime_info(&mut self) -> Result<StoredAgentRuntimeInfo, AgentSessionError> {
        Ok(config::runtime(&self.id, &self.options))
    }

    fn persistence(&self) -> Option<AgentPersistenceHandle> {
        Some(acp_session::persistence(PROVIDER, &self.id, &self.spec.cwd))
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

    async fn steer_turn(&mut self, turn_id: &str, text: &str) -> Result<(), AgentSessionError> {
        self.steer_input(turn_id, &AgentPrompt::text(text)).await
    }

    async fn steer_input(
        &mut self,
        turn_id: &str,
        prompt: &AgentPrompt,
    ) -> Result<(), AgentSessionError> {
        if self.closed
            || !self.supports_steer
            || self.active.as_ref().is_none_or(|(turn, _)| turn != turn_id)
            || !self.permissions.is_empty()
            || !prompt.images.is_empty()
            || !prompt.attachments.is_empty()
            || prompt.output_schema.is_some()
            || prompt.text.starts_with('/')
        {
            return Err(AgentSessionError::Rejected);
        }
        prompt.validate()?;
        self.send_steer(prompt).await?;

        self.stream.flush();
        let event = user_message(
            turn_id,
            format!("native:{turn_id}:steer:{}", Uuid::new_v4()),
            &prompt.text,
            prompt.client_message_id.as_deref(),
            &[],
        );
        // The original prompt can settle before the steer response. Its terminal event must
        // still be the last event the Host sees for this turn.
        if self.active.is_some() {
            self.stream.events.push_back(event);
        } else {
            let terminal = self
                .stream
                .events
                .iter()
                .rposition(|event| {
                    matches!(
                        event,
                        AgentTurnEvent::Completed(_)
                            | AgentTurnEvent::Failed
                            | AgentTurnEvent::Cancelled
                    )
                })
                .ok_or(AgentSessionError::Failed)?;
            self.stream.events.insert(terminal, event);
        }
        Ok(())
    }

    async fn cancel_turn(&mut self, turn_id: &str) -> Result<(), AgentSessionError> {
        if self.closed || self.active.as_ref().is_none_or(|(turn, _)| turn != turn_id) {
            return Err(AgentSessionError::Rejected);
        }
        self.cancel_prompt().await?;
        let deadline = self.transport()?.control_deadline();
        let result = tokio::time::timeout(deadline, async {
            // The agent answers a queued listing as cancelled too; a later prompt must not see it.
            while self.active.is_some() || self.project_mcp.awaiting() {
                let message = self.transport()?.receive().await?;
                self.consume(&message)?;
                // Requests raced with the cancellation must not block the agent's settlement.
                let transport = self.transport.as_mut().ok_or(AgentSessionError::Failed)?;
                acp_session::withdraw(transport, &mut self.permissions, &mut self.stream.events)
                    .await?;
            }
            Ok(())
        })
        .await
        .unwrap_or(Err(AgentSessionError::Failed));
        if result.is_err() {
            self.closed = true;
            if let Some(mut transport) = self.transport.take() {
                let _ = transport.close().await;
            }
        }
        result
    }

    fn poll_turn(&mut self) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        if let Some(event) = self.stream.events.pop_front() {
            return Ok(Some(event));
        }
        for _ in 0..128 {
            let Some(transport) = self.transport.as_mut() else {
                return Ok(None);
            };
            let Some(message) = transport.poll()? else {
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
        let native = self
            .permissions
            .get(id)
            .map(|pending| questions::answer(pending, response))
            .transpose()?
            .flatten();
        let transport = self.transport.as_mut().ok_or(AgentSessionError::Rejected)?;
        acp_session::respond(
            transport,
            &mut self.permissions,
            &mut self.stream.events,
            id,
            native.as_ref().unwrap_or(response),
        )
        .await?;
        if response["behavior"] == "deny" && response["interrupt"] == true {
            self.cancel_prompt().await?;
        }
        Ok(())
    }

    async fn release_idle(&mut self) -> Result<(), AgentSessionError> {
        if self.closed
            || self.active.is_some()
            || !self.permissions.is_empty()
            || !self.stream.events.is_empty()
            || self.project_mcp.awaiting()
            || !self.capabilities["sessionCapabilities"]["resume"].is_object()
        {
            return Ok(());
        }
        let Some(mut transport) = self.transport.take() else {
            return Ok(());
        };
        self.cancelled = false;
        self.asked = None;
        self.files.clear();
        let closed = acp_session::close(&mut transport, &self.id, &self.capabilities).await;
        if closed.is_err() {
            self.diagnostics.clear();
        }
        closed
    }

    async fn close(&mut self) -> Result<(), AgentSessionError> {
        if self.closed {
            return Ok(());
        }
        self.closed = true;
        if let Some(mut transport) = self.transport.take() {
            return acp_session::close(&mut transport, &self.id, &self.capabilities).await;
        }
        Ok(())
    }
}
