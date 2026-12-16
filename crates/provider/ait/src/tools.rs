//! Directory-relative file tools and host commands governed by the current turn's mode.

#[cfg(unix)]
mod bash;
mod browse;
mod files;

use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use anyhow::{Result, ensure};
use cap_std::fs::{Dir, OpenOptions};
use pi_ai::JsonObject;
use pi_embedded::{EmbeddedTool, FnTool, ToolDeclaration, ToolEffect, ToolResult};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const MAX_TEXT: usize = 32 * 1024;
const MAX_ENTRIES: usize = 5000;

pub(super) struct Workspace {
    pub(super) cwd: PathBuf,
    root: Dir,
    private: Option<PathBuf>,
}

impl Workspace {
    pub(super) fn open(root: &Path, private: &Path) -> Result<Self> {
        let root = root.canonicalize()?;
        let private = private.canonicalize()?;
        ensure!(
            !root.starts_with(&private) || root.starts_with(private.join("worktrees")),
            "Private daemon directory"
        );
        Ok(Self {
            root: Dir::open_ambient_dir(&root, cap_std::ambient_authority())?,
            private: private.strip_prefix(&root).ok().map(Path::to_owned),
            cwd: root,
        })
    }

    fn check(&self, path: &Path) -> Result<()> {
        ensure!(
            path.to_str().is_some_and(|s| !s.is_empty()
                && s.len() <= 1024
                && !s.chars().any(char::is_control)),
            "Invalid path"
        );
        ensure!(
            !self.private.as_ref().is_some_and(|private| {
                // Reject case aliases on case-insensitive filesystems too.
                let mut parts = path.components();
                private.components().all(|component| {
                    parts.next().is_some_and(|part| {
                        part.as_os_str().eq_ignore_ascii_case(component.as_os_str())
                    })
                })
            }),
            "Private directory"
        );
        let mut current = PathBuf::new();
        for part in path.components() {
            let Component::Normal(name) = part else {
                anyhow::bail!("Use a project-relative path")
            };
            let text = name.to_string_lossy();
            ensure!(
                !text.eq_ignore_ascii_case(".git")
                    && !text.eq_ignore_ascii_case(".env")
                    && !text
                        .get(..5)
                        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(".env.")),
                "Protected path"
            );
            #[cfg(windows)]
            ensure!(
                !text.ends_with(['.', ' ']) && !text.contains([':', '\\']),
                "Protected path"
            );
            current.push(name);
            match self.root.symlink_metadata(&current) {
                Ok(meta) => ensure!(!meta.is_symlink(), "Symlinks are not supported"),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound && current == path => {}
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }

    /// Load only the workspace root's regular AGENTS.md under the file tool policy.
    /// Bound its contribution to roughly one eighth of the available context.
    pub(super) fn guidance(&self, window: u64) -> Option<String> {
        let mut text = self.read(Path::new("AGENTS.md")).ok()?;
        if text.trim().is_empty() {
            return None;
        }
        let bytes = usize::try_from(window / 8)
            .unwrap_or(usize::MAX)
            .saturating_mul(3)
            .min(MAX_TEXT);
        if text.len() > bytes {
            text.truncate(text.floor_char_boundary(bytes));
            text.push_str("\n[AGENTS.md truncated. Use read_file to continue.]");
        }
        Some(text)
    }

    fn read(&self, path: &Path) -> Result<String> {
        self.check(path)?;
        let meta = self.root.symlink_metadata(path)?;
        ensure!(
            meta.is_file() && meta.len() <= files::MAX_FILE as u64,
            "Expected a regular UTF-8 file up to 8 MiB"
        );
        let mut text = String::new();
        self.root
            .open(path)?
            .take(files::MAX_FILE as u64 + 1)
            .read_to_string(&mut text)?;
        ensure!(
            text.len() <= files::MAX_FILE && !text.contains('\0'),
            "Expected a regular UTF-8 file up to 8 MiB"
        );
        Ok(text)
    }

    fn search(&self, query: &str, cancel: &CancellationToken) -> Result<Value> {
        ensure!(!query.is_empty(), "Empty search");
        let mut results = Vec::new();
        // Larger per-file reads must not multiply the cost of a workspace search.
        let mut remaining = 128 * 1024 * 1024_u64;
        let truncated = self.walk(Path::new(""), cancel, |path, is_dir| {
            let name = path.file_name().unwrap_or_default();
            if name.to_string_lossy().starts_with('.') || name == "node_modules" || name == "target"
            {
                return browse::Visit::Skip;
            }
            if is_dir {
                return browse::Visit::Descend;
            }
            if let Ok(meta) = self.root.symlink_metadata(path) {
                if meta.len() > files::MAX_FILE as u64 {
                    return browse::Visit::Skip;
                }
                let Some(left) = remaining.checked_sub(meta.len()) else {
                    return browse::Visit::Stop;
                };
                remaining = left;
            }
            if let Ok(text) = self.read(path) {
                for (line, value) in text
                    .lines()
                    .enumerate()
                    .filter(|(_, value)| value.contains(query))
                {
                    results.push(json!({
                        "path": path.to_string_lossy(),
                        "line": line + 1,
                        "text": value.chars().take(240).collect::<String>()
                    }));
                    if results.len() == 50 {
                        return browse::Visit::Stop;
                    }
                }
            }
            browse::Visit::Skip
        })?;
        Ok(json!({"matches":results,"truncated":truncated}))
    }

    fn write(&self, path: &Path, text: &str, expected: Option<&str>) -> Result<()> {
        self.commit(path, text, expected, MAX_TEXT)
    }

    fn commit(&self, path: &Path, text: &str, expected: Option<&str>, limit: usize) -> Result<()> {
        self.check(path)?;
        ensure!(
            text.len() <= limit && !text.contains('\0'),
            "Invalid or oversized file content"
        );
        let parent = path
            .parent()
            .ok_or_else(|| anyhow::anyhow!("Invalid path"))?;
        let temp = parent.join(format!(".ait-{}.tmp", Uuid::new_v4()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        if expected.is_some() {
            use cap_std::fs::OpenOptionsExt as _;
            options.mode(0o600);
        }
        let mut file = self.root.open_with(&temp, &options)?;
        let result = (|| -> Result<()> {
            file.write_all(text.as_bytes())?;
            file.sync_all()?;
            if let Some(revision) = expected {
                let current = self.read(path)?;
                ensure!(
                    current.len() <= limit,
                    "Use oldText and newText for large files"
                );
                ensure!(
                    digest(&current) == revision,
                    "File changed since read. Read it again"
                );
                file.set_permissions(self.root.metadata(path)?.permissions())?;
                drop(file);
                self.root.rename(&temp, &self.root, path)?;
            } else {
                drop(file);
                // Link rather than rename: an existing target must never be replaced.
                self.root.hard_link(&temp, &self.root, path)?;
            }
            Ok(())
        })();
        if result.is_err() || expected.is_none() {
            let _ = self.root.remove_file(temp);
        }
        result
    }

    fn execute(&self, name: &str, args: &JsonObject, cancel: &CancellationToken) -> Result<Value> {
        let get = |key: &str| {
            args.get(key)
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow::anyhow!("Missing argument"))
        };
        if name == "search_files" {
            return self.search(get("query")?, cancel);
        }
        if matches!(name, "ls" | "find") {
            return self.browse(name, args, cancel);
        }
        let path = Path::new(get("path")?);
        if name == "read_file" {
            return self.page(path, args);
        }
        if name == "edit_file" && (args.contains_key("oldText") || args.contains_key("newText")) {
            let revision = self.edit(path, get("expectedRevision")?, args)?;
            return Ok(json!({"path":path,"revision":revision}));
        }
        let revision = match name {
            "edit_file" => Some(get("expectedRevision")?),
            "write_file" => None,
            _ => anyhow::bail!("Unsupported tool"),
        };
        let text = get("text")?;
        self.write(path, text, revision)?;
        Ok(json!({"path":path,"revision":digest(text)}))
    }

    pub(super) fn tools(self: Arc<Self>, mode: super::Mode) -> Vec<Arc<dyn EmbeddedTool>> {
        let specs = [
            (
                "read_file",
                "Read a UTF-8 file up to 8 MiB. offset is a 1-based line, limit counts lines. \
                 Pages are at most 32 KiB. Continue with nextOffset and, for very long lines, \
                 nextColumn as column. The revision covers the entire file.",
                &["path"][..],
                ToolEffect::Read,
            ),
            (
                "search_files",
                "Search UTF-8 files up to 8 MiB by literal substring. Returns up to 50 matches.",
                &["query"][..],
                ToolEffect::Read,
            ),
            (
                "edit_file",
                "Edit using expectedRevision from read_file. Replace one exact, \
                 unique oldText with newText (empty deletes). Each may be up to 32 KiB. \
                 Alternatively supply text alone for full replacement of files up to 32 KiB.",
                &["path", "expectedRevision"][..],
                ToolEffect::Mutation,
            ),
            (
                "write_file",
                "Create a new file. Parent must exist. Never overwrites.",
                &["path", "text"][..],
                ToolEffect::Mutation,
            ),
        ];
        let mut tools: Vec<_> = specs
            .into_iter()
            .filter(|(_, _, _, effect)| mode.allows_edits() || *effect == ToolEffect::Read)
            .map(|(name, description, keys, effect)| {
                let mut properties: JsonObject = keys
                    .iter()
                    .map(|key| {
                        (
                            (*key).to_owned(),
                            json!({"type":"string","maxLength":MAX_TEXT}),
                        )
                    })
                    .collect();
                if name == "read_file" {
                    for key in ["offset", "limit", "column"] {
                        properties.insert(key.into(), json!({"type":"integer","minimum":1}));
                    }
                } else if name == "edit_file" {
                    for key in ["oldText", "newText", "text"] {
                        properties
                            .insert(key.into(), json!({"type":"string","maxLength":MAX_TEXT}));
                    }
                }
                let declaration = ToolDeclaration {
                    name: name.into(),
                    description: description.into(),
                    parameters: json!({
                        "type":"object", "properties":properties, "required":keys,
                        "additionalProperties":false
                    }),
                    capabilities: vec![],
                    effect,
                    approval: effect == ToolEffect::Mutation,
                };
                self.tool(name, declaration)
            })
            .collect();
        for (name, declaration) in browse::declarations() {
            tools.push(self.tool(name, declaration));
        }
        #[cfg(unix)]
        if mode.allows_edits()
            && let Some(tool) = bash::tool(&self.cwd)
        {
            tools.push(tool);
        }
        tools
    }

    fn tool(
        self: &Arc<Self>,
        name: &'static str,
        declaration: ToolDeclaration,
    ) -> Arc<dyn EmbeddedTool> {
        let workspace = self.clone();
        Arc::new(FnTool::new(declaration, move |args, context| {
            let root = workspace.clone();
            async move {
                tokio::task::spawn_blocking(move || {
                    if context.cancel.is_cancelled() {
                        return ToolResult::failure("Cancelled");
                    }
                    match root.execute(name, &args, &context.cancel) {
                        Ok(result) => ToolResult::json(result),
                        // Return only fixed tool guidance. OS errors may include private paths.
                        Err(error) => ToolResult::failure(
                            error.downcast_ref::<&'static str>().copied().unwrap_or(
                                "Tool failed. Check path, permissions and UTF-8 encoding.",
                            ),
                        ),
                    }
                })
                .await
                .map_err(Into::into)
            }
        }))
    }
}

fn digest(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

#[cfg(test)]
mod tests;
