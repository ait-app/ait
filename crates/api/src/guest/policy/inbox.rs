//! A write-only grant accepts plain tasks. No creation progress, directory or Agent
//! payload is sent back. Status is derived from durable, Host-assigned labels.
use model::ErrorCode;
use model::methods::Method;
use provider::service::agent_mcp::{GUEST_SHARE_LABEL, GUEST_USER_LABEL};
use serde_json::{Value, json};

use super::{Session, Shared, agents};
use crate::guest::Reach;
use crate::shares::rpc::all_workspaces;

// Only this Host can attach the task receipt. Never use a provider-generated title.
const TASK_LABEL: &str = "ait.guest.task";

/// Construct the entire Agent request on the Host. A broad share with several
/// workspaces requires the sender to supply an exact workspace ID out of band.
pub(super) async fn submission(
    session: &Session,
    state: &Shared,
    params: &Value,
) -> Result<Value, ErrorCode> {
    let prompt = params["prompt"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 16_384)
        .ok_or(ErrorCode::InvalidMessage)?;
    let Some(provider @ ("codex" | "claude")) = params["provider"].as_str() else {
        return Err(ErrorCode::InvalidMessage);
    };
    let selected = params["workspaceId"].as_str().filter(|s| !s.is_empty());
    let mut workspaces = all_workspaces(state)
        .await?
        .into_iter()
        .filter(|workspace| {
            !workspace.is_archived()
                && selected.is_none_or(|id| workspace.workspace_id == id)
                && match &session.reach {
                    Reach::Workspace { id, .. } => workspace.workspace_id == *id,
                    Reach::Project { id, .. } => workspace.project_id == *id,
                    Reach::Node => true,
                }
        });
    let workspace = workspaces.next().ok_or(ErrorCode::Forbidden)?;
    if workspaces.next().is_some() {
        return Err(ErrorCode::InvalidMessage);
    }
    let mut request = json!({"workspaceId":workspace.workspace_id,"initialPrompt":prompt,
        "config":{"cwd":workspace.cwd,"provider":provider},"subscribe":false});
    agents::create(session, state, &mut request).await?;
    let title: String = prompt
        .lines()
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(64)
        .collect();
    request["labels"][TASK_LABEL] = json!(title);
    Ok(request)
}

/// Return the visitor's task receipts, including submission time but never generated titles or output.
pub(super) async fn list(session: &Session, state: &Shared) -> Result<Value, ErrorCode> {
    let grant = session.registration.grant();
    let share = grant.share_id.to_string();
    let user = grant.user_id.to_string();
    let filter = json!({"labels":{(GUEST_SHARE_LABEL): share,(GUEST_USER_LABEL):user}});
    let reply = crate::connection::rpc::execute_observed(
        state,
        Method::from("agent.list.request"),
        json!({"filter":filter}),
        session.actor(),
        None,
    )
    .await?;
    let mut tasks = Vec::new();
    for entry in reply["entries"].as_array().into_iter().flatten() {
        let agent = &entry["agent"];
        if agents::created_under(agent, &share, &user)
            && let Some(title) = agent["labels"][TASK_LABEL].as_str()
            && let (Some(id), Some(status), Some(workspace)) = (
                agent["id"].as_str(),
                agent["status"].as_str(),
                agent["workspaceId"].as_str(),
            )
            && super::reached(session, state, workspace).await.is_ok()
        {
            let mut receipt = json!({"id":id,"title":title,"status":status});
            if let Some(created_at) = agent["createdAt"].as_str() {
                receipt["createdAt"] = json!(created_at);
            }
            tasks.push(receipt);
        }
    }
    Ok(json!({"tasks":tasks}))
}
