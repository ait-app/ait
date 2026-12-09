//! Typed file-change rows for the ACP file tools of `MiniMax` Code.
//!
//! The shared ACP stream renders every tool as `unknown`, so the mobile "Changed files" card
//! never sees `MiniMax` edits. This module reads the unbounded ACP update, before the stream's
//! 32 KiB preview turns large input into a string, and gives `edit`, `delete` and `move` tool
//! calls typed `write`/`edit` details.
//!
//! Real `MiniMax` edit frames are recorded nowhere. Only ACP-standard shapes are read: content
//! blocks `{type:"diff", path, oldText, newText}` and `locations[0].path`. The `rawInput` path
//! fields (`path`, `file_path`, `filePath`) are an assumption, not an observed shape.

use std::collections::{BTreeMap, VecDeque};

use provider_core::ports::agent_session::AgentTurnEvent;
use provider_native::tool_detail::{FileRow, MARKER, replace_rows, truncate};
use serde_json::{Value, json};

/// Per-field display budget, matching the Claude detail projection.
const FIELD_BYTES: usize = 32 * 1024;
/// Calls tracked at once; a call leaves the map when it settles.
const MAX_CALLS: usize = 4096;
/// Tool kinds that change files.
const CHANGING_KINDS: [&str; 3] = ["edit", "delete", "move"];

/// What the updates of one tool call have said about the files it changes.
#[derive(Debug, Default)]
struct Call {
    kind: Option<String>,
    location: Option<String>,
    input_path: Option<String>,
    diffs: Vec<Value>,
    /// Last detail shown for each row, so a shorter final update can fail the rest by path.
    shown: Vec<Value>,
}

/// File-tool calls of the active prompt, keyed by ACP tool call ID.
///
/// ACP updates carry only the fields that changed, so the kind, paths and diff blocks of a call
/// are remembered until it settles.
#[derive(Debug, Default)]
pub(super) struct FileCalls(BTreeMap<String, Call>);

impl FileCalls {
    /// Replace the tool rows that `update` added to `events[first..]` with typed file rows.
    ///
    /// Updates for other tools and calls without a known path leave the stream's row alone.
    pub(super) fn enrich(
        &mut self,
        update: &Value,
        events: &mut VecDeque<AgentTurnEvent>,
        first: usize,
    ) {
        let Some(id) = update["toolCallId"].as_str() else {
            return;
        };
        if matches!(
            update["sessionUpdate"].as_str(),
            Some("tool_call" | "tool_call_update")
        ) {
            if self.0.len() < MAX_CALLS || self.0.contains_key(id) {
                self.0.entry(id.to_owned()).or_default().observe(update);
            }
            replace_rows(events, first, |call| self.0.get_mut(call)?.rows());
        }
        if matches!(
            update["status"].as_str(),
            Some("completed" | "failed" | "cancelled")
        ) {
            self.0.remove(id);
        }
    }

    /// Forget every call, when a prompt ends with tools still unsettled.
    pub(super) fn clear(&mut self) {
        self.0.clear();
    }
}

impl Call {
    fn observe(&mut self, update: &Value) {
        if let Some(kind) = update["kind"].as_str() {
            self.kind = Some(kind.to_owned());
        }
        if let Some(path) = non_empty(&update["locations"][0]["path"]) {
            self.location = Some(path.to_owned());
        }
        let input = &update["rawInput"];
        if let Some(path) = ["path", "file_path", "filePath"]
            .iter()
            .find_map(|field| non_empty(&input[field]))
        {
            self.input_path = Some(path.to_owned());
        }
        let diffs: Vec<_> = update["content"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|block| block["type"] == "diff")
            .cloned()
            .collect();
        if !diffs.is_empty() {
            self.diffs = diffs;
        }
    }

    /// One typed detail per diff block, or a path-only edit; `None` leaves the row `unknown`.
    /// Rows an earlier update showed and this one dropped come back failed.
    fn rows(&mut self) -> Option<Vec<FileRow>> {
        if !self
            .kind
            .as_deref()
            .is_some_and(|kind| CHANGING_KINDS.contains(&kind))
        {
            return None;
        }
        let mut rows: Vec<_> = self
            .diffs
            .iter()
            .filter_map(diff_detail)
            .map(FileRow::new)
            .collect();
        if rows.is_empty() {
            let path = self.location.as_ref().or(self.input_path.as_ref())?;
            rows.push(FileRow::new(json!({"type":"edit","filePath":path})));
        }
        for (index, row) in rows.iter().enumerate() {
            match self.shown.get_mut(index) {
                Some(shown) => shown.clone_from(&row.detail),
                None => self.shown.push(row.detail.clone()),
            }
        }
        let current = rows.len();
        rows.extend(self.shown[current..].iter().cloned().map(FileRow::failed));
        Some(rows)
    }
}

fn non_empty(value: &Value) -> Option<&str> {
    value.as_str().filter(|text| !text.is_empty())
}

fn bounded(text: &str) -> Value {
    json!(truncate(text, FIELD_BYTES, MARKER))
}

/// Map one ACP diff block to a typed detail: a new file (`oldText` null or absent) is a write,
/// anything else an edit from the old to the new text.
fn diff_detail(block: &Value) -> Option<Value> {
    let path = non_empty(&block["path"])?;
    let new = block["newText"].as_str().unwrap_or_default();
    Some(match block["oldText"].as_str() {
        None => json!({"type":"write","filePath":path,"content":bounded(new)}),
        Some(old) => json!({"type":"edit","filePath":path,
            "oldString":bounded(old),"newString":bounded(new)}),
    })
}

#[cfg(test)]
mod tests;
