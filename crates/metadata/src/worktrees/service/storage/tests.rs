use std::sync::Mutex;

use domain::workspace::records::{
    PersistedWorkspaceKind, PersistedWorkspaceRecord, SuperWorkspace,
};
use model::{Lifecycle, Limits, ServerInfo};
use tokio::sync::oneshot;

use super::*;
use crate::worktrees::service::worktrees::tests::{
    Managed, Projects, Workspaces, service, workspace,
};
use crate::worktrees::service::worktrees::{ArchiveScope, ArchiveWorktree};

type Outcome = Result<DirectoryUsage, MeterError>;

const TOPIC: &str = "/managed/hash/topic";
const SUPER: &str = "/managed/brave-otter";

/// Meter whose every walk blocks until its test sends the outcome or cancels the scan.
#[derive(Debug, Default)]
struct Meter {
    outcomes: Mutex<HashMap<String, oneshot::Receiver<Outcome>>>,
    measured: Mutex<Vec<String>>,
}

impl DirectoryMeter for Meter {
    fn measure(&self, path: &Path, cancellation: &CancellationToken) -> Outcome {
        let path = path.to_str().unwrap().to_owned();
        let outcome = self.outcomes.lock().unwrap().remove(&path);
        self.measured.lock().unwrap().push(path);
        tokio::runtime::Handle::current().block_on(async {
            tokio::select! {
                biased;
                () = cancellation.cancelled() => Err(MeterError::Stopped),
                outcome = async {
                    match outcome {
                        Some(outcome) => outcome.await.expect("an outcome"),
                        None => std::future::pending().await,
                    }
                } => outcome,
            }
        })
    }
}

struct Fixture {
    storage: WorkspaceStorage,
    workspaces: Workspaces,
    managed: Managed,
    meter: Arc<Meter>,
    runtime: Runtime,
}

impl Fixture {
    fn new(records: impl IntoIterator<Item = PersistedWorkspaceRecord>) -> Self {
        let (workspaces, managed) = (Workspaces::default(), Managed::default());
        workspaces.records.lock().unwrap().extend(records);
        let meter = Arc::new(Meter::default());
        Self {
            storage: WorkspaceStorage::new(
                Box::new(workspaces.clone()),
                Box::new(managed.clone()),
                meter.clone(),
            ),
            workspaces,
            managed,
            meter,
            runtime: runtime(),
        }
    }

    /// Let one walk of `path` start; it ends when the returned sender is used or dropped.
    fn walk(&self, path: &str) -> oneshot::Sender<Outcome> {
        let (sender, receiver) = oneshot::channel();
        self.meter
            .outcomes
            .lock()
            .unwrap()
            .insert(path.to_owned(), receiver);
        sender
    }

    fn scan(&self) -> StorageSnapshot {
        self.storage.scan(&self.runtime).unwrap()
    }

    /// Wait until the published snapshot satisfies `condition` and return it.
    async fn until(&self, condition: impl Fn(&StorageSnapshot) -> bool) -> StorageSnapshot {
        self.storage
            .progress
            .subscribe()
            .wait_for(|progress| condition(&progress.snapshot))
            .await
            .unwrap()
            .snapshot
            .clone()
    }

    async fn complete(&self) -> StorageSnapshot {
        self.until(|snapshot| snapshot.state == ScanState::Complete)
            .await
    }

    fn measured(&self) -> Vec<String> {
        let mut measured = self.meter.measured.lock().unwrap().clone();
        measured.sort_unstable();
        measured
    }
}

fn runtime() -> Runtime {
    Runtime::new(ServerInfo {
        server_id: "test".to_owned(),
        version: None,
        instance_id: "instance".to_owned(),
        listen: "127.0.0.1:0".to_owned(),
        lifecycle: Lifecycle::Ready,
        protocol: model::VERSION,
        capabilities: Vec::new(),
        implemented_capabilities: Vec::new(),
        features: Vec::new(),
        limits: Limits::default(),
    })
}

/// A Workspace registered on the user's own directory `cwd`.
fn plain(id: &str, cwd: &str) -> PersistedWorkspaceRecord {
    PersistedWorkspaceRecord {
        kind: PersistedWorkspaceKind::Directory,
        worktree_root: None,
        is_managed_worktree: false,
        main_repo_root: None,
        ..workspace(id, cwd, cwd, "prj")
    }
}

fn used(bytes: u64) -> DirectoryUsage {
    DirectoryUsage {
        bytes,
        truncated: false,
        layerfs_store: None,
    }
}

fn statuses(snapshot: &StorageSnapshot) -> Vec<(&str, EntryStatus, Option<u64>)> {
    snapshot
        .entries
        .iter()
        .map(|entry| (entry.workspace_id.as_str(), entry.status, entry.bytes))
        .collect()
}

#[tokio::test]
async fn a_scan_publishes_each_directory_as_it_finishes_and_then_completes() {
    let fixture = Fixture::new([plain("one", "/one"), plain("two", "/two")]);
    assert_eq!(fixture.storage.snapshot(), StorageSnapshot::default());
    let (one, two) = (fixture.walk("/one"), fixture.walk("/two"));

    let started = fixture.scan();
    assert_eq!(started.state, ScanState::Scanning);
    assert!(started.started_at.is_some());
    assert_eq!(started.completed_at, None);
    assert_eq!(
        statuses(&started),
        [
            ("one", EntryStatus::Pending, None),
            ("two", EntryStatus::Pending, None)
        ]
    );

    two.send(Ok(used(2))).unwrap();
    let partial = fixture
        .until(|snapshot| snapshot.entries[1].status == EntryStatus::Measured)
        .await;
    assert_eq!(partial.state, ScanState::Scanning);
    assert_eq!(partial.completed_at, None);
    assert_eq!(
        statuses(&partial),
        [
            ("one", EntryStatus::Pending, None),
            ("two", EntryStatus::Measured, Some(2))
        ]
    );

    one.send(Ok(DirectoryUsage {
        bytes: 1,
        truncated: true,
        layerfs_store: None,
    }))
    .unwrap();
    let complete = fixture.complete().await;
    assert_eq!(complete.started_at, started.started_at);
    assert!(complete.completed_at.is_some());
    assert_eq!(
        statuses(&complete),
        [
            ("one", EntryStatus::Measured, Some(1)),
            ("two", EntryStatus::Measured, Some(2))
        ]
    );
    assert!(complete.entries[0].truncated && !complete.entries[1].truncated);
    assert_eq!(fixture.storage.snapshot(), complete);
}

#[tokio::test]
async fn a_second_scan_joins_the_running_one_and_a_later_one_replaces_the_result() {
    let fixture = Fixture::new([plain("one", "/one")]);
    let first = fixture.walk("/one");
    let started = fixture.scan();
    fixture
        .workspaces
        .records
        .lock()
        .unwrap()
        .push(plain("late", "/late"));

    assert_eq!(fixture.scan(), started);
    first.send(Ok(used(1))).unwrap();
    assert_eq!(
        statuses(&fixture.complete().await),
        [("one", EntryStatus::Measured, Some(1))]
    );
    assert_eq!(fixture.measured(), ["/one"]);

    let (again, late) = (fixture.walk("/one"), fixture.walk("/late"));
    let replaced = fixture.scan();
    assert_eq!(replaced.state, ScanState::Scanning);
    assert_eq!(
        statuses(&replaced),
        [
            ("one", EntryStatus::Pending, None),
            ("late", EntryStatus::Pending, None)
        ]
    );
    again.send(Ok(used(10))).unwrap();
    late.send(Ok(used(20))).unwrap();
    assert_eq!(
        statuses(&fixture.complete().await),
        [
            ("one", EntryStatus::Measured, Some(10)),
            ("late", EntryStatus::Measured, Some(20))
        ]
    );
}

#[tokio::test]
async fn archived_workspaces_are_left_out_and_nothing_to_measure_completes_at_once() {
    let fixture = Fixture::new([archived(plain("archived", "/archived"))]);

    let complete = fixture.scan();

    assert_eq!(complete.state, ScanState::Complete);
    assert_eq!(complete.entries, Vec::new());
    assert!(complete.started_at.is_some());
    assert_eq!(complete.completed_at, complete.started_at);
    assert!(fixture.measured().is_empty());
}

#[tokio::test]
async fn workspaces_on_one_directory_share_a_single_walk_of_its_worktree_root() {
    let fixture = Fixture::new([
        workspace("creator", "/managed/hash/topic/app", TOPIC, "prj"),
        plain("other", "/other"),
        workspace("attached", TOPIC, TOPIC, "prj"),
    ]);
    fixture.walk("/other").send(Ok(used(1))).unwrap();
    fixture.walk(TOPIC).send(Ok(used(7))).unwrap();

    fixture.scan();
    let complete = fixture.complete().await;

    assert_eq!(
        statuses(&complete),
        [
            ("creator", EntryStatus::Measured, Some(7)),
            ("other", EntryStatus::Measured, Some(1)),
            ("attached", EntryStatus::Measured, Some(7))
        ]
    );
    assert_eq!(complete.entries[0].path, TOPIC);
    assert_eq!(fixture.measured(), [TOPIC, "/other"]);
}

#[tokio::test]
async fn missing_unreadable_and_crashed_walks_end_without_a_size() {
    let fixture = Fixture::new([
        plain("missing", "/missing"),
        plain("unreadable", "/unreadable"),
        plain("crashed", "/crashed"),
    ]);
    fixture
        .walk("/missing")
        .send(Err(MeterError::Missing))
        .unwrap();
    fixture
        .walk("/unreadable")
        .send(Err(MeterError::Unreadable))
        .unwrap();
    // Without an outcome the fake meter panics.
    drop(fixture.walk("/crashed"));

    fixture.scan();

    assert_eq!(
        statuses(&fixture.complete().await),
        [
            ("missing", EntryStatus::Missing, None),
            ("unreadable", EntryStatus::Failed, None),
            ("crashed", EntryStatus::Failed, None)
        ]
    );
}

/// A super workspace registered on the directory `cwd`.
fn super_workspace(id: &str, cwd: &str) -> PersistedWorkspaceRecord {
    PersistedWorkspaceRecord {
        super_workspace: Some(SuperWorkspace {
            members: Vec::new(),
        }),
        ..plain(id, cwd)
    }
}

fn archived(record: PersistedWorkspaceRecord) -> PersistedWorkspaceRecord {
    PersistedWorkspaceRecord {
        archived_at: Some("2026-01-02T00:00:00.000Z".to_owned()),
        ..record
    }
}

/// Scan `fixture` without waiting for any walk: each entry's `path` and `reclaim_path`.
async fn planned(fixture: &Fixture) -> Vec<(String, Option<String>)> {
    let entries = fixture.scan().entries;
    fixture.runtime.cancellation.cancel();
    fixture.runtime.tasks.close();
    fixture.runtime.tasks.wait().await;
    entries
        .into_iter()
        .map(|entry| (entry.path, entry.reclaim_path))
        .collect()
}

fn paths(path: &str, reclaim_path: Option<&str>) -> (String, Option<String>) {
    (path.to_owned(), reclaim_path.map(str::to_owned))
}

/// Archive the Workspace `id` over the fixture's registry and adapter.
fn archive(fixture: &Fixture, id: &str) {
    service(&Projects::default(), &fixture.workspaces, &fixture.managed)
        .archive(
            &ArchiveWorktree {
                worktree_path: None,
                repo_root: None,
                worktree_slug: None,
                branch_name: None,
                workspace_id: Some(id.to_owned()),
                scope: ArchiveScope::Workspace,
            },
            "archived",
        )
        .unwrap();
}

#[tokio::test]
async fn the_reclaim_path_is_the_directory_archiving_the_last_workspace_deletes() {
    let external = PersistedWorkspaceRecord {
        is_managed_worktree: false,
        ..workspace("external", "/elsewhere/topic", "/elsewhere/topic", "prj")
    };
    let checkout = PersistedWorkspaceRecord {
        kind: PersistedWorkspaceKind::LocalCheckout,
        is_managed_worktree: false,
        ..workspace("checkout", "/repo/app", "/repo", "prj")
    };
    for (record, path, reclaim_path) in [
        (
            workspace("managed", "/managed/hash/topic/app", TOPIC, "prj"),
            TOPIC,
            Some(TOPIC),
        ),
        (super_workspace("super", SUPER), SUPER, Some(SUPER)),
        (external, "/elsewhere/topic", None),
        (checkout, "/repo", None),
        (plain("directory", "/plain"), "/plain", None),
    ] {
        let id = record.workspace_id.clone();
        let fixture = Fixture::new([record]);

        assert_eq!(planned(&fixture).await, [paths(path, reclaim_path)], "{id}");

        archive(&fixture, &id);
        let expected: Vec<_> = reclaim_path.into_iter().collect();
        assert_eq!(fixture.managed.removals(), expected, "{id}");
    }
}

#[tokio::test]
async fn a_workspace_inside_a_super_workspace_reclaims_the_whole_directory() {
    let member = "/managed/brave-otter/repo";
    let fixture = Fixture::new([
        workspace("inside", member, member, "prj"),
        super_workspace("super", SUPER),
    ]);

    assert_eq!(
        planned(&fixture).await,
        [paths(member, Some(SUPER)), paths(SUPER, Some(SUPER))]
    );
}

#[tokio::test]
async fn an_archived_super_workspace_still_gives_its_directory_to_the_last_workspace_inside() {
    let inside = "/managed/brave-otter/repo/app";
    let fixture = Fixture::new([super_workspace("super", SUPER), plain("inside", inside)]);
    archive(&fixture, "super");
    assert!(fixture.managed.removals().is_empty());

    assert_eq!(planned(&fixture).await, [paths(inside, Some(SUPER))]);

    archive(&fixture, "inside");
    assert_eq!(fixture.managed.removals(), [SUPER]);
}

#[tokio::test]
async fn one_deleted_directory_has_one_spelling_in_a_scan() {
    let (linked_topic, linked_super) = ("/link/hash/topic", "/link/brave-otter");
    // The first entry measuring a directory names it, also for one that deletes nothing.
    let fixture = Fixture::new([
        plain("opened", linked_topic),
        workspace("creator", TOPIC, TOPIC, "prj"),
        plain("inside", "/managed/brave-otter/repo"),
        super_workspace("super", linked_super),
        plain("again", SUPER),
    ]);
    assert_eq!(
        planned(&fixture).await,
        [
            paths(linked_topic, None),
            paths(linked_topic, Some(linked_topic)),
            paths("/managed/brave-otter/repo", Some(linked_super)),
            paths(linked_super, Some(linked_super)),
            paths(linked_super, Some(linked_super)),
        ]
    );

    // With no entry measuring the directory, all that delete it still agree.
    let fixture = Fixture::new([
        archived(super_workspace("super", linked_super)),
        plain("one", "/managed/brave-otter/one"),
        plain("two", "/link/brave-otter/two"),
    ]);
    assert_eq!(
        planned(&fixture).await,
        [
            paths("/managed/brave-otter/one", Some(linked_super)),
            paths("/link/brave-otter/two", Some(linked_super)),
        ]
    );
}

#[tokio::test]
async fn a_scan_walks_at_most_four_directories_at_once_without_the_shared_job_budget() {
    let paths: Vec<_> = (0..6).map(|index| format!("/{index}")).collect();
    let fixture = Fixture::new(paths.iter().map(|path| plain(path, path)));
    let _jobs = fixture.runtime.jobs.clone().acquire_many_owned(3).await;
    let mut walks: Vec<_> = paths.iter().map(|path| fixture.walk(path)).collect();

    fixture.scan();
    assert_eq!(fixture.storage.progress.borrow().walkers, CONCURRENT_WALKS);

    // Directories are taken in order, so the last two wait for a free walker.
    walks.remove(0).send(Ok(used(1))).unwrap();
    let partial = fixture
        .until(|snapshot| snapshot.entries[0].status == EntryStatus::Measured)
        .await;
    assert_eq!(partial.state, ScanState::Scanning);
    for walk in walks {
        walk.send(Ok(used(1))).unwrap();
    }
    fixture.complete().await;
    assert_eq!(fixture.measured(), paths);
}

#[tokio::test]
async fn draining_stops_the_walks_and_refuses_another_scan() {
    let paths: Vec<_> = (0..6).map(|index| format!("/{index}")).collect();
    let fixture = Fixture::new(paths.iter().map(|path| plain(path, path)));
    let _walks: Vec<_> = paths.iter().map(|path| fixture.walk(path)).collect();
    fixture.scan();

    fixture.runtime.cancellation.cancel();
    fixture.runtime.tasks.close();
    fixture.runtime.tasks.wait().await;

    let stopped = fixture.storage.snapshot();
    assert_eq!(stopped.state, ScanState::Scanning);
    assert_eq!(stopped.completed_at, None);
    assert!(
        stopped
            .entries
            .iter()
            .all(|entry| entry.status == EntryStatus::Pending)
    );
    assert!(fixture.measured().len() <= CONCURRENT_WALKS);

    let idle = Fixture::new([plain("one", "/one")]);
    idle.runtime.cancellation.cancel();
    assert_eq!(
        idle.storage.scan(&idle.runtime),
        Err(StorageError::Draining)
    );
    assert_eq!(idle.storage.snapshot(), StorageSnapshot::default());
}

#[derive(Debug)]
struct StubLayerFs {
    stores: Mutex<Vec<domain::workspace::worktrees::LayerFsStoreUsage>>,
    compact_result: Mutex<
        Result<
            Vec<domain::workspace::worktrees::LayerFsCompactOutcome>,
            domain::workspace::worktrees::WorktreeError,
        >,
    >,
    doctor_result: Mutex<
        Result<
            Vec<domain::workspace::worktrees::LayerFsDoctorOutcome>,
            domain::workspace::worktrees::WorktreeError,
        >,
    >,
    after_compact_stores: Mutex<Option<Vec<domain::workspace::worktrees::LayerFsStoreUsage>>>,
    compact_filters: Mutex<Vec<Option<String>>>,
    doctor_filters: Mutex<Vec<Option<String>>>,
}

impl StubLayerFs {
    fn with_stores(stores: Vec<domain::workspace::worktrees::LayerFsStoreUsage>) -> Self {
        Self {
            stores: Mutex::new(stores),
            compact_result: Mutex::new(Ok(Vec::new())),
            doctor_result: Mutex::new(Ok(Vec::new())),
            after_compact_stores: Mutex::new(None),
            compact_filters: Mutex::new(Vec::new()),
            doctor_filters: Mutex::new(Vec::new()),
        }
    }
}

impl LayerFsStorage for StubLayerFs {
    fn workspace_usage(
        &self,
        _path: &Path,
    ) -> Result<
        Option<domain::workspace::worktrees::LayerFsWorkspaceUsage>,
        domain::workspace::worktrees::WorktreeError,
    > {
        Ok(None)
    }

    fn stores(
        &self,
    ) -> Result<
        Vec<domain::workspace::worktrees::LayerFsStoreUsage>,
        domain::workspace::worktrees::WorktreeError,
    > {
        Ok(self.stores.lock().expect("stores lock").clone())
    }

    fn compact(
        &self,
        store: Option<&str>,
    ) -> Result<
        Vec<domain::workspace::worktrees::LayerFsCompactOutcome>,
        domain::workspace::worktrees::WorktreeError,
    > {
        self.compact_filters
            .lock()
            .expect("filter lock")
            .push(store.map(str::to_owned));
        let result = self.compact_result.lock().expect("compact lock").clone();
        if result.is_ok()
            && let Some(updated) = self
                .after_compact_stores
                .lock()
                .expect("after compact lock")
                .take()
        {
            *self.stores.lock().expect("stores lock") = updated;
        }
        result
    }

    fn doctor(
        &self,
        store: Option<&str>,
    ) -> Result<
        Vec<domain::workspace::worktrees::LayerFsDoctorOutcome>,
        domain::workspace::worktrees::WorktreeError,
    > {
        self.doctor_filters
            .lock()
            .expect("doctor filter lock")
            .push(store.map(str::to_owned));
        self.doctor_result.lock().expect("doctor lock").clone()
    }
}

#[tokio::test]
async fn scan_records_layerfs_store_summaries_and_entry_store_ids() {
    let store_before = domain::workspace::worktrees::LayerFsStoreUsage {
        store: "store-alpha".to_owned(),
        physical_bytes: 2_000,
        logical_bytes: 10_000,
        stored_bytes: 1_500,
        reusable_bytes: 500,
        mounted_workspaces: 2,
        needs_compact: true,
    };
    let store_after = domain::workspace::worktrees::LayerFsStoreUsage {
        physical_bytes: 1_500,
        reusable_bytes: 0,
        needs_compact: false,
        ..store_before.clone()
    };
    let layerfs = Arc::new(StubLayerFs::with_stores(vec![store_before.clone()]));
    *layerfs.compact_result.lock().expect("compact lock") =
        Ok(vec![domain::workspace::worktrees::LayerFsCompactOutcome {
            store: "store-alpha".to_owned(),
            freed_bytes: 500,
            physical_bytes_before: 2_000,
            physical_bytes_after: 1_500,
            busy_workspaces: 0,
        }]);
    *layerfs.after_compact_stores.lock().expect("after lock") = Some(vec![store_after.clone()]);
    *layerfs.doctor_result.lock().expect("doctor lock") =
        Ok(vec![domain::workspace::worktrees::LayerFsDoctorOutcome {
            store: "store-alpha".to_owned(),
            ok: true,
            message: None,
        }]);

    let (workspaces, managed) = (Workspaces::default(), Managed::default());
    workspaces
        .records
        .lock()
        .expect("records")
        .push(workspace("wt", TOPIC, TOPIC, "prj"));
    let meter = Arc::new(Meter::default());
    let (sender, receiver) = oneshot::channel();
    meter
        .outcomes
        .lock()
        .expect("outcomes")
        .insert(TOPIC.to_owned(), receiver);
    sender
        .send(Ok(DirectoryUsage {
            bytes: 5_000,
            truncated: false,
            layerfs_store: Some("store-alpha".to_owned()),
        }))
        .expect("send outcome");

    let storage = WorkspaceStorage::new(Box::new(workspaces), Box::new(managed), meter)
        .with_layerfs(layerfs.clone());
    let runtime = runtime();
    storage.scan(&runtime).expect("start scan");
    let complete = storage
        .progress
        .subscribe()
        .wait_for(|progress| progress.snapshot.state == ScanState::Complete)
        .await
        .expect("wait complete")
        .snapshot
        .clone();

    assert_eq!(
        complete.entries[0].layerfs_store.as_deref(),
        Some("store-alpha")
    );
    assert_eq!(
        complete.layerfs_stores,
        vec![LayerFsStoreEntry::from(store_before)]
    );

    let compacted = storage.compact(Some("store-alpha")).expect("compact");
    assert_eq!(
        *layerfs.compact_filters.lock().expect("filter"),
        vec![Some("store-alpha".to_owned())]
    );
    assert_eq!(compacted.outcomes.len(), 1);
    assert_eq!(compacted.outcomes[0].freed_bytes, 500);
    assert_eq!(
        compacted.layerfs_stores,
        vec![LayerFsStoreEntry::from(store_after.clone())]
    );
    assert_eq!(
        storage.snapshot().layerfs_stores,
        vec![LayerFsStoreEntry::from(store_after)]
    );

    let checked = storage.doctor(None).expect("doctor");
    assert_eq!(
        *layerfs.doctor_filters.lock().expect("doctor filter"),
        vec![None]
    );
    assert_eq!(checked.outcomes.len(), 1);
    assert!(checked.outcomes[0].ok);
}

#[tokio::test]
async fn scan_with_no_workspaces_still_collects_idle_layerfs_stores() {
    let idle_store = domain::workspace::worktrees::LayerFsStoreUsage {
        store: "idle-store".to_owned(),
        physical_bytes: 4_096,
        logical_bytes: 0,
        stored_bytes: 0,
        reusable_bytes: 4_096,
        mounted_workspaces: 0,
        needs_compact: true,
    };
    let layerfs = Arc::new(StubLayerFs::with_stores(vec![idle_store.clone()]));
    let storage = WorkspaceStorage::new(
        Box::new(Workspaces::default()),
        Box::new(Managed::default()),
        Arc::new(Meter::default()),
    )
    .with_layerfs(layerfs);
    let runtime = runtime();
    storage.scan(&runtime).expect("start scan");
    let complete = storage
        .progress
        .subscribe()
        .wait_for(|progress| progress.snapshot.state == ScanState::Complete)
        .await
        .expect("wait complete")
        .snapshot
        .clone();

    assert_eq!(complete.entries, Vec::new());
    assert_eq!(
        complete.layerfs_stores,
        vec![LayerFsStoreEntry::from(idle_store)]
    );
}
