use std::borrow::Cow;

use super::{AgentManager, AgentManagerError, AgentTurnEvent};
use crate::support::time::now_timestamp;
use provider_core::ports::agent_session::AgentSessionError;

pub(super) fn failure_message(agent: &super::LiveAgent) -> Cow<'_, str> {
    agent
        .failure_entry
        .as_ref()
        .and_then(|entry| entry.item["message"].as_str())
        .map(Cow::Borrowed)
        .or_else(|| agent.session.failure_message())
        .filter(|message| {
            !message.trim().is_empty()
                && message.len() <= 4096
                && !message
                    .chars()
                    .any(|character| character.is_control() && !matches!(character, '\n' | '\t'))
        })
        .unwrap_or_else(|| {
            Cow::Borrowed(
                agent
                    .failure_diagnostic
                    .map_or("Provider execution failed", |diagnostic| {
                        diagnostic.category.message()
                    }),
            )
        })
}

/// Capture safe failure facts and a stable notice before closing the native session.
fn prepare_failure(agent: &mut super::LiveAgent) {
    if agent.failure_diagnostic.is_none() {
        agent.failure_diagnostic = agent
            .session
            .failure_diagnostic()
            .filter(|diagnostic| diagnostic.will_retry != Some(true));
    }
    let message = failure_message(agent).into_owned();
    set_failure_entry(agent, &message);
}

fn set_failure_entry(agent: &mut super::LiveAgent, message: &str) {
    agent.failure_entry = Some(provider_core::protocol::timeline::NativeItem {
        key: format!("host:provider-failure:{}", uuid::Uuid::new_v4()),
        turn_id: agent.turn.clone(),
        timestamp: now_timestamp(),
        item: serde_json::json!({"type":"error","message":message}),
    });
}

fn event_kind(event: &AgentTurnEvent) -> &'static str {
    match event {
        AgentTurnEvent::Started(_) => "started",
        AgentTurnEvent::CommandsChanged => "commands_changed",
        AgentTurnEvent::Subagent(_) => "subagent",
        AgentTurnEvent::ChildControl { .. } => "child_control",
        AgentTurnEvent::Progress { .. } => "progress",
        AgentTurnEvent::PermissionRequested(_) => "permission_requested",
        AgentTurnEvent::PermissionResolved(_) => "permission_resolved",
        AgentTurnEvent::Timeline(_) => "timeline",
        AgentTurnEvent::History(_) => "history",
        AgentTurnEvent::Retracted(_) => "retracted",
        AgentTurnEvent::Usage(_) => "usage",
        AgentTurnEvent::RequestUsage(_) => "request_usage",
        AgentTurnEvent::RuntimeInfo(_) => "runtime_info",
        AgentTurnEvent::PromptSuggestion(_) => "prompt_suggestion",
        AgentTurnEvent::Completed(_) => "completed",
        AgentTurnEvent::Cancelled => "cancelled",
        AgentTurnEvent::Failed => "failed",
    }
}

/// Commit the prepared notice using its retry-stable identity and timestamp.
/// # Errors
/// Returns registry failure when the notice cannot be committed.
pub(super) fn persist_failure(
    timeline: Option<&crate::storage::timeline::Timeline>,
    id: &str,
    agent: &super::LiveAgent,
) -> Result<(), AgentManagerError> {
    if let Some(timeline) = timeline
        && let Some(entry) = &agent.failure_entry
    {
        timeline
            .append(id, &agent.record.provider, std::slice::from_ref(entry))
            .map_err(|_| AgentManagerError::Registry)?;
    }
    Ok(())
}

/// Close the failed writer and commit its child updates and prepared failure notice.
/// # Errors
/// Returns native close or storage failures; pending settlement remains retryable.
async fn settle_failure(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    timeline: Option<&crate::storage::timeline::Timeline>,
    events: &model::session::SessionEvents,
    id: &str,
    agent: &mut super::LiveAgent,
) -> Result<(), AgentManagerError> {
    if agent.failure_entry.is_none() {
        prepare_failure(agent);
        agent.quota_failure = super::quota_resume::detect(agent).await;
        if let (Some(failure), Some(entry)) = (&agent.quota_failure, &mut agent.failure_entry) {
            entry.item["quotaFailureId"] = serde_json::json!(failure.id);
        }
    }
    agent.session.close().await.map_err(super::map_session)?;
    super::controls::publish_children(registry, timeline, events, agent)?;
    persist_failure(timeline, id, agent)
}

pub(super) async fn drain(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    timeline: Option<&crate::storage::timeline::Timeline>,
    events: &model::session::SessionEvents,
    id: &str,
    agent: &mut super::LiveAgent,
) -> Result<(), AgentManagerError> {
    service_realtime(agent).await?;
    checkpoint_handle(registry, id, agent)?;
    persist_input(registry, id, agent)?;
    for _ in 0..128 {
        if agent.pending.is_none() {
            agent.pending = next_event(agent, id);
        }
        let result = match &agent.pending {
            Some(AgentTurnEvent::RuntimeInfo(info)) => persist_info(registry, id, agent, info),
            Some(AgentTurnEvent::PromptSuggestion(suggestion)) => {
                persist_suggestion(registry, id, agent, suggestion)
            }
            Some(AgentTurnEvent::Started(turn)) => {
                persist_started(registry, timeline, id, agent, turn)
            }
            Some(AgentTurnEvent::CommandsChanged) => {
                publish_commands_changed(timeline, id);
                Ok(())
            }
            Some(AgentTurnEvent::Subagent(event)) => {
                super::controls::publish_subagent(registry, timeline, events, agent, event)
            }
            Some(AgentTurnEvent::ChildControl { token, outcome }) => {
                record_child_control(&mut agent.child_controls, token, outcome);
                Ok(())
            }
            Some(AgentTurnEvent::Usage(usage)) => {
                persist_usage(registry, timeline, id, agent, usage)
            }
            // Additive usage-ledger input, recorded once taken below; it never changes the Agent
            // record or context meter.
            Some(AgentTurnEvent::RequestUsage(_)) => Ok(()),
            Some(AgentTurnEvent::PermissionRequested(request)) => {
                let request = request.clone();
                if !permission_requested(registry, timeline, events, agent, &request).await? {
                    break;
                }
                Ok(())
            }
            Some(AgentTurnEvent::PermissionResolved(request)) => {
                let request = request.clone();
                if !super::child_permissions::Context::new(registry, timeline, events).resolved(
                    agent,
                    &request,
                    &serde_json::json!({"behavior":"deny","message":"Resolved by native provider"}),
                )? {
                    super::controls::resolve_permission(
                        registry, timeline, events, agent, &request,
                    )?;
                }
                Ok(())
            }
            Some(AgentTurnEvent::Progress { observation, entry }) => timeline
                .map_or(Ok(()), |timeline| {
                    timeline.progress(id, &agent.record.provider, observation, entry)
                }),
            Some(AgentTurnEvent::Timeline(entry)) => apply_timeline_entry(
                timeline,
                id,
                &agent.record.provider,
                &mut agent.pending_steers,
                entry,
            ),
            Some(AgentTurnEvent::History(entries)) => apply_history_entries(
                timeline,
                id,
                &agent.record.provider,
                &mut agent.pending_steers,
                entries,
            ),
            Some(AgentTurnEvent::Retracted(keys)) => {
                timeline.map_or(Ok(()), |timeline| timeline.retract(id, keys))
            }
            Some(
                AgentTurnEvent::Completed(_) | AgentTurnEvent::Cancelled | AgentTurnEvent::Failed,
            )
            | None => break,
        };
        match result {
            Ok(()) => take_processed(id, agent),
            // Storage I/O may succeed on the next poll, so the event stays pending for retry.
            Err(model::ErrorCode::AgentIo) => return Err(AgentManagerError::Registry),
            // Any other rejection is deterministic for this event; retrying it would wedge the
            // lane, so the turn fails and the native session is settled instead.
            Err(error) => {
                let kind = agent.pending.as_ref().map_or("unknown", event_kind);
                tracing::warn!(provider = %agent.record.provider, agent_id = %id,
                    event_kind = kind, error_code = ?error, "Native provider event was rejected");
                // Only fixed event names and error codes cross this boundary.
                set_failure_entry(
                    agent,
                    &format!("Provider event rejected ({kind}, {error:?})"),
                );
                agent.pending = Some(AgentTurnEvent::Failed);
                break;
            }
        }
    }
    checkpoint_handle(registry, id, agent)?;
    settle_pending(registry, timeline, events, id, agent).await
}

async fn settle_pending(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    timeline: Option<&crate::storage::timeline::Timeline>,
    events: &model::session::SessionEvents,
    id: &str,
    agent: &mut super::LiveAgent,
) -> Result<(), AgentManagerError> {
    super::child_permissions::Context::new(registry, timeline, events).reconcile(agent)?;
    if matches!(agent.pending, Some(AgentTurnEvent::Cancelled)) {
        super::child_permissions::Context::new(registry, timeline, events).expire(agent)?;
    }
    if matches!(agent.pending, Some(AgentTurnEvent::Failed)) {
        settle_failure(registry, timeline, events, id, agent).await?;
        super::child_permissions::Context::new(registry, timeline, events).expire(agent)?;
    }
    super::turn_changes::settle(timeline, agent).await;
    Ok(())
}

async fn permission_requested(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    timeline: Option<&crate::storage::timeline::Timeline>,
    events: &model::session::SessionEvents,
    agent: &mut super::LiveAgent,
    request: &serde_json::Value,
) -> Result<bool, AgentManagerError> {
    if agent.record.internal && agent.record.owner.is_some() {
        let Some(request_id) = request["id"].as_str() else {
            agent.pending = Some(AgentTurnEvent::Failed);
            return Ok(false);
        };
        // Bot turns cannot acquire permissions or wait for interactive approval.
        if agent
            .session
            .respond_permission(request_id, &serde_json::json!({"behavior":"deny"}))
            .await
            .is_err()
        {
            agent.pending = Some(AgentTurnEvent::Failed);
            return Ok(false);
        }
        return Ok(true);
    }
    if !super::child_permissions::Context::new(registry, timeline, events)
        .requested(agent, request)?
    {
        super::controls::publish_permission(registry, timeline, events, &agent.record, request)?;
    }
    // An approval can wait for hours.
    agent.checkpoint = super::turn_changes::CheckpointState::Due;
    Ok(true)
}

fn apply_timeline_entry(
    timeline: Option<&crate::storage::timeline::Timeline>,
    id: &str,
    provider: &str,
    pending_steers: &mut Vec<crate::storage::timeline::inbox::QueuedInputSummary>,
    entry: &provider_core::protocol::timeline::NativeItem,
) -> Result<(), model::ErrorCode> {
    let confirmed = canonical_user_id(entry);
    let result = timeline.map_or(Ok(()), |timeline| {
        timeline
            .append(id, provider, std::slice::from_ref(entry))
            .map(|_| ())
    });
    if result.is_ok()
        && let Some(client_id) = confirmed
    {
        retire_pending_steers(timeline, id, provider, pending_steers, &[client_id]);
    }
    result
}

fn apply_history_entries(
    timeline: Option<&crate::storage::timeline::Timeline>,
    id: &str,
    provider: &str,
    pending_steers: &mut Vec<crate::storage::timeline::inbox::QueuedInputSummary>,
    entries: &[provider_core::protocol::timeline::NativeItem],
) -> Result<(), model::ErrorCode> {
    let confirmed: Vec<String> = entries.iter().filter_map(canonical_user_id).collect();
    let result = timeline.map_or(Ok(()), |timeline| {
        timeline.reconcile(id, provider, entries).map(|_| ())
    });
    if result.is_ok() && !confirmed.is_empty() {
        retire_pending_steers(timeline, id, provider, pending_steers, &confirmed);
    }
    result
}

fn canonical_user_id(entry: &provider_core::protocol::timeline::NativeItem) -> Option<String> {
    (entry.item["type"] == "user_message")
        .then(|| entry.item["clientMessageId"].as_str())
        .flatten()
        .map(str::to_owned)
}

fn retire_pending_steers(
    timeline: Option<&crate::storage::timeline::Timeline>,
    id: &str,
    provider: &str,
    pending_steers: &mut Vec<crate::storage::timeline::inbox::QueuedInputSummary>,
    confirmed: &[String],
) {
    let before = pending_steers.len();
    if before == 0 {
        return;
    }
    pending_steers.retain(|item| !confirmed.contains(&item.message_id));
    if pending_steers.len() == before {
        return;
    }
    let Some(timeline) = timeline else {
        return;
    };
    let next_turn = timeline
        .queued_summaries(id, super::recovery::RESTART_INPUT_PREFIX)
        .unwrap_or_default();
    let queue = crate::storage::timeline::inbox::InputQueueSnapshot {
        next_turn,
        next_step: pending_steers.clone(),
    };
    timeline.events().publish(
        id,
        "agent_stream",
        &serde_json::json!({
            "agentId": id,
            "event": {"type": "queue_updated", "provider": provider, "queue": queue},
            "timestamp": now_timestamp(),
        }),
    );
}

fn next_event(agent: &mut super::LiveAgent, id: &str) -> Option<AgentTurnEvent> {
    match agent.session.poll_turn() {
        Ok(event) => event,
        Err(error) => {
            tracing::warn!(provider = %agent.record.provider, agent_id = %id,
                operation = "poll", error_kind = %error, "Native provider observation failed");
            Some(AgentTurnEvent::Failed)
        }
    }
}

fn publish_commands_changed(timeline: Option<&crate::storage::timeline::Timeline>, id: &str) {
    if let Some(timeline) = timeline {
        timeline.events().publish(
            id,
            "agent_stream",
            &serde_json::json!({
                "agentId": id, "event": {"type": "commands_changed"}, "timestamp": now_timestamp()
            }),
        );
    }
}

async fn service_realtime(agent: &mut super::LiveAgent) -> Result<(), AgentManagerError> {
    agent
        .session
        .service_realtime()
        .await
        .map_err(super::map_session)
}

fn record_child_control(
    pending: &mut std::collections::BTreeMap<
        String,
        Option<provider_core::ports::controls::ChildControlOutcome>,
    >,
    token: &str,
    outcome: &provider_core::ports::controls::ChildControlOutcome,
) {
    if let Some(slot) = pending.get_mut(token) {
        slot.get_or_insert_with(|| outcome.clone());
    }
}

fn persist_info(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    id: &str,
    agent: &super::LiveAgent,
    info: &domain::agent_runtime::StoredAgentRuntimeInfo,
) -> Result<(), model::ErrorCode> {
    if !super::valid_runtime_info(info, agent.session.provider(), &agent.record.provider) {
        return Err(model::ErrorCode::InvalidMessage);
    }
    registry
        .update_status(id, &|record| {
            let mut next = record.clone();
            let mut info = info.clone();
            preserve_host_facts(&mut info, record.runtime_info.as_ref());
            next.runtime_info = Some(info);
            next
        })
        .map_err(|_| model::ErrorCode::AgentIo)?
        .ok_or(model::ErrorCode::AgentNotFound)?;
    Ok(())
}

/// Keep the prompt the provider predicted for Agent `id` on its record.
///
/// A prediction the host does not show for the turn that ended, one that a later turn overtook
/// and one with no usable text are dropped: none of them is a reason to fail the session.
///
/// # Errors
/// Returns `AgentIo` when the record cannot be written and `AgentNotFound` when it is gone.
fn persist_suggestion(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    id: &str,
    agent: &super::LiveAgent,
    suggestion: &str,
) -> Result<(), model::ErrorCode> {
    let Some(text) = super::suggestions::text(suggestion).filter(|_| {
        agent.predictions == super::suggestions::Predictions::Kept && agent.turn.is_none()
    }) else {
        return Ok(());
    };
    registry
        .update_status(id, &|record| {
            let mut next = record.clone();
            super::suggestions::keep(&mut next, text);
            next
        })
        .map_err(|_| model::ErrorCode::AgentIo)?
        .ok_or(model::ErrorCode::AgentNotFound)?;
    Ok(())
}

fn persist_started(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    timeline: Option<&crate::storage::timeline::Timeline>,
    id: &str,
    agent: &super::LiveAgent,
    turn: &str,
) -> Result<(), model::ErrorCode> {
    use model::ErrorCode;
    use serde_json::json;
    if turn.is_empty()
        || turn.len() > 512
        || agent.turn.as_deref().is_some_and(|active| active != turn)
    {
        return Err(ErrorCode::InvalidMessage);
    }
    registry
        .update(id, &|current| {
            let mut next = current.clone();
            next.last_status = domain::agent_runtime::AgentRuntimeStatus::Running;
            next.updated_at = now_timestamp();
            next.last_activity_at = Some(next.updated_at.clone());
            next.last_error = None;
            if next.attention_reason == Some(domain::agent_runtime::AgentAttentionReason::Finished)
            {
                next.requires_attention = false;
                next.attention_reason = None;
                next.attention_timestamp = None;
            }
            super::quota_resume::clear(&mut next);
            super::suggestions::clear(&mut next);
            next
        })
        .map_err(|_| ErrorCode::AgentIo)?
        .ok_or(ErrorCode::AgentNotFound)?;
    if let Some(timeline) = timeline {
        timeline.events().publish(
            id,
            "agent_stream",
            &json!({"agentId":id,"event":{
            "type":"turn_started","provider":agent.record.provider,"turnId":turn},
            "timestamp":now_timestamp()}),
        );
    }
    Ok(())
}

/// Take the processed pending event of Agent `id`, adopting a started turn or recording usage.
fn take_processed(id: &str, agent: &mut super::LiveAgent) {
    if let (Some(observation), Some(event)) = (&mut agent.baseline, &agent.pending) {
        observation.record(event, agent.turn.as_deref());
    }
    if let Some(AgentTurnEvent::Progress { entry, .. } | AgentTurnEvent::Timeline(entry)) =
        &agent.pending
        && entry.turn_id == agent.turn
        && entry.item["type"] == "assistant_message"
        && let Some(text) = entry.item["text"].as_str()
    {
        agent.calls.observe_text(text);
    }
    // Streamed progress only reaches the Timeline; anything else may change what readers observe.
    if !matches!(agent.pending, Some(AgentTurnEvent::Progress { .. })) {
        agent.observation = super::Observation::Stale;
    }
    match agent.pending.take() {
        Some(AgentTurnEvent::Started(turn)) => adopt_started(agent, turn),
        Some(AgentTurnEvent::RequestUsage(usage)) => agent.calls.record(id, usage),
        // `drain` fully handles every other processed event; terminal events never get here
        // because its loop breaks on them.
        Some(
            AgentTurnEvent::RuntimeInfo(_)
            | AgentTurnEvent::PromptSuggestion(_)
            | AgentTurnEvent::CommandsChanged
            | AgentTurnEvent::Usage(_)
            | AgentTurnEvent::Subagent(_)
            | AgentTurnEvent::ChildControl { .. }
            | AgentTurnEvent::PermissionRequested(_)
            | AgentTurnEvent::PermissionResolved(_)
            | AgentTurnEvent::Progress { .. }
            | AgentTurnEvent::Timeline(_)
            | AgentTurnEvent::History(_)
            | AgentTurnEvent::Retracted(_)
            | AgentTurnEvent::Completed(_)
            | AgentTurnEvent::Cancelled
            | AgentTurnEvent::Failed,
        )
        | None => {}
    }
}

/// Make the persisted `turn` the Agent's active turn.
///
/// A turn that the host did not start, such as a Codex goal continuation, opens an autonomous
/// ledger call; a host-started turn already has its call.
fn adopt_started(agent: &mut super::LiveAgent, turn: String) {
    if agent.turn.is_none() {
        let model = super::ledger::model(
            agent.record.runtime_info.as_ref(),
            agent.record.config.as_ref(),
        );
        agent.calls.begin(
            turn.clone(),
            &agent.record,
            model,
            crate::ports::usage_ledger::CallSource::Autonomous,
        );
    }
    agent.latest_turn = Some(turn.clone());
    agent.turn = Some(turn);
}

fn persist_usage(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    timeline: Option<&crate::storage::timeline::Timeline>,
    id: &str,
    agent: &super::LiveAgent,
    usage: &provider_core::protocol::usage::AgentUsage,
) -> Result<(), model::ErrorCode> {
    use model::ErrorCode;
    use serde_json::json;
    if !usage.is_valid() {
        return Err(ErrorCode::ResourceExhausted);
    }
    let value = serde_json::to_value(usage).map_err(|_| ErrorCode::AgentIo)?;
    registry
        .update_status(id, &|current| {
            let mut next = current.clone();
            if let Some(info) = &mut next.runtime_info {
                info.extra
                    .get_or_insert_with(Default::default)
                    .insert("lastUsage".to_owned(), value.clone());
            }
            next
        })
        .map_err(|_| ErrorCode::AgentIo)?
        .ok_or(ErrorCode::AgentNotFound)?;
    if let Some(timeline) = timeline {
        let mut event = json!({"type":"usage_updated","provider":agent.record.provider,
            "usage":usage});
        if let Some(turn) = &agent.turn {
            event["turnId"] = json!(turn);
        }
        timeline.events().publish(
            id,
            "agent_stream",
            &json!({"agentId":id,"event":event,"timestamp":now_timestamp()}),
        );
    }
    Ok(())
}

/// Carry the runtime facts the host keeps beside the provider's own (the last usage and the
/// predicted prompt) from `previous` into `info`, which a provider report is about to replace
/// it with.
pub(super) fn preserve_host_facts(
    info: &mut domain::agent_runtime::StoredAgentRuntimeInfo,
    previous: Option<&domain::agent_runtime::StoredAgentRuntimeInfo>,
) {
    let Some(previous) = previous.and_then(|info| info.extra.as_ref()) else {
        return;
    };
    for fact in ["lastUsage", super::suggestions::FACT] {
        if let Some(value) = previous.get(fact) {
            info.extra
                .get_or_insert_with(Default::default)
                .insert(fact.to_owned(), value.clone());
        }
    }
}

pub(super) fn attach_usage(
    event: &mut serde_json::Value,
    record: Option<&domain::agent_runtime::PersistedAgentRuntimeRecord>,
) {
    if let Some(usage) = record
        .and_then(|record| record.runtime_info.as_ref())
        .and_then(|info| info.extra.as_ref())
        .and_then(|extra| extra.get("lastUsage"))
    {
        event["usage"] = usage.clone();
    }
}

pub(super) fn publish_terminal(
    timeline: Option<&crate::storage::timeline::Timeline>,
    id: &str,
    agent: &super::LiveAgent,
    terminal: &AgentTurnEvent,
    committed: Option<&domain::agent_runtime::PersistedAgentRuntimeRecord>,
) {
    use serde_json::json;
    if let AgentTurnEvent::Completed(message) = terminal
        && let Some(observer) = &agent.last_message_observer
    {
        observer.send_replace(message.clone());
    }
    let failed = matches!(terminal, AgentTurnEvent::Failed);
    let cancelled = matches!(terminal, AgentTurnEvent::Cancelled);
    let mut event = json!({"type":if failed {"turn_failed"} else if cancelled {
        "turn_canceled"} else {"turn_completed"}, "provider":agent.record.provider});
    if let Some(turn) = &agent.turn {
        event["turnId"] = json!(turn);
    }
    if failed {
        let diagnostic = agent.failure_diagnostic.unwrap_or_else(|| {
            provider_core::ports::diagnostics::Diagnostic::new(
                provider_core::ports::diagnostics::Category::Unknown,
                "session",
            )
        });
        tracing::error!(provider = %agent.record.provider, agent_id = %agent.record.id,
            turn_id = agent.turn.as_deref(), category = diagnostic.category.code(),
            source = diagnostic.source, native_code = diagnostic.native_code,
            http_status = diagnostic.http_status, message = diagnostic.category.message(),
            "Native provider turn failed");
        event["error"] = json!(
            committed
                .and_then(|record| record.last_error.as_deref())
                .map_or_else(|| failure_message(agent), Cow::Borrowed)
        );
    }
    let Some(timeline) = timeline else {
        return;
    };
    if cancelled {
        event["reason"] = json!("interrupted");
    }
    if !failed && !cancelled {
        attach_usage(&mut event, committed);
    }
    timeline.events().publish(
        id,
        "agent_stream",
        &json!({"agentId":id,"event":event,
        "timestamp":committed.map_or_else(now_timestamp, |record|record.updated_at.clone())}),
    );
}

impl AgentManager {
    /// Send text to the current native turn, or start a turn when already idle.
    /// The default `send` path remains exclusive for callers that own an entire turn.
    /// # Errors
    /// Returns invalid input, archived state, rejected admission or provider/storage failure.
    /// An uncertain admission closes the failed session; input is never automatically retried.
    #[cfg(test)]
    pub(crate) async fn send_steering(
        &mut self,
        agent_id: &str,
        text: &str,
    ) -> Result<(), AgentManagerError> {
        self.steer_input(
            agent_id,
            &provider_core::protocol::prompt::AgentPrompt::text(text),
        )
        .await
    }

    /// Admit all rich content into the active turn, or start a turn if already idle.
    /// # Errors
    /// Invalid input and definitive rejection preserve the active session; uncertainty closes it.
    pub(crate) async fn steer_input(
        &mut self,
        agent_id: &str,
        prompt: &provider_core::protocol::prompt::AgentPrompt,
    ) -> Result<(), AgentManagerError> {
        prompt
            .validate()
            .map_err(|_| AgentManagerError::InvalidRequest)?;
        if self.active_turn(agent_id).is_none() {
            return self.send_input(agent_id, prompt).await;
        }
        let record = self
            .registry
            .get(agent_id)
            .map_err(super::map_registry)?
            .ok_or_else(|| AgentManagerError::NotFound(agent_id.to_owned()))?;
        if record.archived_at.is_some() {
            return Err(AgentManagerError::Busy);
        }
        let agent = self
            .live
            .get_mut(agent_id)
            .ok_or(AgentManagerError::Session)?;
        let turn = agent.turn.as_deref().ok_or(AgentManagerError::Busy)?;
        match agent.session.steer_input(turn, prompt).await {
            Ok(()) => {
                // Admission has already happened. Retry metadata separately so a failed write
                // cannot imply that resubmitting the input is safe.
                agent.pending_input_at = Some(now_timestamp());
                Ok(())
            }
            Err(
                AgentSessionError::Rejected
                | AgentSessionError::Busy
                | AgentSessionError::CommandCatalogChanged,
            ) => Err(AgentManagerError::Busy),
            Err(
                error @ (AgentSessionError::Failed
                | AgentSessionError::Unavailable
                | AgentSessionError::SignInRequired
                | AgentSessionError::History(_)),
            ) => {
                agent.pending = Some(AgentTurnEvent::Failed);
                self.poll().await?;
                Err(super::map_session(error))
            }
        }
    }
}

pub(super) fn persist_input(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    agent_id: &str,
    agent: &mut super::LiveAgent,
) -> Result<(), AgentManagerError> {
    let Some(now) = &agent.pending_input_at else {
        return Ok(());
    };
    registry
        .update_status(agent_id, &|current| {
            let mut next = current.clone();
            next.updated_at.clone_from(now);
            next.last_user_message_at = Some(now.clone());
            next.last_activity_at = Some(now.clone());
            next
        })
        .map_err(super::map_registry)?;
    agent.pending_input_at = None;
    Ok(())
}

/// Record the native handle during a drain, failing the turn on a deterministic rejection.
/// # Errors
/// Returns registry I/O failures so the handle is retried on the next poll.
fn checkpoint_handle(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    agent_id: &str,
    agent: &mut super::LiveAgent,
) -> Result<(), AgentManagerError> {
    match persist_handle(registry, agent_id, agent) {
        Err(error @ (AgentManagerError::Session | AgentManagerError::NotFound(_))) => {
            tracing::warn!(provider = %agent.record.provider, agent_id = %agent_id,
                error_kind = %error, "Native provider handle could not be recorded");
            agent.pending = Some(AgentTurnEvent::Failed);
            Ok(())
        }
        result => result,
    }
}

pub(super) fn persist_handle(
    registry: &dyn domain::agent_runtime::registry::AgentRuntimeRegistry,
    agent_id: &str,
    agent: &mut super::LiveAgent,
) -> Result<(), AgentManagerError> {
    let Some(handle) = agent.session.persistence() else {
        return Ok(());
    };
    if agent.record.persistence.as_ref() == Some(&handle) {
        return Ok(());
    }
    if handle.provider != agent.record.provider
        || handle.session_id.is_empty()
        || serde_json::to_vec(&handle)
            .map_err(|_| AgentManagerError::Session)?
            .len()
            > 256 * 1024
    {
        return Err(AgentManagerError::Session);
    }
    registry
        .update(agent_id, &|current| {
            let mut next = current.clone();
            next.persistence = Some(handle.clone());
            if let Some(info) = &mut next.runtime_info {
                info.session_id = Some(handle.session_id.clone());
            }
            next
        })
        .map_err(super::map_registry)?
        .ok_or_else(|| AgentManagerError::NotFound(agent_id.to_owned()))?;
    agent.record.persistence = Some(handle);
    Ok(())
}
