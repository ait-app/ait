//! Workspace placement and native launch translation without persistent MCP credentials.

use domain::workspace::sandbox::WorkspaceSandbox;
use model::ErrorCode;
use serde_json::{Value, json};

use crate::Shared;
use crate::connection::rpc;

use super::scope::Failure;
use super::{queries, rename, take};

#[cfg(test)]
mod tests;

/// Resolve `agentId`, `workspaceId`, and `cwd` for terminal and file tools.
///
/// Always strips `agentId` so downstream RPCs (such as `terminal.create.request`, which rejects
/// non-empty `agentId`) never see it. When `require_location` is true, at least one placement
/// field (or a `caller` Agent) must be present, and when both `workspaceId` and `cwd` are set,
/// `cwd` must resolve inside that Workspace's directory.
/// # Errors
/// Returns a guided refusal for missing/mismatched placement or a `cwd` outside the selected
/// Workspace, and propagates Agent/Workspace lookup failures.
pub(super) async fn resolve_placement(
    state: &Shared,
    arguments: &mut Value,
    caller: Option<&Value>,
    require_location: bool,
) -> Result<(), Failure> {
    if let Some(agent_id) = take(arguments, "agentId")? {
        let id = agent_id.as_str().ok_or(ErrorCode::InvalidMessage)?;
        let agent = crate::mcp::context(state, id).await?;
        let agent_ws = agent["workspaceId"].as_str();
        if let Some(requested_ws) = arguments.get("workspaceId").and_then(Value::as_str) {
            if agent_ws != Some(requested_ws) {
                return Err(Failure::Refused(
                    "agentId and workspaceId refer to different workspaces",
                ));
            }
        } else if let Some(ws) = agent_ws {
            arguments["workspaceId"] = json!(ws);
        } else if arguments.get("cwd").is_none()
            && let Some(cwd) = agent["cwd"].as_str()
        {
            arguments["cwd"] = json!(cwd);
        }
    }
    if !require_location {
        return Ok(());
    }
    if arguments.get("workspaceId").is_none() && arguments.get("cwd").is_none() {
        if let Some(ws) = caller.and_then(|caller| caller.get("workspaceId")) {
            arguments["workspaceId"] = ws.clone();
        }
        if let Some(cwd) = caller.and_then(|caller| caller.get("cwd")) {
            arguments["cwd"] = cwd.clone();
        }
    }
    if arguments.get("workspaceId").is_none() && arguments.get("cwd").is_none() {
        return Err(Failure::Refused("Supply workspaceId, agentId, or cwd"));
    }
    if let Some(id) = arguments.get("workspaceId").cloned() {
        let ws_dir = workspace_directory(state, &id).await?;
        if let Some(cwd) = arguments.get("cwd").and_then(Value::as_str) {
            let root = ws_dir.as_str().ok_or(ErrorCode::InvalidMessage)?;
            ensure_inside_workspace(root, cwd).await?;
        } else {
            arguments["cwd"] = ws_dir;
        }
    }
    Ok(())
}

async fn ensure_inside_workspace(workspace_dir: &str, cwd: &str) -> Result<(), Failure> {
    let root = tokio::fs::canonicalize(workspace_dir)
        .await
        .map_err(|_| Failure::Refused("Workspace directory is not accessible"))?;
    let candidate = std::path::Path::new(cwd);
    if !candidate.is_absolute() {
        return Err(Failure::Refused(
            "cwd must be an absolute path inside the selected workspace",
        ));
    }
    let resolved = tokio::fs::canonicalize(candidate).await.map_err(|_| {
        Failure::Refused("cwd must be an existing directory inside the selected workspace")
    })?;
    if !resolved.starts_with(&root) {
        return Err(Failure::Refused(
            "cwd must be inside the selected workspace",
        ));
    }
    Ok(())
}

/// Fill missing directory and placement in `arguments` from `caller` or an active Workspace.
/// # Errors
/// Returns missing context, unknown Workspace or directory RPC failures from `state`.
pub(super) async fn directory(
    state: &Shared,
    arguments: &mut Value,
    caller: Option<&Value>,
) -> Result<(), ErrorCode> {
    if arguments.get("workspaceId").is_none()
        && let Some(workspace) = caller.and_then(|caller| caller.get("workspaceId"))
    {
        arguments["workspaceId"] = workspace.clone();
        if arguments.get("cwd").is_none()
            && let Some(cwd) = caller.and_then(|caller| caller.get("cwd"))
        {
            arguments["cwd"] = cwd.clone();
        }
    }
    if arguments.get("cwd").is_some() {
        return Ok(());
    }
    if let Some(id) = arguments.get("workspaceId") {
        arguments["cwd"] = workspace_directory(state, id).await?;
    } else if let Some(cwd) = caller.and_then(|caller| caller.get("cwd")) {
        arguments["cwd"] = cwd.clone();
    } else {
        return Err(ErrorCode::InvalidMessage);
    }
    Ok(())
}

/// Return the directory of Workspace `id`.
/// # Errors
/// Returns `InvalidMessage` without a directory and propagates Workspace lookup failures.
pub(in crate::mcp) async fn workspace_directory(
    state: &Shared,
    id: &Value,
) -> Result<Value, ErrorCode> {
    let mut workspace =
        rpc::execute(state, "workspace.get.request", json!({"workspaceId":id})).await?;
    match workspace.pointer_mut("/workspace/workspaceDirectory") {
        Some(directory) if directory.is_string() => Ok(directory.take()),
        _ => Err(ErrorCode::InvalidMessage),
    }
}

/// Translate `arguments` into an Agent creation, inheriting `caller` context in `state` and,
/// with `notify`, registering `caller` as a waiter on the new Agent.
/// # Errors
/// Returns malformed provider/model, missing placement or native creation failures.
pub(super) async fn agent(
    state: &Shared,
    mut arguments: Value,
    caller: Option<&Value>,
    notify: bool,
    actor: model::share::Actor,
) -> Result<Value, ErrorCode> {
    let (provider, model) = provider_model(&arguments["provider"], true)?;
    let provider = provider.to_owned();
    let model = model.map(str::to_owned);
    directory(state, &mut arguments, caller).await?;
    let mut config = take(&mut arguments, "settings")?.unwrap_or_else(|| json!({}));
    if config.get("model").is_some() {
        return Err(ErrorCode::InvalidMessage);
    }
    rename(&mut config, "features", "featureValues")?;
    config["provider"] = json!(provider);
    config["model"] = json!(model);
    config["cwd"] = take(&mut arguments, "cwd")?.ok_or(ErrorCode::InvalidMessage)?;
    config["title"] = take(&mut arguments, "title")?.ok_or(ErrorCode::InvalidMessage)?;
    take(&mut arguments, "provider")?;
    arguments["config"] = config;
    if let Some(caller) = caller {
        arguments["callerAgentId"] = caller["id"].clone();
        if notify {
            arguments["notifyCaller"] = json!(true);
        }
    }
    let reply =
        rpc::execute_observed(state, "agent.create.request", arguments, actor, None).await?;
    Ok(created(reply))
}

/// Return the MCP view of an `agent.create` `reply`: the Agent's `agent_list` entry in place of
/// its full snapshot, and the creation phase in place of the creation record, which repeats the
/// snapshot. An idempotent replay has no `status` and no Agent before it is ready, and keeps the
/// record's `outcomeUnknown` warning that a failed attempt may have left an Agent behind. A
/// creation that tried to register its caller keeps `notifies`.
fn created(mut reply: Value) -> Value {
    let agent = match &reply["agent"] {
        agent @ Value::Object(_) => queries::entry(agent),
        _ => Value::Null,
    };
    let phase = reply.pointer_mut("/creation/phase").map(Value::take);
    let mut view = json!({
        "agentId": reply["agentId"].take(),
        "agent": agent,
        "error": reply["error"].take(),
        "phase": phase,
    });
    for field in ["status", "notifies"] {
        if let Some(value) = reply.get_mut(field) {
            view[field] = value.take();
        }
    }
    if let Some(unknown) = reply.pointer_mut("/creation/outcomeUnknown") {
        view["outcomeUnknown"] = unknown.take();
    }
    view
}

/// Split `value` at its first slash, requiring a model when `required_model` is true.
/// # Errors
/// Rejects non-text, blank segments or a missing required model.
pub(in crate::mcp) fn provider_model(
    value: &Value,
    required_model: bool,
) -> Result<(&str, Option<&str>), ErrorCode> {
    let value = value.as_str().ok_or(ErrorCode::InvalidMessage)?.trim();
    if let Some((provider, model)) = value.split_once('/') {
        let (provider, model) = (provider.trim(), model.trim());
        if provider.is_empty() || model.is_empty() {
            return Err(ErrorCode::InvalidMessage);
        }
        return Ok((provider, Some(model)));
    }
    if value.is_empty() || required_model {
        return Err(ErrorCode::InvalidMessage);
    }
    Ok((value, None))
}

/// Return a Workspace source from `arguments`. Without `path`, `local` and `readonly` adopt
/// `caller`'s directory, and a worktree is cut from the `projectId` root, or from `caller`'s
/// directory when no project is selected: a selected project never inherits a directory that
/// may belong to another repository.
///
/// `isolation` is `local`, `worktree`, `sandboxed-worktree`, which accepts every worktree
/// argument and additionally records OS write confinement for the Workspace's Agents, or
/// `readonly`, a `local` Workspace whose Agents can write no project or user file.
/// # Errors
/// Rejects unknown isolation, missing directories, worktree arguments without a worktree and
/// conflicting branch or change-request selections.
pub(super) fn workspace(mut arguments: Value, caller: Option<&Value>) -> Result<Value, ErrorCode> {
    let path = take(&mut arguments, "path")?;
    let project = take(&mut arguments, "projectId")?;
    let inherited = || caller.and_then(|caller| caller.get("cwd")).cloned();
    let isolation = take(&mut arguments, "isolation")?.ok_or(ErrorCode::InvalidMessage)?;
    let (directory, sandbox) = match isolation.as_str() {
        Some("local") => (true, None),
        Some("readonly") => (true, Some(WorkspaceSandbox::ReadOnly)),
        Some("worktree") => (false, None),
        Some("sandboxed-worktree") => (false, Some(WorkspaceSandbox::WorktreeWrites)),
        _ => return Err(ErrorCode::InvalidMessage),
    };
    let mut source = if directory {
        if [
            "mode",
            "worktreeSlug",
            "branchName",
            "baseBranch",
            "branch",
            "prNumber",
            "forge",
        ]
        .iter()
        .any(|key| arguments.get(key).is_some())
        {
            return Err(ErrorCode::InvalidMessage);
        }
        let path = path.or_else(inherited);
        json!({"kind":"directory","path":path.ok_or(ErrorCode::InvalidMessage)?})
    } else {
        let path = path.or_else(|| project.is_none().then(inherited).flatten());
        worktree(&mut arguments, path)?
    };
    if let Some(level) = sandbox {
        source["sandbox"] = json!(level);
    }
    if let Some(project) = project {
        source["projectId"] = project;
    }
    arguments["source"] = source;
    Ok(arguments)
}

fn worktree(arguments: &mut Value, path: Option<Value>) -> Result<Value, ErrorCode> {
    let mode = take(arguments, "mode")?.unwrap_or_else(|| json!("branch-off"));
    let mut source = json!({"kind":"worktree"});
    if let Some(path) = path {
        source["cwd"] = path;
    }
    for field in ["worktreeSlug", "branchName", "baseBranch"] {
        if let Some(value) = take(arguments, field)? {
            source[field] = value;
        }
    }
    let branch = take(arguments, "branch")?;
    let number = take(arguments, "prNumber")?;
    let forge = take(arguments, "forge")?;
    match mode.as_str() {
        Some("branch-off") if branch.is_none() && number.is_none() && forge.is_none() => {
            source["action"] = json!("branch-off");
        }
        Some("checkout-branch") if number.is_none() && forge.is_none() => {
            source["action"] = json!("checkout");
            source["refName"] = branch.ok_or(ErrorCode::InvalidMessage)?;
        }
        Some("checkout-pr") if branch.is_none() => {
            source["action"] = json!("checkout");
            let number = number.ok_or(ErrorCode::InvalidMessage)?;
            if let Some(forge) = forge {
                source["checkoutSource"] =
                    json!({"kind":"change_request","forge":forge,"number":number});
            } else {
                source["githubPrNumber"] = number;
            }
        }
        _ => return Err(ErrorCode::InvalidMessage),
    }
    Ok(source)
}

/// Return the resolved public Agent snapshot for `id` from `state`.
/// # Errors
/// Returns missing Agent or existing lookup failures.
pub(in crate::mcp) async fn require_success(
    state: &Shared,
    id: &Value,
) -> Result<Value, ErrorCode> {
    let value = rpc::execute(state, "agent.get.request", json!({"agentId":id})).await?;
    if queries::failed(&value) || !value["agent"].is_object() {
        return Err(ErrorCode::InvalidMessage);
    }
    Ok(value["agent"].clone())
}
