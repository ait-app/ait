use std::sync::{Arc, Mutex};

use domain::workspace::records::{PersistedProjectRecord, PersistedWorkspaceRecord};
use domain::workspace::registry::{
    ActiveProjectInput, ProjectMutation, RegistryError, WorkspaceArchiveContext, WorkspaceMutation,
    WorkspaceMutationContext,
};
use model::workspace::registry::{
    MutationListener, MutationSubscription, ProjectRegistry, WorkspaceRegistry,
};
use serde_json::json;

use crate::Error;
use crate::ports::{Adopted, Launch, Observation, Process, Runtime};
use crate::protocol::{CreateRequest, Input, Restore, Size};
use crate::service::Terminals;

#[derive(Debug, Clone)]
pub(crate) struct Registries {
    pub(crate) workspaces: Arc<Mutex<Vec<PersistedWorkspaceRecord>>>,
    pub(crate) projects: Arc<Mutex<Vec<PersistedProjectRecord>>>,
    pub(crate) failure: Arc<Mutex<bool>>,
}

impl Default for Registries {
    fn default() -> Self {
        let workspace = serde_json::from_value(json!({"workspaceId":"w","projectId":"p","cwd":"/repo","kind":"directory","displayName":"repo","isPaseoOwnedWorktree":false,"createdAt":"now","updatedAt":"now","archivedAt":null})).unwrap();
        let project = serde_json::from_value(json!({"projectId":"p","rootPath":"/repo","kind":"non_git","displayName":"repo","createdAt":"now","updatedAt":"now","archivedAt":null})).unwrap();
        Self {
            workspaces: Arc::new(Mutex::new(vec![workspace])),
            projects: Arc::new(Mutex::new(vec![project])),
            failure: Arc::new(Mutex::new(false)),
        }
    }
}

#[derive(Debug)]
struct Subscription;
impl MutationSubscription for Subscription {}

impl ProjectRegistry for Registries {
    fn initialize(&self) -> Result<(), RegistryError> {
        Ok(())
    }
    fn exists_on_disk(&self) -> bool {
        false
    }
    fn list(&self) -> Result<Vec<PersistedProjectRecord>, RegistryError> {
        if *self.failure.lock().unwrap() {
            Err(RegistryError::Io)
        } else {
            Ok(self.projects.lock().unwrap().clone())
        }
    }
    fn get(&self, id: &str) -> Result<Option<PersistedProjectRecord>, RegistryError> {
        Ok(self
            .projects
            .lock()
            .unwrap()
            .iter()
            .find(|record| record.project_id == id)
            .cloned())
    }
    fn get_or_create_active_by_root(
        &self,
        _: &ActiveProjectInput,
    ) -> Result<PersistedProjectRecord, RegistryError> {
        Err(RegistryError::Io)
    }
    fn upsert(&self, _: &PersistedProjectRecord) -> Result<(), RegistryError> {
        Err(RegistryError::Io)
    }
    fn update(
        &self,
        _: &str,
        _: &dyn Fn(&PersistedProjectRecord) -> PersistedProjectRecord,
    ) -> Result<Option<PersistedProjectRecord>, RegistryError> {
        Err(RegistryError::Io)
    }
    fn archive(&self, _: &str, _: &str) -> Result<(), RegistryError> {
        Err(RegistryError::Io)
    }
    fn remove(&self, _: &str) -> Result<(), RegistryError> {
        Err(RegistryError::Io)
    }
    fn subscribe_to_mutations(
        &self,
        _: MutationListener<ProjectMutation>,
    ) -> Box<dyn MutationSubscription> {
        Box::new(Subscription)
    }
}

impl WorkspaceRegistry for Registries {
    fn initialize(&self) -> Result<(), RegistryError> {
        Ok(())
    }
    fn exists_on_disk(&self) -> bool {
        false
    }
    fn list(&self) -> Result<Vec<PersistedWorkspaceRecord>, RegistryError> {
        if *self.failure.lock().unwrap() {
            Err(RegistryError::Io)
        } else {
            Ok(self.workspaces.lock().unwrap().clone())
        }
    }
    fn get(&self, id: &str) -> Result<Option<PersistedWorkspaceRecord>, RegistryError> {
        Ok(self
            .workspaces
            .lock()
            .unwrap()
            .iter()
            .find(|record| record.workspace_id == id)
            .cloned())
    }
    fn upsert(
        &self,
        _: &PersistedWorkspaceRecord,
        _: WorkspaceMutationContext,
    ) -> Result<(), RegistryError> {
        Err(RegistryError::Io)
    }
    fn update(
        &self,
        _: &str,
        _: &dyn Fn(&PersistedWorkspaceRecord) -> PersistedWorkspaceRecord,
    ) -> Result<Option<PersistedWorkspaceRecord>, RegistryError> {
        Err(RegistryError::Io)
    }
    fn archive(&self, _: &str, _: &str, _: &WorkspaceArchiveContext) -> Result<(), RegistryError> {
        Err(RegistryError::Io)
    }
    fn remove(&self, _: &str) -> Result<(), RegistryError> {
        Err(RegistryError::Io)
    }
    fn subscribe_to_mutations(
        &self,
        _: MutationListener<WorkspaceMutation>,
    ) -> Box<dyn MutationSubscription> {
        Box::new(Subscription)
    }
    fn block_all_mutations_until_restart(&self) -> Result<(), RegistryError> {
        Err(RegistryError::Io)
    }
}

#[derive(Debug, Default)]
pub(crate) struct Calls {
    pub(crate) launches: Vec<Launch>,
    pub(crate) inputs: Vec<String>,
    pub(crate) killed: usize,
    pub(crate) exited: bool,
    pub(crate) failure: bool,
    pub(crate) send_failure: bool,
    pub(crate) title: Option<String>,
    pub(crate) observation: Option<Observation>,
    pub(crate) observe_error: Option<Error>,
    /// Records passed to `remember`, newest last.
    pub(crate) remembered: Records,
    /// Processes released to a terminal host; `None` when release kills, as in the daemon.
    pub(crate) released: Option<usize>,
    /// Records of processes an earlier daemon left behind.
    pub(crate) adoptable: Records,
}

/// Terminal records; they hold activity tokens, so `Debug` leaves them out.
#[derive(Default)]
pub(crate) struct Records(pub(crate) Vec<String>);

impl std::fmt::Debug for Records {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "Records({})", self.0.len())
    }
}

#[derive(Debug)]
struct MockRuntime(Arc<Mutex<Calls>>);

impl Runtime for MockRuntime {
    fn directory(&self, path: &str) -> Result<String, Error> {
        if path.starts_with('/') {
            Ok(path.to_owned())
        } else {
            Err(Error::Invalid)
        }
    }
    fn spawn(&self, launch: &Launch) -> Result<Box<dyn Process>, Error> {
        let mut calls = self.0.lock().unwrap();
        if calls.failure {
            return Err(Error::Io);
        }
        calls.launches.push(launch.clone());
        Ok(Box::new(MockProcess(self.0.clone())))
    }
    fn adopt(&self) -> Vec<Adopted> {
        let records = std::mem::take(&mut self.0.lock().unwrap().adoptable.0);
        records
            .into_iter()
            .map(|record| Adopted {
                record,
                process: Box::new(MockProcess(self.0.clone())),
            })
            .collect()
    }
}

#[derive(Debug)]
struct MockProcess(Arc<Mutex<Calls>>);
impl Process for MockProcess {
    fn title(&self) -> Option<String> {
        Some(
            self.0
                .lock()
                .unwrap()
                .title
                .clone()
                .unwrap_or_else(|| "shell title".to_owned()),
        )
    }
    fn exited(&mut self) -> Result<bool, Error> {
        Ok(self.0.lock().unwrap().exited)
    }
    fn send(&mut self, input: &Input) -> Result<(), Error> {
        let mut calls = self.0.lock().unwrap();
        if calls.send_failure {
            return Err(Error::Io);
        }
        calls.inputs.push(format!("{input:?}"));
        Ok(())
    }
    fn observe(
        &mut self,
        revision: Option<u64>,
        _: Option<&Restore>,
    ) -> Result<Observation, Error> {
        let calls = self.0.lock().unwrap();
        if let Some(error) = &calls.observe_error {
            return Err(error.clone());
        }
        if let Some(observation) = &calls.observation {
            let mut observation = observation.clone();
            if revision == Some(observation.revision) {
                observation.frames.clear();
            }
            return Ok(observation);
        }
        Ok(Observation {
            revision: 1,
            size: Size::default(),
            frames: vec![],
            exited: false,
        })
    }
    fn capture(&self) -> Result<Vec<String>, Error> {
        Ok(vec![
            "first".to_owned(),
            "second".to_owned(),
            "last".to_owned(),
        ])
    }
    fn kill(&mut self) -> Result<(), Error> {
        let mut calls = self.0.lock().unwrap();
        if calls.failure {
            return Err(Error::Io);
        }
        calls.killed += 1;
        Ok(())
    }
    fn remember(&mut self, record: &str) -> Result<(), Error> {
        self.0.lock().unwrap().remembered.0.push(record.to_owned());
        Ok(())
    }
    fn release(&mut self) -> Result<(), Error> {
        let mut calls = self.0.lock().unwrap();
        let Some(released) = calls.released.as_mut() else {
            drop(calls);
            return self.kill();
        };
        *released += 1;
        Ok(())
    }
}

pub(crate) fn fixture() -> (Terminals, Registries, Arc<Mutex<Calls>>) {
    let registry = Registries::default();
    let calls = Arc::new(Mutex::new(Calls::default()));
    let service = Terminals::new(
        Box::new(registry.clone()),
        Box::new(registry.clone()),
        Box::new(MockRuntime(calls.clone())),
    );
    (service, registry, calls)
}

pub(crate) fn request() -> CreateRequest {
    serde_json::from_value(
        json!({"cwd":"/repo/sub","command":"shell","args":["literal; argument"]}),
    )
    .unwrap()
}
