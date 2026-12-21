//! Native controls serialized with turns and configuration updates.

use serde_json::{Value, json};

use super::{ErrorCode, ExecutionState, decode, only};
use crate::ports::usage_ledger::{StatisticsQuery, StatisticsScope, UsageLedgerError, UsageQuery};
use crate::protocol::agent_execution::SESSION_CONFIG_FIELDS;
use crate::protocol::controls::{
    CommandsRequest, PermissionRequest, RewindRequest, SubagentGuideRequest, SubagentRequest,
    SubagentStopRequest,
};
use crate::protocol::timeline::{FetchRequest, Projection};
use crate::service::agent_execution::operation::Operation;
use crate::service::agent_manager::native_sessions::canonical;
use crate::service::agent_runtime::PARENT_AGENT_ID_LABEL;
use crate::service::presets::Request as Preset;
use crate::service::provider_catalog::Query;
use model::rpc::encode;
use provider_core::ports::agent_session::AgentSessionSpec;
use provider_core::protocol::agent_config::ConfigPatch;

/// Longest summary range a `provider.usage.ledger` request may cover: 400 days in milliseconds.
const MAX_LEDGER_RANGE_MS: i64 = 400 * 24 * 60 * 60 * 1000;

pub(super) struct DeferredControl {
    pub(super) receipt: provider_core::ports::controls::ChildControlReceipt,
    pub(super) parent_agent_id: String,
    pub(super) child_agent_id: String,
}

impl ExecutionState {
    pub(super) fn start_child_control(
        &mut self,
        method: Operation,
        params: Value,
    ) -> Result<DeferredControl, ErrorCode> {
        let (parent, child, dispatched) = match method {
            Operation::ChildGuide => {
                let request: SubagentGuideRequest = decode(params)?;
                let parent = self.resolve(&request.parent_agent_id)?;
                self.active_workspace(&parent)?;
                let child = self.resolve(&request.child_agent_id)?;
                let dispatched = self
                    .manager
                    .guide_child(&parent, &child, &request.message, request.expected_revision)
                    .map_err(map_child_control)?;
                (parent, child, dispatched)
            }
            Operation::ChildStop => {
                let request: SubagentStopRequest = decode(params)?;
                let parent = self.resolve(&request.parent_agent_id)?;
                self.active_workspace(&parent)?;
                let child = self.resolve(&request.child_agent_id)?;
                let dispatched = self
                    .manager
                    .stop_child(&parent, &child, request.expected_revision)
                    .map_err(map_child_control)?;
                (parent, child, dispatched)
            }
            _ => return Err(ErrorCode::MethodNotFound),
        };
        Ok(DeferredControl {
            receipt: dispatched.receipt,
            parent_agent_id: parent,
            child_agent_id: child,
        })
    }

    pub(super) async fn unified_subagents(&self, params: Value) -> Result<Value, ErrorCode> {
        only(&params, &["parentAgentId", "subagentId"])?;
        let parent = self.resolve_field(&params, "parentAgentId")?;
        let record = self.record(&parent)?;
        let root = record
            .observation
            .as_ref()
            .map_or(parent.as_str(), |source| source.root_agent_id.as_str());
        // Providers without child discovery can still have Ait-managed descendants.
        if self
            .registry
            .get(root)
            .map_err(|_| ErrorCode::AgentIo)?
            .is_some_and(|record| record.persistence.is_some() && record.archived_at.is_none())
        {
            let _ = self.manager.subagents(root).await;
        }
        if let Some(native) = params.get("subagentId") {
            let native = native.as_str().ok_or(ErrorCode::InvalidMessage)?;
            let id = self
                .manager
                .timeline()
                .ok_or(ErrorCode::UnsupportedCapability)?
                .subagent_agent(root, native)?
                .ok_or(ErrorCode::AgentNotFound)?;
            let record = self.record(&id)?;
            if record.internal
                || record
                    .observation
                    .as_ref()
                    .is_some_and(|source| !source.ready)
            {
                return Err(ErrorCode::AgentNotFound);
            }
            return Ok(
                json!({"parentAgentId":parent,"agents":[self.project(&record)?],"error":null}),
            );
        }
        let agents = self
            .registry
            .list()
            .map_err(|_| ErrorCode::AgentIo)?
            .iter()
            .filter(|record| !record.internal && record.archived_at.is_none())
            .filter(|record| {
                record.observation.as_ref().map_or_else(
                    || {
                        record
                            .labels
                            .get(PARENT_AGENT_ID_LABEL)
                            .is_some_and(|id| id == &parent)
                    },
                    |source| source.ready && source.parent_agent_id == parent,
                )
            })
            .map(|record| self.project(record))
            .collect::<Result<Vec<_>, _>>()?;
        crate::rpc::timeline::bounded(json!({"parentAgentId":parent,"agents":agents,"error":null}))
            .map_err(Into::into)
    }

    pub(super) async fn model_connections(&self, mut params: Value) -> Result<Value, ErrorCode> {
        only(&params, &["provider", "action"])?;
        let action = params["action"].take();
        let provider = params["provider"]
            .as_str()
            .ok_or(ErrorCode::InvalidMessage)?;
        self.manager
            .model_connections(provider, action)
            .await
            .map_err(Into::into)
    }

    pub(super) async fn diagnostic(&self, params: Value) -> Result<Value, ErrorCode> {
        only(&params, &["provider"])?;
        let provider = params["provider"]
            .as_str()
            .ok_or(ErrorCode::InvalidMessage)?;
        self.manager.diagnostic(provider).await.map_err(Into::into)
    }

    /// The MCP servers a `provider` session in `cwd` would load (`provider.mcp.list.request`).
    pub(super) async fn mcp_servers(&self, params: Value) -> Result<Value, ErrorCode> {
        only(&params, &["provider", "cwd"])?;
        let provider = params["provider"]
            .as_str()
            .ok_or(ErrorCode::InvalidMessage)?;
        let cwd = params["cwd"].as_str().ok_or(ErrorCode::InvalidMessage)?;
        let spec = AgentSessionSpec {
            provider: provider.to_owned(),
            cwd: canonical(cwd)?,
            config: domain::agent_runtime::StoredAgentConfig::default(),
            confinement: None,
            prompt_suggestions: false,
            workspace_id: None,
        };
        let servers = self.manager.mcp_servers(&spec).await?;
        crate::rpc::timeline::bounded(json!({"provider":provider,"servers":servers,"error":null}))
            .map_err(Into::into)
    }

    /// One editor over two stores: route each preset request to its owning backend.
    /// Read the Provider catalog without holding the worker for discovery it does not need.
    pub(super) async fn read_providers(
        &self,
        query: Query,
        params: Value,
    ) -> Result<Value, ErrorCode> {
        self.manager
            .read_providers(query, params)
            .await
            .map_err(Into::into)
    }

    pub(super) async fn presets(
        &self,
        request: Preset,
        params: &Value,
    ) -> Result<Value, ErrorCode> {
        let provider = params["provider"]
            .as_str()
            .filter(|provider| crate::service::presets::valid_provider(provider))
            .ok_or(ErrorCode::InvalidMessage)?;
        self.manager
            .presets(request, provider, params)
            .await
            .map_err(Into::into)
    }

    pub(super) async fn usage(&mut self, params: Value) -> Result<Value, ErrorCode> {
        only(&params, &["agentId", "providerId", "forceRefresh"])?;
        let agent = match params.get("agentId") {
            None => None,
            Some(value) => Some(self.resolve(value.as_str().ok_or(ErrorCode::InvalidMessage)?)?),
        };
        let force = match params.get("forceRefresh") {
            None => false,
            Some(value) => value.as_bool().ok_or(ErrorCode::InvalidMessage)?,
        };
        let provider = match params.get("providerId") {
            None => None,
            Some(value) => Some(
                value
                    .as_str()
                    .filter(|id| !id.is_empty() && id.len() <= 256)
                    .ok_or(ErrorCode::InvalidMessage)?,
            ),
        };
        self.manager
            .usage(agent.as_deref(), provider, force)
            .await
            .map_err(Into::into)
    }

    /// Read one target's account quota without substituting the host login for a live session.
    pub(super) async fn usage_get(&self, params: Value) -> Result<Value, ErrorCode> {
        only(&params, &["providerId", "model", "cwd", "agentId"])?;
        for key in ["providerId", "model", "cwd", "agentId"] {
            if let Some(value) = params.get(key)
                && !value.as_str().is_some_and(|value| {
                    !value.trim().is_empty()
                        && value.len() <= 4096
                        && !value.chars().any(char::is_control)
                })
            {
                return Err(ErrorCode::InvalidMessage);
            }
        }
        let provider = params["providerId"]
            .as_str()
            .ok_or(ErrorCode::InvalidMessage)?;
        let agent = params["agentId"]
            .as_str()
            .map(|id| self.resolve(id))
            .transpose()?;
        if let Some(id) = &agent {
            self.active_workspace(id)?;
        }
        self.manager
            .usage_for_delegation(
                provider,
                params["model"].as_str(),
                params["cwd"].as_str(),
                agent.as_deref(),
            )
            .await
            .map_err(Into::into)
    }

    /// Read the retained foreground usage of the Agent selected by `params`.
    /// # Errors
    /// Rejects invalid scopes, unknown Agents and unavailable ledgers.
    pub(super) async fn statistics(&self, params: Value) -> Result<Value, ErrorCode> {
        let mut query: StatisticsQuery = decode(params)?;
        if query.turn_id.as_ref().is_some_and(|turn| {
            query.scope != StatisticsScope::Latest || turn.is_empty() || turn.len() > 512
        }) {
            return Err(ErrorCode::InvalidMessage);
        }
        query.agent_id = self.resolve_for(Operation::Statistics, &query.agent_id)?;
        let statistics = self.manager.statistics(query).await.map_err(map_ledger)?;
        encode(statistics, ErrorCode::AgentIo)
    }

    /// Summarize this host's usage ledger for a validated `provider.usage.ledger` request.
    /// # Errors
    /// Rejects malformed or out-of-bounds queries as invalid; maps ledger read failures.
    pub(super) async fn usage_ledger(&self, params: Value) -> Result<Value, ErrorCode> {
        let query: UsageQuery = decode(params)?;
        if !is_valid_ledger_query(&query) {
            return Err(ErrorCode::InvalidMessage);
        }
        let summary = self
            .manager
            .usage_ledger_summary(query)
            .await
            .map_err(map_ledger)?;
        encode(summary, ErrorCode::AgentIo)
    }

    pub(super) async fn rewind(&mut self, params: Value) -> Result<Value, ErrorCode> {
        let request: RewindRequest = decode(params)?;
        let id = self.resolve(&request.agent_id)?;
        self.active_workspace(&id)?;
        let result = if request.message_id.is_empty() || request.message_id.len() > 512 {
            Err(model::ErrorCode::InvalidMessage)
        } else {
            self.manager
                .rewind_mode(&id, &request.message_id, &request.mode)
                .await
        };
        Ok(
            json!({"agentId":id,"ok":result.is_ok(),"error":result.err().map(|error|format!("{error:?}"))}),
        )
    }

    pub(super) async fn permission(&mut self, params: Value) -> Result<Value, ErrorCode> {
        let request: PermissionRequest = decode(params)?;
        let id = self.resolve(&request.agent_id)?;
        self.active_workspace(&id)?;
        if let Some(requester) = &request.requesting_agent_id {
            self.manager
                .child_permission(&id, requester, &request.request_id, &request.response)
                .await?;
        } else {
            self.manager
                .permission(&id, &request.request_id, &request.response)
                .await?;
        }
        Ok(json!({"agentId":id,"requestId":request.request_id,"resolution":request.response}))
    }

    /// Apply one configuration request whose payload is carried in `field`: `config` for a
    /// bundle, `value` for a feature, or the named single configuration field.
    pub(super) async fn configure(
        &self,
        field: &'static str,
        params: &Value,
    ) -> Result<Value, ErrorCode> {
        let allowed = if field == "value" {
            vec!["agentId", "featureId", "value"]
        } else {
            vec!["agentId", field]
        };
        only(params, &allowed)?;
        let id = self.resolve_field(params, "agentId")?;
        self.active_workspace(&id)?;
        let value = params.get(field).ok_or(ErrorCode::InvalidMessage)?;
        let patch = match field {
            "config" => {
                only(
                    value,
                    &[
                        "modelId",
                        "thinkingOptionId",
                        "modeId",
                        "featureValues",
                        "providerOptions",
                        "mcpServers",
                        "toolPolicy",
                        "systemPrompt",
                    ],
                )?;
                value.clone()
            }
            "value" => {
                let feature = params["featureId"]
                    .as_str()
                    .ok_or(ErrorCode::InvalidMessage)?;
                json!({"featureValues":{(feature):value}})
            }
            _ => json!({(field):value}),
        };
        if patch
            .get("featureValues")
            .is_some_and(|value| !value.is_object())
        {
            return Err(ErrorCode::InvalidMessage);
        }
        let patch: ConfigPatch = decode(patch)?;
        let result = self.manager.configure(&id, &patch).await;
        let notice = (result.is_ok() && self.manager.active_turn(&id).is_some())
            .then(|| json!({"type":"warning","message":"Configuration applies next turn"}));
        let configured_mode = self
            .registry
            .get(&id)
            .ok()
            .flatten()
            .and_then(|record| record.config.and_then(|config| config.mode_id));
        Ok(json!({"agentId":id,"accepted":result.is_ok(),
                "appliesTo":result.is_ok().then_some("next_turn"),
                "configuredModeId":configured_mode,"nativeModeId":self.manager.native_mode_id(&id),
                "error":result.err().map(|error|error.to_string()),"notice":notice}))
    }

    pub(super) async fn commands(
        &self,
        method: Operation,
        params: Value,
    ) -> Result<Value, ErrorCode> {
        if let Some(config) = params.get("draftConfig").filter(|value| !value.is_null()) {
            only(config, SESSION_CONFIG_FIELDS)?;
        }
        let request: CommandsRequest = decode(params)?;
        let (id, spec, draft) = match self.resolve(&request.agent_id) {
            Ok(id) => {
                let record = self.record(&id)?;
                (
                    id,
                    AgentSessionSpec {
                        provider: record.provider,
                        cwd: record.cwd,
                        config: record.config.unwrap_or_default(),
                        confinement: None,
                        prompt_suggestions: false,
                        workspace_id: None,
                    },
                    false,
                )
            }
            Err(ErrorCode::AgentNotFound) => {
                let draft = request.draft_config.ok_or(ErrorCode::AgentNotFound)?;
                (
                    request.agent_id,
                    AgentSessionSpec {
                        provider: draft.provider,
                        cwd: canonical(&draft.cwd)?,
                        config: draft.stored,
                        confinement: None,
                        prompt_suggestions: false,
                        workspace_id: None,
                    },
                    true,
                )
            }
            Err(error) => return Err(error),
        };
        let applicable = self.manager.commands_include_ownership(&spec.provider);
        let (commands, complete, error) = if method == Operation::CommandsV2 && !draft && applicable
        {
            match self.manager.live_command_catalog(&id) {
                Some(commands) => (commands, true, None),
                None => (Vec::new(), false, Some("Command catalog is unavailable")),
            }
        } else {
            let commands = match self.manager.commands(&spec).await {
                Ok(commands) => commands,
                Err(model::ErrorCode::UnsupportedCapability)
                    if method == Operation::CommandsV2 && !applicable =>
                {
                    Vec::new()
                }
                Err(error) => return Err(error.into()),
            };
            (commands, draft && applicable, None)
        };
        let mut result = json!({"agentId":id,"commands":commands,"error":error});
        if method == Operation::CommandsV2 {
            result["ownershipApplicable"] = json!(applicable);
            result["ownershipComplete"] = json!(complete);
        }
        crate::rpc::timeline::bounded(result).map_err(Into::into)
    }

    pub(super) async fn subagents(
        &self,
        method: Operation,
        params: Value,
    ) -> Result<Value, ErrorCode> {
        let list = method == Operation::Subagents;
        if list {
            only(&params, &["parentAgentId"])?;
        }
        let request: SubagentRequest = decode(params)?;
        let id = self.resolve(&request.parent_agent_id)?;
        let record = self.record(&id)?;
        let children = self.manager.subagents(&id).await?;
        if list {
            let root = record
                .persistence
                .as_ref()
                .ok_or(ErrorCode::UnsupportedCapability)?;
            let subagents: Vec<_> = children
                .into_iter()
                .map(|child| {
                    let mut value = child.descriptor;
                    value["parentAgentId"] = json!(id);
                    value["parentSubagentId"] =
                        json!((child.parent_id != root.session_id).then_some(child.parent_id));
                    value
                })
                .collect();
            return crate::rpc::timeline::bounded(
                json!({"parentAgentId":id,"subagents":subagents,"error":null}),
            )
            .map_err(Into::into);
        }
        let child_id = request.subagent_id.ok_or(ErrorCode::InvalidMessage)?;
        let child = children
            .iter()
            .find(|child| child.id == child_id)
            .ok_or(ErrorCode::AgentNotFound)?;
        let timeline = self
            .manager
            .timeline()
            .ok_or(ErrorCode::UnsupportedCapability)?;
        let scope = format!("subagent:{id}:{child_id}");
        let existing = timeline.has_entries(&scope)?;
        let live = self.manager.live_child(&id, &child_id);
        // An empty live projection is still owned by the stream; history may be ahead of it.
        if !live {
            match self.manager.child_history(&id, child).await {
                Ok(history) => {
                    timeline.reconcile(&scope, &record.provider, &history.entries)?;
                }
                Err(_) if existing => {}
                Err(error) => return Err(error.into()),
            }
        }
        let fetch = FetchRequest {
            agent_id: id.clone(),
            direction: request.direction,
            cursor: request.cursor,
            limit: request.limit,
            projection: Projection::Projected,
            merge_window: None,
            allow_cached: None,
        };
        let mut value =
            crate::rpc::timeline::fetch_stored(&fetch, &timeline, &scope, &Value::Null, None)?;
        let object = value.as_object_mut().ok_or(ErrorCode::AgentIo)?;
        object.remove("agent");
        object.remove("agentId");
        let mut entries = object.remove("entries").ok_or(ErrorCode::AgentIo)?;
        if let Some(entries) = entries.as_array_mut() {
            for entry in entries {
                entry["seq"] = entry["seqStart"].clone();
            }
        }
        object.insert("rows".to_owned(), entries);
        object.insert("parentAgentId".to_owned(), json!(id));
        object.insert("subagentId".to_owned(), json!(child_id));
        object.insert("provider".to_owned(), json!(record.provider));
        crate::rpc::timeline::bounded(value).map_err(Into::into)
    }
}

fn map_child_control(error: super::AgentManagerError) -> ErrorCode {
    match error {
        super::AgentManagerError::SessionRejected => ErrorCode::UnsupportedCapability,
        error => super::map_manager(&error),
    }
}

pub(super) fn child_control_receipt(
    parent: &str,
    child: &str,
    outcome: &provider_core::ports::controls::ChildControlOutcome,
) -> Result<Value, ErrorCode> {
    use provider_core::ports::controls::{
        ChildControlFailure, ChildControlOutcome, ChildGuideOutcome, ChildStopOutcome,
    };
    let disposition = match outcome {
        ChildControlOutcome::Guide(Ok(ChildGuideOutcome::Accepted)) => "accepted",
        ChildControlOutcome::Stop(Ok(ChildStopOutcome::Cancelled)) => "cancelled",
        ChildControlOutcome::Guide(Ok(ChildGuideOutcome::NotRunning))
        | ChildControlOutcome::Stop(Ok(ChildStopOutcome::NotRunning)) => "not_running",
        ChildControlOutcome::Guide(Err(ChildControlFailure::Rejected))
        | ChildControlOutcome::Stop(Err(ChildControlFailure::Rejected)) => {
            return Err(ErrorCode::UnsupportedCapability);
        }
        ChildControlOutcome::Guide(Err(ChildControlFailure::Uncertain))
        | ChildControlOutcome::Stop(Err(ChildControlFailure::Uncertain)) => {
            return Err(ErrorCode::AgentIo);
        }
    };
    Ok(
        json!({"parentAgentId":parent, "childAgentId":child, "disposition":disposition, "error":null}),
    )
}

/// Whether `query` covers a nonempty range of at most 400 days and groups by each dimension at
/// most once, by at least one.
fn is_valid_ledger_query(query: &UsageQuery) -> bool {
    let groups = &query.group_by;
    query
        .to
        .checked_sub(query.from)
        .is_some_and(|range| range > 0 && range <= MAX_LEDGER_RANGE_MS)
        && !groups.is_empty()
        && groups
            .iter()
            .enumerate()
            .all(|(index, group)| !groups[..index].contains(group))
}

/// Map a ledger read failure: a host without a ledger lacks the capability; a failed read is I/O.
pub(super) const fn map_ledger(error: UsageLedgerError) -> ErrorCode {
    match error {
        UsageLedgerError::Unavailable => ErrorCode::UnsupportedCapability,
        UsageLedgerError::Failed => ErrorCode::AgentIo,
    }
}
