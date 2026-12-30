use std::collections::{BTreeMap, BTreeSet, VecDeque};

use domain::agent_runtime::{AgentPersistenceHandle, PersistedAgentRuntimeRecord};
use model::ErrorCode;
use serde_json::{Value, json};

use super::AgentManager;
use crate::service::presets::Request;
use crate::support::time::now_timestamp;
use provider_core::ports::agent_session::{AgentSessionError, AgentSessionSpec, AgentTurnEvent};
use provider_core::ports::controls::NativeSubagent;
use provider_core::ports::native_history::SessionHistory;

pub(super) const REPLACEMENT_MARKER: &str = "aitTimelineReplacement";

/// Whether a native history replacement is recorded for `record` but not yet reloaded.
pub(super) fn replacement_pending(record: &PersistedAgentRuntimeRecord) -> bool {
    record
        .persistence
        .as_ref()
        .and_then(|handle| handle.metadata.as_ref())
        .and_then(|metadata| metadata.get(REPLACEMENT_MARKER))
        == Some(&Value::Bool(true))
}

impl AgentManager {
    /// Last mode confirmed by this live writer, never the queued configuration selection.
    pub(crate) fn native_mode_id(&self, id: &str) -> Option<&str> {
        let agent = self.live.get(id).filter(|agent| agent.registered)?;
        let info = agent.record.runtime_info.as_ref()?;
        let handle = agent.record.persistence.as_ref()?;
        (info.provider == agent.record.provider
            && info.session_id.as_deref() == Some(handle.session_id.as_str()))
        .then_some(info.mode_id.as_deref())
        .flatten()
    }

    pub(crate) fn recover_permissions(&self) -> Result<(), super::AgentManagerError> {
        use domain::agent_runtime::AgentAttentionReason;
        for record in self.registry.list().map_err(super::map_registry)? {
            let stale_child =
                record.observation.is_some() && self.child_pending_permissions(&record).is_empty();
            let stale_session = !self.live.contains_key(&record.id)
                && self.clients.contains_key(&record.provider)
                && record
                    .persistence
                    .as_ref()
                    .is_some_and(|handle| handle.provider == record.provider)
                && record.persistence.as_ref().is_none_or(|handle| {
                    self.clients
                        .get(&record.provider)
                        .is_none_or(|client| client.persisted_permissions(handle).is_empty())
                });
            if record.attention_reason == Some(AgentAttentionReason::Permission)
                && (stale_child || stale_session)
            {
                self.registry
                    .update(&record.id, &|current| {
                        let mut next = current.clone();
                        if next.attention_reason == Some(AgentAttentionReason::Permission) {
                            next.shared_attention = None;
                            next.requires_attention = false;
                            next.attention_reason = None;
                            next.attention_timestamp = None;
                        }
                        next
                    })
                    .map_err(super::map_registry)?;
            }
        }
        Ok(())
    }

    pub(crate) fn control_snapshot(
        &self,
        record: &PersistedAgentRuntimeRecord,
        snapshot: &mut Value,
    ) {
        if record.observation.is_some() {
            snapshot["pendingPermissions"] = json!(self.child_pending_permissions(record));
            if let Some(flags) = snapshot["capabilities"].as_object_mut() {
                flags.remove("supportsDescendantControls");
            }
            snapshot["providerUnavailable"] = json!(false);
            if record.last_status == domain::agent_runtime::AgentRuntimeStatus::Running {
                if let Some(snapshot) = snapshot.as_object_mut() {
                    snapshot.remove("activeTurn");
                }
            } else {
                snapshot["activeTurn"] = Value::Null;
            }
            return;
        }
        for flag in crate::rpc::agent_runtime::READ_ONLY_SESSION_FLAGS {
            snapshot["capabilities"][flag] = json!(!record.internal);
        }
        if let Some(client) = self.clients.get(&record.provider) {
            let settings = client.settings(&record.config.clone().unwrap_or_default());
            snapshot["availableModes"] = record
                .runtime_info
                .as_ref()
                .and_then(|info| info.extra.as_ref())
                .and_then(|extra| extra.get("availableModes"))
                .filter(|modes| modes.is_array())
                .unwrap_or(&settings["availableModes"])
                .clone();
            snapshot["features"] = settings["features"].clone();
            if let (Some(target), Some(flags)) = (
                snapshot["capabilities"].as_object_mut(),
                settings["capabilities"].as_object(),
            ) {
                target.extend(flags.clone());
            }
            if let Some(controls) = self.live.get(&record.id).and_then(|agent| {
                agent
                    .session
                    .control_settings(&record.config.clone().unwrap_or_default())
            }) {
                snapshot["availableModes"] = controls["availableModes"].clone();
                snapshot["features"] = controls["features"].clone();
                if let (Some(target), Some(flags)) = (
                    snapshot["capabilities"].as_object_mut(),
                    controls["capabilities"].as_object(),
                ) {
                    target.extend(flags.clone());
                }
            }
        }
        for flag in crate::rpc::agent_runtime::CHILD_CONTROL_FLAGS {
            let enabled = !record.internal
                && record.archived_at.is_none()
                && self
                    .live
                    .get(&record.id)
                    .is_some_and(|agent| agent.registered)
                && snapshot["capabilities"][flag] == true;
            snapshot["capabilities"][flag] = json!(enabled);
        }
        // This is authority of the live owner, never a persisted or catalog capability.
        if let Some(flags) = snapshot["capabilities"].as_object_mut() {
            if record.internal || record.archived_at.is_some() {
                flags.insert("supportsSteer".to_owned(), json!(false));
            }
            if !record.internal
                && record.archived_at.is_none()
                && self.live.get(&record.id).is_some_and(|agent| {
                    agent.registered && agent.session.supports_descendant_controls()
                })
            {
                flags.insert("supportsDescendantControls".to_owned(), json!(true));
            } else {
                flags.remove("supportsDescendantControls");
            }
        }
        snapshot["pendingPermissions"] = json!(self.live.get(&record.id).map_or_else(
            || {
                record
                    .persistence
                    .as_ref()
                    .and_then(|handle| {
                        self.clients
                            .get(&record.provider)
                            .map(|client| client.persisted_permissions(handle))
                    })
                    .unwrap_or_default()
            },
            super::child_permissions::session_permissions
        ));
    }

    pub(crate) async fn model_connections(
        &self,
        provider: &str,
        request: Value,
    ) -> Result<Value, ErrorCode> {
        let client = self
            .clients
            .get(provider)
            .ok_or(ErrorCode::UnsupportedCapability)?;
        let changes_catalog = matches!(
            request["type"].as_str(),
            Some("save" | "delete" | "refresh")
        );
        let connections = client
            .model_connections(request)
            .await
            .map_err(|error| match error {
                AgentSessionError::Rejected => ErrorCode::InvalidMessage,
                AgentSessionError::Unavailable => ErrorCode::UnsupportedCapability,
                _ => ErrorCode::AgentIo,
            })?;
        if changes_catalog {
            self.catalog.connections_changed(provider);
        }
        Ok(json!({"provider":provider, "connections":connections}))
    }

    pub(crate) async fn diagnostic(&self, provider: &str) -> Result<Value, ErrorCode> {
        let client = self
            .clients
            .get(provider)
            .ok_or(ErrorCode::UnsupportedCapability)?;
        let diagnostic = client
            .diagnostic()
            .await
            .unwrap_or_else(|error| match error {
                AgentSessionError::SignInRequired => error.to_string(),
                _ => "Provider inspection unavailable".to_owned(),
            });
        Ok(json!({"provider":provider,"diagnostic":diagnostic}))
    }

    /// The MCP servers a session of `spec` would load, from its provider.
    pub(crate) async fn mcp_servers(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<Vec<Value>, ErrorCode> {
        self.clients
            .get(&spec.provider)
            .ok_or(ErrorCode::UnsupportedCapability)?
            .mcp_servers(spec)
            .await
            .map_err(|_| ErrorCode::AgentIo)
    }

    /// Route one preset request to whichever store owns `provider`'s presets.
    pub(crate) async fn presets(
        &self,
        request: Request,
        provider: &str,
        params: &Value,
    ) -> Result<Value, ErrorCode> {
        let service = self
            .presets
            .as_ref()
            .ok_or(ErrorCode::UnsupportedCapability)?;
        let client = self.clients.get(provider);
        // Match ProviderCatalog exactly: the default scope is home, '~' expands, relative
        // directories canonicalize, and nonexistent or non-directory targets are rejected.
        let requested_cwd = params
            .get("cwd")
            .map(|cwd| cwd.as_str().ok_or(ErrorCode::InvalidMessage))
            .transpose()?;
        let scope = crate::service::provider_catalog::scope::key(requested_cwd)?;
        let cwd = crate::service::provider_catalog::scope::discovery_cwd(scope.as_deref())?;
        match request {
            Request::Describe => {
                crate::rpc::agent_execution::only(params, &["provider", "cwd"])?;
                let descriptor = service.describe(&cwd, client).await;
                Ok(json!({"provider":provider,"descriptor":descriptor}))
            }
            Request::List => {
                crate::rpc::agent_execution::only(params, &["provider", "cwd"])?;
                // A store failure is reported beside the list, not as a bare protocol code, so
                // the editor can show why a provider has no readable presets.
                match service.list(provider, &cwd, client).await {
                    Ok(presets) => Ok(json!({"provider":provider,"presets":presets,"error":null})),
                    Err(error) => {
                        Ok(json!({"provider":provider,"presets":[],"error":error.message()}))
                    }
                }
            }
            Request::Save => {
                crate::rpc::agent_execution::only(
                    params,
                    &["provider", "cwd", "preset", "original"],
                )?;
                let preset: provider_core::ports::preset::Preset =
                    serde_json::from_value(params["preset"].clone())
                        .map_err(|_| ErrorCode::InvalidMessage)?;
                // `original` names the record being edited, so a rename replaces it instead of
                // creating a second preset (or overwriting an unrelated one).
                let original = params["original"].as_str();
                match service
                    .save(provider, &cwd, client, &preset, original)
                    .await
                {
                    Ok(()) => Ok(json!({"provider":provider,"saved":preset.name,"error":null})),
                    Err(error) => {
                        Ok(json!({"provider":provider,"saved":null,"error":error.message()}))
                    }
                }
            }
            Request::Delete => {
                crate::rpc::agent_execution::only(params, &["provider", "cwd", "name"])?;
                let name = params["name"].as_str().ok_or(ErrorCode::InvalidMessage)?;
                match service.delete(provider, &cwd, client, name).await {
                    Ok(()) => Ok(json!({"provider":provider,"deleted":name,"error":null})),
                    Err(error) => {
                        Ok(json!({"provider":provider,"deleted":null,"error":error.message()}))
                    }
                }
            }
        }
    }

    pub(crate) fn live_command_catalog(&self, id: &str) -> Option<Vec<Value>> {
        self.live.get(id)?.session.command_catalog()
    }

    pub(crate) fn commands_include_ownership(&self, provider: &str) -> bool {
        self.clients
            .get(provider)
            .is_some_and(|client| client.commands_include_ownership())
    }

    pub(crate) async fn commands(&self, spec: &AgentSessionSpec) -> Result<Vec<Value>, ErrorCode> {
        self.clients
            .get(&spec.provider)
            .ok_or(ErrorCode::UnsupportedCapability)?
            .commands(spec)
            .await
            .map_err(map_session_error)
    }

    pub(crate) async fn permission(
        &mut self,
        id: &str,
        request: &str,
        response: &Value,
    ) -> Result<(), ErrorCode> {
        let record = self
            .registry
            .get(id)
            .map_err(|_| ErrorCode::AgentIo)?
            .ok_or(ErrorCode::AgentNotFound)?;
        if record.observation.is_some() {
            return Err(ErrorCode::UnsupportedCapability);
        }
        if record.internal && record.owner.is_some() && response != &json!({"behavior":"deny"}) {
            return Err(ErrorCode::InvalidMessage);
        }
        if self
            .live
            .get(id)
            .is_some_and(|agent| !super::child_permissions::is_session_request(agent, request))
        {
            return Err(ErrorCode::InvalidMessage);
        }
        self.resume(id).await.map_err(|_| ErrorCode::AgentIo)?;
        if !self
            .live
            .get(id)
            .is_some_and(|agent| super::child_permissions::is_session_request(agent, request))
        {
            return Err(ErrorCode::InvalidMessage);
        }
        let follow_up = self
            .live
            .get(id)
            .ok_or(ErrorCode::InvalidMessage)?
            .session
            .prepare_permission_response(request, response)
            .map_err(|_| ErrorCode::InvalidMessage)?;
        if let Some(prompt) = follow_up {
            let patch = self
                .live
                .get(id)
                .ok_or(ErrorCode::InvalidMessage)?
                .session
                .permission_config_patch(request, response)
                .map_err(|_| ErrorCode::InvalidMessage)?;
            if let Some(patch) = patch {
                self.configure(id, &patch)
                    .await
                    .map_err(|_| ErrorCode::AgentIo)?;
            }
            self.deliver_answer(id, &prompt).await?;
        }
        let agent = self.live.get_mut(id).ok_or(ErrorCode::InvalidMessage)?;
        if let Err(error) = agent.session.respond_permission(request, response).await {
            if error != AgentSessionError::Rejected {
                agent.pending = Some(AgentTurnEvent::Failed);
                self.poll().await.map_err(|_| ErrorCode::AgentIo)?;
                return Err(ErrorCode::AgentIo);
            }
            return Err(ErrorCode::InvalidMessage);
        }
        super::streaming::persist_handle(self.registry.as_ref(), id, agent)
            .map_err(|_| ErrorCode::AgentIo)?;
        let empty = super::child_permissions::session_permissions(agent).is_empty();
        if empty {
            self.registry
                .update(id, &|current| {
                    let mut next = current.clone();
                    if next.attention_reason
                        == Some(domain::agent_runtime::AgentAttentionReason::Permission)
                    {
                        next.shared_attention = None;
                        next.requires_attention = false;
                        next.attention_reason = None;
                        next.attention_timestamp = None;
                    }
                    next
                })
                .map_err(|_| ErrorCode::AgentIo)?;
        }
        if let Some(timeline) = &self.timeline {
            timeline.events().publish(
                id,
                "agent_stream",
                &json!({
                    "agentId": id,
                    "event": {
                        "type": "permission_resolved",
                        "provider": agent.record.provider,
                        "requestId": request,
                        "resolution": response
                    },
                    "timestamp": now_timestamp()
                }),
            );
        }
        self.events.publish(
            domain::session::protocol::SessionEventKind::AgentPermissionResolved,
            &json!({"agentId":id,"requestId":request,"resolution":response}),
        );
        Ok(())
    }

    pub(crate) async fn subagents(&self, id: &str) -> Result<Vec<NativeSubagent>, ErrorCode> {
        let record = self.control_record(id)?;
        let handle = record
            .persistence
            .as_ref()
            .ok_or(ErrorCode::UnsupportedCapability)?;
        let cached = self
            .timeline
            .as_ref()
            .map(|timeline| timeline.subagents(id))
            .transpose()?
            .unwrap_or_default();
        let live = self
            .live
            .get(id)
            .map(|agent| agent.session.subagents())
            .unwrap_or_default();
        let client = self
            .clients
            .get(&record.provider)
            .ok_or(ErrorCode::UnsupportedCapability)?;
        let discovered = if client.live_subagents_are_complete() && !live.is_empty() {
            // The owned process already observes descendants; do not replay the entire directory
            // on this parent's execution lane merely to return its live children.
            Ok(Vec::new())
        } else {
            client.subagents(&record.cwd).await
        };
        let mut children: BTreeMap<_, _> = match discovered {
            Ok(children) => children
                .into_iter()
                .map(|child| (child.id.clone(), child))
                .collect(),
            Err(_) if !live.is_empty() || !cached.is_empty() => BTreeMap::new(),
            Err(_) => return Err(ErrorCode::AgentIo),
        };
        for mut child in cached {
            child.descriptor["observationStale"] = json!(!children.contains_key(&child.id));
            if children
                .get(&child.id)
                .is_none_or(|native| child_timestamp(&child) > child_timestamp(native))
            {
                children.insert(child.id.clone(), child);
            }
        }
        for child in live {
            children.insert(child.id.clone(), child);
        }
        let children = descendants(&handle.session_id, children.into_values().collect())?;
        let children = client
            .reconcile_subagents(children)
            .await
            .map_err(|_| ErrorCode::AgentIo)?;
        if let Some(agent) = self.live.get(id) {
            agent.session.settle_subagents(&children);
        }
        if let Some(timeline) = &self.timeline {
            super::observed::register_children(
                self.registry.as_ref(),
                timeline,
                &record,
                &children,
            )?;
        }
        Ok(children)
    }

    pub(crate) fn live_child(&self, parent: &str, child: &str) -> bool {
        self.live.get(parent).is_some_and(|agent| {
            agent
                .session
                .subagents()
                .iter()
                .any(|known| known.id == child)
        })
    }

    pub(crate) async fn child_history(
        &self,
        parent: &str,
        child: &NativeSubagent,
    ) -> Result<SessionHistory, ErrorCode> {
        let _history = self
            .history_budget
            .acquire()
            .await
            .map_err(|_| ErrorCode::AgentIo)?;
        let record = self.control_record(parent)?;
        let handle = child
            .persistence
            .clone()
            .unwrap_or_else(|| AgentPersistenceHandle {
                provider: record.provider.clone(),
                session_id: child.id.clone(),
                native_handle: None,
                metadata: None,
            });
        let history = self
            .clients
            .get(&record.provider)
            .ok_or(ErrorCode::UnsupportedCapability)?
            .inspect_session(&handle, &child.cwd)
            .await
            .map_err(|_| ErrorCode::AgentIo)?;
        if history.parent_id.as_deref() != Some(&child.parent_id)
            || history.descriptor.provider_handle_id != child.id
            || history.descriptor.provider_id != record.provider
            || super::native_sessions::canonical(&history.descriptor.cwd)?
                != super::native_sessions::canonical(&child.cwd)?
        {
            return Err(ErrorCode::InvalidMessage);
        }
        Ok(history)
    }

    pub(crate) async fn rewind(&mut self, id: &str, message: &str) -> Result<(), ErrorCode> {
        let record = self.control_record(id)?;
        if record.observation.is_some() || record.persistence.is_none() {
            return Err(ErrorCode::UnsupportedCapability);
        }
        if record.archived_at.is_some() {
            return Err(ErrorCode::CatalogBusy);
        }
        let config = record.config.clone().unwrap_or_default();
        let client = self
            .clients
            .get(&record.provider)
            .ok_or(ErrorCode::UnsupportedCapability)?;
        if client.settings(&config)["capabilities"]["supportsRewindConversation"] != true {
            return Err(ErrorCode::UnsupportedCapability);
        }
        self.stop_native(id).await?;
        let record = self.control_record(id)?;
        let handle = record
            .persistence
            .as_ref()
            .ok_or(ErrorCode::UnsupportedCapability)?;
        let spec = self.confine_control(
            AgentSessionSpec {
                provider: record.provider.clone(),
                cwd: record.cwd.clone(),
                config: record.config.clone().unwrap_or_default(),
                confinement: None,
                prompt_suggestions: false,
                workspace_id: None,
            },
            record.workspace_id.as_deref(),
        )?;
        let history = self
            .clients
            .get(&record.provider)
            .ok_or(ErrorCode::UnsupportedCapability)?
            .rewind(handle, &spec, message)
            .await
            .map_err(|error| {
                tracing::warn!(
                    provider = %record.provider,
                    agent_id = %id,
                    error_kind = %error,
                    "Conversation rewind failed"
                );
                map_session_error(error)
            })?;
        if history.descriptor.provider_id != record.provider
            || history.descriptor.provider_handle_id == handle.session_id
            || history.active
            || super::native_sessions::canonical(&history.descriptor.cwd)?
                != super::native_sessions::canonical(&record.cwd)?
        {
            return Err(ErrorCode::AgentIo);
        }
        if let Some(owner) = &self.owner {
            let mut replacement = record.clone();
            self.apply_history(&mut replacement, &history);
            owner.bind(&replacement)?;
        }
        self.invalidate_history(id);
        self.registry
            .update(id, &|current| {
                let mut next = current.clone();
                next.persistence = Some(AgentPersistenceHandle {
                    provider: record.provider.clone(),
                    session_id: history.descriptor.provider_handle_id.clone(),
                    native_handle: None,
                    metadata: Some({
                        let mut metadata = history.resume_metadata.clone();
                        metadata.insert(REPLACEMENT_MARKER.to_owned(), json!(true));
                        metadata
                    }),
                });
                next
            })
            .map_err(|_| ErrorCode::AgentIo)?
            .ok_or(ErrorCode::AgentNotFound)?;
        self.finish_replacement(id, &history)?;
        self.mark_history_loaded(id);
        Ok(())
    }

    pub(crate) async fn rewind_mode(
        &mut self,
        id: &str,
        message: &str,
        mode: &str,
    ) -> Result<(), ErrorCode> {
        if mode == "conversation" {
            return self.rewind(id, message).await;
        }
        if !matches!(mode, "files" | "both") {
            return Err(ErrorCode::InvalidMessage);
        }
        let record = self.control_record(id)?;
        if record.observation.is_some() || record.persistence.is_none() {
            return Err(ErrorCode::UnsupportedCapability);
        }
        if record.archived_at.is_some() {
            return Err(ErrorCode::CatalogBusy);
        }
        let config = record.config.clone().unwrap_or_default();
        let client = self
            .clients
            .get(&record.provider)
            .ok_or(ErrorCode::UnsupportedCapability)?;
        let flag = if mode == "both" {
            "supportsRewindBoth"
        } else {
            "supportsRewindFiles"
        };
        if client.settings(&config)["capabilities"][flag] != true {
            return Err(ErrorCode::UnsupportedCapability);
        }
        self.stop_native(id).await?;
        let record = self.control_record(id)?;
        let handle = record
            .persistence
            .as_ref()
            .ok_or(ErrorCode::UnsupportedCapability)?;
        let spec = self.confine_control(
            AgentSessionSpec {
                provider: record.provider.clone(),
                cwd: record.cwd.clone(),
                config: record.config.clone().unwrap_or_default(),
                confinement: None,
                prompt_suggestions: false,
                workspace_id: None,
            },
            record.workspace_id.as_deref(),
        )?;
        self.clients
            .get(&record.provider)
            .ok_or(ErrorCode::UnsupportedCapability)?
            .rewind_files(handle, &spec, message)
            .await
            .map_err(|error| {
                tracing::warn!(
                    provider = %record.provider,
                    agent_id = %id,
                    mode,
                    error_kind = %error,
                    "File rewind failed"
                );
                map_session_error(error)
            })?;
        if mode == "both" {
            self.rewind(id, message).await?;
        } else {
            self.resume(id).await.map_err(|_| ErrorCode::AgentIo)?;
        }
        Ok(())
    }

    pub(super) fn finish_replacement(
        &self,
        id: &str,
        history: &SessionHistory,
    ) -> Result<(), ErrorCode> {
        self.timeline
            .as_ref()
            .ok_or(ErrorCode::UnsupportedCapability)?
            .reconcile(id, &history.descriptor.provider_id, &history.entries)?;
        self.registry
            .update(id, &|current| {
                let mut next = current.clone();
                let archived_at = next.archived_at.clone();
                self.apply_history(&mut next, history);
                next.archived_at = archived_at;
                if let Some(metadata) = next
                    .persistence
                    .as_mut()
                    .and_then(|handle| handle.metadata.as_mut())
                {
                    metadata.remove(REPLACEMENT_MARKER);
                }
                next.shared_attention = None;
                next.requires_attention = false;
                next.attention_reason = None;
                next.attention_timestamp = None;
                next
            })
            .map_err(|_| ErrorCode::AgentIo)?
            .ok_or(ErrorCode::AgentNotFound)?;
        Ok(())
    }

    pub(super) fn control_record(
        &self,
        id: &str,
    ) -> Result<PersistedAgentRuntimeRecord, ErrorCode> {
        self.registry
            .get(id)
            .map_err(|_| ErrorCode::AgentIo)?
            .ok_or(ErrorCode::AgentNotFound)
    }
}

fn map_session_error(error: AgentSessionError) -> ErrorCode {
    match error {
        AgentSessionError::Unavailable => ErrorCode::UnsupportedCapability,
        AgentSessionError::Busy | AgentSessionError::CommandCatalogChanged => {
            ErrorCode::CatalogBusy
        }
        AgentSessionError::Rejected => ErrorCode::InvalidMessage,
        AgentSessionError::SignInRequired => ErrorCode::ProviderSignInRequired,
        AgentSessionError::Failed | AgentSessionError::History(_) => ErrorCode::AgentIo,
    }
}

fn child_timestamp(child: &NativeSubagent) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    chrono::DateTime::parse_from_rfc3339(child.descriptor["updatedAt"].as_str()?).ok()
}

pub(super) fn descendants(
    root: &str,
    children: Vec<NativeSubagent>,
) -> Result<Vec<NativeSubagent>, ErrorCode> {
    let mut parents: BTreeMap<String, Vec<NativeSubagent>> = BTreeMap::new();
    for child in children {
        parents
            .entry(child.parent_id.clone())
            .or_default()
            .push(child);
    }
    let mut queue = VecDeque::from([root.to_owned()]);
    let mut seen = BTreeSet::from([root.to_owned()]);
    let mut result = Vec::new();
    while let Some(parent) = queue.pop_front() {
        for child in parents.remove(&parent).unwrap_or_default() {
            if !seen.insert(child.id.clone()) {
                return Err(ErrorCode::AgentIo);
            }
            queue.push_back(child.id.clone());
            result.push(child);
        }
    }
    result.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(result)
}

#[cfg(test)]
mod tests;

pub(super) fn publish_permission(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    timeline: Option<&crate::storage::timeline::Timeline>,
    events: &model::session::SessionEvents,
    record: &PersistedAgentRuntimeRecord,
    request: &Value,
) -> Result<(), super::AgentManagerError> {
    let id = &record.id;
    let now = now_timestamp();
    registry
        .update(id, &|current| {
            let mut next = current.clone();
            next.shared_attention = None;
            next.requires_attention = true;
            next.attention_reason = Some(domain::agent_runtime::AgentAttentionReason::Permission);
            next.attention_timestamp = Some(now.clone());
            next
        })
        .map_err(super::map_registry)?;
    if let Some(timeline) = timeline {
        timeline.events().publish(
            id,
            "agent_stream",
            &json!({
                "agentId": id,
                "event": {
                    "type": "permission_requested",
                    "provider": record.provider,
                    "request": request
                },
                "timestamp": now
            }),
        );
    }
    events.publish(
        domain::session::protocol::SessionEventKind::AgentPermissionRequest,
        &json!({"agentId":id,"request":request}),
    );
    events.publish(
        domain::session::protocol::SessionEventKind::AgentAttention,
        &json!({"agentId":id,"reason":"permission","timestamp":now}),
    );
    Ok(())
}

pub(super) fn resolve_permission(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    timeline: Option<&crate::storage::timeline::Timeline>,
    events: &model::session::SessionEvents,
    agent: &super::LiveAgent,
    request: &str,
) -> Result<(), super::AgentManagerError> {
    let id = &agent.record.id;
    if super::child_permissions::session_permissions(agent).is_empty() {
        registry
            .update(id, &|current| {
                let mut next = current.clone();
                if next.attention_reason
                    == Some(domain::agent_runtime::AgentAttentionReason::Permission)
                {
                    next.shared_attention = None;
                    next.requires_attention = false;
                    next.attention_reason = None;
                    next.attention_timestamp = None;
                }
                next
            })
            .map_err(super::map_registry)?;
    }
    if let Some(timeline) = timeline {
        timeline.events().publish(
            id,
            "agent_stream",
            &json!({"agentId":id,"event":{
            "type":"permission_resolved","provider":agent.record.provider,"requestId":request,
            "resolution":{"behavior":"deny","message":"Resolved by native provider"}},
            "timestamp":now_timestamp()}),
        );
    }
    events.publish(
        domain::session::protocol::SessionEventKind::AgentPermissionResolved,
        &json!({"agentId":id,"requestId":request,
            "resolution":{"behavior":"deny","message":"Resolved by native provider"}}),
    );
    Ok(())
}

/// Tell subscribers of Agent `parent`, whose native session is `root_session`, the current
/// descriptor of its native `child`.
pub(super) fn announce_subagent(
    timeline: &crate::storage::timeline::Timeline,
    events: &model::session::SessionEvents,
    parent: &str,
    root_session: &str,
    child: &NativeSubagent,
) {
    let mut descriptor = child.descriptor.clone();
    descriptor["parentAgentId"] = json!(parent);
    descriptor["parentSubagentId"] =
        json!((child.parent_id != root_session).then_some(&child.parent_id));
    timeline.events().publish(
        parent,
        "agent.provider_subagents.update",
        &json!({"kind":"upsert","subagent":descriptor}),
    );
    events.publish(
        domain::session::protocol::SessionEventKind::ProviderSubagents,
        &json!({"kind":"upsert","subagent":descriptor}),
    );
}

pub(super) fn publish_subagent(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    timeline: Option<&crate::storage::timeline::Timeline>,
    events: &model::session::SessionEvents,
    agent: &super::LiveAgent,
    event: &provider_core::ports::controls::SubagentEvent,
) -> Result<(), ErrorCode> {
    use provider_core::ports::controls::SubagentEvent;
    let Some(timeline) = timeline else {
        return Ok(());
    };
    let root = agent.session.persistence().ok_or(ErrorCode::AgentIo)?;
    // Cyclic ancestry is a provider fact that cannot change on retry.
    let mut descendants = descendants(&root.session_id, agent.session.subagents())
        .map_err(|_| ErrorCode::InvalidMessage)?;
    if let SubagentEvent::Upsert(child) = event
        && let Some(current) = descendants
            .iter_mut()
            .find(|current| current.id == child.id)
    {
        *current = child.clone();
    }
    let id = match event {
        SubagentEvent::Upsert(child) => &child.id,
        SubagentEvent::Progress { id, .. } | SubagentEvent::Timeline { id, .. } => id,
    };
    if !descendants.iter().any(|child| &child.id == id) {
        return Err(ErrorCode::InvalidMessage);
    }
    let parent = &agent.record.id;
    let bound = timeline.subagent_agent(parent, id)?;
    let needs_registration = matches!(event, SubagentEvent::Upsert(_)) || bound.is_none();
    let previous = bound
        .map(|id| registry.get(&id))
        .transpose()
        .map_err(|_| ErrorCode::AgentIo)?
        .flatten();
    if needs_registration {
        super::observed::register_children(registry, timeline, &agent.record, &descendants)?;
    }
    let scope = format!("subagent:{parent}:{id}");
    match event {
        SubagentEvent::Upsert(child) => {
            timeline.store_subagent(parent, child)?;
            announce_subagent(timeline, events, parent, &root.session_id, child);
            if let Some(id) = timeline.subagent_agent(parent, &child.id)?
                && let Some(record) = registry.get(&id).map_err(|_| ErrorCode::AgentIo)?
                && let Some(source) = &record.observation
                && previous
                    .as_ref()
                    .and_then(|record| record.observation.as_ref())
                    .is_none_or(|known| {
                        known.status != source.status || known.health != source.health
                    })
            {
                let event = match source.status {
                    domain::agent_runtime::observation::ObservedStatus::Running => {
                        Some(json!({"type":"turn_started","provider":record.provider}))
                    }
                    domain::agent_runtime::observation::ObservedStatus::Completed => {
                        Some(json!({"type":"turn_completed","provider":record.provider}))
                    }
                    domain::agent_runtime::observation::ObservedStatus::Failed => Some(
                        json!({"type":"turn_failed","provider":record.provider,"error":"Subagent failed"}),
                    ),
                    domain::agent_runtime::observation::ObservedStatus::Canceled => Some(
                        json!({"type":"turn_canceled","provider":record.provider,"reason":"canceled"}),
                    ),
                    domain::agent_runtime::observation::ObservedStatus::Unknown => None,
                };
                if let Some(event) = event {
                    timeline.events().publish(
                        &id,
                        "agent_stream",
                        &json!({"agentId":id,"event":event,"timestamp":source.observed_at}),
                    );
                }
            }
            Ok(())
        }
        SubagentEvent::Progress {
            observation, entry, ..
        } => timeline.progress(&scope, &agent.record.provider, observation, entry),
        SubagentEvent::Timeline { entry, .. } => timeline
            .append(&scope, &agent.record.provider, std::slice::from_ref(entry))
            .map(|_| ()),
    }
}

pub(super) fn publish_children(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    timeline: Option<&crate::storage::timeline::Timeline>,
    events: &model::session::SessionEvents,
    agent: &super::LiveAgent,
) -> Result<(), super::AgentManagerError> {
    for child in agent.session.subagents() {
        publish_subagent(
            registry,
            timeline,
            events,
            agent,
            &provider_core::ports::controls::SubagentEvent::Upsert(child),
        )
        .map_err(|_| super::AgentManagerError::Registry)?;
    }
    Ok(())
}
