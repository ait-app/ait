//! Conversation rewind through OMP's native `branch`, which writes a new session file holding
//! the active branch before a user message and leaves the source session intact.

use domain::agent_runtime::AgentPersistenceHandle;
use serde_json::json;

use super::{OmpClient, config, history, session};
use provider_core::ports::agent_session::{AgentSessionError, AgentSessionSpec};
use provider_core::ports::native_history::SessionHistory;

/// Branch the session `handle` names before the user message `message` selects, and return
/// the new session's history.
///
/// # Errors
///
/// Returns rejected for a foreign or child handle and an unknown, ambiguous or non-user
/// target; failed when OMP cannot start, refuses or cancels the branch, or writes a session
/// whose history is not the source's history before the target.
pub(super) async fn conversation(
    client: &OmpClient,
    handle: &AgentPersistenceHandle,
    spec: &AgentSessionSpec,
    message: &str,
) -> Result<SessionHistory, AgentSessionError> {
    config::validate_spec(spec)?;
    let cut = history::cut::locate(client, handle, &spec.cwd, message).await?;
    let mut transport = session::attach(client, spec, cut.file()?).await?;
    let result = transport
        .switch_session("branch", json!({"entryId":cut.entry()}))
        .await;
    let closed = transport.close().await;
    // The target was verified against the session file, so a refusal is a native failure.
    let (branched, state) = result.map_err(|_| AgentSessionError::Failed)?;
    closed?;
    let id = config::text(&state, "sessionId")?;
    if branched["cancelled"] != false || id == handle.session_id {
        return Err(AgentSessionError::Failed);
    }
    history::cut::branched(
        client,
        cut,
        id,
        config::text(&state, "sessionFile")?,
        &spec.cwd,
    )
    .await
}
