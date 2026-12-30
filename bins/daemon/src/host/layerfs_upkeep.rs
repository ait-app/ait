//! Background `LayerFS` worktree maintenance with activity-aware idle cache promotion.
//!
//! Runs periodic checkpoints and Store compaction while excluding any Workspace with an active
//! Agent turn, running managed script/setup, or active terminal foreground command from
//! background warm-base promotion. When a previously busy Workspace becomes idle, schedules a
//! debounced checkpoint followed by a quiet verification pass so newly built caches are promoted
//! automatically without exposing any user-facing controls or blocking turn settlement.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use domain::agent_runtime::AgentRuntimeStatus;
use domain::agent_runtime::registry::AgentRuntimeRegistry;
use domain::workspace::activity::WorkspaceStateBucket;
use filesystem::git::local::worktrees::LocalManagedWorktrees;
use metadata::automation::local::LocalWorkspaceAutomation;
use model::workspace::attention::WorkspaceActivitySource;
use model::workspace::registry::WorkspaceRegistry;
use tokio::sync::watch;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

/// Periodic maintenance interval for checkpoints, remounts, warm-base refreshes, and compaction.
const PERIODIC_INTERVAL: Duration = Duration::from_secs(120);
/// Debounce delay after a busy Workspace becomes idle before running its checkpoint pass.
const IDLE_DEBOUNCE: Duration = Duration::from_secs(5);
/// Quiet verification window after an idle checkpoint so `git-layerfs` sees zero new overlay
/// writes before automatically promoting the shared warm base.
const QUIET_CONFIRM_DELAY: Duration = Duration::from_secs(15);

/// Timing parameters for the upkeep loop; production uses the module constants and tests may
/// supply custom values under paused Tokio time.
#[derive(Debug, Clone, Copy)]
struct Schedule {
    periodic: Duration,
    idle_debounce: Duration,
    quiet_confirm: Duration,
}

impl Default for Schedule {
    fn default() -> Self {
        Self {
            periodic: PERIODIC_INTERVAL,
            idle_debounce: IDLE_DEBOUNCE,
            quiet_confirm: QUIET_CONFIRM_DELAY,
        }
    }
}

/// Owned handle to the background `LayerFS` upkeep task; cancels the loop when shut down or
/// dropped so restarts and tests never leak background tasks.
#[derive(Debug)]
pub(super) struct Handle {
    cancel: CancellationToken,
}

impl Handle {
    /// Request the background upkeep task to stop.
    pub(super) fn cancel(&self) {
        self.cancel.cancel();
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

/// Sources the daemon wires into the background `LayerFS` upkeep loop.
pub(super) struct UpkeepDependencies {
    pub(super) managed: LocalManagedWorktrees,
    pub(super) workspaces: Arc<dyn WorkspaceRegistry>,
    pub(super) agents: Arc<dyn AgentRuntimeRegistry>,
    pub(super) activity_sources: Vec<Arc<dyn WorkspaceActivitySource>>,
    pub(super) automation: LocalWorkspaceAutomation,
    pub(super) directory_changes: watch::Receiver<()>,
    pub(super) automation_changes: watch::Receiver<()>,
}

/// Start the background `LayerFS` upkeep loop on the current Tokio runtime.
///
/// Outside an async runtime (for example in synchronous unit tests), logs a warning and returns
/// an inert handle rather than panicking.
pub(super) fn spawn(dependencies: UpkeepDependencies) -> Handle {
    let cancel = CancellationToken::new();
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        tracing::warn!("no async runtime; layerfs worktree upkeep loop is disabled");
        return Handle { cancel };
    };
    let busy_source: Arc<dyn BusyRootsSource> = Arc::new(LiveBusyRoots {
        workspaces: dependencies.workspaces,
        agents: dependencies.agents,
        activity_sources: dependencies.activity_sources,
        automation: dependencies.automation,
    });
    let maintenance: Arc<dyn LayerFsMaintenance> = Arc::new(ManagedWorktreeMaintenance {
        managed: dependencies.managed,
    });
    let loop_cancel = cancel.clone();
    runtime.spawn(run(
        busy_source,
        maintenance,
        dependencies.directory_changes,
        dependencies.automation_changes,
        Schedule::default(),
        loop_cancel,
    ));
    Handle { cancel }
}

/// Snapshot of workspace roots that currently have active builds, Agents, scripts, or terminals.
#[async_trait::async_trait]
trait BusyRootsSource: Send + Sync {
    async fn busy_roots(&self) -> Result<BTreeSet<PathBuf>, String>;
}

/// Executes one blocking `LayerFS` maintenance pass with the current busy roots excluded from
/// warm-base promotion.
#[async_trait::async_trait]
trait LayerFsMaintenance: Send + Sync {
    /// Whether `LayerFS` has been used under this managed root and background upkeep should run.
    fn is_active(&self) -> bool;

    async fn sync_idle(&self, busy_roots: Vec<PathBuf>);
}

struct LiveBusyRoots {
    workspaces: Arc<dyn WorkspaceRegistry>,
    agents: Arc<dyn AgentRuntimeRegistry>,
    activity_sources: Vec<Arc<dyn WorkspaceActivitySource>>,
    automation: LocalWorkspaceAutomation,
}

impl LiveBusyRoots {
    fn sample_blocking(&self) -> Result<BTreeSet<PathBuf>, String> {
        collect_busy_roots(
            self.workspaces.as_ref(),
            self.agents.as_ref(),
            &self.activity_sources,
            &self.automation,
        )
    }
}

#[async_trait::async_trait]
impl BusyRootsSource for LiveBusyRoots {
    async fn busy_roots(&self) -> Result<BTreeSet<PathBuf>, String> {
        let workspaces = self.workspaces.clone();
        let agents = self.agents.clone();
        let activity_sources = self.activity_sources.clone();
        let automation = self.automation.clone();
        tokio::task::spawn_blocking(move || {
            let live = LiveBusyRoots {
                workspaces,
                agents,
                activity_sources,
                automation,
            };
            live.sample_blocking()
        })
        .await
        .map_err(|error| format!("join busy-roots sampling task: {error}"))?
    }
}

struct ManagedWorktreeMaintenance {
    managed: LocalManagedWorktrees,
}

#[async_trait::async_trait]
impl LayerFsMaintenance for ManagedWorktreeMaintenance {
    fn is_active(&self) -> bool {
        self.managed.is_layerfs_used()
    }

    async fn sync_idle(&self, busy_roots: Vec<PathBuf>) {
        let managed = self.managed.clone();
        if let Err(error) =
            tokio::task::spawn_blocking(move || managed.sync_worktrees_idle(&busy_roots)).await
        {
            tracing::warn!(%error, "layerfs worktree sync task did not complete");
        }
    }
}

/// Collect all active checkout roots (`worktreeRoot`, `cwd`, and super workspace member roots)
/// belonging to unarchived Workspaces that currently have a running Agent turn, running managed
/// script/setup, or active terminal foreground command.
fn collect_busy_roots(
    workspaces: &dyn WorkspaceRegistry,
    agents: &dyn AgentRuntimeRegistry,
    activity_sources: &[Arc<dyn WorkspaceActivitySource>],
    automation: &LocalWorkspaceAutomation,
) -> Result<BTreeSet<PathBuf>, String> {
    let mut busy_workspaces = automation.active_workspace_ids();
    let mut busy_roots = BTreeSet::new();

    for source in activity_sources {
        let activities = source
            .snapshot()
            .map_err(|error| format!("read workspace activity: {error:?}"))?;
        for activity in activities {
            if activity.bucket == WorkspaceStateBucket::Running {
                busy_workspaces.insert(activity.workspace_id);
            }
        }
    }

    let agent_records = agents
        .snapshot()
        .map_err(|error| format!("read agent registry: {error:?}"))?;
    for agent in agent_records.iter() {
        let archived = agent
            .archived_at
            .as_deref()
            .is_some_and(|value| !value.is_empty());
        if archived || agent.last_status != AgentRuntimeStatus::Running {
            continue;
        }
        if let Some(workspace_id) = agent
            .workspace_id
            .as_deref()
            .filter(|value| !value.is_empty())
        {
            busy_workspaces.insert(workspace_id.to_owned());
        }
        if !agent.cwd.is_empty() {
            busy_roots.insert(PathBuf::from(&agent.cwd));
        }
    }

    let workspace_records = workspaces
        .list()
        .map_err(|error| format!("read workspace registry: {error:?}"))?;
    for workspace in workspace_records {
        if workspace.is_archived() || !busy_workspaces.contains(&workspace.workspace_id) {
            continue;
        }
        push_nonempty_path(&mut busy_roots, workspace.worktree_root.as_deref());
        push_nonempty_path(&mut busy_roots, Some(workspace.cwd.as_str()));
        if let Some(super_workspace) = &workspace.super_workspace {
            for member in &super_workspace.members {
                push_nonempty_path(&mut busy_roots, Some(member.worktree_root.as_str()));
                push_nonempty_path(&mut busy_roots, Some(member.cwd.as_str()));
            }
        }
    }

    Ok(busy_roots)
}

fn push_nonempty_path(roots: &mut BTreeSet<PathBuf>, path: Option<&str>) {
    if let Some(path) = path.filter(|value| !value.is_empty()) {
        roots.insert(PathBuf::from(path));
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum IdleStage {
    /// First pass after a busy -> idle transition: checkpoints freshly written build artifacts.
    Checkpoint,
    /// Follow-up pass after a quiet window: verifies zero new overlay writes so `git-layerfs`
    /// promotes the shared warm base.
    ConfirmQuiescent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct PendingIdle {
    stage: IdleStage,
    due: Instant,
}

#[derive(Debug)]
struct UpkeepState {
    known_busy: BTreeSet<PathBuf>,
    pending: BTreeMap<PathBuf, PendingIdle>,
    next_periodic: Instant,
    schedule: Schedule,
}

impl UpkeepState {
    fn new(now: Instant, initial_busy: BTreeSet<PathBuf>, schedule: Schedule) -> Self {
        Self {
            known_busy: initial_busy,
            pending: BTreeMap::new(),
            next_periodic: now + schedule.periodic,
            schedule,
        }
    }

    /// Clear tracked busy roots and pending idle timers when `LayerFS` is inactive.
    fn clear_tracking(&mut self) {
        self.known_busy.clear();
        self.pending.clear();
    }

    /// Reconcile `current_busy` against the previously observed busy set, scheduling debounced
    /// idle checkpoints for roots that just left `known_busy` and cancelling pending idle work
    /// for roots that became busy again.
    fn observe_busy(&mut self, current_busy: &BTreeSet<PathBuf>, now: Instant) {
        for busy in current_busy {
            self.pending.remove(busy);
        }
        for previously_busy in &self.known_busy {
            if !current_busy.contains(previously_busy) {
                self.pending.insert(
                    previously_busy.clone(),
                    PendingIdle {
                        stage: IdleStage::Checkpoint,
                        due: now + self.schedule.idle_debounce,
                    },
                );
            }
        }
        self.known_busy.clone_from(current_busy);
    }

    fn next_deadline(&self) -> Instant {
        self.pending
            .values()
            .map(|entry| entry.due)
            .min()
            .map_or(self.next_periodic, |earliest| {
                earliest.min(self.next_periodic)
            })
    }

    fn has_due_idle(&self, now: Instant) -> bool {
        self.pending.values().any(|entry| entry.due <= now)
    }

    /// Advance every due pending root that remained idle for the sync pass that ran at `started`.
    fn complete_sync(&mut self, started: Instant, finished: Instant, is_periodic: bool) {
        if is_periodic {
            self.next_periodic = finished + self.schedule.periodic;
        }
        let mut next_pending = BTreeMap::new();
        for (root, entry) in std::mem::take(&mut self.pending) {
            if self.known_busy.contains(&root) {
                continue;
            }
            if entry.due > started {
                next_pending.insert(root, entry);
                continue;
            }
            match entry.stage {
                IdleStage::Checkpoint => {
                    next_pending.insert(
                        root,
                        PendingIdle {
                            stage: IdleStage::ConfirmQuiescent,
                            due: finished + self.schedule.quiet_confirm,
                        },
                    );
                }
                IdleStage::ConfirmQuiescent => {}
            }
        }
        self.pending = next_pending;
    }
}

async fn wait_change(receiver: &mut Option<watch::Receiver<()>>) -> bool {
    let Some(rx) = receiver.as_mut() else {
        std::future::pending::<()>().await;
        return false;
    };
    if rx.changed().await.is_ok() {
        true
    } else {
        *receiver = None;
        false
    }
}

async fn sample_or_keep(
    busy_source: &dyn BusyRootsSource,
    fallback: &BTreeSet<PathBuf>,
) -> BTreeSet<PathBuf> {
    match busy_source.busy_roots().await {
        Ok(roots) => roots,
        Err(error) => {
            tracing::warn!(%error, "could not sample busy workspaces for layerfs upkeep");
            fallback.clone()
        }
    }
}

async fn handle_activity_change(
    state: &mut UpkeepState,
    busy_source: &dyn BusyRootsSource,
    maintenance: &dyn LayerFsMaintenance,
) {
    if !maintenance.is_active() {
        state.clear_tracking();
        return;
    }
    let current = sample_or_keep(busy_source, &state.known_busy).await;
    state.observe_busy(&current, Instant::now());
}

async fn run(
    busy_source: Arc<dyn BusyRootsSource>,
    maintenance: Arc<dyn LayerFsMaintenance>,
    directory_changes: watch::Receiver<()>,
    automation_changes: watch::Receiver<()>,
    schedule: Schedule,
    cancel: CancellationToken,
) {
    let mut directory_changes = Some(directory_changes);
    let mut automation_changes = Some(automation_changes);
    let initial_busy = if maintenance.is_active() {
        sample_or_keep(busy_source.as_ref(), &BTreeSet::new()).await
    } else {
        BTreeSet::new()
    };
    let mut state = UpkeepState::new(Instant::now(), initial_busy, schedule);

    loop {
        let deadline = state.next_deadline();
        tokio::select! {
            biased;
            () = cancel.cancelled() => break,
            changed = wait_change(&mut directory_changes) => {
                if changed {
                    handle_activity_change(&mut state, busy_source.as_ref(), maintenance.as_ref())
                        .await;
                }
            }
            changed = wait_change(&mut automation_changes) => {
                if changed {
                    handle_activity_change(&mut state, busy_source.as_ref(), maintenance.as_ref())
                        .await;
                }
            }
            () = tokio::time::sleep_until(deadline) => {
                let now = Instant::now();
                if !maintenance.is_active() {
                    state.clear_tracking();
                    state.next_periodic = now + state.schedule.periodic;
                    continue;
                }
                let is_periodic = now >= state.next_periodic;
                let current = sample_or_keep(busy_source.as_ref(), &state.known_busy).await;
                state.observe_busy(&current, now);
                if !is_periodic && !state.has_due_idle(now) {
                    continue;
                }
                let busy_roots: Vec<PathBuf> = state.known_busy.iter().cloned().collect();
                maintenance.sync_idle(busy_roots).await;
                state.complete_sync(now, Instant::now(), is_periodic);
            }
        }
    }
}

#[cfg(test)]
mod tests;
