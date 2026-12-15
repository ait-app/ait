//! Pages and edits share the digest of the complete file, including original line endings.

use std::path::Path;

use anyhow::{Result, ensure};
use pi_ai::JsonObject;
use serde_json::{Value, json};

use super::{MAX_TEXT, Workspace, digest};

pub(super) const MAX_FILE: usize = 8 * 1024 * 1024;

fn positive(args: &JsonObject, key: &str, default: usize) -> Result<usize> {
    let Some(value) = args.get(key) else {
        return Ok(default);
    };
    value
        .as_u64()
        .and_then(|number| usize::try_from(number).ok())
        .filter(|n| *n > 0)
        .ok_or_else(|| anyhow::anyhow!("Use positive line, column and limit values"))
}

fn fragment<'a>(args: &'a JsonObject, key: &str) -> Result<&'a str> {
    let text = args
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("Supply oldText and newText together"))?;
    ensure!(
        text.len() <= MAX_TEXT && !text.contains('\0'),
        "Expected text up to 32 KiB"
    );
    Ok(text)
}

impl Workspace {
    /// Read a page starting at a one-based line. Only split a line if it cannot
    /// fit by itself. A one-based character column then allows lossless resumption.
    pub(super) fn page(&self, path: &Path, args: &JsonObject) -> Result<Value> {
        let offset = positive(args, "offset", 1)?;
        let column = positive(args, "column", 1)?;
        let limit = positive(args, "limit", usize::MAX)?;
        let text = self.read(path)?;
        let mut lines = text.split_inclusive('\n').skip(offset - 1).peekable();
        ensure!(
            offset == 1 || lines.peek().is_some(),
            "Offset past end of file"
        );
        let mut page = String::new();
        let mut consumed = 0;
        let mut next_column = 1;
        if text.is_empty() {
            ensure!(column == 1, "Column past end of line");
        }
        while consumed < limit {
            let Some(&line) = lines.peek() else { break };
            let line = if consumed == 0 && column != 1 {
                let (start, _) = line
                    .char_indices()
                    .nth(column - 1)
                    .ok_or_else(|| anyhow::anyhow!("Column past end of line"))?;
                &line[start..]
            } else {
                line
            };
            if page.len() + line.len() > MAX_TEXT {
                if page.is_empty() {
                    page.push_str(&line[..line.floor_char_boundary(MAX_TEXT)]);
                    next_column = column + page.chars().count();
                }
                break;
            }
            page.push_str(line);
            consumed += 1;
            lines.next();
        }
        let more = lines.peek().is_some();
        let mut result = json!({
            "path":path, "text":page, "revision":digest(&text), "offset":offset, "truncated":more
        });
        if more {
            result["nextOffset"] = json!(offset + consumed);
            if next_column > 1 {
                result["nextColumn"] = json!(next_column);
            }
        }
        Ok(result)
    }

    /// Apply exactly one literal replacement after approval. A second revision
    /// check at commit also catches changes made while preparing the new file.
    pub(super) fn edit(&self, path: &Path, revision: &str, args: &JsonObject) -> Result<String> {
        ensure!(
            !args.contains_key("text"),
            "Choose text or oldText and newText"
        );
        let old = fragment(args, "oldText")?;
        let new = fragment(args, "newText")?;
        ensure!(
            !old.is_empty() && old != new,
            "Provide nonempty oldText and a different newText"
        );
        let mut original = self.read(path)?;
        ensure!(
            digest(&original) == revision,
            "File changed since read. Read it again"
        );
        let start = original
            .find(old)
            .ok_or_else(|| anyhow::anyhow!("oldText not found. Read the file again"))?;
        // Check overlapping matches as well, e.g. replacing 'aa' in 'aaa'.
        let tail = &original[start + old.ceil_char_boundary(1)..];
        ensure!(
            !tail.contains(old),
            "Multiple oldText matches. Include more surrounding text"
        );
        original.replace_range(start..start + old.len(), new);
        self.commit(path, &original, Some(revision), MAX_FILE)?;
        Ok(digest(&original))
    }
}
