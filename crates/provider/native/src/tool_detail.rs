//! Native tool display projections. Execution and the complete raw output stay provider-owned.

use std::borrow::Cow;
use std::collections::HashSet;
use std::fmt::Write as _;

use serde_json::{Value, json};

const PREVIEW_BYTES: usize = 128 * 1024;
/// Per-field budget for copied Claude text arguments such as file contents and edits.
/// Two fields and a result preview stay below the Claude stream's 192 KiB item limit.
const CLAUDE_FIELD_BYTES: usize = 32 * 1024;
/// Budget for unrecognized Claude tool arguments and for their results.
const CLAUDE_UNKNOWN_BYTES: usize = 64 * 1024;
/// Budget for a unified diff rendered from Claude's structured patch, measured as serialized JSON
/// because the Claude stream's 192 KiB item limit counts escaped bytes. The diff replaces the
/// edit strings, so it is the only large field of the item.
const CLAUDE_PATCH_BYTES: usize = 96 * 1024;
/// Permission prompt arguments that fit this budget are shown unchanged.
const PERMISSION_INPUT_BYTES: usize = 64 * 1024;
/// Per-field budget once permission prompt arguments exceed their budget.
const PERMISSION_FIELD_BYTES: usize = 16 * 1024;
/// Web search hits shown per Codex search; later hits stay in the native transcript.
const WEB_RESULTS: usize = 50;
/// Byte budget for each web search hit's title and URL; longer URLs are dropped, not cut.
const WEB_RESULT_FIELD_BYTES: usize = 2 * 1024;
/// Notice ending a shortened display preview whose complete value stays in the native transcript.
pub const MARKER: &str = "\n[Output truncated; full output remains in the native transcript.]";

mod command_actions;
mod file_rows;
mod mcp;
mod sleep;
mod subagent;

pub use file_rows::{FileRow, replace_rows};

/// Project a native tool into display rows, keeping command actions and file edits in source order.
///
/// `native` is a Codex thread item with a validated ID; `status` is its canonical
/// running, completed, or failed state. Returns stable call IDs paired with timeline
/// items. Compound actions share one command result identified by an `:output` suffix.
/// File edits retain the native ID for the first file and use `:file:N` for subsequent files,
/// so an initial placeholder is replaced when paths arrive. Invalid metadata falls back to one row.
#[must_use]
pub fn codex_tools(native: &Value, status: &str) -> Vec<(String, Value)> {
    let details = file_changes(native)
        .or_else(|| command_actions::details(native))
        .unwrap_or_else(|| vec![codex(native)]);
    let file_edits = native["type"] == "fileChange";
    let multiple = details.len() > 1;
    let output_index = details.len() - 1;
    let native_id = native["id"].as_str().unwrap_or_default();
    let name = codex_name(native);
    details
        .into_iter()
        .enumerate()
        .map(|(index, detail)| {
            let id = if file_edits && index > 0 {
                format!("{native_id}:file:{index}")
            } else if file_edits {
                native_id.to_owned()
            } else if multiple && index == output_index {
                format!("{native_id}:output")
            } else if multiple {
                format!("{native_id}:{index}")
            } else {
                native_id.to_owned()
            };
            let error = codex_error(native, status == "failed");
            let item = json!({"type":"tool_call","callId":id,"name":name,
                "status":status,"error":error,"detail":detail});
            (id, item)
        })
        .collect()
}

/// Return the display name for `native`, including its MCP server when present.
///
/// Borrows the native type or tool name where possible; allocates only for `server.tool`.
pub fn codex_name(native: &Value) -> Cow<'_, str> {
    if native["type"] == "subAgentActivity" {
        return Cow::Borrowed("Sub-agent");
    }
    if native["type"] == "mcpToolCall"
        && let Some(tool) = native["tool"]
            .as_str()
            .map(str::trim)
            .filter(|tool| !tool.is_empty())
    {
        let server = native["server"].as_str().map(str::trim).unwrap_or_default();
        return if server.is_empty() {
            Cow::Borrowed(tool)
        } else {
            Cow::Owned(format!("{server}.{tool}"))
        };
    }
    Cow::Borrowed(native["type"].as_str().unwrap_or_default())
}

/// Return the error for `native` when `failed`, or null for a successful tool.
///
/// MCP failures retain their native error and a command that ran reports its exit code; other
/// failures use a generic message. A command without a positive exit code did not fail by
/// exiting: Codex reports one it could not start as `-1`.
#[must_use]
pub fn codex_error(native: &Value, failed: bool) -> Value {
    if !failed {
        return Value::Null;
    }
    if native["type"] == "mcpToolCall" && !native["error"].is_null() {
        return mcp::error(&native["error"]);
    }
    if native["type"] == "commandExecution"
        && let Some(code) = native["exitCode"].as_i64().filter(|code| *code > 0)
    {
        return json!(format!("Command exited with code {code}"));
    }
    json!("Native tool failed")
}

/// Project recognized native arguments into typed display fields.
/// Process resources retain their native input instead of appearing as filesystem operations.
///
/// Copied text arguments such as commands, file contents, edits and plans are bounded display
/// previews; complete arguments remain in the native transcript.
pub fn claude(name: &str, input: &Value) -> Value {
    if matches!(name, "Read" | "Edit" | "Write")
        && input["file_path"]
            .as_str()
            .is_some_and(|path| path.starts_with("proc://"))
    {
        return claude_unknown(input);
    }
    let mut detail = match name {
        "Bash" if input["command"].is_string() => json!({"type":"shell"}),
        "Read" if input["file_path"].is_string() => {
            json!({"type":"read","filePath":input["file_path"]})
        }
        "Edit" if input["file_path"].is_string() => {
            json!({"type":"edit","filePath":input["file_path"]})
        }
        "Write" if input["file_path"].is_string() => {
            json!({"type":"write","filePath":input["file_path"]})
        }
        "Glob" | "Grep" => {
            json!({"type":"search","toolName":if name=="Glob" {"glob"} else {"grep"},"query":input["pattern"].as_str().unwrap_or("")})
        }
        "WebSearch" => {
            json!({"type":"search","toolName":"web_search","query":input["query"].as_str().unwrap_or("")})
        }
        "WebFetch" if input["url"].is_string() => json!({"type":"fetch","url":input["url"]}),
        "Agent" | "Task" | "Workflow" => json!({"type":"sub_agent","log":"","actions":[]}),
        "ExitPlanMode" if input["plan"].is_string() => json!({"type":"plan"}),
        _ => return claude_unknown(input),
    };
    for (source, target) in [
        ("command", "command"),
        ("plan", "text"),
        ("cwd", "cwd"),
        ("old_string", "oldString"),
        ("new_string", "newString"),
        ("content", "content"),
        ("prompt", "prompt"),
        ("description", "description"),
        ("subagent_type", "subAgentType"),
    ] {
        if let Some(value) = input.get(source).and_then(Value::as_str) {
            detail[target] = json!(truncate(value, CLAUDE_FIELD_BYTES, MARKER));
        }
    }
    for field in ["offset", "limit"] {
        if let Some(value) = input.get(field).filter(|value| value.is_number()) {
            detail[field] = value.clone();
        }
    }
    detail
}

/// Add a bounded display preview of a Claude tool `result` to its typed `detail`.
pub fn claude_result(detail: &mut Value, result: &Value) {
    let field = match detail["type"].as_str() {
        Some("shell") => "output",
        Some("read" | "search") => "content",
        Some("fetch") => "result",
        Some("sub_agent") => "log",
        Some("unknown") => {
            detail["output"] = match result.as_str() {
                Some(text) => json!(truncate(text, CLAUDE_UNKNOWN_BYTES, MARKER)),
                None => mcp::bounded(result, CLAUDE_UNKNOWN_BYTES),
            };
            return;
        }
        _ => return,
    };
    detail[field] = json!(output_text(result));
}

/// Add the exact patch of a completed Claude `Edit` or `Write` to its typed `detail`.
///
/// `result` is the native tool result object (`toolUseResult` in transcripts, `tool_use_result`
/// on the live stream). An edit gains a bounded `unifiedDiff` in place of its old and new text;
/// an overwriting `Write` (`type: "update"`) becomes an edit carrying only that diff. Anything
/// else, including a result that lacks `structuredPatch` or names another file, leaves `detail`
/// unchanged.
pub fn claude_patch(detail: &mut Value, result: &Value) {
    let Some(diff) = unified_diff(result) else {
        return;
    };
    if result["filePath"] != detail["filePath"] {
        return;
    }
    let diff = bounded_diff(&diff);
    match (detail["type"].as_str(), result["type"].as_str()) {
        (Some("edit"), _) => {
            // The client prefers the diff, so the previews would only add bytes.
            if let Some(fields) = detail.as_object_mut() {
                fields.remove("oldString");
                fields.remove("newString");
            }
            detail["unifiedDiff"] = json!(diff);
        }
        (Some("write"), Some("update")) => {
            *detail = json!({"type":"edit","filePath":detail["filePath"],"unifiedDiff":diff});
        }
        _ => {}
    }
}

/// Truncate `diff` until its JSON-escaped form fits `CLAUDE_PATCH_BYTES`.
fn bounded_diff(diff: &str) -> Cow<'_, str> {
    let mut limit = CLAUDE_PATCH_BYTES;
    loop {
        let bounded = truncate(diff, limit, MARKER);
        let escaped = json!(bounded).to_string().len().saturating_sub(2);
        if escaped <= CLAUDE_PATCH_BYTES || limit <= MARKER.len() {
            return bounded;
        }
        // Escapes are roughly proportional, so shrink by the overshoot and always make progress.
        limit = (limit * CLAUDE_PATCH_BYTES / escaped).min(limit - 1);
    }
}

/// Render `structuredPatch` hunks as a unified diff, or `None` when absent or malformed.
fn unified_diff(result: &Value) -> Option<String> {
    let hunks = result["structuredPatch"].as_array()?;
    let mut diff = String::new();
    for hunk in hunks {
        let [old_start, old_lines, new_start, new_lines] =
            ["oldStart", "oldLines", "newStart", "newLines"].map(|key| hunk[key].as_u64());
        let (Some(a), Some(b), Some(c), Some(d)) = (old_start, old_lines, new_start, new_lines)
        else {
            return None;
        };
        if !diff.is_empty() {
            diff.push('\n');
        }
        // Writing to a `String` cannot fail.
        let _ = write!(diff, "@@ -{a},{b} +{c},{d} @@");
        for line in hunk["lines"].as_array()? {
            diff.push('\n');
            diff.push_str(line.as_str()?);
        }
    }
    (!diff.is_empty()).then_some(diff)
}

/// Project native tool arguments for a host permission prompt within a display budget.
///
/// # Arguments
///
/// * `input` - Complete native arguments; callers retain them to answer the native request.
///
/// # Returns
///
/// `input` unchanged when it fits. Larger objects keep every top-level field, with marked text
/// prefixes and marked JSON previews, so the prompt still names the path or command it approves.
/// Any other oversized shape becomes one marked JSON preview.
#[must_use]
pub fn input_preview(input: &Value) -> Value {
    let bounded = mcp::bounded(input, PERMISSION_INPUT_BYTES);
    let (true, Some(fields)) = (bounded.is_string(), input.as_object()) else {
        return bounded;
    };
    let projected = fields
        .iter()
        .map(|(key, value)| {
            let preview = match value.as_str() {
                Some(text) => json!(truncate(text, PERMISSION_FIELD_BYTES, MARKER)),
                None => mcp::bounded(value, PERMISSION_FIELD_BYTES),
            };
            (key.clone(), preview)
        })
        .collect();
    // Many fields can still exceed the prompt budget; bound the whole projection as a last resort.
    mcp::bounded(&Value::Object(projected), 2 * PERMISSION_INPUT_BYTES)
}

fn claude_unknown(input: &Value) -> Value {
    json!({"type":"unknown","input":mcp::bounded(input, CLAUDE_UNKNOWN_BYTES),"output":null})
}

/// Project a native Codex thread item into a bounded tool-call detail.
pub fn codex(native: &Value) -> Value {
    match native["type"].as_str() {
        Some("commandExecution") => {
            command_actions::shell(native, native["command"].as_str().unwrap_or(""), true)
        }
        Some("fileChange") => {
            let detail = native["changes"].as_array().and_then(|changes| {
                let [change] = changes.as_slice() else {
                    return None;
                };
                file_change(change)
            });
            detail.unwrap_or_else(|| unknown(native))
        }
        Some("webSearch") => {
            if let Some(url) = native["action"]["url"].as_str() {
                json!({"type":"fetch","url":url})
            } else {
                let mut detail = json!({"type":"search","toolName":"web_search","query":native["query"].as_str().or_else(||native["action"]["query"].as_str()).unwrap_or("")});
                let results = web_results(&native["results"]);
                if !results.is_empty() {
                    detail["webResults"] = Value::Array(results);
                }
                detail
            }
        }
        Some("collabAgentToolCall") => {
            let mut detail = json!({"type":"sub_agent","description":native["prompt"].as_str().unwrap_or(""),
                "log":native["tool"].as_str().unwrap_or(""),"actions":[]});
            if let Some(id) = native["receiverThreadIds"]
                .as_array()
                .and_then(|ids| ids.first())
                .and_then(Value::as_str)
            {
                detail["childSessionId"] = json!(id);
            }
            detail
        }
        Some("subAgentActivity") => subagent::activity(native).unwrap_or_else(|| unknown(native)),
        Some("mcpToolCall") => mcp::detail(native),
        Some("imageView" | "imageGeneration") => {
            json!({"type":"plain_text","label":"Image","text":native["path"].as_str().unwrap_or("")})
        }
        Some("sleep") => sleep::detail(native),
        _ => unknown(native),
    }
}

fn file_changes(native: &Value) -> Option<Vec<Value>> {
    if native["type"] != "fileChange" {
        return None;
    }
    let changes = native["changes"].as_array()?;
    changes.first()?;
    changes.iter().map(file_change).collect()
}

/// Project one Codex file change into a write or edit detail.
///
/// Codex sends `diff` as the full new content for `add`, the deleted content for `delete`, and a
/// unified diff for `update`; a moved update names its new path in `kind.move_path`, lists the
/// old path and ends the diff with a `Moved to:` line. Content that already looks like a unified
/// diff stays an edit.
fn file_change(change: &Value) -> Option<Value> {
    let path = change["path"].as_str().filter(|path| !path.is_empty())?;
    let diff = change["diff"].as_str().unwrap_or_default();
    let kind = &change["kind"];
    match kind["type"].as_str() {
        Some("add") if !looks_like_unified_diff(diff) => {
            Some(json!({"type":"write","filePath":path,"content":preview(diff)}))
        }
        Some("delete") if !looks_like_unified_diff(diff) => Some(json!({
            "type":"edit","filePath":path,"unifiedDiff":preview(&deletion_diff(diff))
        })),
        Some("update") => {
            let target = kind["move_path"]
                .as_str()
                .filter(|target| !target.is_empty());
            let (path, diff) = match target {
                Some(target) => (target, strip_move_suffix(diff, target)),
                None => (path, diff),
            };
            Some(json!({"type":"edit","filePath":path,"unifiedDiff":preview(diff)}))
        }
        _ => Some(json!({"type":"edit","filePath":path,"unifiedDiff":preview(diff)})),
    }
}

fn looks_like_unified_diff(diff: &str) -> bool {
    diff.starts_with("@@") || diff.starts_with("--- ") || diff.starts_with("diff --git")
}

/// Render deleted file content as a unified diff removing every line, stopping at the preview
/// budget so a huge file is not copied in full.
fn deletion_diff(content: &str) -> String {
    let count = content.lines().count();
    if count == 0 {
        return String::new();
    }
    let mut diff = format!("@@ -1,{count} +0,0 @@\n");
    diff.reserve(content.len().min(PREVIEW_BYTES) + count.min(PREVIEW_BYTES));
    for line in content.lines() {
        if diff.len() > PREVIEW_BYTES {
            break;
        }
        diff.push('-');
        diff.push_str(line);
        diff.push('\n');
    }
    diff
}

/// Drop the `\n\nMoved to: <path>` line Codex appends to a moved file's diff.
fn strip_move_suffix<'a>(diff: &'a str, target: &str) -> &'a str {
    diff.strip_suffix(target)
        .and_then(|rest| rest.strip_suffix("\n\nMoved to: "))
        .unwrap_or(diff)
}

/// Project Codex web search hits into `{title, url}` rows for the client's result list.
///
/// Keeps the first `WEB_RESULTS` distinct http(s) links in native order, bounds each field,
/// and shows the URL when a hit has no title.
fn web_results(native: &Value) -> Vec<Value> {
    let mut results = Vec::new();
    let mut seen = HashSet::new();
    for hit in native.as_array().into_iter().flatten() {
        let Some(url) = hit["url"]
            .as_str()
            .filter(|url| url.starts_with("https://") || url.starts_with("http://"))
        else {
            continue;
        };
        if url.len() > WEB_RESULT_FIELD_BYTES || !seen.insert(url) {
            continue;
        }
        let title = hit["title"]
            .as_str()
            .map(str::trim)
            .filter(|title| !title.is_empty())
            .unwrap_or(url);
        results.push(json!({"title":truncate(title, WEB_RESULT_FIELD_BYTES, "..."),"url":url}));
        if results.len() == WEB_RESULTS {
            break;
        }
    }
    results
}

fn unknown(native: &Value) -> Value {
    json!({"type":"unknown","input":native,"output":null})
}

fn output_text(value: &Value) -> String {
    if let Some(text) = value.as_str() {
        return preview(text).into_owned();
    }
    if let Some(blocks) = value.as_array() {
        let mut output = String::new();
        for block in blocks {
            if output.len() >= PREVIEW_BYTES {
                break;
            }
            if let Some(text) = block["text"].as_str() {
                if !output.is_empty() {
                    output.push('\n');
                }
                output.push_str(&preview(text));
            }
        }
        return preview(&output).into_owned();
    }
    preview(&value.to_string()).into_owned()
}

fn preview(text: &str) -> Cow<'_, str> {
    truncate(text, PREVIEW_BYTES, MARKER)
}

/// Bound `text` to `limit` bytes, ending a shortened prefix with `marker`.
///
/// # Arguments
///
/// * `text` - Complete display text.
/// * `limit` - Maximum UTF-8 byte length of the result, including `marker`.
/// * `marker` - Notice appended when `text` is shortened; it should fit within `limit`.
///
/// # Returns
///
/// `text` unchanged when it fits, otherwise its longest char-aligned prefix plus `marker`.
#[must_use]
pub fn truncate<'a>(text: &'a str, limit: usize, marker: &str) -> Cow<'a, str> {
    if text.len() <= limit {
        return Cow::Borrowed(text);
    }
    let end = text.floor_char_boundary(limit.saturating_sub(marker.len()));
    Cow::Owned(format!("{}{marker}", &text[..end]))
}

#[cfg(test)]
mod tests;
