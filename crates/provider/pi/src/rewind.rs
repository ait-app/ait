//! Conversation rewind through Pi's native `fork` RPC, which copies the current branch up to the
//! parent of a selected user message into a new session file and leaves the source in place.
//!
//! Imported user rows carry `native:pi:<entryId>:user`. A live prompt's row is published before
//! Pi names its entry, so it carries `native:pi:<turn>:user@<sessionId>:<offset>`: the session
//! file length before Pi accepted the prompt. Pi only appends to a session file, so the selected
//! entry is the first user message saved at or after that offset.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use domain::agent_runtime::AgentPersistenceHandle;
use serde_json::{Value, json};
use uuid::Uuid;

use super::history::{self, Cut, CutTarget};
use super::transport::{self, Transport};
use super::{PROVIDER, PiClient, config};
use provider_core::ports::agent_session::{AgentSessionError, AgentSessionSpec, AgentTurnEvent};
use provider_core::ports::native_history::{SessionDescriptor, SessionHistory};

const MESSAGE_PREFIX: &str = "native:pi:";
const ANCHOR_SEPARATOR: &str = ":user@";

/// Name the first submitted row of `turn` by the session file length before admission.
///
/// # Arguments
///
/// * `submitted` - The submitted input rows; only the first carries the rewind identity
/// * `turn` - Host turn identity, kept so every live row stays distinct
/// * `session` - Native session identity that owns the file
/// * `offset` - Session file length before Pi accepted the prompt
pub(super) fn anchor(submitted: &mut [AgentTurnEvent], turn: &str, session: &str, offset: u64) {
    if let Some(AgentTurnEvent::Timeline(entry)) = submitted.first_mut() {
        entry.item["messageId"] = json!(format!(
            "{MESSAGE_PREFIX}{turn}{ANCHOR_SEPARATOR}{session}:{offset}"
        ));
    }
}

/// Parse a user row's `messageId` into its native cut target.
///
/// # Errors
///
/// Returns `Rejected` for an identity that no Pi user row carries.
fn target(message_id: &str) -> Result<CutTarget, AgentSessionError> {
    let rest = message_id
        .strip_prefix(MESSAGE_PREFIX)
        .ok_or(AgentSessionError::Rejected)?;
    if let Some((_, anchor)) = rest.split_once(ANCHOR_SEPARATOR) {
        let (session, offset) = anchor.split_once(':').ok_or(AgentSessionError::Rejected)?;
        return Ok(CutTarget::Appended {
            session: session.to_owned(),
            offset: offset.parse().map_err(|_| AgentSessionError::Rejected)?,
        });
    }
    rest.strip_suffix(":user")
        .filter(|entry| !entry.is_empty())
        .map(|entry| CutTarget::Entry(entry.to_owned()))
        .ok_or(AgentSessionError::Rejected)
}

/// Derive a new Pi session holding the current branch before `message_id`.
///
/// # Arguments
///
/// * `client` - Configured Pi client; its process is launched and closed here
/// * `handle` - The agent's source session, which is left in place
/// * `spec` - Cwd, confinement and Workspace for the native process
/// * `message_id` - The selected user row's `messageId`
///
/// # Returns
///
/// The new session's history; its resume metadata opens it through the ordinary resume path.
///
/// # Errors
///
/// Returns `Rejected` for an unknown, ambiguous or non-user target, `Unavailable` when Pi cannot
/// start, and `Failed` when the native fork fails or its history is not the expected prefix.
pub(super) async fn rewind(
    client: &PiClient,
    handle: &AgentPersistenceHandle,
    spec: &AgentSessionSpec,
    message_id: &str,
) -> Result<SessionHistory, AgentSessionError> {
    config::spec(spec)?;
    if handle.provider != PROVIDER {
        return Err(AgentSessionError::Rejected);
    }
    let target = target(message_id)?;
    let (source, cwd) = (handle.clone(), spec.cwd.clone());
    let cut = blocking(client, move |client| {
        history::cut(&client, &source, &cwd, &target)
    })
    .await?;
    transport::version(client).await?;
    let (session, file) = fork(client, spec, handle, &cut).await?;
    let cwd = spec.cwd.clone();
    blocking(client, move |client| {
        forked(&client, cut, &session, &file, &cwd)
    })
    .await
}

/// Run blocking history work for `client` off the async runtime.
async fn blocking<T: Send + 'static>(
    client: &PiClient,
    work: impl FnOnce(PiClient) -> Result<T, AgentSessionError> + Send + 'static,
) -> Result<T, AgentSessionError> {
    let client = client.clone();
    tokio::task::spawn_blocking(move || work(client))
        .await
        .map_err(|error| super::history_task_failed("rewind", &error))?
}

/// Open the source session in Pi, fork it at `cut` and close the process.
/// Returns the new session identity and the file Pi assigned to it.
async fn fork(
    client: &PiClient,
    spec: &AgentSessionSpec,
    handle: &AgentPersistenceHandle,
    cut: &Cut,
) -> Result<(String, PathBuf), AgentSessionError> {
    let mut args = vec![
        OsString::from("--session"),
        cut.source.clone().into_os_string(),
    ];
    match history::session_directory(client, Path::new(&spec.cwd)) {
        Ok(directory) => {
            args.push("--session-dir".into());
            args.push(directory.into_os_string());
        }
        Err(AgentSessionError::Unavailable) => {}
        Err(error) => return Err(error),
    }
    let mut transport = Transport::spawn(
        client,
        &spec.cwd,
        &args,
        spec.confinement.as_ref(),
        spec.workspace_id.as_deref(),
    )?;
    let result = fork_session(&mut transport, &handle.session_id, &cut.entry).await;
    let closed = transport.close().await;
    let forked = result.map_err(native_failure)?;
    closed.map_err(native_failure)?;
    Ok(forked)
}

async fn fork_session(
    transport: &mut Transport,
    source: &str,
    entry: &str,
) -> Result<(String, PathBuf), AgentSessionError> {
    let state = transport.request(json!({"type":"get_state"})).await?;
    if state["sessionId"] != source {
        return Err(AgentSessionError::Failed);
    }
    let forked = transport
        .request(json!({"type":"fork","entryId":entry}))
        .await?;
    // An extension's session_before_fork handler can cancel the fork.
    if forked["cancelled"] != Value::Bool(false) {
        return Err(AgentSessionError::Failed);
    }
    let state = transport.request(json!({"type":"get_state"})).await?;
    let session = state["sessionId"]
        .as_str()
        .filter(|session| *session != source && Uuid::parse_str(session).is_ok())
        .ok_or(AgentSessionError::Failed)?;
    let file = state["sessionFile"]
        .as_str()
        .map(PathBuf::from)
        .filter(|file| file.is_absolute())
        .ok_or(AgentSessionError::Failed)?;
    Ok((session.to_owned(), file))
}

/// A target that Pi refuses after the host validated it is a native failure.
fn native_failure(error: AgentSessionError) -> AgentSessionError {
    match error {
        AgentSessionError::Unavailable => AgentSessionError::Unavailable,
        _ => AgentSessionError::Failed,
    }
}

/// Read the forked session and accept it only if it displays exactly the retained branch.
fn forked(
    client: &PiClient,
    cut: Cut,
    session: &str,
    file: &Path,
    cwd: &str,
) -> Result<SessionHistory, AgentSessionError> {
    let Cut {
        native_cwd,
        conversation,
        retained,
        ..
    } = cut;
    let saved = file
        .symlink_metadata()
        .is_ok_and(|metadata| metadata.is_file());
    let mut history = if saved {
        let history = history::inspect_path(client, file, session, &native_cwd)
            .map_err(|_| AgentSessionError::Failed)?;
        if history.active || history.entries != retained.entries {
            return Err(AgentSessionError::Failed);
        }
        history
    } else if conversation || !retained.entries.is_empty() {
        // Without a saved file, Pi kept nothing that the new session could display.
        return Err(AgentSessionError::Failed);
    } else {
        // Pi saves a session file only once it holds a conversation; resume creates it by id.
        empty(retained, session, &native_cwd)
    };
    // Resume compares this with the agent's own cwd spelling.
    history.resume_metadata.insert("cwd".into(), json!(cwd));
    Ok(history)
}

/// Describe the unsaved session Pi forked before the first user message.
fn empty(retained: SessionHistory, session: &str, cwd: &str) -> SessionHistory {
    let now = chrono::Utc::now().to_rfc3339();
    SessionHistory {
        resume_metadata: [
            ("nativeCwd".into(), json!(cwd)),
            ("hasInput".into(), json!(false)),
        ]
        .into(),
        parent_id: None,
        descriptor: SessionDescriptor {
            provider_handle_id: session.to_owned(),
            title: None,
            first_prompt_preview: None,
            last_prompt_preview: None,
            last_activity_at: now.clone(),
            ..retained.descriptor
        },
        created_at: now,
        config: retained.config,
        active: false,
        entries: Vec::new(),
    }
}

#[cfg(test)]
mod tests;
