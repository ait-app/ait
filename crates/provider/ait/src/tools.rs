//! Directory-relative file tools and separately approved host commands.

#[cfg(unix)]
mod bash;
mod browse;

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
                        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(".env."))
                    && !text.ends_with(['.', ' '])
                    && !text.contains([':', '\\']),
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

    fn read(&self, path: &Path) -> Result<String> {
        self.check(path)?;
        let meta = self.root.symlink_metadata(path)?;
        ensure!(
            meta.is_file() && meta.len() <= MAX_TEXT as u64,
            "Expected a small text file"
        );
        let mut text = String::new();
        self.root
            .open(path)?
            .take(MAX_TEXT as u64 + 1)
            .read_to_string(&mut text)?;
        ensure!(
            text.len() <= MAX_TEXT && !text.contains('\0'),
            "Expected a small text file"
        );
        Ok(text)
    }

    fn search(&self, query: &str, cancel: &CancellationToken) -> Result<Value> {
        ensure!(!query.is_empty(), "Empty search");
        let mut results = Vec::new();
        let truncated = self.walk(Path::new(""), cancel, |path, is_dir| {
            let name = path.file_name().unwrap_or_default();
            if name.to_string_lossy().starts_with('.') || name == "node_modules" || name == "target" {
                return browse::Visit::Skip;
            }
            if is_dir {
                return browse::Visit::Descend;
            }
            if let Ok(text) = self.read(path) {
                for (line, value) in text.lines().enumerate().filter(|(_, value)| value.contains(query)) {
                    results.push(json!({"path":path,"line":line+1,"text":value.chars().take(240).collect::<String>()}));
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
        self.check(path)?;
        ensure!(
            text.len() <= MAX_TEXT && !text.contains('\0'),
            "Invalid file content"
        );
        let parent = path
            .parent()
            .ok_or_else(|| anyhow::anyhow!("Invalid path"))?;
        let temp = parent.join(format!(".ait-{}.tmp", Uuid::new_v4()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use cap_std::fs::OpenOptionsExt as _;
            options.mode(0o600);
        }
        let mut file = self.root.open_with(&temp, &options)?;
        let result = (|| -> Result<()> {
            file.write_all(text.as_bytes())?;
            file.sync_all()?;
            if let Some(revision) = expected {
                ensure!(
                    digest(&self.read(path)?) == revision,
                    "File changed since read"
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
            let text = self.read(path)?;
            return Ok(json!({"path":path,"text":text,"revision":digest(&text)}));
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

    pub(super) fn tools(self: Arc<Self>, read_only: bool) -> Vec<Arc<dyn EmbeddedTool>> {
        let specs = [
            (
                "read_file",
                "Read a UTF-8 file (up to 32 KiB) and its revision.",
                &["path"][..],
                ToolEffect::Read,
            ),
            (
                "search_files",
                "Search small text files by literal substring. Returns up to 50 matches.",
                &["query"][..],
                ToolEffect::Read,
            ),
            (
                "edit_file",
                "Replace an existing file after review. Supply the revision from read_file and the complete new text.",
                &["path", "expectedRevision", "text"][..],
                ToolEffect::Mutation,
            ),
            (
                "write_file",
                "Create a new file after review. Parent must exist. Never overwrites.",
                &["path", "text"][..],
                ToolEffect::Mutation,
            ),
        ];
        let mut tools: Vec<_> = specs
            .into_iter()
            .filter(|(_, _, _, effect)| !read_only || *effect == ToolEffect::Read)
            .map(|(name, description, keys, effect)| {
                let properties: JsonObject = keys
                    .iter()
                    .map(|key| {
                        (
                            (*key).to_owned(),
                            json!({"type":"string","maxLength":MAX_TEXT}),
                        )
                    })
                    .collect();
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
        if !read_only && let Some(tool) = bash::tool(&self.cwd) {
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
                        Err(_) => ToolResult::failure(
                            "Tool failed. Check the project-relative path, permissions, size and revision.",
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
