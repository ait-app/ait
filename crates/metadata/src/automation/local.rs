//! Local process adapters.
//!
//! Local `ait.json` setup and script process runtime.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::fmt::Write as _;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::net::TcpListener;
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::thread;
use std::time::{Duration, Instant};

use domain::workspace::provisioning::project_config_json;
use model::storage::project::ProjectConfigStore;
use serde_json::Value;

use crate::automation::ports::{
    AutomationEvent, AutomationEventSink, ScriptRunCompletion, ScriptRunOutcome, ScriptRunSnapshot,
    ScriptRunTarget, ScriptSnapshot, ScriptType, SetupCommandSnapshot, SetupLifecycle,
    SetupSnapshot, TeardownJob, WorkspaceAutomationError, WorkspaceAutomationRuntime,
    WorkspacePlacement,
};

use runs::{OutputBuffer, ScriptRun};

const CONFIG_BYTES: usize = 1024 * 1024;
const OUTPUT_BYTES: usize = 64 * 1024;
const CAPTURE_BYTES: u64 = 8 * 1024 * 1024;
const SETUP_TIMEOUT: Duration = Duration::from_mins(30);
const POLL_INTERVAL: Duration = Duration::from_millis(25);
/// Exit polling interval for script runs; it bounds how late a run waiter is released.
const SCRIPT_EXIT_POLL: Duration = Duration::from_millis(100);
const TRUNCATION_MARKER: &[u8] = b"\n... setup output truncated ...\n";

/// Process-backed workspace setup and script adapter.
#[derive(Debug, Clone)]
pub struct LocalWorkspaceAutomation {
    inner: Arc<Inner>,
}

impl LocalWorkspaceAutomation {
    /// Run scripts and setup from the project configuration located through `config_store`.
    /// Returns an idle runtime; configuration is read on demand without caching.
    #[must_use]
    pub fn new(config_store: Arc<dyn ProjectConfigStore>) -> Self {
        Self {
            inner: Arc::new(Inner::new(config_store)),
        }
    }

    /// Notify `changes` whenever managed Workspace setup or script activity starts or ends.
    #[must_use]
    pub fn with_activity_changes(self, changes: model::changes::Changes) -> Self {
        *lock(&self.inner.activity_changes) = Some(changes);
        self
    }

    /// Return the Workspace IDs that currently have an active setup run or running script.
    ///
    /// Refreshes tracked child processes before reporting so recently exited scripts do not
    /// keep a Workspace marked busy.
    #[must_use]
    pub fn active_workspace_ids(&self) -> BTreeSet<String> {
        let mut exited = false;
        let active = {
            let mut state = lock(&self.inner.state);
            let mut active = state.setup_running.iter().cloned().collect::<BTreeSet<_>>();
            for ((workspace_id, _), process) in &mut state.scripts {
                let was_running = process.child.is_some();
                if was_running && let Err(error) = refresh_process(process) {
                    tracing::warn!(%error, "could not inspect Workspace script status");
                }
                if process.child.is_some() {
                    active.insert(workspace_id.clone());
                } else if was_running {
                    exited = true;
                }
            }
            active
        };
        if exited {
            self.inner.notify_activity();
        }
        active
    }

    fn read_config(
        &self,
        workspace: &WorkspacePlacement,
    ) -> Result<AutomationConfig, WorkspaceAutomationError> {
        read_config(self.inner.config_store.as_ref(), Path::new(&workspace.cwd))
    }

    /// Read the `phase` commands of every checkout that runs the worktree lifecycle of
    /// `workspace`: the members of a super workspace in order, otherwise the Workspace itself.
    ///
    /// A checkout whose configuration cannot be read is left out, and the first such error is
    /// returned beside the others. Neither phase can be repeated for a checkout later: teardown
    /// is followed by its removal, and no request runs setup again for a trusted Workspace. So
    /// one unreadable configuration costs that checkout alone its turn.
    fn lifecycle_steps(
        &self,
        workspace: &WorkspacePlacement,
        phase: Phase,
    ) -> (Vec<LifecycleStep>, Option<WorkspaceAutomationError>) {
        let checkouts = if workspace.members.is_empty() {
            std::slice::from_ref(workspace)
        } else {
            workspace.members.as_slice()
        };
        let mut unreadable = None;
        let mut steps = Vec::with_capacity(checkouts.len());
        for checkout in checkouts {
            match self.read_config(checkout) {
                Ok(config) => steps.push(LifecycleStep {
                    checkout: checkout.clone(),
                    commands: match phase {
                        Phase::Setup => config.setup,
                        Phase::Teardown => config.teardown,
                    },
                }),
                Err(error) => {
                    unreadable.get_or_insert(error);
                }
            }
        }
        (steps, unreadable)
    }
}

/// Lifecycle commands of one checkout, run in its directory with its variables.
#[derive(Debug)]
struct LifecycleStep {
    checkout: WorkspacePlacement,
    commands: Vec<String>,
}

struct Inner {
    config_store: Arc<dyn ProjectConfigStore>,
    state: Mutex<State>,
    sequence: AtomicU64,
    event_sink: Mutex<Option<AutomationEventSink>>,
    activity_changes: Mutex<Option<model::changes::Changes>>,
}

impl Inner {
    fn new(config_store: Arc<dyn ProjectConfigStore>) -> Self {
        Self {
            config_store,
            state: Mutex::default(),
            sequence: AtomicU64::default(),
            event_sink: Mutex::default(),
            activity_changes: Mutex::default(),
        }
    }

    fn notify_activity(&self) {
        if let Some(changes) = lock(&self.activity_changes).clone() {
            changes.notify();
        }
    }
}

impl std::fmt::Debug for Inner {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Inner").finish_non_exhaustive()
    }
}

#[derive(Debug, Default)]
struct State {
    scripts: HashMap<(String, String), ScriptProcess>,
    /// Finished runs replaced by a newer run of the same script, per Workspace.
    runs: HashMap<String, VecDeque<ScriptRun>>,
    setups: HashMap<String, SetupSnapshot>,
    setup_revision: u64,
    setup_running: HashSet<String>,
    setup_cancelled: HashSet<String>,
    setup_cleanup: HashMap<String, Child>,
    workspace_ports: HashMap<String, u16>,
}

impl State {
    fn store_setup(&mut self, workspace_id: String, mut snapshot: SetupSnapshot) {
        self.setup_revision = self.setup_revision.saturating_add(1);
        snapshot.revision = self.setup_revision;
        self.setups.insert(workspace_id, snapshot);
    }
}

#[derive(Debug)]
struct ScriptProcess {
    kind: ScriptType,
    hostname: String,
    port: Option<u16>,
    terminal_id: String,
    child: Option<Child>,
    accepts_args: bool,
    run: ScriptRun,
}

#[derive(Debug, Clone)]
struct ScriptConfig {
    command: String,
    kind: ScriptType,
    port: Option<u16>,
    accepts_args: bool,
}

#[derive(Debug, Default)]
struct AutomationConfig {
    setup: Vec<String>,
    teardown: Vec<String>,
    scripts: BTreeMap<String, ScriptConfig>,
}

impl Drop for Inner {
    fn drop(&mut self) {
        let state = self
            .state
            .get_mut()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for process in state.scripts.values_mut() {
            if let Some(child) = process.child.as_mut() {
                let _ = terminate_child(child);
            }
        }
        for child in state.setup_cleanup.values_mut() {
            let _ = terminate_child(child);
        }
    }
}

impl WorkspaceAutomationRuntime for LocalWorkspaceAutomation {
    fn set_event_sink(&mut self, sink: AutomationEventSink) {
        *lock(&self.inner.event_sink) = Some(sink);
    }

    fn close_workspaces(&self, workspace_ids: &[String]) -> Result<(), WorkspaceAutomationError> {
        retirement::close(&self.inner, workspace_ids)
    }

    fn list_scripts(
        &self,
        workspace: &WorkspacePlacement,
    ) -> Result<Vec<ScriptSnapshot>, WorkspaceAutomationError> {
        let config = self.read_config(workspace)?;
        let mut state = lock(&self.inner.state);
        let exited = refresh_workspace_processes(&mut state, &workspace.workspace_id)?;
        let mut snapshots = Vec::with_capacity(config.scripts.len());
        for (name, configured) in &config.scripts {
            let key = (workspace.workspace_id.clone(), name.clone());
            snapshots.push(match state.scripts.get(&key) {
                Some(process) => ScriptSnapshot {
                    accepts_args: configured.accepts_args,
                    ..process.snapshot(name)
                },
                None => configured.snapshot(name),
            });
        }
        for ((workspace_id, name), process) in &state.scripts {
            if workspace_id == &workspace.workspace_id && !config.scripts.contains_key(name) {
                snapshots.push(process.snapshot(name));
            }
        }
        snapshots.sort_by(|left, right| {
            left.name
                .to_lowercase()
                .cmp(&right.name.to_lowercase())
                .then_with(|| left.name.cmp(&right.name))
        });
        drop(state);
        if exited {
            self.inner.notify_activity();
            if let Some(sink) = lock(&self.inner.event_sink).clone() {
                sink(AutomationEvent::Scripts {
                    workspace_id: workspace.workspace_id.clone(),
                    scripts: snapshots.clone(),
                });
            }
        }
        Ok(snapshots)
    }

    fn start_script(
        &self,
        workspace: &WorkspacePlacement,
        script_name: &str,
        args: &[String],
    ) -> Result<ScriptSnapshot, WorkspaceAutomationError> {
        let config = self.read_config(workspace)?;
        let configured = config
            .scripts
            .get(script_name)
            .ok_or_else(|| WorkspaceAutomationError::UnknownScript(script_name.to_owned()))?;
        if !args.is_empty() && !configured.accepts_args {
            return Err(WorkspaceAutomationError::InvalidArguments(format!(
                "Script '{script_name}' does not accept arguments; set \"acceptsArgs\": true in ait.json"
            )));
        }
        runs::validate_args(args)?;
        let evidence = runs::checkout_evidence(&workspace.cwd);
        let key = (workspace.workspace_id.clone(), script_name.to_owned());
        let mut state = lock(&self.inner.state);
        if let Some(process) = state.scripts.get_mut(&key) {
            refresh_process(process)?;
            if process.child.is_some() {
                return Err(WorkspaceAutomationError::AlreadyRunning(
                    script_name.to_owned(),
                ));
            }
        }
        let workspace_port = workspace_port(&mut state, &workspace.workspace_id)?;
        let exposed_port = match configured.kind {
            ScriptType::Script => None,
            ScriptType::Service => Some(configured.port.unwrap_or(workspace_port)),
        };
        let terminal_id = format!(
            "terminal-{}-{}",
            std::process::id(),
            self.inner.sequence.fetch_add(1, Ordering::Relaxed)
        );
        let output = Arc::new(Mutex::new(OutputBuffer::default()));
        let child = spawn_script(workspace, configured, script_name, args, workspace_port)
            .and_then(|(mut child, reader)| {
                match runs::capture_output(reader, output.clone(), script_name) {
                    Ok(()) => Ok(child),
                    Err(error) => {
                        let _ = terminate_child(&mut child);
                        Err(script_io(script_name, &error))
                    }
                }
            })?;
        let process = ScriptProcess {
            kind: configured.kind,
            hostname: script_name.to_owned(),
            port: exposed_port,
            terminal_id,
            child: Some(child),
            accepts_args: configured.accepts_args,
            run: ScriptRun::start(script_name, args, evidence, output),
        };
        let snapshot = process.snapshot(script_name);
        let run_id = process.run.id().to_owned();
        if let Some(previous) = state.scripts.insert(key, process) {
            runs::retain(&mut state.runs, &workspace.workspace_id, previous.run);
        }
        drop(state);
        self.inner.notify_activity();
        let inner = Arc::downgrade(&self.inner);
        let workspace = workspace.clone();
        let name = script_name.to_owned();
        if let Err(error) = thread::Builder::new()
            .name(format!("workspace-script-{}", workspace.workspace_id))
            .spawn(move || monitor_script(&inner, &workspace, &name, &run_id, SCRIPT_EXIT_POLL))
        {
            tracing::warn!(%error, "could not observe Workspace script exit");
        }
        Ok(snapshot)
    }

    fn stop_script(
        &self,
        workspace: &WorkspacePlacement,
        script_name: &str,
    ) -> Result<ScriptSnapshot, WorkspaceAutomationError> {
        let key = (workspace.workspace_id.clone(), script_name.to_owned());
        let mut state = lock(&self.inner.state);
        let process = state
            .scripts
            .get_mut(&key)
            .ok_or_else(|| WorkspaceAutomationError::NotRunning(script_name.to_owned()))?;
        refresh_process(process)?;
        let Some(child) = process.child.as_mut() else {
            return Err(WorkspaceAutomationError::NotRunning(script_name.to_owned()));
        };
        let status = terminate_child(child).map_err(|error| {
            WorkspaceAutomationError::Io(format!("Failed to reap script '{script_name}': {error}"))
        })?;
        process.child = None;
        process.run.finish(status.code(), ScriptRunOutcome::Stopped);
        let snapshot = process.snapshot(script_name);
        drop(state);
        self.inner.notify_activity();
        Ok(snapshot)
    }

    fn script_run(
        &self,
        workspace_id: &str,
        target: ScriptRunTarget<'_>,
    ) -> Result<ScriptRunSnapshot, WorkspaceAutomationError> {
        let mut state = lock(&self.inner.state);
        if let Some(process) = current_run(&mut state, workspace_id, target) {
            refresh_process(process)?;
            return Ok(process.run.snapshot());
        }
        retained_run(&state, workspace_id, target)
            .map(ScriptRun::snapshot)
            .ok_or_else(|| unknown_run(target))
    }

    fn script_run_completion(
        &self,
        workspace_id: &str,
        run_id: &str,
    ) -> Result<ScriptRunCompletion, WorkspaceAutomationError> {
        let target = ScriptRunTarget::Run(run_id);
        let mut state = lock(&self.inner.state);
        if let Some(process) = current_run(&mut state, workspace_id, target) {
            return Ok(process.run.completion());
        }
        retained_run(&state, workspace_id, target)
            .map(ScriptRun::completion)
            .ok_or_else(|| unknown_run(target))
    }

    fn prepare_teardown(
        &self,
        workspace: &WorkspacePlacement,
    ) -> Result<Option<TeardownJob>, WorkspaceAutomationError> {
        let (steps, unreadable) = self.lifecycle_steps(workspace, Phase::Teardown);
        if steps.iter().all(|step| step.commands.is_empty()) {
            return unreadable.map_or(Ok(None), Err);
        }
        let port = workspace_port(&mut lock(&self.inner.state), &workspace.workspace_id)?;
        let inner = Arc::downgrade(&self.inner);
        let workspace_id = workspace.workspace_id.clone();
        Ok(Some(TeardownJob::new(move || {
            let ran = run_teardown(&inner, &workspace_id, &steps, port);
            let Some(unreadable) = unreadable else {
                return ran;
            };
            // One error is returned; the other is kept in the log.
            if let Err(error) = ran {
                tracing::warn!(%error, workspace_id, "a member teardown failed");
            }
            Err(unreadable)
        })))
    }

    fn start_setup(
        &self,
        workspace: &WorkspacePlacement,
    ) -> Result<bool, WorkspaceAutomationError> {
        let (steps, unreadable) = self.lifecycle_steps(workspace, Phase::Setup);
        // With nothing left to run, the configuration error is the whole outcome. Otherwise
        // the other checkouts run and the attempt then ends as failed with that error.
        let unreadable = match unreadable {
            Some(error) if steps.iter().all(|step| step.commands.is_empty()) => {
                lock(&self.inner.state).store_setup(
                    workspace.workspace_id.clone(),
                    failed_setup(workspace, error.to_string()),
                );
                publish_setup_snapshot(&self.inner, workspace);
                return Err(error);
            }
            unreadable => unreadable.map(|error| error.to_string()),
        };
        let mut state = lock(&self.inner.state);
        if state.setup_cleanup.contains_key(&workspace.workspace_id) {
            return Err(WorkspaceAutomationError::Io(
                "Previous setup cleanup is still pending".to_owned(),
            ));
        }
        if !state.setup_running.insert(workspace.workspace_id.clone()) {
            return Ok(false);
        }
        state.setup_cancelled.remove(&workspace.workspace_id);
        let port = match workspace_port(&mut state, &workspace.workspace_id) {
            Ok(port) => port,
            Err(error) => {
                state.setup_running.remove(&workspace.workspace_id);
                state.store_setup(
                    workspace.workspace_id.clone(),
                    failed_setup(workspace, error.to_string()),
                );
                drop(state);
                publish_setup_snapshot(&self.inner, workspace);
                return Err(error);
            }
        };
        state.store_setup(
            workspace.workspace_id.clone(),
            setup_snapshot(workspace, SetupLifecycle::Running),
        );
        drop(state);
        publish_setup_snapshot(&self.inner, workspace);

        let inner = Arc::downgrade(&self.inner);
        let placement = workspace.clone();
        if let Err(error) = thread::Builder::new()
            .name(format!("workspace-setup-{}", workspace.workspace_id))
            .spawn(move || run_setup(&inner, &placement, steps, port, unreadable))
        {
            let message = format!("Failed to start workspace setup: {error}");
            let mut state = lock(&self.inner.state);
            state.setup_running.remove(&workspace.workspace_id);
            state.store_setup(
                workspace.workspace_id.clone(),
                failed_setup(workspace, message.clone()),
            );
            drop(state);
            publish_setup_snapshot(&self.inner, workspace);
            return Err(WorkspaceAutomationError::Io(message));
        }
        Ok(true)
    }

    fn setup_snapshot(&self, workspace_id: &str) -> Option<SetupSnapshot> {
        lock(&self.inner.state).setups.get(workspace_id).cloned()
    }
}

impl ScriptConfig {
    fn snapshot(&self, name: &str) -> ScriptSnapshot {
        ScriptSnapshot {
            name: name.to_owned(),
            kind: self.kind,
            hostname: name.to_owned(),
            port: self.port,
            running: false,
            exit_code: None,
            terminal_id: None,
            run_id: None,
            accepts_args: self.accepts_args,
        }
    }
}

impl ScriptProcess {
    fn snapshot(&self, name: &str) -> ScriptSnapshot {
        ScriptSnapshot {
            name: name.to_owned(),
            kind: self.kind,
            hostname: self.hostname.clone(),
            port: self.port,
            running: self.child.is_some(),
            exit_code: self.run.exit_code(),
            terminal_id: Some(self.terminal_id.clone()),
            run_id: Some(self.run.id().to_owned()),
            accepts_args: self.accepts_args,
        }
    }
}

/// Find the current process entry holding `target` in `workspace_id`.
fn current_run<'a>(
    state: &'a mut State,
    workspace_id: &str,
    target: ScriptRunTarget<'_>,
) -> Option<&'a mut ScriptProcess> {
    match target {
        ScriptRunTarget::LatestOf(name) => state
            .scripts
            .get_mut(&(workspace_id.to_owned(), name.to_owned())),
        ScriptRunTarget::Run(run_id) => {
            state
                .scripts
                .iter_mut()
                .find_map(|((workspace, _), process)| {
                    (workspace == workspace_id && process.run.id() == run_id).then_some(process)
                })
        }
    }
}

/// Find a finished run replaced by a newer run; the latest run of a script is never here.
fn retained_run<'a>(
    state: &'a State,
    workspace_id: &str,
    target: ScriptRunTarget<'_>,
) -> Option<&'a ScriptRun> {
    let ScriptRunTarget::Run(run_id) = target else {
        return None;
    };
    state
        .runs
        .get(workspace_id)?
        .iter()
        .find(|run| run.id() == run_id)
}

fn unknown_run(target: ScriptRunTarget<'_>) -> WorkspaceAutomationError {
    WorkspaceAutomationError::UnknownRun(match target {
        ScriptRunTarget::Run(run_id) => run_id.to_owned(),
        ScriptRunTarget::LatestOf(name) => format!("latest run of '{name}'"),
    })
}

fn read_config(
    config_store: &dyn ProjectConfigStore,
    root: &Path,
) -> Result<AutomationConfig, WorkspaceAutomationError> {
    let path = config_store
        .config_path(root)
        .map_err(|error| config_error(root, &error))?;
    let metadata = match path.symlink_metadata() {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(AutomationConfig::default());
        }
        Err(error) => return Err(config_error(&path, &error)),
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(WorkspaceAutomationError::InvalidConfig(format!(
            "Failed to parse ait.json at {}: expected a regular file",
            path.display()
        )));
    }
    let mut bytes = Vec::new();
    File::open(&path)
        .and_then(|file| file.take((CONFIG_BYTES + 1) as u64).read_to_end(&mut bytes))
        .map_err(|error| config_error(&path, &error))?;
    if bytes.len() > CONFIG_BYTES {
        return Err(WorkspaceAutomationError::InvalidConfig(format!(
            "Failed to parse ait.json at {}: file exceeds {CONFIG_BYTES} bytes",
            path.display()
        )));
    }
    let value: Value = serde_json::from_slice(project_config_json(&bytes))
        .map_err(|error| config_error(&path, &error))?;
    let object = value.as_object().ok_or_else(|| {
        WorkspaceAutomationError::InvalidConfig(format!(
            "Failed to parse ait.json at {}: expected an object",
            path.display()
        ))
    })?;
    Ok(AutomationConfig {
        setup: parse_lifecycle(object.get("worktree"), "setup"),
        teardown: parse_lifecycle(object.get("worktree"), "teardown"),
        scripts: parse_scripts(object.get("scripts")),
    })
}

/// Read a `worktree` lifecycle entry: one command string or an array of command strings.
fn parse_lifecycle(worktree: Option<&Value>, key: &str) -> Vec<String> {
    let Some(commands) = worktree
        .and_then(Value::as_object)
        .and_then(|worktree| worktree.get(key))
    else {
        return Vec::new();
    };
    match commands {
        Value::String(command) => nonempty(command).into_iter().collect(),
        Value::Array(commands) => commands
            .iter()
            .filter_map(Value::as_str)
            .filter_map(nonempty)
            .collect(),
        _ => Vec::new(),
    }
}

fn parse_scripts(scripts: Option<&Value>) -> BTreeMap<String, ScriptConfig> {
    scripts
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .filter_map(|(name, value)| {
            let object = value.as_object()?;
            let command = nonempty(object.get("command")?.as_str()?)?;
            let kind = if object.get("type").and_then(Value::as_str) == Some("service") {
                ScriptType::Service
            } else {
                ScriptType::Script
            };
            let port = (kind == ScriptType::Service)
                .then(|| object.get("port").and_then(Value::as_u64))
                .flatten()
                .and_then(|port| u16::try_from(port).ok())
                .filter(|port| *port != 0);
            let accepts_args = object.get("acceptsArgs").and_then(Value::as_bool) == Some(true);
            Some((
                name.clone(),
                ScriptConfig {
                    command,
                    kind,
                    port,
                    accepts_args,
                },
            ))
        })
        .collect()
}

fn nonempty(value: &str) -> Option<String> {
    let value = value.trim();
    (!value.is_empty()).then(|| value.to_owned())
}

fn config_error(path: &Path, error: &impl std::fmt::Display) -> WorkspaceAutomationError {
    WorkspaceAutomationError::InvalidConfig(format!(
        "Failed to parse ait.json at {}: {error}",
        path.display()
    ))
}

fn refresh_workspace_processes(
    state: &mut State,
    workspace_id: &str,
) -> Result<bool, WorkspaceAutomationError> {
    let mut exited = false;
    for ((entry_workspace_id, _), process) in &mut state.scripts {
        if entry_workspace_id == workspace_id {
            let was_running = process.child.is_some();
            refresh_process(process)?;
            exited |= was_running && process.child.is_none();
        }
    }
    Ok(exited)
}

fn refresh_process(process: &mut ScriptProcess) -> Result<(), WorkspaceAutomationError> {
    let Some(child) = process.child.as_mut() else {
        return Ok(());
    };
    let status = child.try_wait().map_err(|error| {
        WorkspaceAutomationError::Io(format!("Failed to inspect script process: {error}"))
    })?;
    if let Some(status) = status {
        process.child = None;
        let outcome = if status.success() {
            ScriptRunOutcome::Succeeded
        } else {
            ScriptRunOutcome::Failed
        };
        process.run.finish(status.code(), outcome);
    }
    Ok(())
}

/// Poll one run until it exits, then publish the Workspace's script state when observed.
/// Returns early when the runtime is dropped or the entry has moved on to another run.
fn monitor_script(
    inner: &Weak<Inner>,
    workspace: &WorkspacePlacement,
    name: &str,
    run_id: &str,
    interval: Duration,
) {
    loop {
        thread::sleep(interval);
        let Some(inner) = inner.upgrade() else {
            return;
        };
        let mut state = lock(&inner.state);
        let Some(process) = state
            .scripts
            .get_mut(&(workspace.workspace_id.clone(), name.to_owned()))
        else {
            return;
        };
        if process.child.is_none() || process.run.id() != run_id {
            return;
        }
        if let Err(error) = refresh_process(process) {
            tracing::warn!(%error, "could not inspect Workspace script exit");
            continue;
        }
        if process.child.is_some() {
            continue;
        }
        drop(state);
        inner.notify_activity();
        let Some(sink) = lock(&inner.event_sink).clone() else {
            return;
        };
        let runtime = LocalWorkspaceAutomation {
            inner: inner.clone(),
        };
        if let Ok(scripts) = runtime.list_scripts(workspace) {
            sink(AutomationEvent::Scripts {
                workspace_id: workspace.workspace_id.clone(),
                scripts,
            });
        }
        return;
    }
}

fn workspace_port(state: &mut State, workspace_id: &str) -> Result<u16, WorkspaceAutomationError> {
    if let Some(port) = state.workspace_ports.get(workspace_id) {
        return Ok(*port);
    }
    let port = TcpListener::bind(("127.0.0.1", 0))
        .and_then(|listener| listener.local_addr())
        .map_err(|error| {
            WorkspaceAutomationError::Io(format!("Failed to allocate workspace port: {error}"))
        })?
        .port();
    state.workspace_ports.insert(workspace_id.to_owned(), port);
    Ok(port)
}

/// Spawn one configured script with combined stdout and stderr connected to a pipe.
///
/// # Errors
/// Returns refused arguments, pipe or spawn failures.
fn spawn_script(
    workspace: &WorkspacePlacement,
    configured: &ScriptConfig,
    script_name: &str,
    args: &[String],
    port: u16,
) -> Result<(Child, std::io::PipeReader), WorkspaceAutomationError> {
    let (reader, writer) = std::io::pipe().map_err(|error| script_io(script_name, &error))?;
    let stderr = writer
        .try_clone()
        .map_err(|error| script_io(script_name, &error))?;
    let mut command = script_command(&configured.command, script_name, args);
    configure_command(&mut command, workspace, port);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::from(writer))
        .stderr(Stdio::from(stderr));
    configure_process_group(&mut command);
    let child = command
        .spawn()
        .map_err(|error| script_io(script_name, &error))?;
    // The pipe reaches end-of-file only after this process drops its copies of the writer.
    drop(command);
    Ok((child, reader))
}

fn script_io(script_name: &str, error: &std::io::Error) -> WorkspaceAutomationError {
    WorkspaceAutomationError::Io(format!("Failed to start script '{script_name}': {error}"))
}

/// Build the shell invocation of a configured script.
///
/// Caller arguments become the positional parameters `$1`, `$2`, ... (`"$@"`) of the POSIX
/// shell, with `$0` set to the script name; they are never parsed as shell code. Platforms
/// without a POSIX shell refuse arguments in [`runs::validate_args`].
fn script_command(script: &str, script_name: &str, args: &[String]) -> Command {
    let mut command = shell_command(script);
    if cfg!(unix) {
        command.arg(script_name).args(args);
    }
    command
}

fn shell_command(script: &str) -> Command {
    #[cfg(unix)]
    {
        let mut command = Command::new("/bin/sh");
        command.args(["-lc", script]);
        command
    }
    #[cfg(windows)]
    {
        let mut command = Command::new("cmd");
        command.args(["/D", "/S", "/C", script]);
        command
    }
}

/// Workspace variables exported to setup, teardown and script commands.
///
/// Each value is exported under its `AIT_` name and its legacy `PASEO_` name.
// COMPAT(0.5.0): scripts moved to ait.json may still reference the old variables.
const PLACEMENT_VARIABLES: [(&str, &str); 5] = [
    ("AIT_SOURCE_CHECKOUT_PATH", "PASEO_SOURCE_CHECKOUT_PATH"),
    ("AIT_ROOT_PATH", "PASEO_ROOT_PATH"),
    ("AIT_WORKTREE_PATH", "PASEO_WORKTREE_PATH"),
    ("AIT_BRANCH_NAME", "PASEO_BRANCH_NAME"),
    ("AIT_WORKTREE_PORT", "PASEO_WORKTREE_PORT"),
];

fn configure_command(command: &mut Command, workspace: &WorkspacePlacement, port: u16) {
    let port = port.to_string();
    let values = [
        workspace.repo_root.as_str(),
        workspace.repo_root.as_str(),
        workspace.worktree_path.as_str(),
        workspace.branch_name.as_str(),
        port.as_str(),
    ];
    command.current_dir(&workspace.cwd);
    for ((name, legacy), value) in PLACEMENT_VARIABLES.into_iter().zip(values) {
        command.env(name, value).env(legacy, value);
    }
}

fn configure_process_group(command: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
}

fn setup_snapshot(workspace: &WorkspacePlacement, lifecycle: SetupLifecycle) -> SetupSnapshot {
    SetupSnapshot {
        revision: 0,
        lifecycle,
        worktree_path: workspace.worktree_path.clone(),
        branch_name: workspace.branch_name.clone(),
        log: String::new(),
        commands: Vec::new(),
        truncated: false,
        error: None,
    }
}

fn failed_setup(workspace: &WorkspacePlacement, error: String) -> SetupSnapshot {
    SetupSnapshot {
        lifecycle: SetupLifecycle::Failed,
        error: Some(error),
        ..setup_snapshot(workspace, SetupLifecycle::Failed)
    }
}

/// Run the setup commands of each checkout in order, numbering them across checkouts.
///
/// A checkout stops at its first failed command and the next checkout still runs, so one
/// member of a super workspace cannot keep the others from being set up. The first failure
/// is the one reported. A cancelled setup stops altogether.
///
/// `unreadable` is the configuration error of a checkout that was left out of `steps`: the
/// others still run, and the attempt ends as failed with that error.
fn run_setup(
    inner: &Weak<Inner>,
    workspace: &WorkspacePlacement,
    steps: Vec<LifecycleStep>,
    port: u16,
    unreadable: Option<String>,
) {
    let total = steps.iter().map(|step| step.commands.len()).sum::<usize>();
    let mut snapshots = Vec::with_capacity(total);
    let mut rendered = String::new();
    let mut truncated = false;
    let mut failure = unreadable;
    let mut index = 0_usize;
    'checkouts: for step in steps {
        for command in step.commands {
            index += 1;
            snapshots.push(SetupCommandSnapshot {
                index,
                command: command.clone(),
                cwd: step.checkout.cwd.clone(),
                log: String::new(),
                running: true,
                exit_code: None,
                duration_ms: None,
            });
            publish_setup(
                inner,
                workspace,
                SetupProgress {
                    lifecycle: SetupLifecycle::Running,
                    log: &rendered,
                    commands: &snapshots,
                    truncated,
                    error: None,
                },
            );
            let started = Instant::now();
            match run_setup_command(inner, &step.checkout, &command, port, Phase::Setup) {
                Ok((status, output, output_truncated)) => {
                    let duration = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
                    let snapshot = snapshots.last_mut().expect("setup command was appended");
                    snapshot.running = false;
                    snapshot.exit_code = status.code();
                    snapshot.duration_ms = Some(duration);
                    snapshot.log.clone_from(&output);
                    truncated |= output_truncated;
                    let _ = writeln!(rendered, "==> [{index}/{total}] {command}");
                    rendered.push_str(&output);
                    if !output.ends_with('\n') && !output.is_empty() {
                        rendered.push('\n');
                    }
                    if !status.success() {
                        failure.get_or_insert_with(|| {
                            format!(
                                "Setup command {index} failed{}",
                                status.code().map_or_else(String::new, |code| format!(
                                    " with exit code {code}"
                                ))
                            )
                        });
                        break;
                    }
                }
                Err(error) => {
                    let duration = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
                    let snapshot = snapshots.last_mut().expect("setup command was appended");
                    snapshot.running = false;
                    snapshot.duration_ms = Some(duration);
                    failure.get_or_insert_with(|| error.to_string());
                    if retirement::cancelled(inner, &workspace.workspace_id) {
                        break 'checkouts;
                    }
                    break;
                }
            }
        }
    }
    let lifecycle = if failure.is_some() {
        SetupLifecycle::Failed
    } else {
        SetupLifecycle::Completed
    };
    publish_setup(
        inner,
        workspace,
        SetupProgress {
            lifecycle,
            log: &rendered,
            commands: &snapshots,
            truncated,
            error: failure,
        },
    );
}

#[derive(Debug)]
struct SetupProgress<'a> {
    lifecycle: SetupLifecycle,
    log: &'a str,
    commands: &'a [SetupCommandSnapshot],
    truncated: bool,
    error: Option<String>,
}

fn publish_setup(inner: &Weak<Inner>, workspace: &WorkspacePlacement, progress: SetupProgress<'_>) {
    let Some(inner) = inner.upgrade() else {
        return;
    };
    {
        let mut state = lock(&inner.state);
        // Whoever reads the final snapshot can start the next setup.
        if progress.lifecycle != SetupLifecycle::Running {
            state.setup_running.remove(&workspace.workspace_id);
        }
        state.store_setup(
            workspace.workspace_id.clone(),
            SetupSnapshot {
                revision: 0,
                lifecycle: progress.lifecycle,
                worktree_path: workspace.worktree_path.clone(),
                branch_name: workspace.branch_name.clone(),
                log: progress.log.to_owned(),
                commands: progress.commands.to_vec(),
                truncated: progress.truncated,
                error: progress.error,
            },
        );
    }
    publish_setup_snapshot(&inner, workspace);
}

fn publish_setup_snapshot(inner: &Inner, workspace: &WorkspacePlacement) {
    inner.notify_activity();
    let snapshot = lock(&inner.state)
        .setups
        .get(&workspace.workspace_id)
        .cloned();
    let sink = lock(&inner.event_sink).clone();
    if let (Some(snapshot), Some(sink)) = (snapshot, sink) {
        sink(AutomationEvent::Setup {
            workspace_id: workspace.workspace_id.clone(),
            snapshot,
        });
    }
}

/// Worktree lifecycle phase whose commands share the setup bounds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    /// `worktree.setup` after creation or approval.
    Setup,
    /// `worktree.teardown` before an owned checkout is removed.
    Teardown,
}

impl Phase {
    const fn label(self) -> &'static str {
        match self {
            Self::Setup => "Setup",
            Self::Teardown => "Teardown",
        }
    }
}

fn run_setup_command(
    inner: &Weak<Inner>,
    workspace: &WorkspacePlacement,
    script: &str,
    port: u16,
    phase: Phase,
) -> Result<(ExitStatus, String, bool), WorkspaceAutomationError> {
    if retirement::cancelled(inner, &workspace.workspace_id) {
        return Err(WorkspaceAutomationError::Io(
            "Workspace setup was cancelled".to_owned(),
        ));
    }
    let mut capture = tempfile::tempfile().map_err(|error| setup_io(&error))?;
    let stdout = capture.try_clone().map_err(|error| setup_io(&error))?;
    let stderr = capture.try_clone().map_err(|error| setup_io(&error))?;
    let mut command = shell_command(script);
    configure_command(&mut command, workspace, port);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::from(stderr));
    configure_process_group(&mut command);
    let mut child = command.spawn().map_err(|error| setup_io(&error))?;
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|error| setup_io(&error))? {
            break status;
        }
        if retirement::cancelled(inner, &workspace.workspace_id) {
            retirement::terminate_setup(inner, &workspace.workspace_id, child)?;
            return Err(WorkspaceAutomationError::Io(
                "Workspace setup was cancelled".to_owned(),
            ));
        }
        let capture_too_large =
            capture.metadata().map_err(|error| setup_io(&error))?.len() > CAPTURE_BYTES;
        if started.elapsed() >= SETUP_TIMEOUT || capture_too_large {
            retirement::terminate_setup(inner, &workspace.workspace_id, child)?;
            let reason = if capture_too_large {
                "command output exceeded 8 MiB"
            } else {
                "command exceeded 30 minutes"
            };
            return Err(WorkspaceAutomationError::Io(format!(
                "{} {reason}",
                phase.label()
            )));
        }
        thread::sleep(POLL_INTERVAL);
    };
    capture
        .seek(SeekFrom::Start(0))
        .map_err(|error| setup_io(&error))?;
    let mut output = Vec::new();
    capture
        .take(CAPTURE_BYTES + 1)
        .read_to_end(&mut output)
        .map_err(|error| setup_io(&error))?;
    if output.len() as u64 > CAPTURE_BYTES {
        return Err(WorkspaceAutomationError::Io(format!(
            "{} command output exceeded 8 MiB",
            phase.label()
        )));
    }
    let (output, truncated) = bound_output(&output);
    Ok((status, output, truncated))
}

mod retirement;
mod runs;

/// Run the teardown commands of each checkout in order with the setup bounds, numbering them
/// across checkouts.
///
/// A checkout stops at its first failure and the next checkout still runs, so every member of
/// a super workspace gets to clean up. A cancelled teardown stops altogether.
///
/// # Errors
/// Returns the first failed, timed-out, oversized, cancelled or unstartable command.
fn run_teardown(
    inner: &Weak<Inner>,
    workspace_id: &str,
    steps: &[LifecycleStep],
    port: u16,
) -> Result<(), WorkspaceAutomationError> {
    let mut failure = None;
    let mut index = 0_usize;
    'checkouts: for step in steps {
        for command in &step.commands {
            index += 1;
            let outcome = run_setup_command(inner, &step.checkout, command, port, Phase::Teardown)
                .map_err(|error| format!("Teardown command {index} failed: {error}"))
                .and_then(|(status, _, _)| {
                    if status.success() {
                        return Ok(());
                    }
                    Err(format!(
                        "Teardown command {index} failed{}",
                        status
                            .code()
                            .map_or_else(String::new, |code| format!(" with exit code {code}"))
                    ))
                });
            if let Err(message) = outcome {
                failure.get_or_insert(WorkspaceAutomationError::Io(message));
                if retirement::cancelled(inner, workspace_id) {
                    break 'checkouts;
                }
                break;
            }
        }
    }
    failure.map_or(Ok(()), Err)
}

fn bound_output(output: &[u8]) -> (String, bool) {
    if output.len() <= OUTPUT_BYTES {
        return (String::from_utf8_lossy(output).into_owned(), false);
    }
    let side = (OUTPUT_BYTES - TRUNCATION_MARKER.len()) / 2;
    let mut bounded = Vec::with_capacity(OUTPUT_BYTES);
    bounded.extend_from_slice(&output[..side]);
    bounded.extend_from_slice(TRUNCATION_MARKER);
    bounded.extend_from_slice(&output[output.len() - side..]);
    (String::from_utf8_lossy(&bounded).into_owned(), true)
}

fn setup_io(error: &std::io::Error) -> WorkspaceAutomationError {
    WorkspaceAutomationError::Io(format!("Workspace setup process failed: {error}"))
}

fn terminate_child(child: &mut Child) -> std::io::Result<ExitStatus> {
    #[cfg(unix)]
    {
        let process_group = format!("-{}", child.id());
        let _ = Command::new("/bin/kill")
            .args(["-TERM", "--", &process_group])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let deadline = Instant::now() + Duration::from_secs(1);
        loop {
            if let Some(status) = child.try_wait()? {
                // The shell can exit before a background descendant handles TERM.
                let _ = Command::new("/bin/kill")
                    .args(["-KILL", "--", &process_group])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
                return Ok(status);
            }
            if Instant::now() >= deadline {
                let _ = Command::new("/bin/kill")
                    .args(["-KILL", "--", &process_group])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
                let _ = child.kill();
                return child.wait();
            }
            thread::sleep(POLL_INTERVAL);
        }
    }
    #[cfg(not(unix))]
    {
        child.kill()?;
        child.wait()
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[cfg(test)]
mod tests;
