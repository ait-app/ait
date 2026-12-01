//! Compact, bounded read projections for external MCP callers.

use std::collections::BTreeSet;

use bot::recall::Sight;
use model::ErrorCode;
use serde_json::{Value, json};

use crate::Shared;
use crate::connection::rpc;

use super::overview::AGENT_PAGE;
use super::{creation, recall};

#[cfg(test)]
mod tests;

/// Return whether a capability `value` reports a business rejection.
pub(super) fn failed(value: &Value) -> bool {
    value.get("error").is_some_and(|error| !error.is_null())
        || value["success"] == false
        || value["accepted"] == false
}

/// Return Agent status and snapshot selected by `arguments` in `state`.
/// # Errors
/// Propagates existing Agent lookup failures.
pub(super) async fn status(state: &Shared, arguments: Value) -> Result<Value, ErrorCode> {
    let value = rpc::execute(state, "agent.get.request", arguments).await?;
    if failed(&value) {
        return Ok(value);
    }
    Ok(json!({"status":value["agent"]["status"],"snapshot":value["agent"]}))
}

/// Return a compact Agent directory page filtered and bounded by `arguments` in `state`,
/// limited to `workspaces` when given and to the Agents `sight` reaches (ADR-280 §4).
///
/// A sight that reaches only its own work reads the newest [`AGENT_PAGE`] Agents, keeps those it
/// reaches up to `limit`, and reports `truncated` instead of a cursor: the directory's cursor
/// encodes the id and update time of the last Agent it read, which may be someone else's.
/// # Errors
/// Returns invalid filters, pagination or directory failures.
pub(super) async fn agents(
    state: &Shared,
    arguments: &Value,
    workspaces: Option<&BTreeSet<String>>,
    sight: Option<&Sight>,
) -> Result<Value, ErrorCode> {
    let limit = arguments["limit"].as_u64().unwrap_or(50);
    let restricted = recall::external(sight);
    let mut params = json!({
        "filter":{"includeArchived":arguments["includeArchived"].as_bool().unwrap_or(false)},
        "sort":[{"key":"updated_at","direction":"desc"}],
        "page":{"limit":if restricted { AGENT_PAGE } else { limit }}
    });
    if let Some(statuses) = arguments.get("statuses") {
        params["filter"]["statuses"] = statuses.clone();
    }
    if let Some(cursor) = arguments.get("cursor") {
        params["page"]["cursor"] = cursor.clone();
    }
    within(&mut params, workspaces);
    let value = rpc::execute(state, "agent.list.request", params).await?;
    let entries = value["entries"]
        .as_array()
        .ok_or(ErrorCode::InvalidMessage)?;
    let mut agents: Vec<_> = entries.iter().map(|entry| &entry["agent"])
        .filter(|agent| recall::sees_agent(sight, agent)).map(|agent| {
        json!({"id":agent["id"],"title":agent["title"],"provider":agent["provider"],
            "cwd":agent["cwd"],"workspaceId":agent["workspaceId"],"status":agent["status"],
            "labels":agent["labels"],"updatedAt":agent["updatedAt"],"archivedAt":agent["archivedAt"],
            "pendingPermissions":agent["pendingPermissions"]})
    }).collect();
    let next = &value["pageInfo"]["nextCursor"];
    if !restricted {
        return Ok(json!({"agents":agents,"nextCursor":next}));
    }
    let kept = usize::try_from(limit).unwrap_or(usize::MAX);
    let truncated = agents.len() > kept || next.is_string();
    agents.truncate(kept);
    Ok(json!({"agents":agents,"nextCursor":null,"truncated":truncated}))
}

/// Return a Workspace page and next cursor selected by `arguments` from `state`.
/// # Errors
/// Propagates Workspace directory or pagination failures.
pub(super) async fn workspaces(state: &Shared, arguments: &Value) -> Result<Value, ErrorCode> {
    let mut params = json!({"page":{"limit":arguments["limit"].as_u64().unwrap_or(50)}});
    if let Some(cursor) = arguments.get("cursor") {
        params["page"]["cursor"] = cursor.clone();
    }
    let value = rpc::execute(state, "workspace.list.request", params).await?;
    Ok(json!({"workspaces":value["entries"],"nextCursor":value["pageInfo"]["nextCursor"]}))
}

/// Read all visible pending permissions through bounded directory pages in `state`, limited to
/// Agents in `workspaces` when given and to the Agents `sight` reaches (ADR-280 §4); entries
/// carry only Agent ids, so they are filtered at the source.
/// # Errors
/// Returns existing directory or malformed result errors.
pub(super) async fn permissions(
    state: &Shared,
    workspaces: Option<&BTreeSet<String>>,
    sight: Option<&Sight>,
) -> Result<Value, ErrorCode> {
    let mut params = json!({"page":{"limit":200},"includeObserved":true});
    within(&mut params, workspaces);
    let mut permissions = Vec::new();
    loop {
        let value = rpc::execute(state, "agent.list.request", params.clone()).await?;
        let entries = value["entries"]
            .as_array()
            .ok_or(ErrorCode::InvalidMessage)?;
        let reached = entries
            .iter()
            .map(|entry| &entry["agent"])
            .filter(|agent| recall::sees_agent(sight, agent));
        for agent in reached {
            if let Some(pending) = agent["pendingPermissions"].as_array() {
                permissions.extend(
                    pending
                        .iter()
                        .filter_map(|request| permission_entry(agent, request)),
                );
            }
        }
        if !value["pageInfo"]["nextCursor"].is_string() {
            break;
        }
        params["page"]["cursor"] = value["pageInfo"]["nextCursor"].clone();
    }
    Ok(json!({"permissions":permissions}))
}

/// Keep response routing on the original writer while exposing the observed requester.
fn permission_entry(agent: &Value, request: &Value) -> Option<Value> {
    if agent["management"] != "observed" {
        return Some(json!({"agentId":agent["id"],"request":request}));
    }
    let owner = request["ownerAgentId"]
        .as_str()
        .filter(|id| !id.is_empty())?;
    let requester = request["requestingAgentId"].as_str()?;
    if agent["id"] != requester || agent["observation"]["rootAgentId"] != owner {
        return None;
    }
    Some(json!({"agentId":owner,"requestingAgentId":requester,"request":request}))
}

/// Restrict directory `params` to `workspaces` when given.
fn within(params: &mut Value, workspaces: Option<&BTreeSet<String>>) {
    if let Some(workspaces) = workspaces {
        params["filter"]["workspaceIds"] = json!(workspaces);
    }
}

/// Return saved daemon profiles from `state`, or an empty array when none are configured.
/// # Errors
/// Propagates existing daemon configuration failures.
pub(super) async fn profiles(state: &Shared) -> Result<Value, ErrorCode> {
    let value = rpc::execute(state, "daemon.config.get.request", json!({})).await?;
    let profiles = value["config"]["agentProfiles"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    Ok(json!({"profiles":profiles}))
}

/// Read the Agent's bounded recent timeline selected by `arguments` in `state`, with the
/// Agent's status and last change read just before it.
/// # Errors
/// Returns missing Agent, invalid page or native history failures.
pub(super) async fn activity(state: &Shared, arguments: Value) -> Result<Value, ErrorCode> {
    let agent = creation::require_success(state, &arguments["agentId"]).await?;
    let params = json!({"agentId":agent["id"],"direction":"tail",
        "limit":arguments["limit"].as_u64().unwrap_or(20)});
    let value = rpc::execute(state, "agent.timeline.get.request", params).await?;
    let items = value["entries"]
        .as_array()
        .or_else(|| value["items"].as_array())
        .ok_or(ErrorCode::InvalidMessage)?;
    let content = items
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    Ok(
        json!({"agentId":agent["id"],"status":agent["status"],"updatedAt":agent["updatedAt"],
        "updateCount":items.len(),"currentModeId":agent["currentModeId"],"content":content,
        "items":items}),
    )
}

/// List the models `arguments` select in `state`, each with its `providerModel`.
/// # Errors
/// Propagates existing discovery failures.
pub(super) async fn models(state: &Shared, arguments: Value) -> Result<Value, ErrorCode> {
    let mut value = rpc::execute(state, "provider.models.list.request", arguments).await?;
    pair_models(&mut value);
    Ok(value)
}

/// Query account quota and model health in `state` for `arguments` and the resolved `caller`.
/// Provider unknowns and cache freshness are returned without reinterpretation.
/// # Errors
/// Returns malformed arguments and propagates usage discovery failures.
pub(super) async fn usage(
    state: &Shared,
    arguments: Value,
    caller: Option<&Value>,
) -> Result<Value, ErrorCode> {
    rpc::execute(
        state,
        "provider.usage.get.request",
        usage_arguments(arguments, caller)?,
    )
    .await
}

/// Resolve usage `arguments` against `caller`, reusing its account only within its directory.
/// With neither directory nor caller, runtime resolves the daemon's default directory.
/// # Errors
/// Returns `InvalidMessage` when arguments are not an object.
pub(super) fn usage_arguments(
    mut arguments: Value,
    caller: Option<&Value>,
) -> Result<Value, ErrorCode> {
    super::rename(&mut arguments, "provider", "providerId")?;
    if let Some(caller) = caller {
        if arguments.get("cwd").is_none()
            && let Some(cwd) = caller["cwd"].as_str()
        {
            arguments["cwd"] = json!(cwd);
        }
        if caller["provider"] == arguments["providerId"]
            && caller["cwd"].is_string()
            && caller["cwd"] == arguments["cwd"]
            && let Some(id) = caller["id"].as_str()
        {
            arguments["agentId"] = json!(id);
        }
    }
    Ok(arguments)
}

/// Give every model of the model list `value` its `providerModel`: the `provider/model` pair
/// that selects it wherever a tool takes `provider`. A model id may itself hold slashes
/// (OMP's is `mafia/MiniMax-M78`), so callers copy the pair instead of composing it.
pub(super) fn pair_models(value: &mut Value) {
    let models = value.get_mut("models").and_then(Value::as_array_mut);
    for model in models.into_iter().flatten() {
        let (Some(provider), Some(id)) = (model["provider"].as_str(), model["id"].as_str()) else {
            continue;
        };
        model["providerModel"] = Value::String(format!("{provider}/{id}"));
    }
}

/// Inspect modes and draft features from `arguments`, with optional `caller` cwd in `state`.
/// # Errors
/// Returns invalid draft settings, missing cwd or existing discovery failures.
pub(super) async fn provider(
    state: &Shared,
    mut arguments: Value,
    caller: Option<&Value>,
) -> Result<Value, ErrorCode> {
    let (provider, model) = creation::provider_model(&arguments["provider"], false)?;
    let provider = provider.to_owned();
    let model = model.map(str::to_owned);
    creation::directory(state, &mut arguments, caller).await?;
    let available_modes = rpc::execute(
        state,
        "provider.modes.list.request",
        json!({"provider":provider,"cwd":arguments["cwd"]}),
    )
    .await?;
    let mut draft = arguments
        .get("settings")
        .cloned()
        .unwrap_or_else(|| json!({}));
    if let Some(model) = model
        && draft.get("model").is_none()
    {
        draft["model"] = json!(model);
    }
    super::rename(&mut draft, "features", "featureValues")?;
    draft["provider"] = json!(provider);
    draft["cwd"] = arguments["cwd"].clone();
    let features = rpc::execute(
        state,
        "provider.features.list.request",
        json!({"draftConfig":draft}),
    )
    .await?;
    Ok(
        json!({"provider":provider,"modes":available_modes["modes"],"selectedModel":draft["model"],"features":features["features"]}),
    )
}
