//! Enumerate only entries that pass the same workspace checks as file reads.

use std::collections::BinaryHeap;
use std::path::Path;

use anyhow::{Result, ensure};
use globset::{GlobBuilder, GlobMatcher};
use pi_ai::JsonObject;
use pi_embedded::{ToolDeclaration, ToolEffect};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use super::{MAX_ENTRIES, MAX_TEXT, Workspace};

const MAX_PATTERN: usize = 512;

pub(super) fn declarations() -> [(&'static str, ToolDeclaration); 2] {
    [
        ("ls", "List one project directory, including dotfiles. Directories end in /. Default limit 500."),
        ("find", "Recursively match names (*.rs) or paths (src/**/*.rs) under a project directory. Results are relative to that directory. Default limit 1000."),
    ].map(|(name, description)| {
        let mut properties = json!({
            "path":{"type":"string","description":"Project-relative directory. Defaults to ."},
            "limit":{"type":"integer","minimum":1,"maximum":MAX_ENTRIES}
        });
        let mut required = Vec::new();
        if name == "find" {
            properties["pattern"] = json!({"type":"string","minLength":1,"maxLength":MAX_PATTERN});
            required.push("pattern");
        }
        (name, ToolDeclaration {
            name: name.into(),
            description: description.into(),
            parameters: json!({"type":"object","properties":properties,"required":required,"additionalProperties":false}),
            capabilities: vec![],
            effect: ToolEffect::Read,
            approval: false,
        })
    })
}

pub(super) enum Visit {
    Skip,
    Descend,
    Stop,
}

fn matcher(pattern: &str) -> Result<GlobMatcher> {
    ensure!(
        !pattern.is_empty() && pattern.len() <= MAX_PATTERN,
        "Invalid pattern"
    );
    let pattern = pattern.strip_prefix("./").unwrap_or(pattern);
    ensure!(
        !pattern.starts_with('/') && !pattern.split('/').any(|part| part == ".."),
        "Invalid glob"
    );
    let pattern = if pattern.starts_with("**/") {
        pattern.to_owned()
    } else {
        format!("**/{pattern}")
    };
    Ok(GlobBuilder::new(&pattern)
        .literal_separator(true)
        .backslash_escape(false)
        .build()?
        .compile_matcher())
}

impl Workspace {
    /// Return true for incomplete results. Only opening the requested directory is mandatory.
    pub(super) fn walk(
        &self,
        start: &Path,
        cancel: &CancellationToken,
        mut visit: impl FnMut(&Path, bool) -> Visit,
    ) -> Result<bool> {
        let mut stack = vec![start.to_path_buf()];
        let mut remaining = MAX_ENTRIES;
        let mut incomplete = false;
        while let Some(dir) = stack.pop() {
            let entries = if dir.as_os_str().is_empty() {
                self.root.entries()
            } else {
                self.root.read_dir(&dir)
            };
            let entries = match entries {
                Ok(entries) => entries,
                Err(error) if dir == start => return Err(error.into()),
                Err(_) => {
                    incomplete = true;
                    continue;
                }
            };
            for entry in entries {
                ensure!(!cancel.is_cancelled(), "Cancelled");
                if remaining == 0 {
                    return Ok(true);
                }
                remaining -= 1;
                let Ok(entry) = entry else {
                    incomplete = true;
                    continue;
                };
                let path = dir.join(entry.file_name());
                let Ok(kind) = entry.file_type() else {
                    incomplete = true;
                    continue;
                };
                if !(kind.is_file() || kind.is_dir()) || self.check(&path).is_err() {
                    continue;
                }
                match visit(&path, kind.is_dir()) {
                    Visit::Stop => return Ok(true),
                    Visit::Descend if kind.is_dir() => stack.push(path),
                    Visit::Descend | Visit::Skip => {}
                }
            }
        }
        Ok(incomplete)
    }

    pub(super) fn browse(
        &self,
        name: &str,
        args: &JsonObject,
        cancel: &CancellationToken,
    ) -> Result<Value> {
        let directory = args
            .get("path")
            .map_or(Some("."), Value::as_str)
            .ok_or_else(|| anyhow::anyhow!("Expected directory"))?;
        ensure!((1..=1024).contains(&directory.len()), "Invalid path");
        let start = Path::new(directory);
        let start = start.strip_prefix(".").unwrap_or(start);
        if !start.as_os_str().is_empty() {
            self.check(start)?;
        }
        let glob = if name == "find" {
            Some(matcher(
                args.get("pattern")
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
            )?)
        } else {
            None
        };
        let default = if glob.is_some() { 1000 } else { 500 };
        let limit = args
            .get("limit")
            .map_or(Some(default), Value::as_u64)
            .and_then(|n| usize::try_from(n).ok())
            .filter(|n| (1..=MAX_ENTRIES).contains(n))
            .ok_or_else(|| anyhow::anyhow!("Invalid result limit"))?;
        // Keep the alphabetically first entries, independent of filesystem enumeration order.
        let mut entries = BinaryHeap::new();
        let mut bytes = 0;
        let mut truncated = false;
        let exhausted = self.walk(start, cancel, |path, is_dir| {
            let Ok(relative) = path.strip_prefix(start) else {
                return Visit::Skip;
            };
            if glob.as_ref().is_none_or(|g| g.is_match(relative)) {
                let mut display = relative.to_string_lossy().into_owned();
                #[cfg(windows)]
                {
                    display = display.replace('\\', "/");
                }
                if is_dir {
                    display.push('/');
                }
                bytes += display.len() + 1;
                entries.push(display);
                while (entries.len() > limit || bytes > MAX_TEXT)
                    && let Some(last) = entries.pop()
                {
                    bytes -= last.len() + 1;
                    truncated = true;
                }
            }
            if glob.is_some()
                && is_dir
                && !matches!(
                    path.file_name().and_then(|n| n.to_str()),
                    Some("node_modules" | "target")
                )
            {
                Visit::Descend
            } else {
                Visit::Skip
            }
        })?;
        let entries = entries.into_sorted_vec();
        truncated |= exhausted;
        let key = if glob.is_some() { "matches" } else { "entries" };
        Ok(json!({"path":directory, (key):entries, "truncated":truncated}))
    }
}
