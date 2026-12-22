//! Scoped visitors share execution state, while their read receipts belong to the account.
//! The caller has already confined every identifier or directory filter to this session.
use std::collections::BTreeMap;

use chrono::{SecondsFormat, Utc};
use domain::agent_runtime::AgentAttentionReason;
use model::methods::Method;
use provider::service::agent_execution::attention::{Activity, Selection};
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
    method: Method,
    params: Value,
) -> Result<Value, ErrorCode> {
    match method.as_str() {
        "workspace.clear_attention.request" | "workspace.mark_unread.request" => {
            return change_workspace(session, state, method.as_str(), &params["workspaceId"]).await;
        }
        "agent.attention.clear.request" => {
            return clear_agents(session, state, &params["agentId"]).await;
        }
        "agent.list.request" if !params["subscribe"].is_null() || !params["sync"].is_null() => {
            return Err(ErrorCode::Forbidden);
        }
        _ => {}
    }
    let workspace_get = method == "workspace.get.request";
    let mut reply = rpc::execute_observed(state, method, params, session.actor(), None).await?;
    if workspace_get {
        if let Some(workspace) = reply.get_mut("workspace").filter(|value| value.is_object()) {
            project_workspaces(session, state, std::slice::from_mut(workspace)).await?;
        }
    } else {
        let ids = reply["agent"]["id"]
            .as_str()
            .into_iter()
            .chain(
                reply["entries"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|entry| entry["agent"]["id"].as_str()),
            )
            .map(str::to_owned)
            .collect();
        let activity = activities(session, state, Selection::Agents(ids)).await?;
        if let Some(agent) = reply.get_mut("agent") {
            project(session, &activity, agent);
        }
        for entry in reply
            .get_mut("entries")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
        {
            if let Some(agent) = entry.get_mut("agent") {
                project(session, &activity, agent);
            }
        }
    }
    Ok(reply)
}

type Activities = BTreeMap<String, Activity>;

async fn activities(
    session: &Session,
    state: &Shared,
    selection: Selection,
) -> Result<Activities, ErrorCode> {
    let mut activity = state
        .provider
        .agent_execution
        .shared_activity(selection)
        .await?;
    let user = session.registration.grant().user_id;
    for (id, item) in &mut activity {
        let attention = &mut item.attention;
        if attention.reason != Some(AgentAttentionReason::Permission)
            && let Some(mark) = state.shares.mark(user, id, &attention.generation)
        {
            attention.unread = mark.unread;
            attention.reason = mark.unread.then_some(AgentAttentionReason::Finished);
            if mark.unread {
                item.timestamp = mark.at;
            }
        }
    }
    Ok(activity)
}

fn project(session: &Session, activity: &Activities, agent: &mut Value) {
    let Some(id) = agent["id"].as_str() else {
        return;
    };
    let info = activity
        .get(id)
        .filter(|item| agent["workspaceId"] == item.workspace);
    let grant = session.registration.grant();
    let own = agents::created_under(
        agent,
        &grant.share_id.to_string(),
        &grant.user_id.to_string(),
    );
    if !super::access::resource(session, "agent.message.send.request", own)
        && let Some(flags) = agent["capabilities"].as_object_mut()
    {
        for key in [
            "supportsMessageSend",
            "supportsCancel",
            "supportsConfiguration",
            "supportsDetach",
            "supportsArchive",
            "supportsDescendantControls",
            "supportsChildGuide",
            "supportsChildStop",
            "supportsRewindConversation",
            "supportsRewindFiles",
            "supportsRewindBoth",
        ] {
            flags.insert(key.into(), Value::Bool(false));
        }
    }
    if let Some(info) = info
        && agent["status"] != "running"
        && agent["attentionReason"] != "permission"
        && agent["pendingPermissions"]
            .as_array()
            .is_none_or(Vec::is_empty)
    {
        let attention = &info.attention;
        agent["requiresAttention"] = json!(attention.unread);
        agent["attentionReason"] = json!(attention.reason);
        agent["attentionTimestamp"] = if attention.unread {
            json!(info.timestamp)
        } else {
            Value::Null
        };
    }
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

fn clear(item: &Activity, now: &str) -> Option<Mark> {
    (item.attention.unread && item.attention.reason != Some(AgentAttentionReason::Permission)).then(
        || Mark {
            generation: item.attention.generation.clone(),
            unread: false,
            at: now.to_owned(),
        },
    )
}

async fn clear_agents(session: &Session, state: &Shared, ids: &Value) -> Result<Value, ErrorCode> {
    let selected = selection(ids)?;
    let mut snapshots = Vec::with_capacity(selected.len());
    let mut marks = Vec::new();
    let mut activity = activities(
        session,
        state,
        Selection::Agents(selected.iter().copied().map(str::to_owned).collect()),
    )
    .await?;
    let now = Utc::now().to_rfc3339_opts(SecondsFormat::Micros, true);
    for id in selected {
        let mut reply = rpc::execute_observed(
            state,
            Method::from("agent.get.request"),
            json!({"agentId":id}),
            session.actor(),
            None,
        )
        .await?;
        let mut agent = reply["agent"].take();
        if agent["id"] != id {
            return Err(ErrorCode::Forbidden);
        }
        if let Some(item) = activity.get_mut(id)
            && let Some(mark) = clear(item, &now)
        {
            item.attention.unread = false;
            item.attention.reason = None;
            marks.push((id.to_owned(), mark));
        }
        project(session, &activity, &mut agent);
        snapshots.push(agent);
    }
    state
        .shares
        .save_marks(session.registration.grant(), marks)
        .await?;
    Ok(json!({"agentId":ids,"agents":snapshots}))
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
    let activity = activities(
        session,
        state,
        Selection::Workspaces(ids.iter().copied().map(str::to_owned).collect()),
    )
    .await?;
    let now = Utc::now().to_rfc3339_opts(SecondsFormat::Micros, true);
    let grant = session.registration.grant();
    if unread {
        let candidate = activity
            .into_iter()
            .filter(|(_, item)| {
                item.root
                    && item.finished
                    && !item.attention.unread
                    && item.attention.reason != Some(AgentAttentionReason::Permission)
            })
            .max_by(|(left_id, left), (right_id, right)| {
                left.updated_at
                    .cmp(&right.updated_at)
                    .then_with(|| right_id.cmp(left_id))
            });
        let Some((id, item)) = candidate else {
            return Ok(json!({"workspaceId":selection_value,"markedAgentId":null,
                "success":false,"error":"No finished Agent to mark unread"}));
        };
        let mark = Mark {
            generation: item.attention.generation,
            unread,
            at: now,
        };
        state
            .shares
            .save_marks(grant, vec![(id.clone(), mark)])
            .await?;
        return Ok(
            json!({"workspaceId":selection_value,"markedAgentId":id,"success":true,"error":null}),
        );
    }
    let mut cleared = BTreeMap::<String, Vec<String>>::new();
    let mut marks = Vec::new();
    for (id, item) in activity {
        if let Some(mark) = clear(&item, &now) {
            cleared.entry(item.workspace).or_default().push(id.clone());
            marks.push((id, mark));
        }
    }
    let results = ids
        .into_iter()
        .map(|workspace| {
            json!({
                "workspaceId":workspace,
                "clearedAgentIds":cleared.get(workspace).map_or(&[][..],Vec::as_slice),
                "success":true,"error":null
            })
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
    let ids = entries
        .iter()
        .filter(|entry| matches!(entry["status"].as_str(), Some("done" | "attention")))
        .filter_map(|entry| entry["id"].as_str().map(str::to_owned))
        .collect::<std::collections::BTreeSet<_>>();
    if ids.is_empty() {
        return Ok(());
    }
    let activity = activities(session, state, Selection::Workspaces(ids)).await?;
    let mut summary = BTreeMap::<String, bool>::new();
    for item in activity.into_values().filter(|item| item.root) {
        *summary.entry(item.workspace).or_default() |= item.attention.unread;
    }
    for entry in entries {
        if let Some(unread) = entry["id"].as_str().and_then(|id| summary.get(id)) {
            entry["status"] = if *unread {
                json!("attention")
            } else {
                json!("done")
            };
        }
    }
    Ok(())
}
