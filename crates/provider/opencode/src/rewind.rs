//! Conversation rewind: a new native session holding the history before one user message.
//!
//! ACP `session/fork` copies a whole session, so the cut is native `session.fork` with
//! `before` ([`launcher::fork`]). ACP replays the source and the fork; the source is never
//! modified, and a fork that fails verification is deleted before the error is returned.
use std::collections::BTreeMap;

use domain::agent_runtime::AgentPersistenceHandle;
use serde_json::{Value, json};

use super::{
    PROVIDER, client::OpenCodeClient, config, history, launcher, session, summary::Temporary,
};
use provider_core::{
    ports::{
        agent_session::{AgentSessionError, AgentSessionSpec},
        native_history::{ListOptions, SessionDescriptor, SessionHistory},
    },
    protocol::timeline::NativeItem,
};
use provider_native::{acp_config, acp_transport::Transport};

/// Prefix of the display row an accepted input has until native replay settles it.
const SUBMITTED: &str = "submitted:";

/// Item fields holding native message identities, which a fork assigns afresh.
const IDENTITIES: [&str; 3] = ["messageId", "clientMessageId", "compactionId"];

/// Derive a new native session with the history before the user message `message`.
///
/// # Arguments
///
/// * `client` - Adapter whose executable, environment and budgets are used.
/// * `handle` - The Agent's native session; it stays intact.
/// * `spec` - The Agent's cwd, confinement and Workspace for every native process.
/// * `message` - `messageId` of the selected user row: a replayed native user message ID, or
///   the `submitted:<client>` row of an accepted input recorded in the handle's correlations.
///
/// # Returns
///
/// The fork's descriptor, display history, configuration and resume correlations.
///
/// # Errors
///
/// Returns `Rejected` for an invalid handle or spec, an unknown or non-user target, or a
/// session filed under another directory; `Unavailable` when the native release cannot fork
/// before a message; `Failed` for native failures and a fork whose history is not the prefix.
pub(super) async fn rewind(
    client: &OpenCodeClient,
    handle: &AgentPersistenceHandle,
    spec: &AgentSessionSpec,
    message: &str,
) -> Result<SessionHistory, AgentSessionError> {
    session::validate_handle(handle)?;
    config::validate_spec(spec)?;
    let clients = session::clients(handle)?;
    if !launcher::forks(&launcher::version(client, &spec.cwd).await?) {
        return Err(AgentSessionError::Unavailable);
    }
    let (transport, capabilities) = launcher::control(client, spec).await?;
    let mut owned = Temporary::new(client, &spec.cwd, transport);
    let request = Rewind {
        client,
        handle,
        spec,
        clients: &clients,
    };
    let result = request.derive(&mut owned, &capabilities, message).await;
    // A verified fork belongs to the caller; any other fork is deleted with the child.
    let closed = owned.close().await;
    let history = result?;
    closed?;
    Ok(history)
}

/// One rewind of an Agent's native session.
struct Rewind<'a> {
    client: &'a OpenCodeClient,
    handle: &'a AgentPersistenceHandle,
    spec: &'a AgentSessionSpec,
    clients: &'a BTreeMap<String, String>,
}

impl Rewind<'_> {
    /// Replay the source, fork it before the target and return the verified fork.
    /// `owned.id` names the fork until it is verified, so closing `owned` deletes it.
    async fn derive(
        &self,
        owned: &mut Temporary,
        capabilities: &Value,
        message: &str,
    ) -> Result<SessionHistory, AgentSessionError> {
        if capabilities["loadSession"] != true
            || !capabilities["sessionCapabilities"]["list"].is_object()
        {
            return Err(AgentSessionError::Unavailable);
        }
        let source = &self.handle.session_id;
        let (_, mut replay, location) = history::replay(
            transport(owned)?,
            source,
            &self.spec.cwd,
            self.images(),
            self.client.startup_timeout,
            None,
        )
        .await?;
        if !same_directory(&location, &self.spec.cwd).await {
            return Err(AgentSessionError::Rejected);
        }
        let entries = history::entries(&mut replay, self.clients);
        let (before, retained) = cut(&entries, message)?;
        let info = launcher::fork(self.client, self.spec, &location, source, before).await?;
        let fork = acp_config::text(&info, "id")?;
        if fork == source {
            return Err(AgentSessionError::Failed);
        }
        owned.id = Some(fork.to_owned());
        verify(&info, source, before, &location).await?;
        let (options, mut replay, location) = history::replay(
            transport(owned)?,
            fork,
            &location,
            self.images(),
            self.client.startup_timeout,
            None,
        )
        .await?;
        let mut copy = history::entries(&mut replay, &BTreeMap::new());
        let clients = translate(&entries[..retained], &copy, self.clients)?;
        for entry in &mut copy {
            history::correlate(entry, &clients);
        }
        let descriptor = describe(transport(owned)?, fork, &location, &copy).await?;
        let config = config::stored(&options);
        let resume_metadata = BTreeMap::from([(
            "opencode".into(),
            json!({"config":config,"model":config.model,"clients":clients}),
        )]);
        owned.id = None;
        Ok(SessionHistory {
            resume_metadata,
            parent_id: None,
            created_at: chrono::Utc::now().to_rfc3339(),
            descriptor,
            config,
            active: false,
            entries: copy,
        })
    }

    fn images(&self) -> provider_native::images::ImageStore {
        self.client.images.clone()
    }
}

/// Require a top-level fork of `source` cut before `before`, filed under `location`.
/// An older server that ignores `before` reports no such boundary and fails here.
async fn verify(
    info: &Value,
    source: &str,
    before: &str,
    location: &str,
) -> Result<(), AgentSessionError> {
    if info["fork"]["sessionID"] == source
        && info["fork"]["boundary"] == json!({"type":"before","messageID":before})
        && info["parentID"].is_null()
        && same_directory(
            info["location"]["directory"].as_str().unwrap_or_default(),
            location,
        )
        .await
    {
        Ok(())
    } else {
        Err(AgentSessionError::Failed)
    }
}

fn transport(owned: &mut Temporary) -> Result<&mut Transport, AgentSessionError> {
    owned.transport.as_mut().ok_or(AgentSessionError::Failed)
}

/// Select the native user message `message` names and count the display rows before it.
///
/// A native ID selects its own message. A `submitted:<client>` row selects the first native
/// user message correlated with that accepted input; later ones are its native continuations.
/// Returns `Rejected` when no user row matches.
fn cut<'a>(
    entries: &'a [NativeItem],
    message: &str,
) -> Result<(&'a str, usize), AgentSessionError> {
    let (field, value) = message
        .strip_prefix(SUBMITTED)
        .map_or(("messageId", message), |client| ("clientMessageId", client));
    let (index, entry) = entries
        .iter()
        .enumerate()
        .find(|(_, entry)| entry.item["type"] == "user_message" && entry.item[field] == value)
        .ok_or(AgentSessionError::Rejected)?;
    Ok((acp_config::text(&entry.item, "messageId")?, index))
}

/// Pair the retained source rows with the fork's replay and carry input correlations over.
///
/// The fork copies every message under a new ID; rows must otherwise match one to one, in
/// order, with a consistent ID mapping. Returns the correlations keyed by the fork's IDs, or
/// `Failed` when the fork kept the selected message, lost a row or changed one.
fn translate(
    retained: &[NativeItem],
    copy: &[NativeItem],
    clients: &BTreeMap<String, String>,
) -> Result<BTreeMap<String, String>, AgentSessionError> {
    if retained.len() != copy.len() {
        return Err(AgentSessionError::Failed);
    }
    let mut copies = BTreeMap::new();
    let mut sources = BTreeMap::new();
    for (old, new) in retained.iter().zip(copy) {
        if !same_content(&old.item, &new.item) {
            return Err(AgentSessionError::Failed);
        }
        for field in ["messageId", "compactionId"] {
            match (old.item[field].as_str(), new.item[field].as_str()) {
                (None, None) => {}
                (Some(source), Some(fork))
                    if *copies.entry(source).or_insert(fork) == fork
                        && *sources.entry(fork).or_insert(source) == source => {}
                _ => return Err(AgentSessionError::Failed),
            }
        }
    }
    Ok(sources
        .into_iter()
        .filter_map(|(fork, source)| {
            clients
                .get(source)
                .map(|client| (fork.to_owned(), client.clone()))
        })
        .collect())
}

/// Compare two items, ignoring the native message identities a fork reassigns.
fn same_content(old: &Value, new: &Value) -> bool {
    let visible = |(key, _): &(&String, &Value)| !IDENTITIES.contains(&key.as_str());
    match (old.as_object(), new.as_object()) {
        (Some(old), Some(new)) => old.iter().filter(visible).eq(new.iter().filter(visible)),
        _ => false,
    }
}

/// Read the fork's native listing; a fork that ACP does not list as a top-level session fails.
async fn describe(
    transport: &mut Transport,
    fork: &str,
    location: &str,
    entries: &[NativeItem],
) -> Result<SessionDescriptor, AgentSessionError> {
    let mut descriptor = history::list(
        transport,
        &ListOptions {
            cwd: Some(location.to_owned()),
            scan_limit: 4096,
        },
    )
    .await?
    .into_iter()
    .find(|session| session.provider_handle_id == fork && session.provider_id == PROVIDER)
    .ok_or(AgentSessionError::Failed)?;
    (
        descriptor.first_prompt_preview,
        descriptor.last_prompt_preview,
    ) = history::previews::from_entries(entries);
    Ok(descriptor)
}

/// Whether two directories resolve to the same existing path.
async fn same_directory(left: &str, right: &str) -> bool {
    matches!(
        (tokio::fs::canonicalize(left).await, tokio::fs::canonicalize(right).await),
        (Ok(left), Ok(right)) if left == right
    )
}

#[cfg(all(test, unix))]
mod tests;
