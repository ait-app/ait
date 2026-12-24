//! One request's file changes: computed completely from a fresh read, then committed in order and
//! restored when a later write fails.

use std::path::{Path, PathBuf};

use model::ErrorCode;
use provider_core::ports::native_mcp::{McpEdit, McpTransport};
use serde_json::Value;

use super::files;
use super::inventory::{Inventory, Parked, Status};

struct Write {
    path: PathBuf,
    original: Option<String>,
    current: Option<String>,
}

/// Pending writes, ordered by first change so that a definition is stored before it is removed.
pub(super) struct Plan<'a> {
    inventory: &'a Inventory<'a>,
    parked_path: &'a Path,
    parked: Option<Parked>,
    writes: Vec<Write>,
}

impl<'a> Plan<'a> {
    /// Start a plan, dropping set-aside entries that a native file now declares again.
    pub(super) fn new(inventory: &'a Inventory<'a>, parked_path: &'a Path) -> Self {
        let mut parked = inventory.parked.clone();
        if let Some(parked) = &mut parked {
            for (source, provider) in inventory.sources.iter().zip(&inventory.providers) {
                if let Some(entries) = parked.get_mut(&source.id) {
                    entries.retain(|name, _| {
                        !provider.files.iter().any(|file| file.names.contains(name))
                    });
                }
            }
            parked.retain(|_, entries| !entries.is_empty());
        }
        Self {
            inventory,
            parked_path,
            parked,
            writes: Vec::new(),
        }
    }

    /// Apply `edit` to every file of `provider` that declares `name`; a new entry goes to the last.
    pub(super) fn native(
        &mut self,
        provider: usize,
        name: &str,
        edit: McpEdit<'_>,
    ) -> Result<(), ErrorCode> {
        let inventory = self.inventory;
        let state = &inventory.providers[provider];
        if state.status != Status::Ready {
            return Err(ErrorCode::McpIo);
        }
        let mut targets: Vec<_> = state
            .files
            .iter()
            .filter(|file| file.names.contains(name))
            .collect();
        if targets.is_empty() && matches!(edit, McpEdit::Upsert(_) | McpEdit::Restore(_)) {
            targets.extend(state.files.last());
        }
        for file in targets {
            let write = self.write(&file.path, file.contents.as_ref())?;
            let edited = inventory.sources[provider]
                .native
                .edit(write.current.as_deref(), name, edit)
                .map_err(|_| ErrorCode::McpIo)?;
            write.current = Some(edited);
        }
        Ok(())
    }

    /// Set `entry` aside for `provider`.
    pub(super) fn park(
        &mut self,
        provider: usize,
        name: &str,
        entry: Value,
    ) -> Result<(), ErrorCode> {
        let id = self.inventory.sources[provider].id.clone();
        self.parked
            .as_mut()
            .ok_or(ErrorCode::McpIo)?
            .entry(id)
            .or_default()
            .insert(name.to_owned(), entry);
        self.store_parked()
    }

    /// Forget the set-aside entry of `name` for the provider with `id`.
    pub(super) fn unpark(&mut self, id: &str, name: &str) -> Result<(), ErrorCode> {
        let Some(parked) = &mut self.parked else {
            return Ok(());
        };
        let removed = parked
            .get_mut(id)
            .is_some_and(|entries| entries.remove(name).is_some());
        if !removed {
            return Ok(());
        }
        parked.retain(|_, entries| !entries.is_empty());
        self.store_parked()
    }

    /// Change the portable fields of a set-aside entry, which stays disabled.
    pub(super) fn update_parked(
        &mut self,
        provider: usize,
        name: &str,
        transport: &McpTransport,
    ) -> Result<(), ErrorCode> {
        let native = &self.inventory.sources[provider].native;
        let held = self.inventory.providers[provider]
            .servers
            .get(name)
            .ok_or(ErrorCode::McpNotFound)?;
        let document = native
            .edit(None, name, McpEdit::Restore(&held.raw))
            .and_then(|document| native.edit(Some(&document), name, McpEdit::Upsert(transport)))
            .map_err(|_| ErrorCode::McpIo)?;
        let entry = native
            .entries(Some(&document))
            .ok()
            .and_then(|entries| entries.into_iter().find(|entry| entry.name == name))
            .ok_or(ErrorCode::McpIo)?;
        self.park(provider, name, entry.raw)
    }

    /// The pending write of the file `path` names, shared by every name that file has.
    fn write(&mut self, path: &Path, contents: Option<&String>) -> Result<&mut Write, ErrorCode> {
        let path = files::resolve(path).map_err(|_| ErrorCode::McpIo)?;
        let index = self
            .writes
            .iter()
            .position(|write| write.path == path)
            .unwrap_or_else(|| {
                self.writes.push(Write {
                    path,
                    original: contents.cloned(),
                    current: contents.cloned(),
                });
                self.writes.len() - 1
            });
        Ok(&mut self.writes[index])
    }

    fn store_parked(&mut self) -> Result<(), ErrorCode> {
        let text = serde_json::to_string_pretty(&self.parked).map_err(|_| ErrorCode::McpIo)?;
        let path = self.parked_path;
        let contents = self.inventory.parked_contents.as_ref();
        self.write(path, contents)?.current = Some(text);
        Ok(())
    }

    /// Write every change.
    ///
    /// # Errors
    /// Returns `McpConflict` when a file changed since it was read and `McpIo` when one cannot be
    /// written; files already written are restored unless they changed again.
    pub(super) fn commit(mut self) -> Result<(), ErrorCode> {
        if self.parked != self.inventory.parked {
            self.store_parked()?;
        }
        for (index, write) in self.writes.iter().enumerate() {
            if write.current == write.original {
                continue;
            }
            let outcome = files::replace(
                &write.path,
                write.original.as_deref(),
                write.current.as_deref(),
            );
            let (error, replaced) = match outcome {
                Ok(true) => continue,
                Ok(false) => (ErrorCode::McpConflict, false),
                Err(error) => {
                    tracing::warn!(kind = ?error.kind(), "mcp_servers.write_failed");
                    // The file may be replaced already, when only making it durable failed.
                    let replaced = files::read(&write.path).is_ok_and(|now| now == write.current);
                    (ErrorCode::McpIo, replaced)
                }
            };
            restore(&self.writes[..index + usize::from(replaced)]);
            return Err(error);
        }
        Ok(())
    }
}

fn restore(written: &[Write]) {
    for write in written.iter().rev().filter(|w| w.current != w.original) {
        if !matches!(
            files::replace(
                &write.path,
                write.current.as_deref(),
                write.original.as_deref()
            ),
            Ok(true)
        ) {
            tracing::warn!("mcp_servers.restore_skipped");
        }
    }
}
