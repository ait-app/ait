//! ACP tool kinds and native arguments retain the existing shell/file display cards.
use std::path::Path;

use provider_native::tool_detail;
use serde_json::{Value, json};

use super::streaming::preview;

/// Display budget for the old and new text of one edit.
const FIELD_BYTES: usize = 32 * 1024;
/// Display budget for written file content and for a unified patch together with the old and new
/// text kept beside it. JSON can expand each control byte to six bytes, so this stays well under
/// the persisted timeline entry limit, like the text segments in `streaming`.
const TEXT_BYTES: usize = 96 * 1024;

fn bounded(text: &str, limit: usize) -> Value {
    json!(tool_detail::truncate(text, limit, tool_detail::MARKER))
}

/// Project an ACP tool snapshot into one display detail per changed file.
///
/// The typed detail is built from the unbounded snapshot; only its text fields are bounded, so
/// the type and path survive large files. `OpenCode`'s `rawOutput.metadata.files` lists every file
/// a completed patch changed, and replay can drop the ACP diff blocks, so it decides the rows
/// when present and the blocks only add old and new text. Without it each diff block is a row.
/// Every other call gives exactly one detail.
pub(super) fn details(snapshot: &Value, cwd: Option<&str>) -> Vec<Value> {
    let edits = matches!(snapshot["kind"].as_str(), Some("edit" | "delete"))
        && !snapshot["rawInput"]["content"].is_string();
    if edits {
        let blocks = diffs(snapshot);
        let rows = match native_files(snapshot) {
            Some(files) => {
                let matched = match_blocks(files, &blocks, cwd);
                files
                    .iter()
                    .zip(matched)
                    .filter_map(|(file, block)| {
                        native_detail(snapshot, file, block, files.len() == 1, cwd)
                    })
                    .collect()
            }
            None => blocks
                .iter()
                .filter_map(|block| diff_detail(snapshot, block, blocks.len() == 1, cwd))
                .collect::<Vec<_>>(),
        };
        if !rows.is_empty() {
            return rows;
        }
    }
    vec![detail(snapshot, cwd)]
}

fn diffs(snapshot: &Value) -> Vec<&Value> {
    snapshot["content"]
        .as_array()
        .map(|blocks| {
            blocks
                .iter()
                .filter(|block| block["type"] == "diff")
                .collect()
        })
        .unwrap_or_default()
}

/// Pick the absolute spelling of a file among `candidates`, else resolve the first against `cwd`.
fn resolve_path(candidates: &[Option<&str>], cwd: Option<&str>) -> Option<String> {
    let present: Vec<&str> = candidates.iter().flatten().copied().collect();
    if let Some(absolute) = present.iter().find(|path| Path::new(path).is_absolute()) {
        return Some((*absolute).to_owned());
    }
    let first = present.first()?;
    Some(match cwd {
        Some(cwd) if !cwd.is_empty() => Path::new(cwd).join(first).to_string_lossy().into_owned(),
        _ => (*first).to_owned(),
    })
}

fn input_path(input: &Value) -> Option<&str> {
    ["filePath", "file_path", "path"]
        .iter()
        .find_map(|key| input[key].as_str())
}

/// `OpenCode`'s changed files, `{file, patch, additions, deletions, status}` with `file` relative
/// to the session directory, from `rawOutput.metadata.files`.
fn native_files(snapshot: &Value) -> Option<&Vec<Value>> {
    snapshot["rawOutput"]["metadata"]["files"]
        .as_array()
        .filter(|files| !files.is_empty())
}

fn edit_detail(path: &str, old: Option<&str>, after: Option<&str>, unified: Option<&str>) -> Value {
    let mut detail = json!({"type":"edit","filePath":path});
    let texts = [old, after];
    let kept: usize = texts.iter().flatten().map(|text| text.len()).sum();
    let fits = unified.is_none_or(|unified| unified.len() + kept <= TEXT_BYTES);
    if let Some(unified) = unified {
        detail["unifiedDiff"] = bounded(unified, TEXT_BYTES);
    }
    if fits {
        for (key, text) in [("oldString", old), ("newString", after)] {
            if let Some(text) = text {
                detail[key] = bounded(text, FIELD_BYTES);
            }
        }
    }
    detail
}

/// One file's card from an ACP diff block; an absent old text marks an added file.
fn diff_detail(snapshot: &Value, block: &Value, sole: bool, cwd: Option<&str>) -> Option<Value> {
    let path = resolve_path(
        &[
            block["path"].as_str(),
            snapshot["locations"][0]["path"].as_str().filter(|_| sole),
            input_path(&snapshot["rawInput"]).filter(|_| sole),
        ],
        cwd,
    )?;
    Some(block_detail(&path, block, None))
}

fn block_detail(path: &str, block: &Value, unified: Option<&str>) -> Value {
    let text = block["newText"].as_str().unwrap_or("");
    match block["oldText"].as_str() {
        Some(old) => edit_detail(path, Some(old), Some(text), unified),
        None => json!({"type":"write","filePath":path,"content":bounded(text, TEXT_BYTES)}),
    }
}

/// Assign each `metadata.files` entry its own diff block, in entry order.
///
/// `OpenCode` builds a block's path by resolving the entry's `file` against the session
/// directory, so with a known directory only that exact path matches. Without one, a block whose
/// path ends in the entry's name is taken. A block never serves two entries.
fn match_blocks<'a>(
    files: &[Value],
    blocks: &[&'a Value],
    cwd: Option<&str>,
) -> Vec<Option<&'a Value>> {
    let mut used = vec![false; blocks.len()];
    let cwd = cwd.filter(|cwd| !cwd.is_empty());
    let sole = files.len() == 1 && blocks.len() == 1;
    files
        .iter()
        .map(|file| {
            let name = file["file"].as_str().filter(|name| !name.is_empty());
            let found = name.and_then(|name| {
                let exact = cwd.map(|cwd| Path::new(cwd).join(name));
                blocks.iter().enumerate().position(|(index, block)| {
                    let Some(path) = block["path"].as_str() else {
                        return false;
                    };
                    !used[index]
                        && match &exact {
                            Some(exact) => Path::new(path) == exact.as_path(),
                            None => {
                                path == name
                                    || Path::new(path).ends_with(name.trim_start_matches("./"))
                            }
                        }
                })
            });
            let index = found.or_else(|| (sole && !used[0]).then_some(0))?;
            used[index] = true;
            Some(blocks[index])
        })
        .collect()
}

/// The text a unified diff adds to an empty file: its `+` lines, without headers or markers.
fn added_text(patch: &str) -> String {
    let hunks = patch.lines().any(|line| line.starts_with("@@"));
    let mut text = String::new();
    let mut in_hunk = !hunks;
    for line in patch.lines() {
        if line.starts_with("@@") {
            in_hunk = true;
        } else if line.starts_with('\\') {
            if text.ends_with('\n') {
                text.pop();
            }
        } else if let Some(added) = line.strip_prefix('+')
            && in_hunk
            && (hunks || !line.starts_with("+++"))
        {
            text.push_str(added);
            text.push('\n');
        }
    }
    text
}

/// One file's card from a `metadata.files` entry, using its diff block for the old and new text.
///
/// An added file's content comes from the entry's patch: the block's new text is read from the
/// disk as it is now, so a later edit would change it between live and replay.
fn native_detail(
    snapshot: &Value,
    file: &Value,
    block: Option<&Value>,
    sole: bool,
    cwd: Option<&str>,
) -> Option<Value> {
    let name = file["file"].as_str().filter(|name| !name.is_empty());
    let input = &snapshot["rawInput"];
    let path = resolve_path(
        &[
            block.and_then(|block| block["path"].as_str()),
            name,
            snapshot["locations"][0]["path"].as_str().filter(|_| sole),
            input_path(input).filter(|_| sole),
        ],
        cwd,
    )?;
    let diff = file["patch"].as_str();
    let added = file["status"] == "added" || block.is_some_and(|block| block["oldText"].is_null());
    if let (true, Some(patch)) = (added, diff) {
        let content = bounded(&added_text(patch), TEXT_BYTES);
        return Some(json!({"type":"write","filePath":path,"content":content}));
    }
    if let Some(block) = block {
        return Some(block_detail(&path, block, diff));
    }
    let text = |keys: [&str; 2]| keys.iter().find_map(|key| input[key].as_str());
    let (old, after) = if sole {
        (
            text(["oldString", "old_string"]),
            text(["newString", "new_string"]),
        )
    } else {
        (None, None)
    };
    Some(edit_detail(&path, old, after, diff))
}

/// Project an ACP tool snapshot into existing shell, file or generic cards.
///
/// File snapshots may be unbounded; their text fields are bounded here.
fn detail(snapshot: &Value, cwd: Option<&str>) -> Value {
    let input = &snapshot["rawInput"];
    let kind = snapshot["kind"].as_str();
    let path = if matches!(kind, Some("edit" | "delete")) {
        resolve_path(
            &[snapshot["locations"][0]["path"].as_str(), input_path(input)],
            cwd,
        )
    } else {
        input_path(input).map(str::to_owned)
    };
    let path = path.as_deref();
    let mut detail = match kind {
        Some("execute") if input["command"].is_string() => {
            json!({"type":"shell","command":input["command"]})
        }
        Some("read") if path.is_some() => json!({"type":"read","filePath":path}),
        Some("edit") if path.is_some() && input["content"].is_string() => {
            let content = input["content"].as_str().unwrap_or_default();
            json!({"type":"write","filePath":path,"content":bounded(content, TEXT_BYTES)})
        }
        Some("edit" | "delete") if path.is_some() => {
            let text = |keys: [&str; 2]| keys.iter().find_map(|key| input[key].as_str());
            edit_detail(
                path.unwrap_or_default(),
                text(["oldString", "old_string"]),
                text(["newString", "new_string"]),
                None,
            )
        }
        Some("search") if input["query"].is_string() || input["pattern"].is_string() => {
            let query = input["query"]
                .as_str()
                .or_else(|| input["pattern"].as_str());
            json!({"type":"search","query":query,"toolName":"search"})
        }
        Some("fetch") if input["url"].is_string() => json!({"type":"fetch","url":input["url"]}),
        _ => json!({"type":"unknown","input":preview(input),"output":null}),
    };
    for (source, target) in [
        ("cwd", "cwd"),
        ("workdir", "cwd"),
        ("offset", "offset"),
        ("limit", "limit"),
    ] {
        if let Some(value) = input.get(source).filter(|value| match target {
            "offset" | "limit" => value.is_number(),
            _ => value.is_string(),
        }) {
            detail[target] = value.clone();
        }
    }
    let output = snapshot
        .get("rawOutput")
        .filter(|output| !output.is_null())
        .unwrap_or(&snapshot["content"]);
    match detail["type"].as_str() {
        Some("unknown") => detail["output"] = preview(output),
        Some("shell" | "read" | "search" | "fetch") => {
            let text = content_text(&snapshot["content"])
                .or_else(|| raw_output(output).as_str().map(str::to_owned));
            if let Some(text) = text {
                let field = match detail["type"].as_str() {
                    Some("read" | "search") => "content",
                    Some("fetch") => "result",
                    _ => "output",
                };
                detail[field] = json!(text);
            }
        }
        _ => {}
    }
    detail
}

/// Borrow native `OpenCode`'s wrapped text output before bounding its display preview.
/// Structured non-text results remain intact for generic tool cards.
pub(super) fn raw_output(value: &Value) -> &Value {
    value
        .get("output")
        .filter(|output| output.is_string())
        .unwrap_or(value)
}

/// Extract ACP display text without stringifying tool metadata or non-text content.
pub(super) fn content_text(value: &Value) -> Option<String> {
    if let Some(text) = value.as_str() {
        return Some(text.to_owned());
    }
    if let Some(blocks) = value.as_array() {
        let mut text = String::new();
        for part in blocks.iter().filter_map(|block| {
            if block["type"] == "content" && block["content"]["type"] == "text" {
                block["content"]["text"].as_str()
            } else {
                None
            }
        }) {
            if !text.is_empty() {
                text.push('\n');
            }
            text.push_str(part);
        }
        return (!text.is_empty()).then_some(text);
    }
    None
}

#[cfg(test)]
mod tests;
