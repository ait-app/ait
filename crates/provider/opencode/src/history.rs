//! ACP replay is the sole authoritative transcript; list/load never submit model input.
mod collect;
pub(super) mod previews;

pub(super) use collect::Scope;

use std::collections::{BTreeMap, BTreeSet};

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig};
use serde_json::{Value, json};

use super::{PROVIDER, client::OpenCodeClient, config, launcher, streaming::Stream};
use provider_core::{
    ports::{
        agent_session::AgentSessionError,
        native_history::{ListOptions, SessionDescriptor, SessionHistory},
    },
    protocol::timeline::NativeItem,
};
use provider_native::acp_config;
use provider_native::acp_transport::Transport;

/// Load this native transcript within `timeout` and return the directory it was loaded from.
///
/// The native `session_move` tool relocates a session to another directory of its project,
/// after which loading by the previous cwd is rejected; follow the session to where it lives.
pub(super) async fn replay(
    transport: &mut Transport,
    id: &str,
    cwd: &str,
    images: provider_native::images::ImageStore,
    timeout: std::time::Duration,
    watch: Option<&mut Watch<'_>>,
) -> Result<(Value, Stream, String), AgentSessionError> {
    let attachment = Attachment {
        id,
        cwd,
        servers: &[],
        scope: Scope::Full,
    };
    attach(transport, &attachment, images, timeout, watch).await
}

/// Bounded `config_option_update` frames for one session seen while replaying on a connection.
#[derive(Debug)]
pub(super) struct Watch<'a> {
    session: &'a str,
    updates: Vec<Value>,
    bytes: usize,
}

const MAX_WATCHED_UPDATES: usize = 8;
const MAX_WATCHED_UPDATE_BYTES: usize = 4 * 1024 * 1024;

impl<'a> Watch<'a> {
    pub(super) fn new(session: &'a str) -> Self {
        Self {
            session,
            updates: Vec::new(),
            bytes: 0,
        }
    }

    pub(super) fn updates(&self) -> &[Value] {
        &self.updates
    }

    fn capture(&mut self, message: &Value) {
        if message["method"] != "session/update"
            || message["params"]["sessionId"] != self.session
            || message["params"]["update"]["sessionUpdate"] != "config_option_update"
            || self.updates.len() >= MAX_WATCHED_UPDATES
        {
            return;
        }
        let size = serde_json::to_vec(message).map_or(usize::MAX, |bytes| bytes.len());
        if self.bytes.saturating_add(size) > MAX_WATCHED_UPDATE_BYTES {
            return;
        }
        self.bytes += size;
        self.updates.push(message.clone());
    }
}

/// One native session load: identity, requested directory and the session's MCP servers.
#[derive(Debug, Clone, Copy)]
pub(super) struct Attachment<'a> {
    /// Native session identity.
    pub(super) id: &'a str,
    /// Directory requested first; a moved session is followed to its current directory.
    pub(super) cwd: &'a str,
    /// ACP launch descriptions the native process attaches at the session's directory.
    pub(super) servers: &'a [Value],
    pub(super) scope: Scope<'a>,
}

/// Load a transcript like [`replay`], attaching `attachment.servers` to the native session.
/// Returns the loaded options, replay and the directory the session is filed under.
pub(super) async fn attach(
    transport: &mut Transport,
    attachment: &Attachment<'_>,
    images: provider_native::images::ImageStore,
    timeout: std::time::Duration,
    mut watch: Option<&mut Watch<'_>>,
) -> Result<(Value, Stream, String), AgentSessionError> {
    let previous = transport.diagnostics.failure();
    match load(
        transport,
        attachment,
        images.clone(),
        timeout,
        watch.as_deref_mut(),
    )
    .await
    {
        Err(AgentSessionError::Rejected) => {
            let Some(location) = locate(transport, attachment.id)
                .await?
                .filter(|location| location != attachment.cwd)
            else {
                return Err(AgentSessionError::Rejected);
            };
            let moved = Attachment {
                cwd: &location,
                ..*attachment
            };
            let (options, stream) = load(transport, &moved, images, timeout, watch).await?;
            transport.diagnostics.restore(previous);
            Ok((options, stream, location))
        }
        result => result.map(|(options, stream)| (options, stream, attachment.cwd.to_owned())),
    }
}

/// Find the directory the native CLI currently files this session under, if it still exists.
async fn locate(transport: &mut Transport, id: &str) -> Result<Option<String>, AgentSessionError> {
    let sessions = list(
        transport,
        &ListOptions {
            cwd: None,
            scan_limit: 4096,
        },
    )
    .await?;
    Ok(sessions
        .into_iter()
        .find(|session| session.provider_handle_id == id)
        .map(|session| session.cwd))
}

/// Incrementally load this native transcript within `timeout`, restoring ordinary controls after.
/// Cold restoration uses the startup budget; settlement retains the ordinary control budget.
/// Fail on RPC, identity or projection errors.
async fn load(
    transport: &mut Transport,
    attachment: &Attachment<'_>,
    images: provider_native::images::ImageStore,
    timeout: std::time::Duration,
    mut watch: Option<&mut Watch<'_>>,
) -> Result<(Value, Stream), AgentSessionError> {
    let Attachment {
        id,
        cwd,
        servers,
        scope,
    } = *attachment;
    let mut replay = collect::Replay::new(Stream::new(images).with_cwd(cwd), scope);
    let ordinary_timeout = transport.control_deadline();
    transport.set_control_deadline(timeout);
    let result = transport
        .load_session(
            json!({"sessionId":id,"cwd":cwd,"mcpServers":servers}),
            |message| {
                if let Some(watch) = &mut watch {
                    watch.capture(message);
                }
                replay.consume(id, message)
            },
        )
        .await;
    transport.set_control_deadline(ordinary_timeout);
    let result = result?;
    if result.get("sessionId").is_some_and(|loaded| loaded != id) {
        return Err(AgentSessionError::Rejected);
    }
    Ok((acp_config::state(&result)?, replay.finish()?))
}

/// Read a chronological display page. ACP has no older-page RPC, so the collector
/// retains just the window preceding a validated, session-bound native key.
pub(super) async fn page(
    client: &OpenCodeClient,
    handle: &AgentPersistenceHandle,
    cwd: &str,
    older: Option<&str>,
) -> Result<provider_core::ports::native_history::HistoryPage, AgentSessionError> {
    super::session::validate_handle(handle)?;
    if !std::path::Path::new(cwd).is_absolute() {
        return Err(AgentSessionError::Rejected);
    }
    let clients = super::session::clients(handle)?;
    let before = if let Some(cursor) = older {
        let (session, workspace, key): (String, String, String) =
            serde_json::from_str(cursor).map_err(|_| AgentSessionError::Rejected)?;
        if session != handle.session_id || workspace != cwd || key.is_empty() {
            return Err(AgentSessionError::Rejected);
        }
        Some(key)
    } else {
        None
    };
    let (mut transport, _, source) =
        launcher::observed(client, cwd, &StoredAgentConfig::default()).await?;
    let attachment = Attachment {
        id: &handle.session_id,
        cwd,
        servers: &[],
        scope: Scope::Page(before.as_deref()),
    };
    let result = attach(
        &mut transport,
        &attachment,
        client.images.clone(),
        client.startup_timeout,
        None,
    )
    .await;
    // The read-only observation endpoint belongs to the ACP process.
    let observation = match (&result, source) {
        (Ok((_, _, location)), Some(source)) => {
            source.bind(&handle.session_id, location).await.ok()
        }
        _ => None,
    };
    let closed = transport.close().await;
    let (_, mut stream, _) = result?;
    closed?;
    let mut entries = entries(&mut stream, &clients);
    let older = if stream.partial {
        let first = entries.first().ok_or(AgentSessionError::Failed)?;
        Some(
            serde_json::to_string(&(&handle.session_id, cwd, &first.key))
                .map_err(|_| AgentSessionError::Failed)?,
        )
    } else {
        None
    };
    if let Some(observation) = observation {
        observation.history(&mut entries, &clients);
    }
    Ok(provider_core::ports::native_history::HistoryPage { entries, older })
}

/// Collect native inputs and standalone compactions before replay entries are drained.
pub(super) fn identities(stream: &Stream) -> BTreeSet<String> {
    stream.replay_ids.iter().cloned().collect()
}

/// Restore accepted input identity for each user group and standalone native compaction.
pub(super) fn entries(stream: &mut Stream, clients: &BTreeMap<String, String>) -> Vec<NativeItem> {
    stream
        .events
        .drain(..)
        .filter_map(|event| {
            if let provider_core::ports::agent_session::AgentTurnEvent::Timeline(mut entry) = event
            {
                correlate(&mut entry, clients);
                Some(entry)
            } else {
                None
            }
        })
        .collect()
}

/// Give one replayed entry the accepted input identity `clients` records for its native IDs.
pub(super) fn correlate(entry: &mut NativeItem, clients: &BTreeMap<String, String>) {
    if let Some(turn) = entry.item["compactionId"]
        .as_str()
        .and_then(|id| clients.get(id))
        .or_else(|| entry.turn_id.as_ref().and_then(|id| clients.get(id)))
    {
        entry.turn_id = Some(turn.clone());
    }
    if entry.item["type"] == "user_message"
        && let Some(client) = entry.item["messageId"]
            .as_str()
            .and_then(|id| clients.get(id))
    {
        entry.item["clientMessageId"] = json!(client);
    }
}

/// Read bounded native pages for the exact cwd; reject invalid limits or malformed pages.
pub(super) async fn list(
    transport: &mut Transport,
    options: &ListOptions,
) -> Result<Vec<SessionDescriptor>, AgentSessionError> {
    if !(1..=4096).contains(&options.scan_limit) {
        return Err(AgentSessionError::Rejected);
    }
    let mut results = Vec::new();
    let mut cursors = BTreeSet::new();
    let mut identities = BTreeSet::new();
    let mut cursor = Value::Null;
    loop {
        let mut params = json!({});
        if let Some(cwd) = &options.cwd {
            params["cwd"] = json!(cwd);
        }
        if !cursor.is_null() {
            params["cursor"] = cursor;
        }
        let response = transport.request("session/list", params).await?;
        let rows = response["sessions"]
            .as_array()
            .ok_or(AgentSessionError::Failed)?;
        for row in rows.iter().take(options.scan_limit - results.len()) {
            let id = acp_config::text(row, "sessionId")?;
            if !identities.insert(id.to_owned()) {
                return Err(AgentSessionError::Failed);
            }
            let cwd = row["cwd"]
                .as_str()
                .filter(|cwd| std::path::Path::new(cwd).is_absolute())
                .ok_or(AgentSessionError::Failed)?;
            if options
                .cwd
                .as_deref()
                .is_some_and(|expected| expected != cwd)
            {
                return Err(AgentSessionError::Failed);
            }
            let updated = acp_config::text(row, "updatedAt")?;
            chrono::DateTime::parse_from_rfc3339(updated).map_err(|_| AgentSessionError::Failed)?;
            results.push(SessionDescriptor {
                provider_id: PROVIDER.into(),
                provider_label: "OpenCode".into(),
                provider_handle_id: id.into(),
                cwd: cwd.into(),
                title: row["title"].as_str().map(str::to_owned),
                first_prompt_preview: None,
                last_prompt_preview: None,
                last_activity_at: updated.into(),
            });
        }
        if results.len() >= options.scan_limit {
            break;
        }
        cursor = response["nextCursor"].clone();
        if cursor.is_null() {
            break;
        }
        let next = cursor
            .as_str()
            .filter(|cursor| !cursor.is_empty() && cursor.len() <= 1024)
            .ok_or(AgentSessionError::Failed)?;
        if !cursors.insert(next.to_owned()) {
            return Err(AgentSessionError::Failed);
        }
    }
    Ok(results)
}

/// Read native session metadata and full history without prompting or applying overrides.
/// Invalid handles are rejected; child, protocol and replay failures are propagated.
pub(super) async fn inspect(
    client: &OpenCodeClient,
    handle: &AgentPersistenceHandle,
    cwd: &str,
) -> Result<SessionHistory, AgentSessionError> {
    super::session::validate_handle(handle)?;
    let spec = provider_core::ports::agent_session::AgentSessionSpec {
        provider: PROVIDER.into(),
        cwd: cwd.into(),
        config: StoredAgentConfig::default(),
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    };
    config::validate_spec(&spec)?;
    let (mut transport, _, source) = launcher::observed(client, cwd, &spec.config).await?;
    let result = async {
        let child = super::subagents::history::verify(&mut transport, client, handle, cwd).await?;
        let (options, mut stream, location) = replay(
            &mut transport,
            &handle.session_id,
            cwd,
            client.images.clone(),
            client.startup_timeout,
            None,
        )
        .await?;
        let descriptors = list(
            &mut transport,
            &ListOptions {
                cwd: Some(location.clone()),
                scan_limit: 4096,
            },
        )
        .await?;
        let mut descriptor = descriptors
            .into_iter()
            .find(|entry| entry.provider_handle_id == handle.session_id)
            .or_else(|| {
                child.as_ref().map(|child| SessionDescriptor {
                    provider_id: PROVIDER.into(),
                    provider_label: "OpenCode".into(),
                    provider_handle_id: child.id.clone(),
                    cwd: location.clone(),
                    title: child.descriptor["title"].as_str().map(str::to_owned),
                    first_prompt_preview: None,
                    last_prompt_preview: None,
                    last_activity_at: child.descriptor["updatedAt"]
                        .as_str()
                        .unwrap_or_default()
                        .to_owned(),
                })
            })
            .ok_or(AgentSessionError::Rejected)?;
        let clients = super::session::clients(handle)?;
        let mut entries = entries(&mut stream, &clients);
        let mut usage = None;
        if let Some(source) = source {
            if let Ok(observation) = source.bind(&handle.session_id, &location).await {
                observation.history(&mut entries, &clients);
                usage = observation.usage();
            } else {
                tracing::warn!("OpenCode native history metadata unavailable");
            }
        }
        (
            descriptor.first_prompt_preview,
            descriptor.last_prompt_preview,
        ) = previews::from_entries(&entries);
        let config = config::stored(&options);
        let mut resume_metadata = BTreeMap::from([(
            "opencode".into(),
            json!({"config":config,"model":config.model,"clients":clients}),
        )]);
        if let Some(usage) = usage {
            resume_metadata.insert("lastUsage".into(), json!(usage));
        }
        Ok(SessionHistory {
            resume_metadata,
            parent_id: child.map(|child| child.parent_id),
            created_at: chrono::Utc::now().to_rfc3339(),
            descriptor,
            config,
            active: false,
            entries,
        })
    }
    .await;
    let closed = transport.close().await;
    closed?;
    result
}
