//! The user message a conversation rewind cuts before, and the check that the session OMP
//! branched there shows exactly the rows the source showed before it.

use std::collections::BTreeMap;

use domain::agent_runtime::AgentPersistenceHandle;
use serde_json::json;

use super::{Journal, Lookup, OmpClient, PROVIDER, children};
use provider_core::ports::agent_session::AgentSessionError;
use provider_core::ports::native_history::SessionHistory;

/// A root session's active branch and the user entry a rewind cuts before.
pub(crate) struct Cut {
    journal: Journal,
    /// Native user message entry that OMP's `branch` takes.
    entry: String,
    /// Index of that entry on the active branch.
    position: usize,
}

impl Cut {
    /// The native entry id of the selected user message.
    pub(crate) fn entry(&self) -> &str {
        &self.entry
    }

    /// The source session file, which OMP is resumed from to branch it.
    ///
    /// # Errors
    ///
    /// Returns failed for a path that is not valid UTF-8.
    pub(crate) fn file(&self) -> Result<&str, AgentSessionError> {
        self.journal.path.to_str().ok_or(AgentSessionError::Failed)
    }
}

/// Read the root session `handle` names in workspace `cwd` and select the user message
/// `message` names: the `messageId` or the row key of exactly one user row of its history,
/// backed by a user message entry on the active branch. A live row whose native id was not
/// resolved in time keeps its anchor key as `messageId`; that key is the row's key in the
/// history read, so both forms select the same entry.
///
/// # Errors
///
/// Returns rejected for a foreign or child handle and for an unknown, ambiguous or non-user
/// target, such as a `/skill:` expansion, which OMP records as a custom message; otherwise
/// the errors of reading the session.
pub(crate) async fn locate(
    client: &OmpClient,
    handle: &AgentPersistenceHandle,
    cwd: &str,
    message: &str,
) -> Result<Cut, AgentSessionError> {
    if children::is_child(handle) {
        return Err(AgentSessionError::Rejected);
    }
    let lookup = Lookup::new(client, handle, cwd)?;
    let (client, handle, message) = (client.clone(), handle.clone(), message.to_owned());
    tokio::task::spawn_blocking(move || {
        let journal = lookup.load()?;
        let (history, _) = journal.project(&client, &handle)?;
        let mut rows = history.entries.iter().filter(|row| {
            row.item["type"] == "user_message"
                && (row.key == message || row.item["messageId"] == message.as_str())
        });
        let (Some(row), None) = (rows.next(), rows.next()) else {
            return Err(AgentSessionError::Rejected);
        };
        let entry = row.item["messageId"]
            .as_str()
            .ok_or(AgentSessionError::Rejected)?
            .to_owned();
        let position = journal
            .entries
            .iter()
            .position(|record| {
                record["id"] == entry.as_str()
                    && record["type"] == "message"
                    && record["message"]["role"] == "user"
            })
            .ok_or(AgentSessionError::Rejected)?;
        Ok(Cut {
            journal,
            entry,
            position,
        })
    })
    .await
    .map_err(|_| AgentSessionError::Failed)?
}

/// Read session `id`, which OMP branched from `cut` into `file`, for workspace `cwd`.
///
/// Returns its history only when it shows exactly the rows that the source's entries before
/// the cut show under the new identity, and does not end mid-turn.
///
/// # Errors
///
/// Returns failed when the branched session is missing, names another session or workspace,
/// kept the selected message, lost or changed an earlier row, or ends mid-turn, such as before
/// a message steered into a running turn.
pub(crate) async fn branched(
    client: &OmpClient,
    cut: Cut,
    id: &str,
    file: &str,
    cwd: &str,
) -> Result<SessionHistory, AgentSessionError> {
    let handle = AgentPersistenceHandle {
        provider: PROVIDER.to_owned(),
        session_id: id.to_owned(),
        native_handle: None,
        metadata: Some(BTreeMap::from([("sessionFile".to_owned(), json!(file))])),
    };
    let lookup = Lookup::new(client, &handle, cwd).map_err(|_| AgentSessionError::Failed)?;
    let client = client.clone();
    tokio::task::spawn_blocking(move || {
        let (history, _) = lookup
            .load()
            .and_then(|journal| journal.project(&client, &handle))
            .map_err(|_| AgentSessionError::Failed)?;
        let Cut {
            mut journal,
            position,
            ..
        } = cut;
        journal.entries.truncate(position);
        journal.identity.clone_from(&handle.session_id);
        let (expected, _) = journal.project(&client, &handle)?;
        if history.active || history.entries != expected.entries {
            return Err(AgentSessionError::Failed);
        }
        Ok(history)
    })
    .await
    .map_err(|_| AgentSessionError::Failed)?
}
