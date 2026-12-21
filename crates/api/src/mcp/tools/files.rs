//! Workspace file tools over the daemon's sandboxed filesystem RPCs.

use model::ErrorCode;
use serde_json::{Value, json};

use crate::Shared;
use crate::connection::rpc;
use crate::mcp::catalog::Tool;
use crate::mcp::scope::Failure;

use super::{creation, take};

const DEFAULT_LIST_LIMIT: usize = 200;
const MAX_LIST_LIMIT: usize = 1000;
const CONFLICT_EDIT: &str = "File changed since last read; call file_read and retry";
const CONFLICT_WRITE: &str = "File exists or changed since last read; call file_read to get current revision before overwriting";

/// Whether `name` is handled by this module.
pub(super) fn handles(name: &str) -> bool {
    name.starts_with("file_")
}

/// Execute a `file_*` MCP tool after resolving `workspaceId`, `agentId`, or `cwd` to a directory.
///
/// # Errors
/// Returns placement refusals, invalid path diagnostics, or underlying filesystem RPC errors.
pub(super) async fn execute(
    state: &Shared,
    tool: &Tool,
    mut arguments: Value,
    caller: Option<&Value>,
) -> Result<Value, Failure> {
    creation::resolve_placement(state, &mut arguments, caller, true).await?;
    let workspace_id = take(&mut arguments, "workspaceId")?;
    let cwd = take(&mut arguments, "cwd")?
        .and_then(|value| value.as_str().map(str::to_owned))
        .ok_or(ErrorCode::InvalidMessage)?;
    match tool.name.as_str() {
        "file_list" => list(state, cwd, workspace_id, arguments).await,
        "file_search" => search(state, cwd, arguments).await,
        "file_read" => read(state, cwd, arguments).await,
        "file_edit" => edit(state, cwd, arguments).await,
        "file_write" => write(state, cwd, arguments).await,
        "file_create" => create(state, cwd, arguments).await,
        "file_rename" => rename(state, cwd, arguments).await,
        "file_delete" => delete(state, cwd, arguments).await,
        _ => Err(ErrorCode::InvalidMessage.into()),
    }
}

async fn list(
    state: &Shared,
    cwd: String,
    workspace_id: Option<Value>,
    mut arguments: Value,
) -> Result<Value, Failure> {
    let path = take(&mut arguments, "path")?
        .and_then(|value| value.as_str().map(str::to_owned))
        .unwrap_or_else(|| ".".to_owned());
    let offset = take(&mut arguments, "offset")?
        .as_ref()
        .and_then(Value::as_u64)
        .map(|value| usize::try_from(value).unwrap_or(usize::MAX))
        .unwrap_or(0);
    let limit = take(&mut arguments, "limit")?
        .as_ref()
        .and_then(Value::as_u64)
        .map(|value| usize::try_from(value).unwrap_or(MAX_LIST_LIMIT))
        .unwrap_or(DEFAULT_LIST_LIMIT)
        .min(MAX_LIST_LIMIT);
    let mut response = rpc::execute(
        state,
        "fs.explorer.request",
        json!({"cwd": cwd, "path": path, "mode": "list"}),
    )
    .await?;
    if let Some(error) = response["error"].as_str() {
        return Ok(json!({"accepted": false, "error": error}));
    }
    let dir_path = response
        .pointer_mut("/directory/path")
        .map(Value::take)
        .unwrap_or_else(|| json!(path));
    let entries = response
        .pointer_mut("/directory/entries")
        .and_then(Value::as_array_mut)
        .map(std::mem::take)
        .unwrap_or_default();
    let total = entries.len();
    let page: Vec<Value> = entries.into_iter().skip(offset).take(limit).collect();
    let next_offset = (offset.saturating_add(page.len()) < total).then_some(offset + page.len());
    let mut result = json!({
        "cwd": cwd,
        "path": dir_path,
        "entries": page,
        "total": total,
        "offset": offset,
        "nextOffset": next_offset,
    });
    if let Some(ws) = workspace_id {
        result["workspaceId"] = ws;
    }
    Ok(result)
}

async fn search(state: &Shared, cwd: String, mut arguments: Value) -> Result<Value, Failure> {
    let mut params = json!({
        "cwd": cwd,
        "query": take(&mut arguments, "query")?.ok_or(ErrorCode::InvalidMessage)?,
        "includeFiles": take(&mut arguments, "includeFiles")?.unwrap_or_else(|| json!(true)),
        "includeDirectories": take(&mut arguments, "includeDirectories")?.unwrap_or_else(|| json!(true)),
    });
    for key in ["matchMode", "limit"] {
        if let Some(value) = take(&mut arguments, key)? {
            params[key] = value;
        }
    }
    Ok(rpc::execute(state, "directory.suggestions.request", params).await?)
}

async fn read(state: &Shared, cwd: String, mut arguments: Value) -> Result<Value, Failure> {
    arguments["cwd"] = json!(cwd);
    Ok(rpc::execute(state, "fs.file.read.request", arguments).await?)
}

async fn edit(state: &Shared, cwd: String, mut arguments: Value) -> Result<Value, Failure> {
    let path = arguments["path"].clone();
    arguments["cwd"] = json!(cwd);
    let response = rpc::execute(state, "fs.file.edit.request", arguments).await?;
    Ok(project_edit(&path, &response["result"]))
}

async fn write(state: &Shared, cwd: String, mut arguments: Value) -> Result<Value, Failure> {
    let path = arguments["path"].clone();
    let has_guard = non_empty_string(&arguments, "expectedRevision")
        || non_empty_string(&arguments, "expectedModifiedAt");
    let create_if_missing = match take(&mut arguments, "createIfMissing")? {
        Some(Value::Bool(value)) => value,
        None => !has_guard,
        Some(_) => return Err(ErrorCode::InvalidMessage.into()),
    };
    arguments["cwd"] = json!(cwd);
    arguments["createIfMissing"] = json!(create_if_missing);
    let response = rpc::execute(state, "fs.file.write.request", arguments).await?;
    Ok(project_write(&path, &response["result"]))
}

async fn create(state: &Shared, cwd: String, mut arguments: Value) -> Result<Value, Failure> {
    let raw_path = take(&mut arguments, "path")?
        .and_then(|value| value.as_str().map(str::to_owned))
        .ok_or(ErrorCode::InvalidMessage)?;
    let (parent_path, name) = split_create_path(&raw_path)?;
    arguments["cwd"] = json!(cwd);
    arguments["parentPath"] = json!(parent_path);
    arguments["name"] = json!(name);
    Ok(rpc::execute(state, "fs.entry.create.request", arguments).await?)
}

async fn rename(state: &Shared, cwd: String, mut arguments: Value) -> Result<Value, Failure> {
    arguments["cwd"] = json!(cwd);
    Ok(rpc::execute(state, "fs.entry.rename.request", arguments).await?)
}

async fn delete(state: &Shared, cwd: String, mut arguments: Value) -> Result<Value, Failure> {
    arguments["cwd"] = json!(cwd);
    Ok(rpc::execute(state, "fs.entry.delete.request", arguments).await?)
}

fn non_empty_string(arguments: &Value, key: &str) -> bool {
    arguments
        .get(key)
        .and_then(Value::as_str)
        .is_some_and(|value| !value.is_empty())
}

fn project_edit(path: &Value, outcome: &Value) -> Value {
    match outcome["status"].as_str() {
        Some("edited") => json!({
            "accepted": true,
            "path": outcome.get("path").unwrap_or(path),
            "replacements": outcome["replacements"],
            "size": outcome["size"],
            "modifiedAt": outcome["modifiedAt"],
            "revision": outcome["revision"],
        }),
        Some("conflict") => json!({
            "accepted": false,
            "conflict": true,
            "error": CONFLICT_EDIT,
            "current": outcome["version"],
        }),
        Some("error") => json!({
            "accepted": false,
            "error": outcome["error"],
        }),
        _ => json!({"accepted": false, "error": ErrorCode::ProjectIo.message()}),
    }
}

fn project_write(path: &Value, outcome: &Value) -> Value {
    match outcome["status"].as_str() {
        Some("written") => json!({
            "accepted": true,
            "path": path,
            "size": outcome["size"],
            "modifiedAt": outcome["modifiedAt"],
            "revision": outcome["revision"],
        }),
        Some("conflict") => json!({
            "accepted": false,
            "conflict": true,
            "error": CONFLICT_WRITE,
            "current": outcome["version"],
        }),
        Some("error") => json!({
            "accepted": false,
            "error": outcome["error"],
        }),
        _ => json!({"accepted": false, "error": ErrorCode::ProjectIo.message()}),
    }
}

fn split_create_path(raw: &str) -> Result<(&str, &str), Failure> {
    let mut path = raw;
    while let Some(rest) = path.strip_prefix("./") {
        path = rest;
    }
    if path.is_empty()
        || path.starts_with('/')
        || path.ends_with('/')
        || path.contains('\\')
        || path.contains('\0')
        || path
            .split('/')
            .any(|segment| segment.is_empty() || matches!(segment, "." | ".."))
    {
        return Err(Failure::Refused(
            "file_create path must be a relative workspace path without '..' or trailing '/'",
        ));
    }
    Ok(match path.rsplit_once('/') {
        Some((parent, name)) => (parent, name),
        None => (".", path),
    })
}

#[cfg(test)]
mod tests;
