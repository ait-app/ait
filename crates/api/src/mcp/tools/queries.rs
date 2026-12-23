//! Compact, bounded read projections for external MCP callers.

use std::collections::BTreeSet;

use bot::recall::Sight;
use domain::agent_runtime::labels::{LEGACY_PARENT_AGENT_ID, PARENT_AGENT_ID};
use model::ErrorCode;
use model::methods::Method;
use serde_json::{Map, Value, json};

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

/// Return the status and compact snapshot of the Agent selected by `arguments` in `state`.
/// # Errors
/// Propagates existing Agent lookup failures.
pub(super) async fn status(state: &Shared, arguments: Value) -> Result<Value, ErrorCode> {
    let value = rpc::execute(state, Method::from("agent.get.request"), arguments).await?;
    if failed(&value) {
        return Ok(value);
    }
    let agent = &value["agent"];
    Ok(json!({"status":agent["status"],"snapshot":detail(agent)}))
}

/// How far an Agent listing reaches from the caller Agent's Workspace.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Level<'a> {
    /// Agents in the caller's Workspace, given by its id.
    Workspace(&'a str),
    /// Agents in any Workspace of the project of the caller's Workspace, given by its id.
    Project(&'a str),
    /// Every Agent on this Host.
    Host,
}

/// Return the `level` that `arguments` selects for the `caller` Agent: its Workspace by default,
/// and the whole Host for callers without a Workspace.
/// # Errors
/// Returns `InvalidMessage` for a Workspace or project level without a caller Workspace.
fn level<'a>(arguments: &Value, caller: Option<&'a Value>) -> Result<Level<'a>, ErrorCode> {
    let workspace = caller.and_then(|caller| caller["workspaceId"].as_str());
    match (arguments["level"].as_str(), workspace) {
        (Some("host"), _) | (None, None) => Ok(Level::Host),
        (Some("workspace") | None, Some(workspace)) => Ok(Level::Workspace(workspace)),
        (Some("project"), Some(workspace)) => Ok(Level::Project(workspace)),
        _ => Err(ErrorCode::InvalidMessage),
    }
}

/// Return the project key of `workspace`, read from one of its Agents' directory placement so it
/// matches the key the directory filters on.
/// # Errors
/// Returns `InvalidMessage` for a Workspace without Agents and propagates directory failures.
async fn project_key(state: &Shared, workspace: &str) -> Result<Value, ErrorCode> {
    let params = json!({"filter":{"workspaceIds":[workspace],"includeArchived":true},
        "page":{"limit":1}});
    let mut value = rpc::execute(state, Method::from("agent.list.request"), params).await?;
    value
        .pointer_mut("/entries/0/project/projectKey")
        .filter(|key| key.is_string())
        .map(Value::take)
        .ok_or(ErrorCode::InvalidMessage)
}

/// Return a compact Agent directory page filtered and bounded by `arguments` in `state`, at the
/// level `arguments` selects around the `caller` Agent, limited to `workspaces` when given and to
/// the Agents `sight` reaches (ADR-280 §4).
///
/// A sight that reaches only its own work reads the newest [`AGENT_PAGE`] Agents, keeps those it
/// reaches up to `limit`, and reports `truncated` instead of a cursor: the directory's cursor
/// encodes the id and update time of the last Agent it read, which may be someone else's.
/// # Errors
/// Returns invalid filters or levels, pagination or directory failures.
pub(super) async fn agents(
    state: &Shared,
    arguments: &Value,
    workspaces: Option<&BTreeSet<String>>,
    sight: Option<&Sight>,
    caller: Option<&Value>,
) -> Result<Value, ErrorCode> {
    let level = level(arguments, caller)?;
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
    match level {
        Level::Workspace(workspace) => {
            // Within a credential's Workspaces, the caller's own may be the only one listed.
            let reachable = workspaces.is_none_or(|workspaces| workspaces.contains(workspace));
            params["filter"]["workspaceIds"] =
                json!(if reachable { vec![workspace] } else { vec![] });
        }
        Level::Project(workspace) => {
            params["filter"]["projectKeys"] = json!([project_key(state, workspace).await?]);
        }
        Level::Host => {}
    }
    let value = rpc::execute(state, Method::from("agent.list.request"), params).await?;
    let entries = value["entries"]
        .as_array()
        .ok_or(ErrorCode::InvalidMessage)?;
    let mut agents: Vec<_> = entries
        .iter()
        .map(|entry| &entry["agent"])
        .filter(|agent| recall::sees_agent(sight, agent))
        .map(entry)
        .collect();
    let next = &value["pageInfo"]["nextCursor"];
    if !restricted {
        return Ok(json!({"agents":agents,"nextCursor":next}));
    }
    let kept = usize::try_from(limit).unwrap_or(usize::MAX);
    let truncated = agents.len() > kept || next.is_string();
    agents.truncate(kept);
    Ok(json!({"agents":agents,"nextCursor":null,"truncated":truncated}))
}

/// Agent snapshot fields of a directory entry.
const ENTRY: [&str; 10] = [
    "id",
    "title",
    "provider",
    "cwd",
    "workspaceId",
    "status",
    "labels",
    "updatedAt",
    "archivedAt",
    "pendingPermissions",
];

/// Agent snapshot fields a read of one Agent adds to its directory entry.
const DETAIL: [&str; 9] = [
    "model",
    "currentModeId",
    "thinkingOptionId",
    "requiresAttention",
    "attentionReason",
    "attentionTimestamp",
    "lastError",
    "createdAt",
    "lastUserMessageAt",
];

/// Return `fields` of Agent snapshot `agent`, absent ones as null, without the legacy parent
/// label the snapshot mirrors for clients.
fn project<'a>(agent: &Value, fields: impl Iterator<Item = &'a str>) -> Value {
    let mut view: Map<String, Value> = fields
        .map(|field| (field.to_owned(), agent[field].clone()))
        .collect();
    if let Some(labels) = view.get_mut("labels").and_then(Value::as_object_mut)
        && labels.contains_key(PARENT_AGENT_ID)
    {
        labels.remove(LEGACY_PARENT_AGENT_ID);
    }
    Value::Object(view)
}

/// Return the compact directory entry of Agent snapshot `agent`, without its option catalogs,
/// usage or runtime details.
pub(super) fn entry(agent: &Value) -> Value {
    project(agent, ENTRY.into_iter())
}

/// Return the compact view of one Agent snapshot `agent`: its directory entry with its model,
/// mode, attention and error state, still without option catalogs, usage or runtime details.
pub(super) fn detail(agent: &Value) -> Value {
    project(agent, ENTRY.into_iter().chain(DETAIL))
}

/// Replace the full Agent snapshot of an `agent.finish.wait` `result` with its compact view.
pub(super) fn waited(mut result: Value) -> Value {
    if result["final"].is_object() {
        result["final"] = detail(&result["final"]);
    }
    result
}

/// Return a Workspace page and next cursor selected by `arguments` from `state`.
/// # Errors
/// Propagates Workspace directory or pagination failures.
pub(super) async fn workspaces(state: &Shared, arguments: &Value) -> Result<Value, ErrorCode> {
    let mut params = json!({"page":{"limit":arguments["limit"].as_u64().unwrap_or(50)}});
    if let Some(cursor) = arguments.get("cursor") {
        params["page"]["cursor"] = cursor.clone();
    }
    let value = rpc::execute(state, Method::from("workspace.list.request"), params).await?;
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
        let value = rpc::execute(state, Method::from("agent.list.request"), params.clone()).await?;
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
    let value = rpc::execute(state, Method::from("daemon.config.get.request"), json!({})).await?;
    let profiles = value["config"]["agentProfiles"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    Ok(json!({"profiles":profiles}))
}

/// Read the Agent's bounded recent timeline selected by `arguments` in `state`, with the
/// Agent's status, last change and attention timestamp read just before it; a waiting Agent's
/// read of a permission request is matched to its notice by that timestamp.
/// # Errors
/// Returns missing Agent, invalid page or native history failures.
pub(super) async fn activity(state: &Shared, arguments: Value) -> Result<Value, ErrorCode> {
    let agent = creation::require_success(state, &arguments["agentId"]).await?;
    let params = json!({"agentId":agent["id"],"direction":"tail",
        "limit":arguments["limit"].as_u64().unwrap_or(20)});
    let value = rpc::execute(state, Method::from("agent.timeline.get.request"), params).await?;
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
        "attentionTimestamp":agent["attentionTimestamp"],"updateCount":items.len(),
        "currentModeId":agent["currentModeId"],"content":content,"items":items}),
    )
}

/// List the models `arguments` select in `state`, each with its `providerModel`. Without a
/// directory the models are those of the `caller` Agent's directory; with neither, runtime
/// resolves the daemon's default directory.
/// # Errors
/// Propagates existing discovery failures.
pub(super) async fn models(
    state: &Shared,
    mut arguments: Value,
    caller: Option<&Value>,
) -> Result<Value, ErrorCode> {
    inherit_directory(&mut arguments, caller);
    let mut value = rpc::execute(
        state,
        Method::from("provider.models.list.request"),
        arguments,
    )
    .await?;
    pair_models(&mut value);
    Ok(value)
}

/// Give object `arguments` without a `cwd` the directory of the `caller` Agent, so discovery
/// reads the project the caller works in instead of the daemon's default directory.
pub(super) fn inherit_directory(arguments: &mut Value, caller: Option<&Value>) {
    if let Some(arguments) = arguments.as_object_mut()
        && !arguments.contains_key("cwd")
        && let Some(cwd) = caller.and_then(|caller| caller["cwd"].as_str())
    {
        arguments.insert("cwd".to_owned(), json!(cwd));
    }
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
        Method::from("provider.usage.get.request"),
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
    inherit_directory(&mut arguments, caller);
    if let Some(caller) = caller
        && caller["provider"] == arguments["providerId"]
        && caller["cwd"].is_string()
        && caller["cwd"] == arguments["cwd"]
        && let Some(id) = caller["id"].as_str()
    {
        arguments["agentId"] = json!(id);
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
        Method::from("provider.modes.list.request"),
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
        Method::from("provider.features.list.request"),
        json!({"draftConfig":draft}),
    )
    .await?;
    Ok(
        json!({"provider":provider,"modes":available_modes["modes"],"selectedModel":draft["model"],"features":features["features"]}),
    )
}
