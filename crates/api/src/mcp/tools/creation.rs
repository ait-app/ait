//! Workspace placement and native launch translation without persistent MCP credentials.

use std::path::Path;

use domain::workspace::sandbox::WorkspaceSandbox;
use model::ErrorCode;
use model::methods::Method;
use serde_json::{Value, json};

use crate::Shared;
use crate::connection::rpc;

use super::{queries, rename, take};

#[cfg(test)]
mod tests;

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

/// Resolve a relative `cwd` in `arguments` against the directory of the `caller` Agent, as its
/// shell would. Terminal methods accept absolute directories only, while an Agent names
/// directories from where it runs. An absolute `cwd`, and any `cwd` without a caller directory,
/// is left for the method to judge.
pub(super) fn anchor(arguments: &mut Value, caller: Option<&Value>) {
    let Some(cwd) = arguments.get("cwd").and_then(Value::as_str) else {
        return;
    };
    if Path::new(cwd).is_absolute() {
        return;
    }
    if let Some(base) = caller.and_then(|caller| caller["cwd"].as_str()) {
        let resolved = Path::new(base).join(cwd);
        arguments["cwd"] = Value::String(resolved.to_string_lossy().into_owned());
    }
}

/// Return the directory of Workspace `id`.
/// # Errors
/// Returns `InvalidMessage` without a directory and propagates Workspace lookup failures.
pub(in crate::mcp) async fn workspace_directory(
    state: &Shared,
    id: &Value,
) -> Result<Value, ErrorCode> {
    let mut workspace = rpc::execute(
        state,
        Method::from("workspace.get.request"),
        json!({"workspaceId":id}),
    )
    .await?;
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
    let reply = rpc::execute_observed(
        state,
        Method::from("agent.create.request"),
        arguments,
        actor,
        None,
    )
    .await?;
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
            "issue",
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
    if let Some(issue) = take(arguments, "issue")? {
        let n = issue
            .as_u64()
            .filter(|n| *n > 0 && mode == "branch-off")
            .ok_or(ErrorCode::InvalidMessage)?;
        source["linkedWork"] =
            json!({"kind":"issue","number":n,"title":format!("Issue #{n}"),"fixes":true});
        if source.get("branchName").is_none() {
            source["branchName"] = json!(format!("issue-{n}"));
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
    let value = rpc::execute(
        state,
        Method::from("agent.get.request"),
        json!({"agentId":id}),
    )
    .await?;
    if queries::failed(&value) || !value["agent"].is_object() {
        return Err(ErrorCode::InvalidMessage);
    }
    Ok(value["agent"].clone())
}
