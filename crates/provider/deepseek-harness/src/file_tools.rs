//! Typed file-change rows for DSH's file tools.
//!
//! The shared ACP stream renders every tool as `unknown`. The mobile "Changed files" card only
//! lists `write` and `edit` details, so this module rebuilds those details from the complete
//! native arguments (not the stream's 32 KiB preview) and, once a result arrives, from the
//! result's `meta` (canonical absolute `path`, per-hunk `diffs`, `stopped`).
//!
//! ADR-082 pins DSH contract 0.1.5-rc.2 but names no tools. The shapes below come from the
//! upstream deepseek-harness tool sources: `write {file_path, content}`, `edit {file_path,
//! old_string, new_string}`, `apply_patch {input}` and the optional `str_replace_editor
//! {command, path, file_text, old_str, new_str}`. The result `meta` (`path`, `diffs`, `stopped`)
//! was read from upstream master.

use std::collections::VecDeque;

use provider_core::ports::agent_session::AgentTurnEvent;
use provider_native::tool_detail::{FileRow, MARKER, replace_rows, truncate};
use serde_json::{Value, json};

/// Per-field display budget, matching the Claude detail projection.
const FIELD_BYTES: usize = 32 * 1024;

/// Whether `name` is a file tool whose arguments [`details`] understands.
pub(crate) fn is_file_tool(name: &str) -> bool {
    matches!(
        name,
        "write" | "edit" | "str_replace_editor" | "apply_patch"
    )
}

/// Typed display details for one file tool call, one per changed file in source order.
///
/// # Arguments
///
/// * `name` - Native tool name.
/// * `input` - Complete native arguments.
/// * `meta` - The call's `tool/result` metadata once it completed.
/// * `output` - The call's result text once it completed; names the finished patch operations.
///
/// # Returns
///
/// `None` for other tools or arguments without a usable path, which stay `unknown`.
pub(crate) fn details(
    name: &str,
    input: &Value,
    meta: Option<&Value>,
    output: &str,
) -> Option<Vec<FileRow>> {
    let mut rows = match name {
        "write" => vec![write(
            input["file_path"].as_str()?,
            input["content"].as_str(),
        )],
        "edit" => vec![edit(
            input["file_path"].as_str()?,
            input["old_string"].as_str(),
            input["new_string"].as_str(),
        )],
        "str_replace_editor" => vec![str_replace_editor(input)?],
        "apply_patch" => return Some(patch(input["input"].as_str()?, meta, output)),
        _ => return None,
    };
    if let Some(row) = rows.first_mut() {
        canonicalize(row, meta);
    }
    Some(rows.into_iter().map(FileRow::new).collect())
}

/// Replace the tool rows among `events[start..]` with typed file rows.
///
/// `lookup` returns a call's native name and complete arguments; `meta` and `output` belong to
/// the result event that produced the entries, when there is one.
pub(crate) fn enrich(
    events: &mut VecDeque<AgentTurnEvent>,
    start: usize,
    lookup: impl Fn(&str) -> Option<(String, Value)>,
    meta: Option<&Value>,
    output: &str,
) {
    replace_rows(events, start, |id| {
        let (name, input) = lookup(id)?;
        details(&name, &input, meta, output)
    });
}

fn bounded(text: &str) -> Value {
    json!(truncate(text, FIELD_BYTES, MARKER))
}

fn write(path: &str, content: Option<&str>) -> Value {
    let mut detail = json!({"type":"write","filePath":path});
    if let Some(content) = content {
        detail["content"] = bounded(content);
    }
    detail
}

fn edit(path: &str, old: Option<&str>, new: Option<&str>) -> Value {
    let mut detail = json!({"type":"edit","filePath":path});
    if let Some(old) = old {
        detail["oldString"] = bounded(old);
    }
    if let Some(new) = new {
        detail["newString"] = bounded(new);
    }
    detail
}

fn str_replace_editor(input: &Value) -> Option<Value> {
    let path = input["path"].as_str()?;
    match input["command"].as_str()? {
        "create" => Some(write(path, input["file_text"].as_str())),
        "str_replace" => Some(edit(
            path,
            input["old_str"].as_str(),
            Some(input["new_str"].as_str().unwrap_or_default()),
        )),
        "insert" => Some(edit(path, Some(""), input["new_str"].as_str())),
        _ => None,
    }
}

/// Prefer the result's canonical absolute path and applied hunks over the arguments.
///
/// Hunk line counts are an approximation: lines between two replacements that DSH merged into
/// one hunk count as both removed and added.
fn canonicalize(row: &mut Value, meta: Option<&Value>) {
    let Some(meta) = meta else {
        return;
    };
    if let Some(path) = meta["path"].as_str().filter(|path| !path.is_empty()) {
        row["filePath"] = json!(path);
    }
    if row["type"] == "edit"
        && let Some(diffs) = file_diffs(meta)
    {
        let hunks: Vec<_> = diffs
            .iter()
            .map(|(_, old, new)| hunk(&lines(old.unwrap_or_default()), &lines(new)))
            .collect();
        if let Some(object) = row.as_object_mut() {
            object.remove("oldString");
            object.remove("newString");
        }
        row["unifiedDiff"] = bounded(&hunks.join("\n"));
    }
}

/// Valid `meta.diffs` as `(path, oldText, newText)`; malformed metadata yields `None`.
fn file_diffs(meta: &Value) -> Option<Vec<(&str, Option<&str>, &str)>> {
    let diffs = meta["diffs"].as_array().filter(|diffs| !diffs.is_empty())?;
    diffs
        .iter()
        .map(|diff| {
            let old = match &diff["oldText"] {
                Value::Null => None,
                value => Some(value.as_str()?),
            };
            Some((diff["path"].as_str()?, old, diff["newText"].as_str()?))
        })
        .collect()
}

fn lines(text: &str) -> Vec<&str> {
    if text.is_empty() {
        Vec::new()
    } else {
        text.split('\n').collect()
    }
}

/// One unified hunk for a replaced text block, keeping the shared edges as context.
fn hunk(old: &[&str], new: &[&str]) -> String {
    let shared = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let tail = old[shared..]
        .iter()
        .rev()
        .zip(new[shared..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let body = old[..shared]
        .iter()
        .map(|line| format!(" {line}"))
        .chain(
            old[shared..old.len() - tail]
                .iter()
                .map(|line| format!("-{line}")),
        )
        .chain(
            new[shared..new.len() - tail]
                .iter()
                .map(|line| format!("+{line}")),
        )
        .chain(
            old[old.len() - tail..]
                .iter()
                .map(|line| format!(" {line}")),
        )
        .collect::<Vec<_>>();
    format!("{}\n{}", header(old.len(), new.len()), body.join("\n"))
}

fn header(old: usize, new: usize) -> String {
    let start = |count: usize| usize::from(count > 0);
    format!("@@ -{},{old} +{},{new} @@", start(old), start(new))
}

/// A file operation parsed from an `apply_patch` envelope.
enum Operation {
    Add {
        path: String,
        content: Vec<String>,
    },
    Update {
        path: String,
        destination: Option<String>,
        hunks: Vec<Vec<String>>,
    },
    Delete {
        path: String,
    },
}

fn parse_patch(patch: &str) -> Vec<Operation> {
    let mut operations = Vec::new();
    for line in patch.lines() {
        if let Some(path) = line.strip_prefix("*** Add File: ") {
            operations.push(Operation::Add {
                path: path.trim().to_owned(),
                content: Vec::new(),
            });
        } else if let Some(path) = line.strip_prefix("*** Update File: ") {
            operations.push(Operation::Update {
                path: path.trim().to_owned(),
                destination: None,
                hunks: Vec::new(),
            });
        } else if let Some(path) = line.strip_prefix("*** Delete File: ") {
            operations.push(Operation::Delete {
                path: path.trim().to_owned(),
            });
        } else if let Some(path) = line.strip_prefix("*** Move to: ") {
            if let Some(Operation::Update { destination, .. }) = operations.last_mut() {
                *destination = Some(path.trim().to_owned());
            }
        } else if line.starts_with("*** ") {
            // Begin/End markers and "End of File" anchors carry no changed lines.
        } else {
            match operations.last_mut() {
                Some(Operation::Add { content, .. }) => {
                    if let Some(text) = line.strip_prefix('+') {
                        content.push(text.to_owned());
                    }
                }
                Some(Operation::Update { hunks, .. }) => {
                    if line.starts_with("@@") {
                        hunks.push(Vec::new());
                    } else if matches!(line.chars().next(), Some(' ' | '+' | '-') | None) {
                        if hunks.is_empty() {
                            hunks.push(Vec::new());
                        }
                        if let Some(hunk) = hunks.last_mut() {
                            hunk.push(line.to_owned());
                        }
                    }
                }
                Some(Operation::Delete { .. }) | None => {}
            }
        }
    }
    operations
}

fn patch_hunk(lines: &[String]) -> String {
    // Unprefixed blank lines are context, so they belong to both sides.
    let old = lines.iter().filter(|line| !line.starts_with('+')).count();
    let new = lines.iter().filter(|line| !line.starts_with('-')).count();
    let mut text = header(old, new);
    for line in lines {
        text.push('\n');
        text.push_str(line);
    }
    text
}

/// Display names of the operations a stopped patch completed, from its result text.
fn completed(output: &str) -> Vec<&str> {
    let mut paths = Vec::new();
    let mut listing = false;
    for line in output.lines() {
        if line == "Completed:" {
            listing = true;
        } else if line.ends_with(':') || line.starts_with("- ") {
            listing = false;
        } else if listing && let Some((_, path)) = line.split_once(' ') {
            paths.push(path);
        }
    }
    paths
}

fn same_file(a: &str, b: &str) -> bool {
    a == b
        || a.strip_suffix(b).is_some_and(|rest| rest.ends_with('/'))
        || b.strip_suffix(a).is_some_and(|rest| rest.ends_with('/'))
}

fn patch(input: &str, meta: Option<&Value>, output: &str) -> Vec<FileRow> {
    let operations = parse_patch(input);
    let diffs = meta.and_then(file_diffs).unwrap_or_default();
    // A stopped patch applied only the operations its result lists; the rest are kept, failed,
    // so the running rows shown for them settle instead of staying running.
    let stopped = meta.is_some_and(|meta| meta["stopped"] == true);
    let done = completed(output);
    let applied = |operation: &Operation| {
        let (path, destination) = match operation {
            Operation::Add { path, .. } | Operation::Delete { path } => (path, None),
            Operation::Update {
                path, destination, ..
            } => (path, destination.as_ref()),
        };
        !stopped
            || done
                .iter()
                .any(|done| same_file(done, destination.unwrap_or(path)))
    };
    // Patch paths are session relative; recover the absolute root from any applied hunk.
    let root = operations.iter().find_map(|operation| {
        let path = operation_path(operation);
        diffs
            .iter()
            .find_map(|(diff, ..)| diff.strip_suffix(path))
            .filter(|root| root.ends_with('/'))
            .map(str::to_owned)
    });
    let absolute = |path: &str| match &root {
        Some(root) if !path.starts_with('/') => format!("{root}{path}"),
        _ => path.to_owned(),
    };
    operations
        .iter()
        .map(|operation| (applied(operation), match operation {
            Operation::Add { path, content } => write(&absolute(path), Some(&content.join("\n"))),
            Operation::Update {
                path,
                destination,
                hunks,
            } => {
                let text: Vec<_> = hunks.iter().map(|lines| patch_hunk(lines)).collect();
                json!({"type":"edit","filePath":absolute(destination.as_ref().unwrap_or(path)),
                    "unifiedDiff":bounded(&text.join("\n"))})
            }
            Operation::Delete { path } => {
                let removed: Vec<_> = diffs
                    .iter()
                    .filter(|(diff, _, new)| same_file(diff, path) && new.is_empty())
                    .filter_map(|(_, old, _)| {
                        // Deletes report whole-file text, unlike edits' joined hunk lines.
                        old.map(|text| hunk(&text.lines().collect::<Vec<_>>(), &[]))
                    })
                    .collect();
                let mut detail = json!({"type":"edit","filePath":absolute(path)});
                if !removed.is_empty() {
                    detail["unifiedDiff"] = bounded(&removed.join("\n"));
                }
                detail
            }
        }))
        .map(|(applied, detail)| FileRow { detail, failed: !applied })
        .collect()
}

fn operation_path(operation: &Operation) -> &str {
    match operation {
        Operation::Add { path, .. }
        | Operation::Update { path, .. }
        | Operation::Delete { path } => path,
    }
}

#[cfg(test)]
mod tests;
