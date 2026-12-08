//! Read-only discovery and import through the native Host's public session API.
mod previews;
use std::{collections::BTreeMap, path::Path};

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig};
use serde_json::{Value, json};

use super::{history, runtime::Runtime};
use crate::{DeepSeekHarnessClient, PROVIDER};
use provider_core::ports::{
    agent_session::AgentSessionError,
    native_history::{ListOptions, SessionDescriptor, SessionHistory},
};
use provider_native::acp_config::text;

/// List visible root sessions, filtering directories before the bounded result limit.
/// Returns unsupported for ACP, or native transport/schema errors without creating an Agent.
pub(crate) async fn list(
    client: &DeepSeekHarnessClient,
    options: &ListOptions,
) -> Result<Vec<SessionDescriptor>, AgentSessionError> {
    if !client.interactive {
        return Err(AgentSessionError::Unavailable);
    }
    if !(1..=4096).contains(&options.scan_limit) {
        return Err(AgentSessionError::Rejected);
    }
    let cwd = options.cwd.clone().map_or_else(
        || std::env::current_dir().map_err(|_| AgentSessionError::Failed),
        |cwd| Ok(cwd.into()),
    )?;
    let mut runtime =
        Runtime::open(client, cwd.to_str().ok_or(AgentSessionError::Rejected)?).await?;
    let result = runtime
        .api
        .call("session/list", json!({"_request":{}}))
        .await;
    let result = match result {
        Ok(response) => match descriptors(&response, options) {
            Ok(mut sessions) => {
                previews::populate(&mut runtime, &mut sessions).await;
                Ok(sessions)
            }
            Err(error) => Err(error),
        },
        Err(error) => Err(error),
    };
    let closed = runtime.close().await;
    closed?;
    result
}

fn descriptors(
    response: &Value,
    options: &ListOptions,
) -> Result<Vec<SessionDescriptor>, AgentSessionError> {
    let mut entries = Vec::new();
    for row in response["items"]
        .as_array()
        .ok_or(AgentSessionError::Failed)?
    {
        if row["blank"] == true || row["origin"] == "subagent" || row["cwd"].is_null() {
            continue;
        }
        let cwd = text(row, "cwd")?;
        if !Path::new(cwd).is_absolute() {
            return Err(AgentSessionError::Failed);
        }
        if options.cwd.as_ref().is_some_and(|filter| {
            cwd != filter
                && Path::new(cwd).canonicalize().ok().as_deref() != Some(Path::new(filter))
        }) {
            continue;
        }
        let id = text(row, "sessionId")?;
        validate_id(id)?;
        let updated = row["updatedAt"].as_i64().ok_or(AgentSessionError::Failed)?;
        let (first_prompt_preview, last_prompt_preview) =
            previews::projection(&row["projections"]["values"]);
        entries.push((
            updated,
            SessionDescriptor {
                provider_id: PROVIDER.into(),
                provider_label: "DeepSeek Harness".into(),
                provider_handle_id: id.into(),
                cwd: cwd.into(),
                title: row["projections"]["values"]["title"]
                    .as_str()
                    .map(str::to_owned),
                first_prompt_preview,
                last_prompt_preview,
                last_activity_at: timestamp(updated)?,
            },
        ));
    }
    entries.sort_unstable_by(|left, right| {
        right
            .0
            .cmp(&left.0)
            .then(left.1.provider_handle_id.cmp(&right.1.provider_handle_id))
    });
    Ok(entries
        .into_iter()
        .take(options.scan_limit)
        .map(|(_, entry)| entry)
        .collect())
}

/// Inspect an external identity without creating/resuming a writer or altering configuration.
/// Returns validated history and non-secret resume metadata, or identity/history errors.
pub(crate) async fn inspect(
    client: &DeepSeekHarnessClient,
    handle: &AgentPersistenceHandle,
    cwd: &str,
) -> Result<SessionHistory, AgentSessionError> {
    if !client.interactive {
        return Err(AgentSessionError::Unavailable);
    }
    validate_id(&handle.session_id)?;
    if handle.provider != PROVIDER
        || !Path::new(cwd).is_absolute()
        || handle
            .metadata
            .as_ref()
            .and_then(|meta| meta.get("cwd"))
            .is_some_and(|saved| saved.as_str() != Some(cwd))
    {
        return Err(AgentSessionError::Rejected);
    }
    let mut runtime = Runtime::open(client, cwd).await?;
    let result = async {
        let journal = history::read_snapshot(&runtime, client, &handle.session_id, cwd).await?;
        describe(&runtime, &handle.session_id, cwd, journal).await
    }
    .await;
    let closed = runtime.close().await;
    let history = result?;
    closed?;
    Ok(history)
}

/// Describe a read journal as importable history with its next-turn configuration and
/// non-secret resume metadata. Returns an error for an invalid native model selection.
pub(super) async fn describe(
    runtime: &Runtime,
    id: &str,
    cwd: &str,
    journal: history::Journal,
) -> Result<SessionHistory, AgentSessionError> {
    let model = match journal
        .values
        .pointer("/modelSelection/next")
        .filter(|value| value.is_object())
    {
        Some(model) => model.clone(),
        None => runtime.api.call("session/modelCatalog", json!({})).await?["default"].clone(),
    };
    let config = StoredAgentConfig {
        model: Some(provider_native::model_route::join(
            text(&model, "provider")?,
            text(&model, "model")?,
        )),
        thinking_option_id: model["reasoningEffort"].as_str().map(str::to_owned),
        mode_id: journal.values["agentPreset"]
            .as_str()
            .map(|id| format!("{}{id}", super::presets::PREFIX))
            .or_else(|| {
                journal.values["permissions"]["currentValue"]
                    .as_str()
                    .filter(|mode| *mode != "custom")
                    .map(str::to_owned)
            }),
        ..Default::default()
    };
    super::config::validate(&config)?;
    let created_at = journal.created_at;
    let prompts = journal
        .entries
        .iter()
        .filter(|entry| entry.item["type"] == "user_message")
        .filter_map(|entry| entry.item["text"].as_str())
        .collect::<Vec<_>>();
    Ok(SessionHistory {
        resume_metadata: BTreeMap::from([
            ("cwd".into(), json!(cwd)),
            ("transport".into(), json!("native-host")),
        ]),
        // Readers accept only root sessions (`root_summary` refuses subagents). A root's
        // `parentSessionId` is fork lineage, such as a rewind or a fork made in DSH's own UI,
        // not ownership: the session stays an ordinary, importable agent session.
        parent_id: None,
        descriptor: SessionDescriptor {
            provider_id: PROVIDER.into(),
            provider_label: "DeepSeek Harness".into(),
            provider_handle_id: id.into(),
            cwd: cwd.into(),
            title: journal.values["title"].as_str().map(str::to_owned),
            first_prompt_preview: prompts.first().map(|text| (*text).to_owned()),
            last_prompt_preview: prompts.last().map(|text| (*text).to_owned()),
            last_activity_at: journal
                .entries
                .last()
                .map_or_else(|| created_at.clone(), |entry| entry.timestamp.clone()),
        },
        created_at,
        config,
        active: journal.active,
        entries: journal.entries,
    })
}

pub(super) fn validate_id(id: &str) -> Result<(), AgentSessionError> {
    if id.is_empty() || id.len() > 1024 || id.chars().any(char::is_control) {
        return Err(AgentSessionError::Rejected);
    }
    Ok(())
}

fn timestamp(millis: i64) -> Result<String, AgentSessionError> {
    chrono::DateTime::from_timestamp_millis(millis)
        .map(|value| value.to_rfc3339())
        .ok_or(AgentSessionError::Failed)
}

#[cfg(all(test, unix))]
mod tests;
