//! Scoped visitors share execution state, while their read receipts belong to the account.
//! The caller has already confined every identifier or directory filter to this session.
use std::collections::BTreeMap;

use chrono::{SecondsFormat, Utc};
use serde_json::{Value, json};

use super::{ErrorCode, Session, Shared, agents};
use crate::connection::rpc;
use crate::shares::reads::Mark;

/// Methods whose responses or effects depend on the individual viewer.
pub(super) fn handles(method: &str) -> bool {
    matches!(
        method,
        "agent.get.request"
            | "agent.list.request"
            | "agent.history.get.request"
            | "workspace.get.request"
            | "workspace.clear_attention.request"
            | "workspace.mark_unread.request"
            | "agent.attention.clear.request"
    )
}

/// Execute one scoped request without ever forwarding a read action to the owner's writer.
/// # Errors
/// Returns invalid selections, directory errors or failure to persist a receipt.
pub(super) async fn request(
    session: &Session,
    state: &Shared,
    method: &str,
    params: Value,
) -> Result<Value, ErrorCode> {
    match method {
        "workspace.clear_attention.request" | "workspace.mark_unread.request" => {
            return change_workspace(session, state, method, &params["workspaceId"]).await;
        }
        "agent.attention.clear.request" => {
            return clear_agents(session, state, &params["agentId"]).await;
        }
        "agent.list.request" if !params["subscribe"].is_null() || !params["sync"].is_null() => {
            return Err(ErrorCode::Forbidden);
        }
        _ => {}
    }
    let mut reply = rpc::execute_observed(state, method, params, session.actor(), None).await?;
    if method == "workspace.get.request" {
        if let Some(workspace) = reply.get_mut("workspace").filter(|value| value.is_object()) {
            project_workspaces(session, state, std::slice::from_mut(workspace)).await?;
        }
    } else {
        if let Some(agent) = reply.get_mut("agent") {
            project(session, state, agent);
        }
        for entry in reply
            .get_mut("entries")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
        {
            if let Some(agent) = entry.get_mut("agent") {
                project(session, state, agent);
            }
        }
    }
    Ok(reply)
}

fn generation(agent: &Value) -> Option<&str> {
    if agent["attentionReason"] == "permission"
        || agent["status"] == "running"
        || agent["pendingPermissions"]
            .as_array()
            .is_some_and(|items| !items.is_empty())
    {
        return None;
    }
    agent["attentionTimestamp"]
        .as_str()
        .or_else(|| agent["updatedAt"].as_str())
}

fn project(session: &Session, state: &Shared, agent: &mut Value) {
    let Some(id) = agent["id"].as_str() else {
        return;
    };
    let grant = session.registration.grant();
    let mark = generation(agent).and_then(|version| state.shares.mark(grant.user_id, id, version));
    let own = agents::created_under(
        agent,
        &grant.share_id.to_string(),
        &grant.user_id.to_string(),
    );
    if !own && let Some(flags) = agent["capabilities"].as_object_mut() {
        for key in [
            "supportsMessageSend",
            "supportsCancel",
            "supportsConfiguration",
            "supportsDetach",
            "supportsArchive",
            "supportsChildGuide",
            "supportsChildStop",
            "supportsRewindConversation",
            "supportsRewindFiles",
            "supportsRewindBoth",
        ] {
            flags.insert(key.into(), Value::Bool(false));
        }
    }
    if let Some(mark) = mark {
        apply_mark(agent, &mark);
    }
}

fn apply_mark(agent: &mut Value, mark: &Mark) {
    agent["requiresAttention"] = json!(mark.unread);
    agent["attentionReason"] = if mark.unread {
        json!("finished")
    } else {
        Value::Null
    };
    agent["attentionTimestamp"] = if mark.unread {
        json!(mark.at)
    } else {
        Value::Null
    };
}

fn selection(value: &Value) -> Result<Vec<&str>, ErrorCode> {
    match value {
        Value::String(id) => Ok(vec![id]),
        Value::Array(ids) if !ids.is_empty() && ids.len() <= 200 => ids
            .iter()
            .map(|id| id.as_str().ok_or(ErrorCode::InvalidMessage))
            .collect(),
        _ => Err(ErrorCode::InvalidMessage),
    }
}

fn change(agent: &mut Value, unread: bool, at: &str) -> Option<(String, Mark)> {
    let id = agent["id"].as_str()?.to_owned();
    let generation = generation(agent)?.to_owned();
    if agent["requiresAttention"] == unread {
        return None;
    }
    let mark = Mark {
        generation,
        unread,
        at: at.to_owned(),
    };
    apply_mark(agent, &mark);
    Some((id, mark))
}

async fn clear_agents(session: &Session, state: &Shared, ids: &Value) -> Result<Value, ErrorCode> {
    let mut snapshots = Vec::new();
    let mut marks = Vec::new();
    let now = Utc::now().to_rfc3339_opts(SecondsFormat::Micros, true);
    for id in selection(ids)? {
        let mut reply = rpc::execute_observed(
            state,
            "agent.get.request",
            json!({"agentId":id}),
            session.actor(),
            None,
        )
        .await?;
        let mut agent = reply["agent"].take();
        let version = generation(&agent).map(str::to_owned);
        project(session, state, &mut agent);
        if let (Some(version), Some((id, mut mark))) = (version, change(&mut agent, false, &now)) {
            mark.generation = version;
            marks.push((id, mark));
        }
        snapshots.push(agent);
    }
    state
        .shares
        .save_marks(session.registration.grant(), marks)
        .await?;
    Ok(json!({"agentId":ids,"agents":snapshots}))
}

/// Fetch only the requested active directory. Abort on pagination failures before any write.
async fn active(session: &Session, state: &Shared, ids: &[&str]) -> Result<Vec<Value>, ErrorCode> {
    let mut params = json!({"scope":"active","filter":{"workspaceIds":ids},
        "sort":[{"key":"created_at","direction":"asc"}], "page":{"limit":200}});
    let mut agents = Vec::new();
    for _ in 0..50 {
        let mut reply = rpc::execute_observed(
            state,
            "agent.list.request",
            params.clone(),
            session.actor(),
            None,
        )
        .await?;
        let entries = reply["entries"].as_array_mut().ok_or(ErrorCode::AgentIo)?;
        for entry in entries {
            let agent = entry["agent"].take();
            if agent["archivedAt"].is_null() && agent["management"] != "observed" {
                agents.push(agent);
            }
        }
        if reply["pageInfo"]["hasMore"] != true {
            return Ok(agents);
        }
        let cursor = reply["pageInfo"]["nextCursor"]
            .as_str()
            .ok_or(ErrorCode::AgentIo)?;
        if params["page"]["cursor"] == cursor {
            return Err(ErrorCode::AgentIo);
        }
        params["page"]["cursor"] = json!(cursor);
    }
    Err(ErrorCode::ResourceExhausted)
}

async fn change_workspace(
    session: &Session,
    state: &Shared,
    method: &str,
    selection_value: &Value,
) -> Result<Value, ErrorCode> {
    let unread = method == "workspace.mark_unread.request";
    if unread && !selection_value.is_string() {
        return Err(ErrorCode::InvalidMessage);
    }
    let ids = selection(selection_value)?;
    let mut agents = active(session, state, &ids).await?;
    let now = Utc::now().to_rfc3339_opts(SecondsFormat::Micros, true);
    let mut marks = Vec::new();
    let mut cleared: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    let mut candidate = None;
    for agent in &mut agents {
        let Some(version) = generation(agent).map(str::to_owned) else {
            continue;
        };
        project(session, state, agent);
        if unread {
            if agent["parentAgentId"].is_null()
                && agent["requiresAttention"] != true
                && matches!(agent["status"].as_str(), Some("idle" | "closed"))
            {
                let updated = agent["updatedAt"].as_str().unwrap_or_default();
                if candidate
                    .as_ref()
                    .is_none_or(|(previous, _, _)| updated > *previous)
                {
                    candidate = Some((
                        updated,
                        agent["id"].as_str().ok_or(ErrorCode::AgentIo)?,
                        version,
                    ));
                }
            }
        } else if let Some((id, mut mark)) = change(agent, false, &now) {
            mark.generation = version;
            let workspace = agent["workspaceId"].as_str().ok_or(ErrorCode::AgentIo)?;
            cleared.entry(workspace).or_default().push(id.clone());
            marks.push((id, mark));
        }
    }
    let grant = session.registration.grant();
    if unread {
        let Some((_, id, generation)) = candidate else {
            return Ok(json!({"workspaceId":selection_value,"markedAgentId":null,
                "success":false,"error":"No finished Agent to mark unread"}));
        };
        state
            .shares
            .save_marks(
                grant,
                vec![(
                    id.to_owned(),
                    Mark {
                        generation,
                        unread,
                        at: now,
                    },
                )],
            )
            .await?;
        return Ok(
            json!({"workspaceId":selection_value,"markedAgentId":id,"success":true,"error":null}),
        );
    }
    let results = ids
        .iter()
        .map(|workspace| {
            json!({"workspaceId":workspace,
        "clearedAgentIds":cleared.get(workspace).map_or(&[][..],Vec::as_slice),
        "success":true,"error":null})
        })
        .collect::<Vec<_>>();
    state.shares.save_marks(grant, marks).await?;
    Ok(json!({"workspaceId":selection_value,"results":results,
        "clearedAgentIds":cleared.into_values().flatten().collect::<Vec<_>>(),"success":true,"error":null}))
}

/// Adjust only clearable attention in the already-filtered Workspace page.
/// # Errors
/// Returns directory errors when resolving active root Agents in that page.
pub(super) async fn workspaces(
    session: &Session,
    state: &Shared,
    reply: &mut Value,
) -> Result<(), ErrorCode> {
    if let Some(entries) = reply["entries"].as_array_mut() {
        project_workspaces(session, state, entries).await?;
    }
    Ok(())
}

async fn project_workspaces(
    session: &Session,
    state: &Shared,
    entries: &mut [Value],
) -> Result<(), ErrorCode> {
    if !state.shares.has_marks(session.registration.grant().user_id) {
        return Ok(());
    }
    let ids = entries
        .iter()
        .filter(|item| matches!(item["status"].as_str(), Some("done" | "attention")))
        .filter_map(|item| item["id"].as_str())
        .collect::<Vec<_>>();
    if ids.is_empty() {
        return Ok(());
    }
    let mut summary = BTreeMap::<String, (bool, bool)>::new();
    for mut agent in active(session, state, &ids).await? {
        if !agent["parentAgentId"].is_null() {
            continue;
        }
        let before = agent["requiresAttention"] == true;
        project(session, state, &mut agent);
        if let Some(id) = agent["workspaceId"].as_str() {
            let status = summary.entry(id.to_owned()).or_default();
            status.0 |= before;
            status.1 |= agent["requiresAttention"] == true;
        }
    }
    for entry in entries {
        if let Some((before, after)) = entry["id"].as_str().and_then(|id| summary.get(id))
            && before != after
        {
            entry["status"] = if *after {
                json!("attention")
            } else {
                json!("done")
            };
        }
    }
    Ok(())
}
