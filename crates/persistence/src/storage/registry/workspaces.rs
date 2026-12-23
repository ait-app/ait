use std::path::PathBuf;
use std::sync::Arc;

use domain::workspace::records::PersistedWorkspaceRecord;
use domain::workspace::registry::{
    MutationKind, RegistryError, WorkspaceArchiveContext, WorkspaceMutation,
    WorkspaceMutationContext,
};
use model::workspace::registry::{MutationListener, MutationSubscription, WorkspaceRegistry};

use super::listeners::Listeners;
use crate::registry::{FileRegistry, Records};

/// Serialized workspace registry backed by a Paseo-shaped JSON array.
/// Clones share state; reads and writes require the host's data-directory lease.
#[derive(Debug, Clone)]
pub struct FileBackedWorkspaceRegistry {
    pub(super) file: Arc<FileRegistry<PersistedWorkspaceRecord, RegistryError>>,
    listeners: Arc<Listeners<WorkspaceMutation>>,
}

impl FileBackedWorkspaceRegistry {
    /// Create a lazy registry for `path`; missing files stay absent until a mutation.
    #[must_use]
    pub fn new(path: PathBuf) -> Self {
        Self {
            file: Arc::new(FileRegistry::new(
                path,
                |record: &PersistedWorkspaceRecord| &record.workspace_id,
            )),
            listeners: Arc::default(),
        }
    }

    fn notify(&self, mutation: &WorkspaceMutation) -> Result<(), RegistryError> {
        self.listeners.notify(mutation, true)
    }

    pub(crate) fn commit_workspace_label_mutation(
        &self,
        updates: &[PersistedWorkspaceRecord],
        before_write: impl FnOnce(&Records<PersistedWorkspaceRecord>) -> Result<(), RegistryError>,
        after_write: impl FnOnce() -> Result<(), RegistryError>,
        publish: bool,
    ) -> Result<(), RegistryError> {
        let committed = self.file.mutate_with(
            |records| {
                let mut committed = Vec::with_capacity(updates.len());
                for update in updates {
                    let record = records
                        .get_mut(&update.workspace_id)
                        .ok_or(RegistryError::InvalidRecord)?;
                    record.labels.clone_from(&update.labels);
                    record.updated_at.clone_from(&update.updated_at);
                    committed.push(record.clone());
                }
                Ok((committed, true))
            },
            before_write,
            after_write,
        )?;
        if publish {
            for update in &committed {
                self.notify(&WorkspaceMutation {
                    kind: MutationKind::Upsert,
                    workspace_id: update.workspace_id.clone(),
                    workspace: Some(update.clone()),
                    expects_initial_agent: None,
                })?;
            }
        }
        Ok(())
    }
}

impl WorkspaceRegistry for FileBackedWorkspaceRegistry {
    fn initialize(&self) -> Result<(), RegistryError> {
        self.file.initialize()
    }
    fn exists_on_disk(&self) -> bool {
        self.file.exists()
    }
    fn list(&self) -> Result<Vec<PersistedWorkspaceRecord>, RegistryError> {
        self.file.list()
    }
    fn get(&self, id: &str) -> Result<Option<PersistedWorkspaceRecord>, RegistryError> {
        self.file.get(id)
    }

    fn upsert(
        &self,
        record: &PersistedWorkspaceRecord,
        context: WorkspaceMutationContext,
    ) -> Result<(), RegistryError> {
        self.file.mutate(|records| {
            records.insert(record.workspace_id.clone(), record.clone());
            Ok(((), true))
        })?;
        self.notify(&WorkspaceMutation {
            kind: MutationKind::Upsert,
            workspace_id: record.workspace_id.clone(),
            workspace: Some(record.clone()),
            expects_initial_agent: context.expects_initial_agent.filter(|v| *v),
        })
    }

    fn update(
        &self,
        id: &str,
        update: &dyn Fn(&PersistedWorkspaceRecord) -> PersistedWorkspaceRecord,
    ) -> Result<Option<PersistedWorkspaceRecord>, RegistryError> {
        let result = self.file.mutate(|records| {
            let Some(existing) = records.get(id) else {
                return Ok((None, false));
            };
            let record = update(existing);
            records.insert(id.to_owned(), record.clone());
            Ok((Some(record), true))
        })?;
        if let Some(record) = &result {
            self.notify(&WorkspaceMutation {
                kind: MutationKind::Upsert,
                workspace_id: id.to_owned(),
                workspace: Some(record.clone()),
                expects_initial_agent: None,
            })?;
        }
        Ok(result)
    }

    fn archive(
        &self,
        id: &str,
        timestamp: &str,
        context: &WorkspaceArchiveContext,
    ) -> Result<(), RegistryError> {
        let result = self.file.mutate(|records| {
            let merged = context
                .auto_archived_change_request_url
                .as_ref()
                .filter(|url| !url.is_empty());
            let Some(record) = records.get_mut(id) else {
                if merged.is_some() {
                    return Err(RegistryError::InvalidRecord);
                }
                return Ok((None, false));
            };
            if let Some(url) = merged {
                // Legacy local checkouts have no follower state. A scheduled worktree must
                // still be pending under the registry lock, even after a successful preflight.
                if record.is_paseo_owned_worktree || record.github.is_some() {
                    let github = record.github.as_mut().ok_or(RegistryError::InvalidRecord)?;
                    if github.archive_url.as_ref() != Some(url)
                        || github.archive_at.is_none()
                        || record.archived_at.is_some()
                        || record.auto_archived_change_request_url.as_ref() == Some(url)
                    {
                        return Err(RegistryError::InvalidRecord);
                    }
                    github.archive_at = None;
                    github.archive_url = None;
                }
                record.auto_archived_change_request_url = Some(url.clone());
            }
            timestamp.clone_into(&mut record.updated_at);
            record.archived_at = Some(timestamp.to_owned());
            Ok((Some(record.clone()), true))
        })?;
        if let Some(record) = result {
            self.notify(&WorkspaceMutation {
                kind: MutationKind::Archive,
                workspace_id: id.to_owned(),
                workspace: Some(record),
                expects_initial_agent: None,
            })?;
        }
        Ok(())
    }

    fn remove(&self, id: &str) -> Result<(), RegistryError> {
        let removed = self.file.mutate(|records| {
            let removed = records.shift_remove(id).is_some();
            Ok((removed, removed))
        })?;
        if removed {
            self.notify(&WorkspaceMutation {
                kind: MutationKind::Remove,
                workspace_id: id.to_owned(),
                workspace: None,
                expects_initial_agent: None,
            })?;
        }
        Ok(())
    }

    fn subscribe_to_mutations(
        &self,
        listener: MutationListener<WorkspaceMutation>,
    ) -> Box<dyn MutationSubscription> {
        self.listeners.subscribe(listener)
    }

    fn block_all_mutations_until_restart(&self) -> Result<(), RegistryError> {
        self.file.freeze()
    }
}
