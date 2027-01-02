use std::collections::{BTreeSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::agent_runtime::{AgentRuntimeStatus, PersistedAgentRuntimeRecord};
use domain::workspace::activity::WorkspaceStateBucket;
use domain::workspace::attention::{WorkspaceActivity, WorkspaceStateError};
use domain::workspace::records::{
    PersistedWorkspaceKind, PersistedWorkspaceRecord, SuperWorkspace, SuperWorkspaceMember,
};
use domain::workspace::registry::WorkspaceMutationContext;
use metadata::automation::local::LocalWorkspaceAutomation;
use metadata::automation::service::WorkspaceAutomation;
use model::changes::Changes;
use model::workspace::attention::WorkspaceActivitySource;
use model::workspace::registry::WorkspaceRegistry;
use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;
use persistence::storage::project_config::LocalProjectConfigStore;
use persistence::storage::registry::FileBackedWorkspaceRegistry;
use serde_json::json;
use tokio::sync::mpsc;

use super::*;

#[derive(Debug)]
struct FakeBusySource {
    responses: Mutex<VecDeque<Result<BTreeSet<PathBuf>, String>>>,
    current: Mutex<Result<BTreeSet<PathBuf>, String>>,
    samples: AtomicUsize,
}

impl FakeBusySource {
    fn new(initial: BTreeSet<PathBuf>) -> Self {
        Self {
            responses: Mutex::new(VecDeque::new()),
            current: Mutex::new(Ok(initial)),
            samples: AtomicUsize::new(0),
        }
    }

    fn set(&self, roots: BTreeSet<PathBuf>) {
        *self.current.lock().expect("lock busy") = Ok(roots);
    }

    fn fail_next(&self, message: &str) {
        self.responses
            .lock()
            .expect("lock responses")
            .push_back(Err(message.to_owned()));
    }

    fn sample_count(&self) -> usize {
        self.samples.load(Ordering::SeqCst)
    }
}

#[async_trait::async_trait]
impl BusyRootsSource for FakeBusySource {
    async fn busy_roots(&self) -> Result<BTreeSet<PathBuf>, String> {
        self.samples.fetch_add(1, Ordering::SeqCst);
        if let Some(next) = self.responses.lock().expect("lock responses").pop_front() {
            return next;
        }
        self.current.lock().expect("lock busy").clone()
    }
}

#[derive(Debug)]
struct RecordingMaintenance {
    active: AtomicBool,
    calls: mpsc::UnboundedSender<Vec<PathBuf>>,
}

impl RecordingMaintenance {
    fn new(calls: mpsc::UnboundedSender<Vec<PathBuf>>) -> Self {
        Self {
            active: AtomicBool::new(true),
            calls,
        }
    }

    fn inactive(calls: mpsc::UnboundedSender<Vec<PathBuf>>) -> Self {
        Self {
            active: AtomicBool::new(false),
            calls,
        }
    }

    fn set_active(&self, active: bool) {
        self.active.store(active, Ordering::SeqCst);
    }
}

#[async_trait::async_trait]
impl LayerFsMaintenance for RecordingMaintenance {
    fn is_active(&self) -> bool {
        self.active.load(Ordering::SeqCst)
    }

    async fn sync_idle(&self, busy_roots: Vec<PathBuf>) {
        let _ = self.calls.send(busy_roots);
    }
}

#[derive(Debug)]
struct StaticActivity(Vec<WorkspaceActivity>);

impl WorkspaceActivitySource for StaticActivity {
    fn snapshot(&self) -> Result<Vec<WorkspaceActivity>, WorkspaceStateError> {
        Ok(self.0.clone())
    }
}

fn workspace(
    id: &str,
    cwd: &str,
    worktree_root: Option<&str>,
    archived: bool,
) -> PersistedWorkspaceRecord {
    PersistedWorkspaceRecord {
        workspace_id: id.to_owned(),
        project_id: "prj_1".to_owned(),
        kind: PersistedWorkspaceKind::Worktree,
        cwd: cwd.to_owned(),
        worktree_root: worktree_root.map(str::to_owned),
        main_repo_root: Some("/repo".to_owned()),
        branch: Some("feat".to_owned()),
        base_branch: Some("main".to_owned()),
        is_managed_worktree: true,
        display_name: id.to_owned(),
        title: None,
        auto_name: None,
        pinned_at: None,
        labels: None,
        untrusted_source: None,
        sandbox: None,
        super_workspace: None,
        github: None,
        auto_archived_change_request_url: None,
        created_at: "2026-12-30T00:00:00.000Z".to_owned(),
        updated_at: "2026-12-30T00:00:00.000Z".to_owned(),
        archived_at: archived.then(|| "2026-12-30T01:00:00.000Z".to_owned()),
    }
}

fn agent_record(
    id: &str,
    workspace_id: Option<&str>,
    cwd: &str,
    status: AgentRuntimeStatus,
    archived: bool,
) -> PersistedAgentRuntimeRecord {
    let status_str = match status {
        AgentRuntimeStatus::Initializing => "initializing",
        AgentRuntimeStatus::Idle => "idle",
        AgentRuntimeStatus::Running => "running",
        AgentRuntimeStatus::Error => "error",
        AgentRuntimeStatus::Closed => "closed",
    };
    let mut value = json!({
        "id": id,
        "provider": "codex",
        "cwd": cwd,
        "workspaceId": workspace_id,
        "createdAt": "2026-12-30T00:00:00.000Z",
        "updatedAt": "2026-12-30T00:00:00.000Z",
        "title": "Test",
        "lastStatus": status_str,
        "labels": {},
    });
    if archived {
        value["archivedAt"] = json!("2026-12-30T01:00:00.000Z");
    }
    serde_json::from_value(value).expect("valid agent record")
}

fn test_schedule() -> Schedule {
    Schedule {
        periodic: Duration::from_secs(120),
        idle_debounce: Duration::from_secs(5),
        quiet_confirm: Duration::from_secs(15),
    }
}

fn roots(paths: &[&str]) -> BTreeSet<PathBuf> {
    paths.iter().map(PathBuf::from).collect()
}

fn seed_busy_registries(
    workspaces: &FileBackedWorkspaceRegistry,
    agents: &FileBackedAgentRuntimeRegistry,
    script_dir: &std::path::Path,
) {
    let mut super_ws = workspace("wks_super", "/wt/super-fox", None, false);
    super_ws.kind = PersistedWorkspaceKind::Directory;
    super_ws.super_workspace = Some(SuperWorkspace {
        members: vec![SuperWorkspaceMember {
            project_id: "prj_2".to_owned(),
            name: "app".to_owned(),
            worktree_root: "/wt/super-fox/app".to_owned(),
            cwd: "/wt/super-fox/app/sub".to_owned(),
            main_repo_root: "/repo-app".to_owned(),
            branch: "super-fox".to_owned(),
            base_branch: Some("main".to_owned()),
        }],
    });

    for record in [
        workspace("wks_agent", "/wt/agent/pkg", Some("/wt/agent"), false),
        workspace("wks_idle", "/wt/idle", Some("/wt/idle"), false),
        workspace("wks_terminal", "/wt/term", Some("/wt/term"), false),
        workspace(
            "wks_script",
            &script_dir.to_string_lossy(),
            Some(&script_dir.to_string_lossy()),
            false,
        ),
        workspace("wks_archived", "/wt/archived", Some("/wt/archived"), true),
        super_ws,
    ] {
        workspaces
            .upsert(&record, WorkspaceMutationContext::default())
            .expect("upsert workspace");
    }

    for record in [
        agent_record(
            "agt_running",
            Some("wks_agent"),
            "/wt/agent/pkg",
            AgentRuntimeStatus::Running,
            false,
        ),
        agent_record(
            "agt_idle",
            Some("wks_idle"),
            "/wt/idle",
            AgentRuntimeStatus::Idle,
            false,
        ),
        agent_record(
            "agt_orphan",
            None,
            "/wt/orphan",
            AgentRuntimeStatus::Running,
            false,
        ),
        agent_record(
            "agt_archived",
            Some("wks_archived"),
            "/wt/archived",
            AgentRuntimeStatus::Running,
            true,
        ),
    ] {
        agents.upsert(&record).expect("upsert agent");
    }
}

#[test]
fn collect_busy_roots_aggregates_running_agents_terminals_scripts_and_super_members() {
    let temp = tempfile::tempdir().expect("tempdir");
    let workspaces = FileBackedWorkspaceRegistry::new(temp.path().join("workspaces.json"));
    workspaces.initialize().expect("init workspaces");
    let agents = FileBackedAgentRuntimeRegistry::new(temp.path().join("agents.json"));
    agents.initialize().expect("init agents");

    let script_dir = temp.path().join("wt-script");
    std::fs::create_dir_all(&script_dir).expect("create script dir");
    std::fs::write(
        script_dir.join("ait.json"),
        json!({"worktree": {"setup": ["while :; do sleep 1; done"]}}).to_string(),
    )
    .expect("write ait.json");
    seed_busy_registries(&workspaces, &agents, &script_dir);

    let activity_sources: Vec<Arc<dyn WorkspaceActivitySource>> =
        vec![Arc::new(StaticActivity(vec![
            WorkspaceActivity {
                workspace_id: "wks_terminal".to_owned(),
                bucket: WorkspaceStateBucket::Running,
                changed_at: None,
            },
            WorkspaceActivity {
                workspace_id: "wks_idle".to_owned(),
                bucket: WorkspaceStateBucket::Attention,
                changed_at: None,
            },
            WorkspaceActivity {
                workspace_id: "wks_super".to_owned(),
                bucket: WorkspaceStateBucket::Running,
                changed_at: None,
            },
            WorkspaceActivity {
                workspace_id: "wks_archived".to_owned(),
                bucket: WorkspaceStateBucket::Running,
                changed_at: None,
            },
        ]))];

    let automation_changes = Changes::default();
    let mut automation_rx = automation_changes.subscribe();
    let automation = LocalWorkspaceAutomation::new(Arc::new(LocalProjectConfigStore))
        .with_activity_changes(automation_changes);
    let automation_service =
        WorkspaceAutomation::new(Box::new(workspaces.clone()), Box::new(automation.clone()));
    assert!(
        automation_service
            .start_created_setup("wks_script")
            .expect("start running setup")
    );
    assert!(
        automation_rx.has_changed().expect("watch open"),
        "starting workspace automation notifies activity changes"
    );
    automation_rx.borrow_and_update();

    let busy = collect_busy_roots(&workspaces, &agents, &activity_sources, &automation)
        .expect("collect busy roots");
    for expected in [
        PathBuf::from("/wt/agent"),
        PathBuf::from("/wt/agent/pkg"),
        PathBuf::from("/wt/term"),
        script_dir.clone(),
        PathBuf::from("/wt/orphan"),
        PathBuf::from("/wt/super-fox"),
        PathBuf::from("/wt/super-fox/app"),
        PathBuf::from("/wt/super-fox/app/sub"),
    ] {
        assert!(busy.contains(&expected), "missing busy root {expected:?}");
    }
    assert!(!busy.contains(&PathBuf::from("/wt/idle")));
    assert!(!busy.contains(&PathBuf::from("/wt/archived")));

    automation_service
        .close_workspaces(&["wks_script".to_owned()])
        .expect("stop workspace setup");
    assert!(
        automation_rx.has_changed().expect("watch open"),
        "stopping workspace automation notifies activity changes"
    );
    let after_stop = collect_busy_roots(&workspaces, &agents, &activity_sources, &automation)
        .expect("collect after stop");
    assert!(!after_stop.contains(&script_dir));
}

#[tokio::test(start_paused = true)]
async fn periodic_upkeep_passes_current_busy_roots() {
    let busy = Arc::new(FakeBusySource::new(roots(&["/wt/building"])));
    let (tx, mut rx) = mpsc::unbounded_channel();
    let maintenance = Arc::new(RecordingMaintenance::new(tx));
    let dir_changes = Changes::default();
    let auto_changes = Changes::default();
    let cancel = CancellationToken::new();

    let task = tokio::spawn(run(
        busy,
        maintenance,
        dir_changes.subscribe(),
        auto_changes.subscribe(),
        test_schedule(),
        cancel.clone(),
    ));
    tokio::task::yield_now().await;

    tokio::time::advance(Duration::from_secs(119)).await;
    tokio::task::yield_now().await;
    assert!(rx.try_recv().is_err(), "must not fire before interval");

    tokio::time::advance(Duration::from_secs(1)).await;
    let call = tokio::time::timeout(Duration::from_secs(1), rx.recv()) // virtual time
        .await
        .expect("periodic sync fires")
        .expect("channel open");
    assert_eq!(call, vec![PathBuf::from("/wt/building")]);

    cancel.cancel();
    task.await.expect("loop exits cleanly");
}

#[tokio::test(start_paused = true)]
async fn idle_transition_runs_debounced_checkpoint_then_quiet_confirmation_pass() {
    let busy = Arc::new(FakeBusySource::new(roots(&["/wt/first"])));
    let (tx, mut rx) = mpsc::unbounded_channel();
    let maintenance = Arc::new(RecordingMaintenance::new(tx));
    let dir_changes = Changes::default();
    let auto_changes = Changes::default();
    let cancel = CancellationToken::new();

    let task = tokio::spawn(run(
        busy.clone(),
        maintenance,
        dir_changes.subscribe(),
        auto_changes.subscribe(),
        test_schedule(),
        cancel.clone(),
    ));
    tokio::task::yield_now().await;

    // Workspace finishes its build and transitions from busy to idle.
    busy.set(BTreeSet::new());
    dir_changes.notify();
    tokio::task::yield_now().await;

    tokio::time::advance(Duration::from_secs(4)).await;
    tokio::task::yield_now().await;
    assert!(rx.try_recv().is_err(), "debounced checkpoint waits 5s");

    tokio::time::advance(Duration::from_secs(1)).await;
    let checkpoint = tokio::time::timeout(Duration::from_secs(1), rx.recv()) // virtual time
        .await
        .expect("checkpoint pass fires")
        .expect("channel open");
    assert!(checkpoint.is_empty());

    // Quiet verification window waits 15s before confirming zero new overlay writes.
    tokio::time::advance(Duration::from_secs(14)).await;
    tokio::task::yield_now().await;
    assert!(rx.try_recv().is_err(), "quiet confirm waits 15s");

    tokio::time::advance(Duration::from_secs(1)).await;
    let confirm = tokio::time::timeout(Duration::from_secs(1), rx.recv()) // virtual time
        .await
        .expect("quiet confirm pass fires")
        .expect("channel open");
    assert!(confirm.is_empty());

    // No further idle passes fire until the next periodic interval.
    tokio::time::advance(Duration::from_secs(30)).await;
    tokio::task::yield_now().await;
    assert!(rx.try_recv().is_err(), "no redundant idle passes");

    cancel.cancel();
    task.await.expect("loop exits cleanly");
}

#[tokio::test(start_paused = true)]
async fn resuming_work_cancels_pending_debounce_and_quiet_confirmation() {
    let busy = Arc::new(FakeBusySource::new(roots(&["/wt/active"])));
    let (tx, mut rx) = mpsc::unbounded_channel();
    let maintenance = Arc::new(RecordingMaintenance::new(tx));
    let dir_changes = Changes::default();
    let auto_changes = Changes::default();
    let cancel = CancellationToken::new();

    let task = tokio::spawn(run(
        busy.clone(),
        maintenance,
        dir_changes.subscribe(),
        auto_changes.subscribe(),
        test_schedule(),
        cancel.clone(),
    ));
    tokio::task::yield_now().await;

    // Becomes idle, then resumes before the 5s debounce expires.
    busy.set(BTreeSet::new());
    dir_changes.notify();
    tokio::task::yield_now().await;

    tokio::time::advance(Duration::from_secs(2)).await;
    busy.set(roots(&["/wt/active"]));
    dir_changes.notify();
    tokio::task::yield_now().await;

    tokio::time::advance(Duration::from_secs(10)).await;
    tokio::task::yield_now().await;
    assert!(
        rx.try_recv().is_err(),
        "resuming work cancels debounced checkpoint"
    );

    // Becomes idle again: checkpoint runs at +5s, then a script starts before +20s.
    busy.set(BTreeSet::new());
    auto_changes.notify();
    tokio::task::yield_now().await;

    tokio::time::advance(Duration::from_secs(5)).await;
    let checkpoint = tokio::time::timeout(Duration::from_secs(1), rx.recv()) // virtual time
        .await
        .expect("checkpoint fires after idle")
        .expect("channel open");
    assert!(checkpoint.is_empty());

    tokio::time::advance(Duration::from_secs(5)).await;
    busy.set(roots(&["/wt/active"]));
    auto_changes.notify();
    tokio::task::yield_now().await;

    tokio::time::advance(Duration::from_secs(20)).await;
    tokio::task::yield_now().await;
    assert!(
        rx.try_recv().is_err(),
        "starting a script cancels the pending quiet confirm pass"
    );

    cancel.cancel();
    task.await.expect("loop exits cleanly");
}

#[tokio::test(start_paused = true)]
async fn partial_idle_transition_keeps_sibling_busy_worktree_protected() {
    let busy = Arc::new(FakeBusySource::new(roots(&["/wt/done", "/wt/compiling"])));
    let (tx, mut rx) = mpsc::unbounded_channel();
    let maintenance = Arc::new(RecordingMaintenance::new(tx));
    let dir_changes = Changes::default();
    let auto_changes = Changes::default();
    let cancel = CancellationToken::new();

    let task = tokio::spawn(run(
        busy.clone(),
        maintenance,
        dir_changes.subscribe(),
        auto_changes.subscribe(),
        test_schedule(),
        cancel.clone(),
    ));
    tokio::task::yield_now().await;

    busy.set(roots(&["/wt/compiling"]));
    dir_changes.notify();
    tokio::task::yield_now().await;

    tokio::time::advance(Duration::from_secs(5)).await;
    let checkpoint = tokio::time::timeout(Duration::from_secs(1), rx.recv()) // virtual time
        .await
        .expect("checkpoint fires for newly idle worktree")
        .expect("channel open");
    assert_eq!(checkpoint, vec![PathBuf::from("/wt/compiling")]);

    tokio::time::advance(Duration::from_secs(15)).await;
    let confirm = tokio::time::timeout(Duration::from_secs(1), rx.recv()) // virtual time
        .await
        .expect("quiet confirm fires for newly idle worktree")
        .expect("channel open");
    assert_eq!(confirm, vec![PathBuf::from("/wt/compiling")]);

    cancel.cancel();
    task.await.expect("loop exits cleanly");
}

#[tokio::test(start_paused = true)]
async fn sampling_error_conservatively_retains_previous_busy_roots() {
    let busy = Arc::new(FakeBusySource::new(roots(&["/wt/building"])));
    let (tx, mut rx) = mpsc::unbounded_channel();
    let maintenance = Arc::new(RecordingMaintenance::new(tx));
    let dir_changes = Changes::default();
    let auto_changes = Changes::default();
    let cancel = CancellationToken::new();

    let task = tokio::spawn(run(
        busy.clone(),
        maintenance,
        dir_changes.subscribe(),
        auto_changes.subscribe(),
        test_schedule(),
        cancel.clone(),
    ));
    tokio::task::yield_now().await;

    busy.fail_next("registry temporarily locked");
    tokio::time::advance(Duration::from_secs(120)).await;
    let call = tokio::time::timeout(Duration::from_secs(1), rx.recv()) // virtual time
        .await
        .expect("periodic sync still runs")
        .expect("channel open");
    assert_eq!(
        call,
        vec![PathBuf::from("/wt/building")],
        "transient read failures must never drop busy protection"
    );

    cancel.cancel();
    task.await.expect("loop exits cleanly");
}

#[tokio::test(start_paused = true)]
async fn inactive_layerfs_skips_all_sampling_and_maintenance() {
    let busy = Arc::new(FakeBusySource::new(roots(&["/wt/plain"])));
    let (tx, mut rx) = mpsc::unbounded_channel();
    let maintenance = Arc::new(RecordingMaintenance::inactive(tx));
    let dir_changes = Changes::default();
    let auto_changes = Changes::default();
    let cancel = CancellationToken::new();

    let task = tokio::spawn(run(
        busy.clone(),
        maintenance,
        dir_changes.subscribe(),
        auto_changes.subscribe(),
        test_schedule(),
        cancel.clone(),
    ));
    tokio::task::yield_now().await;

    // Simulate ordinary non-LayerFS workspace activity and idle transitions.
    dir_changes.notify();
    tokio::task::yield_now().await;
    busy.set(BTreeSet::new());
    dir_changes.notify();
    auto_changes.notify();
    tokio::task::yield_now().await;

    for step in [
        Duration::from_secs(5),
        Duration::from_secs(15),
        Duration::from_secs(120),
        Duration::from_secs(120),
    ] {
        tokio::time::advance(step).await;
        tokio::task::yield_now().await;
    }

    assert_eq!(busy.sample_count(), 0, "inactive LayerFS must never sample");
    assert!(
        rx.try_recv().is_err(),
        "inactive LayerFS must never invoke sync_idle"
    );

    cancel.cancel();
    task.await.expect("loop exits cleanly");
}

#[tokio::test(start_paused = true)]
async fn activating_layerfs_at_runtime_resumes_tracking_and_idle_promotion() {
    let busy = Arc::new(FakeBusySource::new(BTreeSet::new()));
    let (tx, mut rx) = mpsc::unbounded_channel();
    let maintenance = Arc::new(RecordingMaintenance::inactive(tx));
    let dir_changes = Changes::default();
    let auto_changes = Changes::default();
    let cancel = CancellationToken::new();

    let task = tokio::spawn(run(
        busy.clone(),
        maintenance.clone(),
        dir_changes.subscribe(),
        auto_changes.subscribe(),
        test_schedule(),
        cancel.clone(),
    ));
    tokio::task::yield_now().await;

    // Stay completely inert before the first LayerFS worktree is created.
    dir_changes.notify();
    tokio::time::advance(Duration::from_secs(120)).await;
    tokio::task::yield_now().await;
    assert_eq!(busy.sample_count(), 0);
    assert!(rx.try_recv().is_err());

    // User creates the first LayerFS worktree and runs an Agent turn without restarting daemon.
    maintenance.set_active(true);
    busy.set(roots(&["/wt/first-layerfs"]));
    dir_changes.notify();
    tokio::task::yield_now().await;
    assert_eq!(busy.sample_count(), 1);

    // Turn finishes: debounced checkpoint (5s) + quiet confirm (15s) run normally.
    busy.set(BTreeSet::new());
    dir_changes.notify();
    tokio::task::yield_now().await;

    tokio::time::advance(Duration::from_secs(5)).await;
    let checkpoint = tokio::time::timeout(Duration::from_secs(1), rx.recv()) // virtual time
        .await
        .expect("checkpoint fires after runtime activation")
        .expect("channel open");
    assert!(checkpoint.is_empty());

    tokio::time::advance(Duration::from_secs(15)).await;
    let confirm = tokio::time::timeout(Duration::from_secs(1), rx.recv()) // virtual time
        .await
        .expect("quiet confirm fires after runtime activation")
        .expect("channel open");
    assert!(confirm.is_empty());

    cancel.cancel();
    task.await.expect("loop exits cleanly");
}
