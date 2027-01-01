//! Read-only native session listing and transcript replay over official AGY ACP.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::{DateTime, FixedOffset};
use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig};
use provider_core::ports::agent_session::{AgentSessionError, AgentTurnEvent};
use provider_core::ports::native_history::{ListOptions, SessionDescriptor, SessionHistory};
use provider_core::protocol::timeline::NativeItem;
use provider_native::acp_config;
use provider_native::acp_session;
use provider_native::acp_transport::Transport;
use provider_native::images::{ImageStore, UNAVAILABLE_IMAGE};
use provider_native::session_preview;
use serde_json::{Value, json};

use super::{daemons::Daemons, projection::Projection};
use crate::{AntigravityClient, PROVIDER, discovery};

/// First sentence of `summary::PREAMBLE`; AGY truncates long auto-generated titles.
/// AGY 1.6.4 stops listing its own headless runs, but older releases and earlier runs still do.
const SUMMARY_TITLE_PREFIX: &str = "Generate only the requested structured metadata.";
const MAX_SCAN_LIMIT: usize = 4096;
const MAX_LIST_PAGES: usize = 64;
const MAX_LIST_ROWS: usize = 16_384;
const MAX_REPLAY_ENTRIES: usize = 4096;
const MAX_REPLAY_BYTES: usize = 16 * 1024 * 1024;
const MAX_USER_TEXT_BYTES: usize = 512 * 1024;
const MIN_LOAD_TIMEOUT: Duration = Duration::from_secs(60);

/// ACP discovery and replay capabilities reported by `initialize`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Capabilities {
    /// Whether `session/list` is advertised.
    pub(crate) list: bool,
    /// Whether `session/load` is advertised.
    pub(crate) load: bool,
}

impl Capabilities {
    /// Parse listing and loading capability flags from an `agentCapabilities` object.
    #[must_use]
    pub(crate) fn from_agent(capabilities: &Value) -> Self {
        let sessions = &capabilities["sessionCapabilities"];
        let list = sessions["list"].is_object();
        let load = capabilities["loadSession"] == true || sessions["load"].is_object();
        Self { list, load }
    }
}

/// Discover importable native AGY conversations without resuming a writer or prompting.
///
/// # Errors
///
/// Returns `AgentSessionError::Rejected` for invalid limits or directories,
/// `AgentSessionError::Unavailable` when the CLI does not advertise `session/list`, and
/// `AgentSessionError::Failed` on malformed responses or transport failures.
pub(crate) async fn list(
    client: &AntigravityClient,
    options: &ListOptions,
) -> Result<Vec<SessionDescriptor>, AgentSessionError> {
    if !(1..=MAX_SCAN_LIMIT).contains(&options.scan_limit) {
        return Err(AgentSessionError::Rejected);
    }
    let expected_cwd = match options.cwd.as_deref() {
        Some(cwd) => {
            crate::config::validate_directory(cwd)?;
            Some(canonical_path(cwd)?)
        }
        None => None,
    };
    let launch_cwd = match options.cwd.as_deref() {
        Some(cwd) => cwd.to_owned(),
        None => current_directory()?,
    };
    let (mut transport, capabilities) = spawn_control(client, &launch_cwd).await?;
    if !capabilities.list {
        let _ = transport.close().await;
        return Err(AgentSessionError::Unavailable);
    }
    let listed = fetch_list(
        &mut transport,
        options.cwd.as_deref(),
        expected_cwd.as_deref(),
        true,
    )
    .await;
    let closed = transport.close().await;
    let mut rows = listed?;
    closed?;
    rows.sort_by(|left, right| {
        right
            .0
            .cmp(&left.0)
            .then_with(|| left.1.provider_handle_id.cmp(&right.1.provider_handle_id))
    });
    Ok(rows
        .into_iter()
        .take(options.scan_limit)
        .map(|(_, descriptor)| descriptor)
        .collect())
}

/// Inspect one native AGY conversation and replay its full transcript without claiming a writer.
///
/// # Errors
///
/// Returns `AgentSessionError::Rejected` for invalid handles, unknown sessions or mismatched
/// directories, `AgentSessionError::Unavailable` when the CLI lacks `session/list` or
/// `session/load`, and `AgentSessionError::Failed` on malformed replay or transport failures.
pub(crate) async fn inspect(
    client: &AntigravityClient,
    handle: &AgentPersistenceHandle,
    cwd: &str,
) -> Result<SessionHistory, AgentSessionError> {
    crate::config::validate_directory(cwd)?;
    let expected_cwd = canonical_path(cwd)?;
    let canonical_cwd = path_text(&expected_cwd)?;
    validate_inspect_handle(handle, &expected_cwd)?;

    let (mut transport, capabilities, raw_capabilities) = spawn_control_raw(client, cwd).await?;
    if !capabilities.list || !capabilities.load {
        let _ = transport.close().await;
        return Err(AgentSessionError::Unavailable);
    }

    let inspection = async {
        let rows = fetch_list(&mut transport, Some(cwd), Some(&expected_cwd), false).await?;
        let mut descriptor = rows
            .into_iter()
            .map(|(_, entry)| entry)
            .find(|entry| entry.provider_handle_id == handle.session_id)
            .ok_or(AgentSessionError::Rejected)?;

        let load_timeout = client.deadline.max(MIN_LOAD_TIMEOUT);
        let (result, entries) = load_replay(
            &mut transport,
            &descriptor,
            client.images.clone(),
            load_timeout,
        )
        .await?;

        let config = stored_config(&result);
        (
            descriptor.first_prompt_preview,
            descriptor.last_prompt_preview,
        ) = prompt_previews(&entries);
        descriptor.cwd.clone_from(&canonical_cwd);

        let created_at = descriptor.last_activity_at.clone();
        let resume_metadata = BTreeMap::from([
            ("cwd".to_owned(), json!(canonical_cwd)),
            ("transport".to_owned(), json!("acp")),
        ]);

        Ok::<SessionHistory, AgentSessionError>(SessionHistory {
            resume_metadata,
            parent_id: None,
            descriptor,
            created_at,
            config,
            active: false,
            entries,
        })
    }
    .await;

    match inspection {
        Ok(history) => {
            acp_session::close(&mut transport, &handle.session_id, &raw_capabilities).await?;
            Ok(history)
        }
        Err(error) => {
            let _ = transport.close().await;
            Err(error)
        }
    }
}

async fn spawn_control(
    client: &AntigravityClient,
    cwd: &str,
) -> Result<(Transport, Capabilities), AgentSessionError> {
    let (transport, capabilities, _) = spawn_control_raw(client, cwd).await?;
    Ok((transport, capabilities))
}

async fn spawn_control_raw(
    client: &AntigravityClient,
    cwd: &str,
) -> Result<(Transport, Capabilities, Value), AgentSessionError> {
    let mut command = tokio::process::Command::new(&client.program);
    command
        .arg("acp")
        .envs(client.environment.entries())
        .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
    let mut transport = Transport::spawn(command, cwd, client.deadline, PROVIDER)?;
    let initialized = transport
        .request(
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientInfo": {"name": "ait", "version": env!("CARGO_PKG_VERSION")},
                "clientCapabilities": {}
            }),
        )
        .await;
    let initialized = match initialized {
        Ok(value) => value,
        Err(error) => {
            let _ = transport.close().await;
            return Err(error);
        }
    };
    if initialized["protocolVersion"] != 1 {
        let _ = transport.close().await;
        return Err(AgentSessionError::Failed);
    }
    let raw_capabilities = initialized["agentCapabilities"].clone();
    let capabilities = Capabilities::from_agent(&raw_capabilities);
    client.record_capabilities(capabilities);
    Ok((transport, capabilities, raw_capabilities))
}

async fn fetch_list(
    transport: &mut Transport,
    requested_cwd: Option<&str>,
    expected_cwd: Option<&Path>,
    filter_summaries: bool,
) -> Result<Vec<(DateTime<FixedOffset>, SessionDescriptor)>, AgentSessionError> {
    let mut results = Vec::new();
    let mut seen_ids = BTreeSet::new();
    let mut seen_cursors = BTreeSet::new();
    let mut cursor = Value::Null;
    let mut total_rows = 0usize;

    for _ in 0..MAX_LIST_PAGES {
        let mut params = json!({});
        if let Some(cwd) = requested_cwd {
            params["cwd"] = json!(cwd);
        }
        if !cursor.is_null() {
            params["cursor"] = cursor;
        }
        let response = transport.request("session/list", params).await?;
        let rows = response["sessions"]
            .as_array()
            .ok_or(AgentSessionError::Failed)?;
        total_rows = total_rows.saturating_add(rows.len());
        if total_rows > MAX_LIST_ROWS {
            return Err(AgentSessionError::Failed);
        }
        for row in rows {
            if let Some(parsed) =
                parse_list_row(row, &mut seen_ids, expected_cwd, filter_summaries)?
            {
                results.push(parsed);
            }
        }
        cursor = response["nextCursor"].clone();
        if cursor.is_null() {
            return Ok(results);
        }
        let next = cursor
            .as_str()
            .filter(|value| !value.is_empty() && value.len() <= 1024)
            .ok_or(AgentSessionError::Failed)?;
        if !seen_cursors.insert(next.to_owned()) {
            return Err(AgentSessionError::Failed);
        }
    }
    Err(AgentSessionError::Failed)
}

fn parse_list_row(
    row: &Value,
    seen_ids: &mut BTreeSet<String>,
    expected_cwd: Option<&Path>,
    filter_summaries: bool,
) -> Result<Option<(DateTime<FixedOffset>, SessionDescriptor)>, AgentSessionError> {
    let id = acp_config::text(row, "sessionId")?;
    if uuid::Uuid::parse_str(id).is_err() || !seen_ids.insert(id.to_owned()) {
        return Err(AgentSessionError::Failed);
    }
    let cwd = row["cwd"]
        .as_str()
        .filter(|path| {
            !path.is_empty() && !path.chars().any(char::is_control) && Path::new(path).is_absolute()
        })
        .ok_or(AgentSessionError::Failed)?;
    let updated_raw = acp_config::text(row, "updatedAt")?;
    let updated_at =
        DateTime::parse_from_rfc3339(updated_raw).map_err(|_| AgentSessionError::Failed)?;
    let title = row["title"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);

    if filter_summaries && is_summary_title(title.as_deref()) {
        return Ok(None);
    }
    if let Some(expected) = expected_cwd {
        let matches = std::fs::canonicalize(cwd).is_ok_and(|actual| actual == expected);
        if !matches {
            return Ok(None);
        }
    }
    Ok(Some((
        updated_at,
        SessionDescriptor {
            provider_id: PROVIDER.to_owned(),
            provider_label: "Antigravity".to_owned(),
            provider_handle_id: id.to_owned(),
            cwd: cwd.to_owned(),
            title,
            first_prompt_preview: None,
            last_prompt_preview: None,
            last_activity_at: updated_raw.to_owned(),
        },
    )))
}

fn is_summary_title(title: Option<&str>) -> bool {
    title.is_some_and(|text| text.starts_with(SUMMARY_TITLE_PREFIX))
}

fn validate_inspect_handle(
    handle: &AgentPersistenceHandle,
    expected_cwd: &Path,
) -> Result<(), AgentSessionError> {
    if handle.provider != PROVIDER
        || handle.session_id.is_empty()
        || handle.session_id.len() > 1024
        || handle.session_id.chars().any(char::is_control)
        || uuid::Uuid::parse_str(&handle.session_id).is_err()
    {
        return Err(AgentSessionError::Rejected);
    }
    if let Some(metadata) = &handle.metadata {
        if let Some(transport) = metadata.get("transport")
            && transport != "acp"
        {
            return Err(AgentSessionError::Rejected);
        }
        if let Some(recorded_cwd) = metadata.get("cwd").and_then(Value::as_str)
            && std::fs::canonicalize(recorded_cwd).ok().as_deref() != Some(expected_cwd)
        {
            return Err(AgentSessionError::Rejected);
        }
    }
    Ok(())
}

async fn load_replay(
    transport: &mut Transport,
    descriptor: &SessionDescriptor,
    images: ImageStore,
    timeout: Duration,
) -> Result<(Value, Vec<NativeItem>), AgentSessionError> {
    let mut replay = Replay::new(
        &descriptor.provider_handle_id,
        &descriptor.last_activity_at,
        images,
    );
    let ordinary = transport.control_deadline();
    transport.set_control_deadline(timeout);
    let response = transport
        .request_with_updates(
            "session/load",
            json!({
                "sessionId": descriptor.provider_handle_id,
                "cwd": descriptor.cwd,
                "mcpServers": []
            }),
            |message| {
                if message["method"] == "session/update" {
                    if message["params"]["sessionId"] != descriptor.provider_handle_id.as_str() {
                        return Ok(());
                    }
                    replay.update(&message["params"]["update"])?;
                }
                Ok(())
            },
        )
        .await;
    transport.set_control_deadline(ordinary);
    let result = response?;
    if result
        .get("sessionId")
        .is_some_and(|reported| reported != descriptor.provider_handle_id.as_str())
    {
        return Err(AgentSessionError::Failed);
    }
    let entries = replay.finish()?;
    Ok((result, entries))
}

struct Replay {
    session_id: String,
    timestamp: String,
    images: ImageStore,
    turn_index: usize,
    in_user: bool,
    user_text: String,
    user_images: Vec<String>,
    projection: Option<Projection>,
    daemons: Daemons,
    entries: Vec<NativeItem>,
    bytes: usize,
}

impl Replay {
    fn new(session_id: &str, timestamp: &str, images: ImageStore) -> Self {
        Self {
            session_id: session_id.to_owned(),
            timestamp: timestamp.to_owned(),
            images,
            turn_index: 0,
            in_user: false,
            user_text: String::new(),
            user_images: Vec::new(),
            projection: None,
            daemons: Daemons::default(),
            entries: Vec::new(),
            bytes: 0,
        }
    }

    fn update(&mut self, update: &Value) -> Result<(), AgentSessionError> {
        match update["sessionUpdate"].as_str() {
            Some("user_message_chunk") => self.push_user(&update["content"]),
            Some(
                "agent_message_chunk"
                | "agent_thought_chunk"
                | "tool_call"
                | "tool_call_update"
                | "plan"
                | "compaction_update",
            ) => self.push_assistant(update),
            _ => Ok(()),
        }
    }

    fn push_user(&mut self, content: &Value) -> Result<(), AgentSessionError> {
        if !self.in_user {
            self.finish_projection()?;
            self.turn_index += 1;
            self.in_user = true;
        }
        match content["type"].as_str() {
            Some("text") => {
                let text = content["text"].as_str().ok_or(AgentSessionError::Failed)?;
                if self.user_text.len().saturating_add(text.len()) > MAX_USER_TEXT_BYTES {
                    return Err(AgentSessionError::Failed);
                }
                self.user_text.push_str(text);
            }
            Some("image") => {
                if let Ok(source) = self.images.source(content) {
                    self.user_images.push(source.into_owned());
                } else {
                    let separator = usize::from(!self.user_text.is_empty());
                    if self
                        .user_text
                        .len()
                        .saturating_add(separator)
                        .saturating_add(UNAVAILABLE_IMAGE.len())
                        > MAX_USER_TEXT_BYTES
                    {
                        return Err(AgentSessionError::Failed);
                    }
                    if separator == 1 {
                        self.user_text.push('\n');
                    }
                    self.user_text.push_str(UNAVAILABLE_IMAGE);
                }
            }
            _ => {
                if let Some(text) = content["text"].as_str()
                    && self.user_text.len().saturating_add(text.len()) <= MAX_USER_TEXT_BYTES
                {
                    self.user_text.push_str(text);
                }
            }
        }
        Ok(())
    }

    fn push_assistant(&mut self, update: &Value) -> Result<(), AgentSessionError> {
        self.flush_user()?;
        if self.projection.is_none() {
            let turn = format!("replay-{}", self.turn_index);
            let mut projection =
                Projection::new(&turn, self.images.clone()).with_session(&self.session_id);
            projection.daemons = std::mem::take(&mut self.daemons);
            self.projection = Some(projection);
        }
        let projection = self.projection.as_mut().ok_or(AgentSessionError::Failed)?;
        projection.update(update)?;
        self.drain_projection()
    }

    fn flush_user(&mut self) -> Result<(), AgentSessionError> {
        if !self.in_user {
            return Ok(());
        }
        self.in_user = false;
        let text = std::mem::take(&mut self.user_text);
        let images = std::mem::take(&mut self.user_images);
        if text.is_empty() && images.is_empty() {
            return Ok(());
        }
        let turn = format!("replay-{}", self.turn_index);
        for event in
            crate::input::replayed(&self.session_id, &turn, &text, &images, &self.timestamp)
        {
            if let AgentTurnEvent::Timeline(entry) = event {
                self.push_entry(entry)?;
            }
        }
        Ok(())
    }

    fn drain_projection(&mut self) -> Result<(), AgentSessionError> {
        let Some(projection) = self.projection.as_mut() else {
            return Ok(());
        };
        let drained: Vec<_> = projection.stream.events.drain(..).collect();
        for event in drained {
            if let AgentTurnEvent::Timeline(mut entry) = event {
                entry.timestamp.clone_from(&self.timestamp);
                self.push_entry(entry)?;
            }
        }
        Ok(())
    }

    fn finish_projection(&mut self) -> Result<(), AgentSessionError> {
        if let Some(mut projection) = self.projection.take() {
            projection.detach_daemons();
            projection.finish(false);
            self.daemons = projection.daemons;
            for event in projection.stream.events.drain(..) {
                if let AgentTurnEvent::Timeline(mut entry) = event {
                    entry.timestamp.clone_from(&self.timestamp);
                    self.push_entry(entry)?;
                }
            }
        }
        Ok(())
    }

    fn push_entry(&mut self, entry: NativeItem) -> Result<(), AgentSessionError> {
        if self.entries.len() >= MAX_REPLAY_ENTRIES {
            return Err(AgentSessionError::Failed);
        }
        let encoded = serde_json::to_vec(&entry).map_err(|_| AgentSessionError::Failed)?;
        self.bytes = self.bytes.saturating_add(encoded.len());
        if self.bytes > MAX_REPLAY_BYTES {
            return Err(AgentSessionError::Failed);
        }
        self.entries.push(entry);
        Ok(())
    }

    fn finish(mut self) -> Result<Vec<NativeItem>, AgentSessionError> {
        self.flush_user()?;
        self.finish_projection()?;
        Ok(self.entries)
    }
}

fn stored_config(result: &Value) -> StoredAgentConfig {
    let options = acp_config::state(result).ok();
    let valid_model = |value: &&str| {
        !value.is_empty() && value.len() <= 512 && !value.chars().any(char::is_control)
    };
    let option_value = |category: &str| {
        options
            .as_ref()
            .and_then(|values| acp_config::option(values, category))
            .and_then(|option| option["currentValue"].as_str())
            .filter(valid_model)
            .map(str::to_owned)
    };
    let model = option_value("model").or_else(|| {
        result
            .pointer("/models/currentModelId")
            .and_then(Value::as_str)
            .filter(valid_model)
            .map(str::to_owned)
    });
    let thinking_option_id = option_value("thought_level")
        .filter(|effort| discovery::EFFORTS.contains(&effort.as_str()));
    let mode_id = option_value("mode")
        .or_else(|| {
            result
                .pointer("/modes/currentModeId")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .filter(|mode| matches!(mode.as_str(), "default" | "accept-edits" | "auto" | "plan"));
    StoredAgentConfig {
        model,
        thinking_option_id,
        mode_id,
        ..StoredAgentConfig::default()
    }
}

fn prompt_previews(entries: &[NativeItem]) -> (Option<String>, Option<String>) {
    let mut first = None;
    let mut last = None;
    let mut current_turn: Option<&str> = None;
    let mut buffer = String::new();

    let flush = |buffer: &mut String, first: &mut Option<String>, last: &mut Option<String>| {
        if let Some(preview) = session_preview::text(std::iter::once(buffer.as_str())) {
            first.get_or_insert_with(|| preview.clone());
            *last = Some(preview);
        }
        buffer.clear();
    };

    for entry in entries
        .iter()
        .filter(|entry| entry.item["type"] == "user_message")
    {
        let turn = entry.turn_id.as_deref();
        if current_turn != turn {
            flush(&mut buffer, &mut first, &mut last);
            current_turn = turn;
        }
        if let Some(text) = entry.item["text"].as_str() {
            let remaining = 4096usize.saturating_sub(buffer.len());
            let end = text.floor_char_boundary(remaining.min(text.len()));
            buffer.push_str(&text[..end]);
        }
    }
    flush(&mut buffer, &mut first, &mut last);
    (first, last)
}

fn canonical_path(cwd: &str) -> Result<PathBuf, AgentSessionError> {
    std::fs::canonicalize(cwd).map_err(|_| AgentSessionError::Rejected)
}

fn path_text(path: &Path) -> Result<String, AgentSessionError> {
    path.to_str()
        .map(str::to_owned)
        .ok_or(AgentSessionError::Failed)
}

fn current_directory() -> Result<String, AgentSessionError> {
    let path = std::env::current_dir().map_err(|_| AgentSessionError::Failed)?;
    path_text(&path)
}

#[cfg(all(test, unix))]
mod tests;
