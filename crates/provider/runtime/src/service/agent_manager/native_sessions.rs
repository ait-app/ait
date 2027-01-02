use std::collections::BTreeSet;
use std::time::Duration;

use chrono::DateTime;
use domain::agent_runtime::{
    AgentPersistenceHandle, AgentRuntimeStatus, PersistedAgentRuntimeRecord, StoredAgentRuntimeInfo,
};
use model::ErrorCode;
use serde_json::{Value, json};

use super::AgentManager;
use crate::protocol::native_sessions::{
    PreviewEntries, PreviewRequest as WirePreviewRequest, RecentRequest,
};
use crate::service::agent_runtime::PARENT_AGENT_ID_LABEL;
use crate::support::time::now_timestamp;
use provider_core::ports::agent_session::{AgentClient, AgentSessionError};
use provider_core::ports::native_history::{
    CwdLookup, ListOptions, PreviewRequest, SessionDescriptor, SessionHistory,
};

impl AgentManager {
    pub(crate) async fn recent_sessions(&self, request: RecentRequest) -> Result<Value, ErrorCode> {
        let limit = request.limit.unwrap_or(20);
        if !(1..=200).contains(&limit)
            || request.providers.as_ref().is_some_and(|providers| {
                providers.len() > 32 || providers.iter().any(|id| !self.clients.contains_key(id))
            })
        {
            return Err(ErrorCode::InvalidMessage);
        }
        let since = request
            .since
            .as_deref()
            .map(DateTime::parse_from_rfc3339)
            .transpose()
            .map_err(|_| ErrorCode::InvalidMessage)?;
        let query = request.query.unwrap_or_default().trim().to_lowercase();
        if query.len() > 4096 {
            return Err(ErrorCode::InvalidMessage);
        }
        let lookup_cwd = request.cwd;
        let cwd = lookup_cwd.as_deref().map(canonical).transpose()?;
        let imported = self.imported_handles()?;
        let options = ListOptions {
            cwd,
            scan_limit: if query.is_empty() {
                limit.saturating_add(imported.len()).min(4096)
            } else {
                500
            },
        };
        let mut candidates = Vec::new();
        let mut errors = Vec::new();
        let mut filtered = 0;
        for (provider, client) in &self.clients {
            if request
                .providers
                .as_ref()
                .is_some_and(|ids| !ids.contains(provider))
            {
                continue;
            }
            let provider_options =
                listing_options(self.cwd_lookup(provider), &options, lookup_cwd.as_deref());
            let sessions = self
                .list_importable_sessions(client.as_ref(), &provider_options)
                .await;
            let sessions = match sessions {
                Ok(sessions) => sessions,
                Err(error) => {
                    errors.push(json!({"provider":provider,"message":error.to_string()}));
                    continue;
                }
            };
            let mut seen = BTreeSet::new();
            for session in sessions {
                let timestamp = DateTime::parse_from_rfc3339(&session.last_activity_at)
                    .map_err(|_| ErrorCode::AgentIo)?;
                if session.provider_id != *provider
                    || !seen.insert(session.provider_handle_id.clone())
                {
                    continue;
                }
                if options
                    .cwd
                    .as_ref()
                    .is_some_and(|cwd| canonical(&session.cwd).as_ref() != Ok(cwd))
                    || since.as_ref().is_some_and(|since| timestamp < *since)
                    || session.first_prompt_preview.as_deref().is_some_and(|text| {
                        text.trim_start().starts_with(
                            "Generate metadata for a coding agent based on the user prompt.",
                        )
                    })
                    || !matches_query(&session, &query)
                {
                    continue;
                }
                if imported.contains(&(provider.clone(), session.provider_handle_id.clone())) {
                    filtered += 1;
                } else {
                    candidates.push((timestamp, session));
                }
            }
        }
        candidates.sort_by(|left, right| {
            right
                .0
                .cmp(&left.0)
                .then(left.1.provider_id.cmp(&right.1.provider_id))
                .then(left.1.provider_handle_id.cmp(&right.1.provider_handle_id))
        });
        let entries: Vec<_> = candidates
            .into_iter()
            .take(limit)
            .map(|(_, session)| session)
            .collect();
        crate::rpc::timeline::bounded(
            json!({"entries":entries,"filteredAlreadyImportedCount":filtered,"providerErrors":errors}),
        )
    }

    /// Read one bounded read-only preview page of a native session without importing it.
    /// The provider validates native identity and cut binding; no registry state changes.
    pub(crate) async fn preview_session(
        &self,
        request: WirePreviewRequest,
    ) -> Result<Value, ErrorCode> {
        let limit = request.limit.unwrap_or(50);
        if !(1..=100).contains(&limit)
            || request.provider_id.trim().is_empty()
            || request.provider_handle_id.trim().is_empty()
        {
            return Err(ErrorCode::InvalidMessage);
        }
        let cwd = canonical(&request.cwd)?;
        let client = self
            .clients
            .get(&request.provider_id)
            .ok_or(ErrorCode::UnsupportedCapability)?;
        if !client.supports_session_preview() {
            return Err(ErrorCode::UnsupportedCapability);
        }
        let cursor = match request.cursor {
            Some(encoded) => Some(
                crate::protocol::native_sessions::decode_preview_cursor(&encoded)
                    .map_err(|_| ErrorCode::InvalidMessage)?,
            ),
            None => None,
        };
        let _history = self
            .history_budget
            .acquire()
            .await
            .map_err(|_| ErrorCode::AgentIo)?;
        let preview = super::execution::native(
            &request.provider_id,
            "preview_session",
            client.preview_session(&PreviewRequest {
                provider: request.provider_id.clone(),
                session_id: request.provider_handle_id.clone(),
                cwd: cwd.clone(),
                cursor,
                limit,
            }),
        )
        .await
        .map_err(|error| match error {
            AgentSessionError::Rejected => ErrorCode::InvalidMessage,
            AgentSessionError::Unavailable => ErrorCode::UnsupportedCapability,
            AgentSessionError::Busy | AgentSessionError::CommandCatalogChanged => {
                ErrorCode::CatalogBusy
            }
            AgentSessionError::SignInRequired => ErrorCode::ProviderSignInRequired,
            AgentSessionError::Failed | AgentSessionError::History(_) => ErrorCode::AgentIo,
        })?;
        if preview.descriptor.provider_id != request.provider_id
            || preview.descriptor.provider_handle_id != request.provider_handle_id
            || canonical(&preview.descriptor.cwd)? != cwd
        {
            return Err(ErrorCode::InvalidMessage);
        }
        let older_cursor = preview
            .older_cursor
            .as_ref()
            .map(crate::protocol::native_sessions::encode_preview_cursor)
            .transpose()
            .map_err(|_| ErrorCode::AgentIo)?;
        crate::rpc::timeline::bounded(json!({
            "providerId":preview.descriptor.provider_id,
            "providerHandleId":preview.descriptor.provider_handle_id,
            "cwd":preview.descriptor.cwd,
            "title":preview.descriptor.title,
            "lastActivityAt":preview.descriptor.last_activity_at,
            "active":preview.active,
            "entries":PreviewEntries(&preview.entries),
            "olderCursor":older_cursor,
            "hasOlder":older_cursor.is_some(),
        }))
    }

    async fn list_importable_sessions(
        &self,
        client: &dyn AgentClient,
        options: &ListOptions,
    ) -> Result<Vec<SessionDescriptor>, AgentSessionError> {
        if !client.supports_session_import() {
            return Ok(Vec::new());
        }
        let _history = self
            .history_budget
            .acquire()
            .await
            .map_err(|_| AgentSessionError::Failed)?;
        if !client.is_available().await? {
            return Ok(Vec::new());
        }
        client.list_sessions(options).await
    }

    fn imported_handles(&self) -> Result<BTreeSet<(String, String)>, ErrorCode> {
        Ok(self
            .registry
            .list()
            .map_err(|_| ErrorCode::AgentIo)?
            .into_iter()
            .filter(|record| record.internal || record.archived_at.is_none())
            .filter_map(|record| record.persistence)
            .flat_map(|handle| {
                let mut keys = vec![(handle.provider.clone(), handle.session_id)];
                if let Some(native) = handle.native_handle.as_ref().and_then(Value::as_str) {
                    keys.push((handle.provider, native.to_owned()));
                }
                keys
            })
            .collect())
    }

    pub(crate) async fn inspect_native(
        &self,
        handle: &AgentPersistenceHandle,
        cwd: &str,
    ) -> Result<SessionHistory, ErrorCode> {
        if self
            .registry
            .list()
            .map_err(|_| ErrorCode::AgentIo)?
            .iter()
            .any(|record| {
                record.provider == handle.provider
                    && record.observation.as_ref().is_some_and(|source| {
                        source.native_id == handle.session_id
                            || source.persistence.as_ref().is_some_and(|native| {
                                native.session_id == handle.session_id
                                    || native.native_handle.as_ref().and_then(Value::as_str)
                                        == Some(handle.session_id.as_str())
                            })
                    })
            })
        {
            return Err(ErrorCode::UnsupportedCapability);
        }
        let _history = self
            .history_budget
            .acquire()
            .await
            .map_err(|_| ErrorCode::AgentIo)?;
        let client = self
            .clients
            .get(&handle.provider)
            .ok_or(ErrorCode::UnsupportedCapability)?;
        let history = super::execution::native(
            &handle.provider,
            "inspect_history",
            client.inspect_session(handle, cwd),
        )
        .await
        .map_err(|_| ErrorCode::AgentIo)?;
        if history.descriptor.provider_id != handle.provider
            || history.descriptor.provider_handle_id != handle.session_id
            || canonical(&history.descriptor.cwd)? != canonical(cwd)?
        {
            return Err(ErrorCode::InvalidMessage);
        }
        if history.parent_id.is_some() {
            return Err(ErrorCode::UnsupportedCapability);
        }
        if history.active {
            return Err(ErrorCode::CatalogBusy);
        }
        Ok(history)
    }

    pub(crate) fn import_native(
        &mut self,
        mut record: PersistedAgentRuntimeRecord,
        history: &SessionHistory,
        existing: bool,
    ) -> Result<PersistedAgentRuntimeRecord, ErrorCode> {
        if record.observation.is_some() {
            return Err(ErrorCode::UnsupportedCapability);
        }
        if self.live.contains_key(&record.id) {
            return Err(ErrorCode::CatalogBusy);
        }
        let timeline = self
            .timeline
            .as_ref()
            .ok_or(ErrorCode::UnsupportedCapability)?;
        timeline.reconcile(&record.id, &record.provider, &history.entries)?;
        self.apply_history(&mut record, history);
        if let Some(owner) = &self.owner {
            owner.bind(&record)?;
        }
        let committed = if existing {
            self.registry
                .update(&record.id, &|current| {
                    let mut next = current.clone();
                    next.workspace_id.clone_from(&record.workspace_id);
                    next.labels.remove(PARENT_AGENT_ID_LABEL);
                    next.labels.extend(record.labels.clone());
                    self.apply_history(&mut next, history);
                    next
                })
                .map_err(|_| ErrorCode::AgentIo)?
                .ok_or(ErrorCode::AgentNotFound)?
        } else {
            self.registry
                .upsert(&record)
                .map_err(|_| ErrorCode::AgentIo)?;
            record
        };
        self.mark_history_loaded(&committed.id);
        Ok(committed)
    }

    pub(super) async fn stop_native(&mut self, id: &str) -> Result<(), ErrorCode> {
        self.require_managed(id)
            .map_err(|_| ErrorCode::UnsupportedCapability)?;
        if let Some(timeline) = &self.timeline {
            timeline.cancel_inputs(id)?;
        }
        if self.active_turn(id).is_some() {
            self.cancel(id).await.map_err(|_| ErrorCode::AgentIo)?;
            let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
            while self.active_turn(id).is_some() {
                self.poll().await.map_err(|_| ErrorCode::AgentIo)?;
                if tokio::time::Instant::now() >= deadline {
                    return Err(ErrorCode::CatalogBusy);
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }
        self.close(id).await.map_err(|_| ErrorCode::AgentIo)?;
        self.settle_children(id)
    }

    pub(crate) async fn refresh_native(&mut self, id: &str) -> Result<(), ErrorCode> {
        self.stop_native(id).await?;
        let record = self
            .registry
            .get(id)
            .map_err(|_| ErrorCode::AgentIo)?
            .ok_or(ErrorCode::AgentNotFound)?;
        let handle = record
            .persistence
            .as_ref()
            .ok_or(ErrorCode::UnsupportedCapability)?;
        let history = self.inspect_native(handle, &record.cwd).await?;
        self.timeline
            .as_ref()
            .ok_or(ErrorCode::UnsupportedCapability)?
            .reconcile(id, &record.provider, &history.entries)?;
        self.registry
            .update(id, &|current| {
                let mut next = current.clone();
                self.apply_history(&mut next, &history);
                if let Some(metadata) = next
                    .persistence
                    .as_mut()
                    .and_then(|handle| handle.metadata.as_mut())
                {
                    metadata.remove(super::controls::REPLACEMENT_MARKER);
                }
                next
            })
            .map_err(|_| ErrorCode::AgentIo)?
            .ok_or(ErrorCode::AgentNotFound)?;
        self.mark_history_loaded(id);
        Ok(())
    }

    /// Adopt native `history` into `record`, marking it idle and current.
    pub(super) fn apply_history(
        &self,
        record: &mut PersistedAgentRuntimeRecord,
        history: &SessionHistory,
    ) {
        if super::titles::missing(record) {
            record.title = super::titles::from_history(history);
            if history
                .descriptor
                .title
                .as_deref()
                .and_then(super::titles::from_prompt)
                .is_none()
                && record.title.is_some()
            {
                record.title_origin = Some(domain::agent_runtime::TitleOrigin::Prompt);
            }
        }
        if let Some(handle) = &mut record.persistence {
            handle.metadata = Some(history.resume_metadata.clone());
        }
        record.archived_at = None;
        record.last_status = AgentRuntimeStatus::Idle;
        record.last_error = None;
        record.updated_at = now_timestamp();
        record.last_activity_at = Some(history.descriptor.last_activity_at.clone());
        record.last_user_message_at = history
            .entries
            .iter()
            .rev()
            .find(|entry| entry.item["type"] == "user_message")
            .map(|entry| entry.timestamp.clone());
        // History that names no thinking level, such as a Codex thread read without its last
        // resume, must not clear the level the session reported.
        let thinking_option_id = history.config.thinking_option_id.clone().or_else(|| {
            record
                .runtime_info
                .as_ref()
                .and_then(|info| info.thinking_option_id.clone())
        });
        record.runtime_info = Some(StoredAgentRuntimeInfo {
            provider: record.provider.clone(),
            session_id: Some(history.descriptor.provider_handle_id.clone()),
            model: history.config.model.clone(),
            thinking_option_id,
            mode_id: record
                .config
                .as_ref()
                .and_then(|config| config.mode_id.clone())
                .or_else(|| Some(self.imported_session_mode(&record.provider).to_owned())),
            extra: history.resume_metadata.get("lastUsage").map(|usage| {
                std::collections::BTreeMap::from([("lastUsage".to_owned(), usage.clone())])
            }),
        });
    }

    /// Mode recorded for an adopted `provider` session whose configuration names none.
    fn imported_session_mode(&self, provider: &str) -> &'static str {
        // An unregistered provider keeps the port's default mode.
        self.clients
            .get(provider)
            .map_or("read-only", |client| client.imported_session_mode())
    }
}

pub(crate) fn canonical(cwd: &str) -> Result<String, ErrorCode> {
    let path = std::path::Path::new(cwd);
    if !path.is_absolute() {
        return Err(ErrorCode::InvalidMessage);
    }
    if !path.is_dir() {
        return Err(ErrorCode::WorkingDirectoryUnavailable);
    }
    path.canonicalize()
        .map_err(|_| ErrorCode::WorkingDirectoryUnavailable)?
        .into_os_string()
        .into_string()
        .map_err(|_| ErrorCode::InvalidMessage)
}

fn matches_query(session: &SessionDescriptor, query: &str) -> bool {
    query.is_empty()
        || [
            Some(session.provider_handle_id.as_str()),
            Some(session.cwd.as_str()),
            session.title.as_deref(),
            session.first_prompt_preview.as_deref(),
            session.last_prompt_preview.as_deref(),
        ]
        .into_iter()
        .flatten()
        .any(|text| text.to_lowercase().contains(query))
}

fn listing_options(
    lookup: CwdLookup,
    options: &ListOptions,
    lookup_cwd: Option<&str>,
) -> ListOptions {
    let mut provider_options = options.clone();
    if lookup == CwdLookup::Requested {
        provider_options.cwd = lookup_cwd.map(str::to_owned);
    }
    provider_options
}

#[cfg(test)]
mod tests;
