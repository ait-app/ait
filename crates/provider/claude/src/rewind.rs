//! Claude SDK-compatible fork copies and native tracked-file checkpoint restoration.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::io::Write;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{ClaudeClient, config, history, synthetic, transport::Transport};
use provider_core::ports::agent_session::{AgentSessionError, AgentSessionSpec};
use provider_core::ports::native_history::{SessionDescriptor, SessionHistory};

pub(super) const FRESH: &str = "aitFreshSession";
pub(super) const ANCHORS: &str = "promptAnchors";
const MAX_ANCHORS: usize = 64;
const INTERRUPTED_TOOL_RESULT: &str = "[Tool call interrupted: the session ended before this call's result was recorded, so its outcome is unknown. Check whether it took effect before relying on it or running it again.]";

/// Bounded insertion-ordered map from submitted prompt UUID to the preceding native record UUID.
///
/// Allows rewinding a mid-turn steer or initial prompt that Ait admitted before Claude Code
/// persisted a `user` or `queued_command` record for it.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(super) struct Anchors {
    entries: VecDeque<(String, Option<String>)>,
}

impl Anchors {
    pub(super) fn restore(saved: Option<&Value>) -> Result<Self, AgentSessionError> {
        let Some(saved) = saved else {
            return Ok(Self::default());
        };
        let entries: Vec<(String, Option<String>)> =
            serde_json::from_value(saved.clone()).map_err(|_| AgentSessionError::Failed)?;
        let anchors = Self {
            entries: entries.into(),
        };
        anchors.validate()?;
        Ok(anchors)
    }

    fn validate(&self) -> Result<(), AgentSessionError> {
        if self.entries.len() > MAX_ANCHORS {
            return Err(AgentSessionError::Rejected);
        }
        let mut seen = BTreeSet::new();
        for (id, after) in &self.entries {
            if Uuid::parse_str(id).is_err()
                || !seen.insert(id.as_str())
                || after
                    .as_deref()
                    .is_some_and(|anchor| Uuid::parse_str(anchor).is_err() || anchor == id)
            {
                return Err(AgentSessionError::Rejected);
            }
        }
        Ok(())
    }

    pub(super) fn record(&mut self, id: String, after: Option<String>) {
        if after.as_deref() == Some(id.as_str()) {
            return;
        }
        self.entries.retain(|(existing, _)| existing != &id);
        while self.entries.len() >= MAX_ANCHORS {
            self.entries.pop_front();
        }
        self.entries.push_back((id, after));
    }

    pub(super) fn clear(&mut self) {
        self.entries.clear();
    }

    pub(super) fn confirm(&mut self, id: &str) {
        self.entries.retain(|(entry_id, _)| entry_id != id);
    }

    pub(super) fn saved(&self) -> Option<Value> {
        (!self.entries.is_empty()).then(|| json!(self.entries))
    }

    fn lookup(&self, id: &str) -> Option<Anchor<'_>> {
        self.entries
            .iter()
            .find(|(entry_id, _)| entry_id == id)
            .map(|(_, after)| match after.as_deref() {
                Some(anchor) => Anchor::After(anchor),
                None => Anchor::Start,
            })
    }

    fn resolve_empty(&self, message: &str) -> bool {
        let Some(mut cursor) = self.lookup(message) else {
            return false;
        };
        let mut visited = BTreeSet::from([message]);
        while let Anchor::After(anchor) = cursor {
            if !visited.insert(anchor) {
                return false;
            }
            let Some(next) = self.lookup(anchor) else {
                return false;
            };
            cursor = next;
        }
        true
    }

    fn resolve_in_records(
        &self,
        records: &[Value],
        message: &str,
    ) -> Result<usize, AgentSessionError> {
        let Some(mut cursor) = self.lookup(message) else {
            return Err(AgentSessionError::Rejected);
        };
        let mut visited = BTreeSet::from([message]);
        while let Anchor::After(anchor) = cursor {
            let matches: Vec<_> = records
                .iter()
                .enumerate()
                .filter(|(_, record)| matches_anchor(record, anchor))
                .map(|(index, _)| index)
                .collect();
            if matches.len() == 1 {
                return Ok(matches[0] + 1);
            }
            if matches.len() > 1 {
                return Err(AgentSessionError::Rejected);
            }
            if !visited.insert(anchor) {
                return Err(AgentSessionError::Rejected);
            }
            cursor = self.lookup(anchor).ok_or(AgentSessionError::Rejected)?;
        }
        Ok(0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Anchor<'a> {
    Start,
    After(&'a str),
}

/// Return the record's native UUID when it belongs to the main conversational transcript chain.
pub(super) fn anchor_uuid(record: &Value) -> Option<&str> {
    if record["isSidechain"] == true
        || record
            .get("parent_tool_use_id")
            .is_some_and(|id| !id.is_null())
    {
        return None;
    }
    if !matches!(
        record["type"].as_str(),
        Some("user" | "assistant" | "attachment" | "system" | "content-replacement")
    ) {
        return None;
    }
    record["uuid"]
        .as_str()
        .filter(|id| Uuid::parse_str(id).is_ok())
}

fn matches_anchor(record: &Value, id: &str) -> bool {
    anchor_uuid(record) == Some(id)
        || synthetic::queued_user_prompt(record).is_some_and(|(source_id, _)| source_id == id)
}

enum RewindTarget {
    Record {
        records: Vec<Value>,
        index: usize,
        native_user: bool,
    },
    Anchored {
        records: Vec<Value>,
        cut: usize,
    },
}

enum FileCheckpoint {
    Native(String),
    NoChangesAfterTarget,
}

pub(super) fn conversation(
    client: &ClaudeClient,
    handle: &AgentPersistenceHandle,
    spec: &AgentSessionSpec,
    message: &str,
) -> Result<SessionHistory, AgentSessionError> {
    let located = locate(client, handle, spec, message)?;
    let id = Uuid::new_v4().to_string();
    let (records, cut) = match located {
        RewindTarget::Record { records, index, .. } => (records, index),
        RewindTarget::Anchored { records, cut } => (records, cut),
    };
    if !has_prior_turn(&records[..cut]) {
        return Ok(fresh(&id, spec));
    }
    let mut forked = fork_records(&records[..cut], &handle.session_id, &id)?;
    let (mut fork, open_tools) = history::parse_with_open_tools(&forked, &id, &client.images)?;
    if fork.active {
        close_active_tail(&mut forked, &id, &fork.descriptor.cwd, &open_tools);
        fork = history::parse(&forked, &id, &client.images)?;
        if fork.active {
            return Err(AgentSessionError::Rejected);
        }
    }
    let directory = history::project_dir(client, &spec.cwd)?;
    let mut file =
        tempfile::NamedTempFile::new_in(&directory).map_err(|_| AgentSessionError::Failed)?;
    for record in &forked {
        serde_json::to_writer(&mut file, record).map_err(|_| AgentSessionError::Failed)?;
        file.write_all(b"\n")
            .map_err(|_| AgentSessionError::Failed)?;
    }
    file.as_file()
        .sync_all()
        .map_err(|_| AgentSessionError::Failed)?;
    file.persist_noclobber(directory.join(format!("{id}.jsonl")))
        .map_err(|_| AgentSessionError::Failed)?;
    fork.config = spec.config.clone();
    Ok(fork)
}

fn locate(
    client: &ClaudeClient,
    handle: &AgentPersistenceHandle,
    spec: &AgentSessionSpec,
    message: &str,
) -> Result<RewindTarget, AgentSessionError> {
    config::validate_spec(spec)?;
    history::validate_handle(handle)?;
    if Uuid::parse_str(message).is_err() {
        return Err(AgentSessionError::Rejected);
    }
    let anchors = Anchors::restore(
        handle
            .metadata
            .as_ref()
            .and_then(|metadata| metadata.get(ANCHORS)),
    )?;
    let path =
        history::project_dir(client, &spec.cwd)?.join(format!("{}.jsonl", handle.session_id));
    let records = match history::read_records(&path) {
        Ok(records) => records,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if anchors.resolve_empty(message) {
                return Ok(RewindTarget::Anchored {
                    records: Vec::new(),
                    cut: 0,
                });
            }
            return Err(AgentSessionError::Rejected);
        }
        Err(_) => return Err(AgentSessionError::Failed),
    };
    let source = history::parse_checked(client, handle, &spec.cwd, &records)?;
    let candidates: Vec<_> = records
        .iter()
        .enumerate()
        .filter(|(_, record)| is_prompt_record(record, message))
        .map(|(index, _)| index)
        .collect();
    if candidates.len() > 1 {
        return Err(AgentSessionError::Rejected);
    }
    if let [index] = candidates.as_slice() {
        if !source
            .entries
            .iter()
            .any(|entry| entry.item["type"] == "user_message" && entry.item["messageId"] == message)
        {
            return Err(AgentSessionError::Rejected);
        }
        return Ok(RewindTarget::Record {
            native_user: records[*index]["type"] == "user",
            records,
            index: *index,
        });
    }
    let cut = anchors.resolve_in_records(&records, message)?;
    Ok(RewindTarget::Anchored { records, cut })
}

fn is_prompt_record(record: &Value, message: &str) -> bool {
    (record["uuid"] == message && record["type"] == "user" && record["isSidechain"] != true)
        || synthetic::queued_user_prompt(record).is_some_and(|(id, _)| id == message)
}

fn has_prior_turn(records: &[Value]) -> bool {
    records.iter().any(|record| {
        record["isSidechain"] != true
            && (record["type"] == "assistant"
                || (record["type"] == "user" && !synthetic::injected(record))
                || synthetic::queued_user_prompt(record).is_some())
    })
}

fn close_active_tail(forked: &mut Vec<Value>, session_id: &str, cwd: &str, open_tools: &[String]) {
    let mut parent = forked
        .last()
        .and_then(|record| record["uuid"].as_str())
        .map(str::to_owned);
    let now = chrono::Utc::now().to_rfc3339();
    if !open_tools.is_empty() {
        let uuid = Uuid::new_v4().to_string();
        let content: Vec<Value> = open_tools
            .iter()
            .map(|tool_use_id| {
                json!({
                    "type": "tool_result",
                    "tool_use_id": tool_use_id,
                    "is_error": true,
                    "content": INTERRUPTED_TOOL_RESULT,
                })
            })
            .collect();
        forked.push(json!({
            "type": "user",
            "uuid": uuid,
            "parentUuid": parent,
            "isSidechain": false,
            "sessionId": session_id,
            "cwd": cwd,
            "timestamp": now,
            "message": {
                "role": "user",
                "content": content,
            },
        }));
        parent = Some(uuid);
    }
    let uuid = Uuid::new_v4().to_string();
    let message_id = Uuid::new_v4().to_string();
    forked.push(json!({
        "type": "assistant",
        "uuid": uuid,
        "parentUuid": parent,
        "isSidechain": false,
        "sessionId": session_id,
        "cwd": cwd,
        "timestamp": now,
        "isApiErrorMessage": false,
        "message": {
            "id": message_id,
            "type": "message",
            "role": "assistant",
            "model": "<synthetic>",
            "stop_reason": "stop_sequence",
            "stop_sequence": "",
            "content": [{"type": "text", "text": "No response requested."}],
        },
    }));
}

fn resolve_non_native_checkpoint(
    records: &[Value],
    start: usize,
) -> Result<FileCheckpoint, AgentSessionError> {
    let tail = records.get(start..).unwrap_or_default();
    let snapshots = file_snapshot_ids(records);
    let mut first_checkpoint = None;
    for record in tail {
        if has_tool_use(record) {
            return first_checkpoint
                .map(FileCheckpoint::Native)
                .ok_or(AgentSessionError::Rejected);
        }
        if first_checkpoint.is_none()
            && record["type"] == "user"
            && record["isSidechain"] != true
            && let Some(uuid) = record["uuid"].as_str()
            && snapshots.contains(uuid)
        {
            first_checkpoint = Some(uuid.to_owned());
        }
    }
    Ok(FileCheckpoint::NoChangesAfterTarget)
}

fn file_snapshot_ids(records: &[Value]) -> BTreeSet<&str> {
    records
        .iter()
        .filter(|record| record["type"] == "file-history-snapshot")
        .filter_map(|record| {
            record["messageId"]
                .as_str()
                .or_else(|| record["snapshot"]["messageId"].as_str())
        })
        .collect()
}

fn has_tool_use(record: &Value) -> bool {
    record["type"] == "assistant"
        && record["message"]["content"]
            .as_array()
            .is_some_and(|blocks| {
                blocks.iter().any(|block| {
                    block["type"] == "tool_use"
                        && block["name"] != super::streaming::SUBAGENT_HANDBACK
                })
            })
}

pub(super) async fn files(
    client: &ClaudeClient,
    handle: &AgentPersistenceHandle,
    spec: &AgentSessionSpec,
    message: &str,
) -> Result<(), AgentSessionError> {
    let (owned_client, owned_handle, owned_spec, owned_message) = (
        client.clone(),
        handle.clone(),
        spec.clone(),
        message.to_owned(),
    );
    let checkpoint = super::blocking(move || {
        match locate(&owned_client, &owned_handle, &owned_spec, &owned_message)? {
            RewindTarget::Record {
                native_user: true, ..
            } => Ok(FileCheckpoint::Native(owned_message)),
            RewindTarget::Record {
                records,
                index,
                native_user: false,
            } => resolve_non_native_checkpoint(&records, index + 1),
            RewindTarget::Anchored { records, cut } => resolve_non_native_checkpoint(&records, cut),
        }
    })
    .await?;
    let FileCheckpoint::Native(checkpoint_message) = checkpoint else {
        return Ok(());
    };
    let mut transport = Transport::spawn(client, spec, Some((&handle.session_id, true)), None)?;
    let result = async {
        transport.initialize().await?;
        let result = transport
            .request(json!({
                "subtype": "rewind_files",
                "user_message_id": checkpoint_message,
                "dry_run": false,
            }))
            .await?;
        if result["canRewind"] == false
            || result["can_rewind"] == false
            || result["error"]
                .as_str()
                .is_some_and(|error| !error.is_empty())
        {
            return Err(AgentSessionError::Rejected);
        }
        // The Python SDK returns an empty successful control response; TypeScript also reports
        // canRewind and a diff summary. Neither form is a model turn or a conversation mutation.
        Ok(())
    }
    .await;
    transport.finish().await?;
    result
}

fn fork_records(
    records: &[Value],
    source: &str,
    id: &str,
) -> Result<Vec<Value>, AgentSessionError> {
    let mut parents: BTreeMap<String, Option<String>> = BTreeMap::new();
    let mut output = Vec::new();
    for record in records
        .iter()
        .filter(|record| record["isSidechain"] != true)
    {
        if !matches!(
            record["type"].as_str(),
            Some(
                "user" | "assistant" | "attachment" | "system" | "progress" | "content-replacement"
            )
        ) {
            continue;
        }
        let Some(uuid) = record["uuid"].as_str() else {
            continue;
        };
        if parents.contains_key(uuid) {
            return Err(AgentSessionError::Failed);
        }
        let parent = record["parentUuid"]
            .as_str()
            .and_then(|parent| parents.get(parent))
            .cloned()
            .flatten();
        if record["type"] == "progress" {
            parents.insert(uuid.to_owned(), parent);
            continue;
        }
        let new_uuid = Uuid::new_v4().to_string();
        let mut copied = record.clone();
        copied["uuid"] = json!(new_uuid);
        copied["sessionId"] = json!(id);
        if copied.get("session_id").is_some() {
            copied["session_id"] = json!(id);
        }
        copied["parentUuid"] = json!(parent);
        copied["logicalParentUuid"] = json!(
            record["logicalParentUuid"]
                .as_str()
                .and_then(|parent| parents.get(parent))
                .cloned()
                .flatten()
        );
        copied["isSidechain"] = json!(false);
        copied["forkedFrom"] = json!({"sessionId":source,"messageUuid":uuid});
        if copied["type"] == "attachment"
            && copied["attachment"]["type"] == "queued_command"
            && copied["attachment"].get("source_uuid").is_some()
        {
            copied["attachment"]["source_uuid"] = json!(new_uuid);
        }
        let object = copied.as_object_mut().ok_or(AgentSessionError::Failed)?;
        for key in ["teamName", "agentName", "slug", "sourceToolAssistantUUID"] {
            object.remove(key);
        }
        parents.insert(uuid.to_owned(), Some(new_uuid));
        output.push(copied);
    }
    if let Some(last) = output.last_mut() {
        last["timestamp"] = json!(chrono::Utc::now().to_rfc3339());
    }
    Ok(output)
}

pub(super) fn fresh(id: &str, spec: &AgentSessionSpec) -> SessionHistory {
    let now = chrono::Utc::now().to_rfc3339();
    SessionHistory {
        resume_metadata: BTreeMap::from([(
            FRESH.to_owned(),
            json!({"cwd":spec.cwd,"createdAt":now}),
        )]),
        parent_id: None,
        created_at: now.clone(),
        config: spec.config.clone(),
        active: false,
        entries: vec![],
        descriptor: SessionDescriptor {
            provider_id: "claude".into(),
            provider_label: "Claude Code".into(),
            provider_handle_id: id.to_owned(),
            cwd: spec.cwd.clone(),
            title: None,
            first_prompt_preview: None,
            last_prompt_preview: None,
            last_activity_at: now,
        },
    }
}

pub(super) fn fresh_history(
    handle: &AgentPersistenceHandle,
    cwd: &str,
) -> Result<Option<SessionHistory>, AgentSessionError> {
    let Some(marker) = handle
        .metadata
        .as_ref()
        .and_then(|metadata| metadata.get(FRESH))
    else {
        return Ok(None);
    };
    let stored_cwd = marker["cwd"].as_str().ok_or(AgentSessionError::Failed)?;
    let created = marker["createdAt"]
        .as_str()
        .ok_or(AgentSessionError::Failed)?;
    chrono::DateTime::parse_from_rfc3339(created).map_err(|_| AgentSessionError::Failed)?;
    if std::fs::canonicalize(cwd).ok() != std::fs::canonicalize(stored_cwd).ok() {
        return Err(AgentSessionError::Rejected);
    }
    let mut history = fresh(
        &handle.session_id,
        &AgentSessionSpec {
            provider: "claude".into(),
            cwd: cwd.to_owned(),
            config: StoredAgentConfig::default(),
            confinement: None,
            prompt_suggestions: false,
            workspace_id: None,
        },
    );
    created.clone_into(&mut history.created_at);
    created.clone_into(&mut history.descriptor.last_activity_at);
    history
        .resume_metadata
        .insert(FRESH.to_owned(), marker.clone());
    Ok(Some(history))
}

#[cfg(test)]
mod tests;
