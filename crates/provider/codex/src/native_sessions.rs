use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use chrono::DateTime;
use secrecy::ExposeSecret;
use serde_json::{Value, json};

use super::{CodexClient, Transport, discovery, validate_config};
use domain::agent_runtime::AgentPersistenceHandle;
use provider_core::ports::agent_session::{AgentResumePurpose, AgentSessionError};
use provider_core::ports::native_history::{ListOptions, SessionDescriptor, SessionHistory};

/// Handle metadata key of a thread that has had no turn. Codex writes a thread's rollout with
/// its first turn, so until then only the app-server that started the thread knows it.
pub(super) const UNSAVED: &str = "unsavedThread";

/// Whether `handle` names a thread that had no turn when its session last described it.
pub(super) fn unsaved(handle: &AgentPersistenceHandle) -> bool {
    handle
        .metadata
        .as_ref()
        .is_some_and(|metadata| metadata.get(UNSAVED) == Some(&Value::Bool(true)))
}

/// Recognize only the native rejections of reading or resuming a `thread` without a rollout.
pub(super) fn missing(message: &str, thread: &str) -> bool {
    !thread.is_empty()
        && (message == format!("thread not loaded: {thread}")
            || message == format!("no rollout found for thread id {thread}"))
}

/// Whether the request `transport` just rejected failed because Codex has no saved `thread`.
pub(super) fn lost(transport: &Transport, thread: &str) -> bool {
    transport
        .rpc_error
        .as_ref()
        .is_some_and(|error| missing(error.expose_secret(), thread))
}

/// The empty history of thread `id` in `cwd`, which is still unsaved after it is read.
fn unsaved_history(id: &str, cwd: &str) -> SessionHistory {
    let now = discovery::timestamp();
    SessionHistory {
        resume_metadata: BTreeMap::from([(UNSAVED.to_owned(), json!(true))]),
        parent_id: None,
        descriptor: SessionDescriptor {
            provider_id: "codex".to_owned(),
            provider_label: "Codex".to_owned(),
            provider_handle_id: id.to_owned(),
            cwd: cwd.to_owned(),
            title: None,
            first_prompt_preview: None,
            last_prompt_preview: None,
            last_activity_at: now.clone(),
        },
        created_at: now,
        config: domain::agent_runtime::StoredAgentConfig {
            mode_id: Some("read-only".to_owned()),
            ..Default::default()
        },
        active: false,
        entries: Vec::new(),
    }
}

/// Open the thread that `method` and `params` name on `transport`, standing in for one that
/// `resume` marks unsaved and Codex no longer knows.
///
/// Returns the native response and whether a new thread replaced the requested one: a history
/// read describes the empty thread under its own id, an interactive resume starts a thread with
/// the same launch parameters.
///
/// # Errors
/// Returns every other failure of the request, and the failure to start the replacement.
pub(super) async fn open_thread(
    transport: &mut Transport,
    method: &str,
    mut params: Value,
    resume: Option<(&AgentPersistenceHandle, AgentResumePurpose)>,
) -> Result<(Value, bool), AgentSessionError> {
    let response = if method == "thread/resume" {
        self::resume(transport, params.clone()).await
    } else {
        transport.request(method, params.clone()).await
    };
    let Some((handle, purpose)) = resume.filter(|(handle, _)| {
        response == Err(AgentSessionError::Rejected)
            && unsaved(handle)
            && lost(transport, &handle.session_id)
    }) else {
        return Ok((response?, false));
    };
    if purpose == AgentResumePurpose::History {
        return Ok((json!({"thread":{"id":handle.session_id}}), false));
    }
    if let Some(fields) = params.as_object_mut() {
        fields.remove("threadId");
    }
    let started = transport.request("thread/start", params).await?;
    transport.diagnostics.clear();
    transport.failure.clear();
    Ok((started, true))
}

/// Recognize only the native archived-thread rejection for the requested identity.
pub(super) fn archived(message: &str, thread: &str) -> bool {
    !thread.is_empty()
        && message
            == format!(
                "session {thread} is archived. Run `codex unarchive {thread}` to unarchive it first."
            )
}

/// Recognize the harmless race where another client already unarchived this thread.
pub(super) fn already_unarchived(message: &str, thread: &str) -> bool {
    !thread.is_empty()
        && message.ends_with(&format!("no archived rollout found for thread id {thread}"))
}

/// Resume an interactive thread, unarchiving only after its exact native rejection.
/// Returns unrelated RPC errors without retrying the resume or submitting inference.
pub(super) async fn resume(
    transport: &mut Transport,
    mut params: Value,
) -> Result<Value, AgentSessionError> {
    params["excludeTurns"] = json!(true);
    let response = transport.request("thread/resume", params.clone()).await;
    let thread = params["threadId"]
        .as_str()
        .ok_or(AgentSessionError::Rejected)?;
    if response != Err(AgentSessionError::Rejected)
        || !transport
            .rpc_error
            .as_ref()
            .is_some_and(|error| archived(error.expose_secret(), thread))
    {
        return response;
    }
    match transport
        .request("thread/unarchive", json!({"threadId":thread}))
        .await
    {
        Ok(_) => {}
        Err(AgentSessionError::Rejected)
            if transport
                .rpc_error
                .as_ref()
                .is_some_and(|error| already_unarchived(error.expose_secret(), thread)) => {}
        Err(error) => return Err(error),
    }
    transport.request("thread/resume", params).await
}

impl CodexClient {
    pub(super) async fn list_native(
        &self,
        options: &ListOptions,
    ) -> Result<Vec<SessionDescriptor>, AgentSessionError> {
        if !(1..=4096).contains(&options.scan_limit) {
            return Err(AgentSessionError::Rejected);
        }
        let cwd = options.cwd.clone().map_or_else(
            || std::env::current_dir().map_err(|_| AgentSessionError::Failed),
            |cwd| Ok(cwd.into()),
        )?;
        let cwd = cwd.to_str().ok_or(AgentSessionError::Failed)?;
        let mut transport = self.launch_transport(cwd, false)?;
        let result = async {
            transport.initialize().await?;
            list_pages(&mut transport, options).await
        }
        .await;
        transport.close().await?;
        result
    }

    pub(super) async fn inspect_native(
        &self,
        handle: &AgentPersistenceHandle,
        cwd: &str,
    ) -> Result<SessionHistory, AgentSessionError> {
        self.inspect_window(handle, cwd, super::realtime_history::Read::Complete)
            .await
            .map(|(history, _)| history)
    }

    /// Validate the native identity before reading a complete replay or an older display window.
    ///
    /// A thread that `handle` marks unsaved has nothing to read once Codex no longer knows it:
    /// that exact rejection yields an empty history instead of an error.
    pub(super) async fn inspect_window(
        &self,
        handle: &AgentPersistenceHandle,
        cwd: &str,
        read: super::realtime_history::Read<'_>,
    ) -> Result<(SessionHistory, Option<String>), AgentSessionError> {
        let id = handle.session_id.as_str();
        let mut transport = self.launch_transport(cwd, false)?;
        let result = async {
            transport.initialize().await?;
            let response = match transport
                .request("thread/read", json!({"threadId":id,"includeTurns":false}))
                .await
            {
                Err(AgentSessionError::Rejected) if unsaved(handle) && lost(&transport, id) => {
                    return Ok((unsaved_history(id, cwd), None));
                }
                response => response?,
            };
            let directory = Path::new(cwd)
                .canonicalize()
                .map_err(|_| AgentSessionError::Failed)?;
            let checked_history = |thread: &Value| {
                let history = history_with_images(thread, &self.images)?;
                if history.descriptor.provider_handle_id != id
                    || Path::new(&history.descriptor.cwd)
                        .canonicalize()
                        .map_err(|_| AgentSessionError::Failed)?
                        != directory
                {
                    return Err(AgentSessionError::Failed);
                }
                Ok(history)
            };
            let mut history = checked_history(&response["thread"])?;
            if let Some(page) = super::realtime_history::window(
                &mut transport,
                &response["thread"],
                &self.images,
                read,
            )
            .await?
            {
                history.entries = page.entries;
                return Ok((history, page.older));
            }
            let response = transport
                .request("thread/read", json!({"threadId":id,"includeTurns":true}))
                .await?;
            Ok((checked_history(&response["thread"])?, None))
        }
        .await;
        transport.close().await?;
        result
    }
}

async fn list_pages(
    transport: &mut Transport,
    options: &ListOptions,
) -> Result<Vec<SessionDescriptor>, AgentSessionError> {
    let mut cursor: Option<String> = None;
    let mut seen = BTreeSet::new();
    let mut sessions = BTreeMap::new();
    loop {
        let page = transport
            .request(
                "thread/list",
                json!({"cursor":cursor,"limit":100,"sortKey":"updated_at",
                    "sortDirection":"desc","cwd":options.cwd,"archived":false,
                    "modelProviders":[],"sourceKinds":[]}),
            )
            .await?;
        let entries = page["data"].as_array().ok_or(AgentSessionError::Failed)?;
        for entry in entries {
            if entry["ephemeral"] == true || parent(entry)?.is_some() {
                continue;
            }
            let descriptor = descriptor(entry)?;
            sessions
                .entry(descriptor.provider_handle_id.clone())
                .or_insert(descriptor);
            if sessions.len() >= options.scan_limit {
                return Ok(sessions.into_values().collect());
            }
        }
        cursor = match &page["nextCursor"] {
            Value::Null => return Ok(sessions.into_values().collect()),
            Value::String(value) if !value.is_empty() => Some(value.clone()),
            _ => return Err(AgentSessionError::Failed),
        };
        if seen.len() >= 64 || !seen.insert(cursor.clone()) {
            return Err(AgentSessionError::Failed);
        }
    }
}

pub(super) fn descriptor(thread: &Value) -> Result<SessionDescriptor, AgentSessionError> {
    let id = text(thread, "id")?;
    let cwd = text(thread, "cwd")?;
    if !Path::new(cwd).is_absolute() {
        return Err(AgentSessionError::Failed);
    }
    Ok(SessionDescriptor {
        provider_id: "codex".to_owned(),
        provider_label: "Codex".to_owned(),
        provider_handle_id: id.to_owned(),
        cwd: cwd.to_owned(),
        title: nonempty(thread["name"].as_str()),
        first_prompt_preview: nonempty(thread["preview"].as_str()),
        last_prompt_preview: None,
        last_activity_at: timestamp(&thread["updatedAt"])?,
    })
}

#[cfg(test)]
pub(super) fn history(thread: &Value) -> Result<SessionHistory, AgentSessionError> {
    history_with_images(thread, &provider_native::images::ImageStore::default())
}

pub(super) fn history_with_images(
    thread: &Value,
    images: &provider_native::images::ImageStore,
) -> Result<SessionHistory, AgentSessionError> {
    let descriptor = descriptor(thread)?;
    let created_at = timestamp(&thread["createdAt"])?;
    let config = domain::agent_runtime::StoredAgentConfig {
        model: nonempty(thread["model"].as_str()),
        thinking_option_id: nonempty(thread["reasoningEffort"].as_str()),
        mode_id: Some("read-only".to_owned()),
        ..Default::default()
    };
    validate_config(&config)?;
    let mut active = match thread.pointer("/status/type").and_then(Value::as_str) {
        Some("idle" | "notLoaded" | "systemError") => false,
        Some("active") => true,
        _ => return Err(AgentSessionError::Failed),
    };
    let turns = thread["turns"]
        .as_array()
        .ok_or(AgentSessionError::Failed)?;
    let mut entries = Vec::new();
    let mut identities = BTreeSet::new();
    for turn in turns {
        if turn["status"] == "inProgress" {
            active = true;
            continue;
        }
        if !matches!(
            turn["status"].as_str(),
            Some("completed" | "interrupted" | "failed")
        ) || turn.get("itemsView").is_some_and(|view| view != "full")
        {
            return Err(AgentSessionError::Failed);
        }
        let id = text(turn, "id")?;
        let started = if turn["startedAt"].is_null() {
            created_at.clone()
        } else {
            timestamp(&turn["startedAt"])?
        };
        for item in turn["items"].as_array().ok_or(AgentSessionError::Failed)? {
            for entry in discovery::timeline_items(item, id, &started, images)? {
                if !identities.insert(entry.key.clone()) {
                    return Err(AgentSessionError::Failed);
                }
                entries.push(entry);
            }
        }
    }
    Ok(SessionHistory {
        resume_metadata: BTreeMap::new(),
        parent_id: parent(thread)?,
        descriptor,
        created_at,
        config,
        active,
        entries,
    })
}

pub(super) fn timestamp(value: &Value) -> Result<String, AgentSessionError> {
    DateTime::from_timestamp(value.as_i64().ok_or(AgentSessionError::Failed)?, 0)
        .map(|timestamp| timestamp.to_rfc3339())
        .ok_or(AgentSessionError::Failed)
}

pub(super) fn text<'a>(value: &'a Value, field: &str) -> Result<&'a str, AgentSessionError> {
    value[field]
        .as_str()
        .filter(|value| {
            !value.trim().is_empty() && value.len() <= 4096 && !value.chars().any(char::is_control)
        })
        .ok_or(AgentSessionError::Failed)
}

pub(super) fn parent(thread: &Value) -> Result<Option<String>, AgentSessionError> {
    let value = thread
        .get("parentThreadId")
        .filter(|value| !value.is_null())
        .or_else(|| thread.pointer("/source/subAgent/thread_spawn/parent_thread_id"));
    value
        .map(|value| {
            value
                .as_str()
                .filter(|id| !id.is_empty() && id.len() <= 512 && !id.chars().any(char::is_control))
                .map(str::to_owned)
                .ok_or(AgentSessionError::Failed)
        })
        .transpose()
}

fn nonempty(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
mod tests;
