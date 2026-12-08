//! Rewind a conversation by forking the native event prefix before a chosen user message.
use std::collections::BTreeMap;

use domain::agent_runtime::AgentPersistenceHandle;
use serde_json::{Value, json};

use super::super::DeepSeekHarnessClient;
use super::{history, native_sessions, projection, runtime::Runtime, session};
use provider_core::ports::agent_session::{AgentSessionError, AgentSessionSpec};
use provider_core::ports::native_history::SessionHistory;
use provider_native::acp_config::text;

/// Fork `handle`'s session into a new session holding every event before the user message
/// `message`, leaving the source untouched. Runs on a private Host closed before returning.
///
/// # Errors
///
/// Returns `Rejected` for an invalid handle, an active source, or a target that is unknown,
/// ambiguous, not human input, or cannot be cut outside a turn with no queued input.
/// Returns `Unavailable` when the Host has no fork endpoint, and `Failed` when the fork fails
/// or its history is not exactly the inherited prefix.
pub(crate) async fn rewind(
    client: &DeepSeekHarnessClient,
    handle: &AgentPersistenceHandle,
    spec: &AgentSessionSpec,
    message: &str,
) -> Result<SessionHistory, AgentSessionError> {
    session::validate_identity(spec, Some(handle))?;
    native_sessions::validate_id(&handle.session_id)?;
    let mut runtime =
        Runtime::open_with(client, &spec.cwd, spec.workspace_id.as_deref(), None).await?;
    let result = fork(&runtime, client, &handle.session_id, &spec.cwd, message).await;
    let closed = runtime.close().await;
    let history = result?;
    closed?;
    Ok(history)
}

async fn fork(
    runtime: &Runtime,
    client: &DeepSeekHarnessClient,
    source_id: &str,
    cwd: &str,
    message: &str,
) -> Result<SessionHistory, AgentSessionError> {
    let source = history::read_records(runtime, source_id, cwd).await?;
    if source.active {
        return Err(AgentSessionError::Rejected);
    }
    let at = cut(&source.records, message)?;
    let forked = runtime
        .api
        .optional_call(
            "session/fork",
            json!({"request":{"sessionId":source_id,"atSeq":at}}),
        )
        .await
        .map_err(|_| AgentSessionError::Failed)?
        .ok_or(AgentSessionError::Unavailable)?;
    let id = text(&forked, "sessionId")?;
    native_sessions::validate_id(id).map_err(|_| AgentSessionError::Failed)?;
    if id == source_id {
        return Err(AgentSessionError::Failed);
    }
    let child = history::read_records(runtime, id, cwd)
        .await
        .map_err(|_| AgentSessionError::Failed)?;
    if child.active || !inherits(&source.records[..=at], &child.records) {
        return Err(AgentSessionError::Failed);
    }
    let journal = history::project_journal(runtime, client, id, child).await?;
    native_sessions::describe(runtime, id, cwd, journal).await
}

/// Select the inclusive fork boundary for `message`: the event just before the inbox splice
/// that queued it. Records must be the complete contiguous log from seq 0, so index is seq.
///
/// # Errors
///
/// Returns `Rejected` unless exactly one human `user/message` has the id, one splice queued
/// it, no display row lies between the boundary and the message, and the prefix ends outside
/// a turn with an empty inbox. Returns `Failed` for a malformed inbox splice.
fn cut(records: &[Value], message: &str) -> Result<usize, AgentSessionError> {
    let mut targets = records.iter().enumerate().filter(|(_, record)| {
        projection::is_user_message(&record["event"]) && record["event"]["data"]["id"] == message
    });
    let (Some((target, _)), None) = (targets.next(), targets.next()) else {
        return Err(AgentSessionError::Rejected);
    };
    let splice = records[..target]
        .iter()
        .position(|record| {
            record["event"]["type"] == "agent/inbox/spliced"
                && record["event"]["data"]["inserted"]
                    .as_array()
                    .is_some_and(|items| items.iter().any(|item| item["id"] == message))
        })
        .ok_or(AgentSessionError::Rejected)?;
    let at = splice.checked_sub(1).ok_or(AgentSessionError::Rejected)?;
    if records[splice..target]
        .iter()
        .any(|record| projection::displays(&record["event"]))
        || !settled(&records[..=at])?
    {
        return Err(AgentSessionError::Rejected);
    }
    Ok(at)
}

/// Whether a prefix ends outside any turn with every inbox empty, so its fork has no
/// synthetic closers and no queued input to deliver.
fn settled(records: &[Value]) -> Result<bool, AgentSessionError> {
    let mut open = false;
    let mut inboxes = BTreeMap::<&str, u64>::new();
    for record in records {
        let event = &record["event"];
        match event["type"].as_str() {
            Some("turn/start") => open = true,
            Some("turn/end") => open = false,
            Some("agent/inbox/spliced") => {
                let data = &event["data"];
                let removed = data.get("removedCount").map_or(Some(0), Value::as_u64);
                let inserted = data["inserted"].as_array().map(Vec::len);
                let length = inboxes.entry(text(data, "target")?).or_default();
                *length = removed
                    .and_then(|removed| length.checked_sub(removed))
                    .zip(inserted.and_then(|inserted| u64::try_from(inserted).ok()))
                    .and_then(|(kept, inserted)| kept.checked_add(inserted))
                    .ok_or(AgentSessionError::Failed)?;
            }
            _ => {}
        }
    }
    Ok(!open && inboxes.values().all(|length| *length == 0))
}

/// Whether a fork's records are exactly the inherited source prefix followed by its
/// inherited end-of-seed marker, with no synthetic closers or later events.
fn inherits(prefix: &[Value], child: &[Value]) -> bool {
    child.split_last().is_some_and(|(seed, inherited)| {
        inherited == prefix
            && seed["event"]["type"] == "session/end-seed"
            && seed["event"]["data"]["inherited"] == true
    })
}

#[cfg(test)]
mod tests;
