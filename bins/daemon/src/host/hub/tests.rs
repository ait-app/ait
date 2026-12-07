use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};

use model::hub::{OutboxStore, StoreError};
use serde_json::json;
use uuid::Uuid;

use super::*;

mod delivery;
mod wire;

#[derive(Debug, Default)]
pub(super) struct MemoryStore {
    pub(super) document: Mutex<Value>,
    pub(super) fail: AtomicBool,
}

impl OutboxStore for MemoryStore {
    fn load(&self) -> Result<Value, StoreError> {
        Ok(self.document.lock().unwrap().clone())
    }
    fn save(&self, document: &[u8]) -> Result<(), StoreError> {
        if self.fail.load(Ordering::Relaxed) {
            return Err(StoreError);
        }
        *self.document.lock().unwrap() =
            serde_json::from_slice(document).map_err(|_| StoreError)?;
        Ok(())
    }
}

/// Both publication methods, as advertised by a current center.
pub(super) fn methods() -> Vec<String> {
    vec![EVENTS.to_owned(), DIRECTORY.to_owned()]
}

pub(super) fn scope() -> Scope {
    Scope {
        center: "https://center.example/".to_owned(),
        node_session_id: Uuid::new_v4(),
    }
}

pub(super) fn sources(directory: &std::path::Path) -> Sources {
    use domain::agent_runtime::registry::AgentRuntimeRegistry;
    use model::workspace::registry::{ProjectRegistry, WorkspaceRegistry};
    let projects = persistence::storage::registry::FileBackedProjectRegistry::new(
        directory.join("projects.json"),
    );
    let workspaces = persistence::storage::registry::FileBackedWorkspaceRegistry::new(
        directory.join("workspaces.json"),
    );
    let agents = persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry::new(
        directory.join("agents.json"),
    );
    projects.initialize().unwrap();
    workspaces.initialize().unwrap();
    agents.initialize().unwrap();
    Sources {
        projects: Arc::new(projects),
        workspaces: Arc::new(workspaces),
        agents: Arc::new(agents),
        changes: model::changes::Changes::default(),
        senders: None,
    }
}

#[derive(Debug)]
struct FakeCenter {
    state: watch::Sender<LinkState>,
    calls: Mutex<Vec<(Scope, &'static str, Value)>>,
    results: Mutex<VecDeque<Result<Value, CallError>>>,
}

impl FakeCenter {
    fn snapshot(&self) -> LinkState {
        self.state.borrow().clone()
    }
}

#[async_trait::async_trait]
impl Center for FakeCenter {
    fn state(&self) -> watch::Receiver<LinkState> {
        self.state.subscribe()
    }
    async fn call(
        &self,
        scope: Scope,
        method: &'static str,
        params: Value,
    ) -> Result<Value, CallError> {
        self.calls
            .lock()
            .unwrap()
            .push((scope, method, params.clone()));
        self.results.lock().unwrap().pop_front().unwrap_or_else(|| {
            Ok(if method == EVENTS {
                json!({"cursor":1,"inserted":true})
            } else {
                json!({"revision":params["revision"],"changed":true})
            })
        })
    }
}

fn application() -> (
    Arc<Application>,
    Arc<FakeCenter>,
    Arc<MemoryStore>,
    tempfile::TempDir,
) {
    let directory = tempfile::tempdir().unwrap();
    let center = Arc::new(FakeCenter {
        state: watch::channel(LinkState {
            scope: Some(scope()),
            online: true,
            link: Some(Uuid::new_v4()),
            methods: vec![EVENTS.to_owned(), DIRECTORY.to_owned()],
            account: None,
        })
        .0,
        calls: Mutex::new(Vec::new()),
        results: Mutex::new(VecDeque::new()),
    });
    application_with(center, directory, sources)
}

/// As [`application`], with `sources` making the publication sources of its directory.
fn application_with(
    center: Arc<FakeCenter>,
    directory: tempfile::TempDir,
    sources: impl FnOnce(&std::path::Path) -> Sources,
) -> (
    Arc<Application>,
    Arc<FakeCenter>,
    Arc<MemoryStore>,
    tempfile::TempDir,
) {
    let store = Arc::new(MemoryStore::default());
    let app = Arc::new(Application {
        center: center.clone(),
        sources: sources(directory.path()),
        server: "server".to_owned(),
        outbox: Arc::new(Mutex::new(Outbox::open(store.clone()).unwrap())),
        markers: Mutex::default(),
        changed: tokio::sync::Notify::new(),
        cancel: CancellationToken::new(),
        native: true,
    });
    (app, center, store, directory)
}

#[tokio::test]
async fn retry_and_restart_use_the_same_event_id_and_business_success_removes_it() {
    let (app, center, store, _directory) = application();
    let scope = center.state.borrow().scope.clone().unwrap();
    app.outbox.lock().unwrap().activate(&scope, 0).unwrap();
    let params = json!({"eventId":Uuid::new_v4(),"method":"status.server_info","params":{}});
    app.outbox
        .lock()
        .unwrap()
        .enqueue(&scope, params.clone(), Utc::now().timestamp_millis())
        .unwrap();
    center
        .results
        .lock()
        .unwrap()
        .push_back(Err(CallError::Rejected("push_capacity".to_owned())));
    assert!(app.attempt(center.snapshot()).await.is_err());
    *app.outbox.lock().unwrap() = Outbox::open(store.clone()).unwrap();
    assert!(app.attempt(center.snapshot()).await.unwrap());
    let calls = center.calls.lock().unwrap();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].2, params);
    assert_eq!(calls[1].2, params);
    assert!(
        app.outbox
            .lock()
            .unwrap()
            .next(&scope, &methods(), Utc::now().timestamp_millis())
            .is_none()
    );
}

#[tokio::test]
async fn rejected_events_are_quarantined_and_invalid_replies_remain_pending() {
    let (app, center, _store, _directory) = application();
    let scope = center.state.borrow().scope.clone().unwrap();
    app.outbox.lock().unwrap().activate(&scope, 0).unwrap();
    for _ in 0..2 {
        app.outbox
            .lock()
            .unwrap()
            .enqueue(
                &scope,
                json!({"eventId":Uuid::new_v4(),"method":"status.server_info","params":{}}),
                Utc::now().timestamp_millis(),
            )
            .unwrap();
    }
    center.results.lock().unwrap().extend([
        Err(CallError::Rejected("conflict".to_owned())),
        Ok(json!({})),
    ]);
    assert!(app.attempt(center.snapshot()).await.unwrap());
    assert!(app.attempt(center.snapshot()).await.is_err());
    assert!(app.attempt(center.snapshot()).await.unwrap());
    assert!(
        app.outbox
            .lock()
            .unwrap()
            .next(&scope, &methods(), Utc::now().timestamp_millis())
            .is_none()
    );
}

#[tokio::test]
async fn reconciliation_publishes_three_directories_and_fresh_link_republishes_same_revisions() {
    let (app, center, _store, _directory) = application();
    app.reconcile(center.snapshot(), true).await.unwrap();
    for _ in 0..3 {
        assert!(app.attempt(center.snapshot()).await.unwrap());
    }
    assert!(!app.attempt(center.snapshot()).await.unwrap());
    app.reconcile(center.snapshot(), false).await.unwrap();
    assert!(!app.attempt(center.snapshot()).await.unwrap());
    app.reconcile(center.snapshot(), true).await.unwrap();
    for _ in 0..3 {
        assert!(app.attempt(center.snapshot()).await.unwrap());
    }
    let calls = center.calls.lock().unwrap();
    assert_eq!(calls.len(), 6);
    for index in 0..3 {
        assert_eq!(calls[index].2, calls[index + 3].2);
        assert_eq!(calls[index].2["revision"], 1);
        assert_eq!(calls[index].2["items"], json!([]));
    }
}

#[tokio::test]
async fn ingress_uses_discovered_capabilities_keeps_offline_authority_and_refuses_old_scope() {
    let (app, center, _store, _directory) = application();
    let (sender, mut receiver) = mpsc::channel(1);
    let ingress = Ingress {
        state: center.state(),
        queue: sender,
        bytes: Arc::new(Semaphore::new(INGRESS_BYTES)),
        changes: app.sources.changes.clone(),
        native: true,
        overflowing: AtomicBool::new(false),
        senders: None,
    };
    let payload = json!({
        "terminalId":"terminal","workspaceId":"workspace","title":"Done","body":"Completed"
    });
    center.state.send_modify(|state| state.methods.clear());
    assert!(!ingress.publish("terminal_attention_required", &payload));
    assert!(receiver.try_recv().is_err());
    center.state.send_modify(|state| {
        state.methods.push(EVENTS.to_owned());
        state.online = false;
    });
    assert!(ingress.publish("terminal_attention_required", &payload));
    let incoming = receiver.recv().await.unwrap();
    center
        .state
        .send_modify(|state| state.scope = Some(scope()));
    app.store_event(&incoming).await.unwrap();
    assert!(center.calls.lock().unwrap().is_empty());
    assert!(
        app.outbox
            .lock()
            .unwrap()
            .next(&incoming.scope, &methods(), Utc::now().timestamp_millis())
            .is_none()
    );
}

#[tokio::test]
async fn cancellation_flushes_accepted_ingress_without_waiting_for_network() {
    let (app, center, store, _directory) = application();
    center.state.send_modify(|state| state.online = false);
    let (sender, receiver) = mpsc::channel(INGRESS_EVENTS);
    let ingress = Ingress {
        state: center.state(),
        queue: sender,
        bytes: Arc::new(Semaphore::new(INGRESS_BYTES)),
        changes: app.sources.changes.clone(),
        native: true,
        overflowing: AtomicBool::new(false),
        senders: None,
    };
    assert!(ingress.publish(
        "terminal_attention_required",
        &json!({"terminalId":"t","title":"Done","body":"Completed"})
    ));
    app.cancel.cancel();
    app.clone().spool(receiver).await;
    let recovered = Outbox::open(store).unwrap();
    let job = recovered
        .next(
            center.state.borrow().scope.as_ref().unwrap(),
            &methods(),
            Utc::now().timestamp_millis(),
        )
        .unwrap();
    assert_eq!(job.entry.params["notification"]["title"], "Done");
    assert!(center.calls.lock().unwrap().is_empty());
}

/// Remembers one sender for the Agent `agent`.
#[derive(Debug)]
struct OneSender(Value);

impl model::hub::TurnSenders for OneSender {
    fn turn_sender(&self, agent: &str) -> Option<Value> {
        (agent == "agent").then(|| self.0.clone())
    }
}

#[tokio::test]
async fn ingress_names_who_a_turn_is_owed_to_only_to_a_center_that_names_the_account() {
    let (app, center, _store, _directory) = application();
    let (sender, mut receiver) = mpsc::channel(INGRESS_EVENTS);
    let visitor = Uuid::new_v4();
    let ingress = Ingress {
        state: center.state(),
        queue: sender,
        bytes: Arc::new(Semaphore::new(INGRESS_BYTES)),
        changes: app.sources.changes.clone(),
        native: false,
        overflowing: AtomicBool::new(false),
        senders: Some(Arc::new(OneSender(
            json!({"kind":"guest","userId":visitor}),
        ))),
    };
    let attention = |agent: &str| json!({"agentId":agent,"reason":"finished","timestamp":"now"});
    let mut published = async |method: &str, params: Value| {
        // The result only says who owns the native notification, not whether it was queued.
        ingress.publish(method, &params);
        let incoming = receiver.recv().await.unwrap();
        incoming
            .event
            .publication(&app.sources, "server", false)
            .unwrap()
    };
    // A center that predates account IDs would refuse the fields.
    let legacy = published("agent_attention_required", attention("agent")).await;
    assert!(legacy.get("userId").is_none());
    center
        .state
        .send_modify(|state| state.account = Some(Uuid::new_v4()));
    let owed = published("agent_attention_required", attention("agent")).await;
    assert_eq!(owed["userId"], json!(visitor));
    for (method, params) in [
        ("agent_attention_required", attention("other")),
        (
            "terminal_attention_required",
            json!({"terminalId":"t","title":"Done","body":"Completed"}),
        ),
    ] {
        assert!(published(method, params).await.get("userId").is_none());
    }
}

/// Reconciliation republishes current attention and the journal keeps one publication per
/// attention, so the copy it writes must be as good as the one the event itself brings.
#[tokio::test]
async fn attention_found_by_reconciliation_names_who_it_is_owed_to() {
    let (_, center, _, directory) = application();
    let visitor = Uuid::new_v4();
    center
        .state
        .send_modify(|state| state.account = Some(Uuid::new_v4()));
    let (app, center, _store, _directory) = application_with(center, directory, |path| Sources {
        senders: Some(Arc::new(OneSender(
            json!({"kind":"guest","userId":visitor}),
        ))),
        ..sources(path)
    });
    let record: domain::agent_runtime::PersistedAgentRuntimeRecord =
        serde_json::from_value(json!({
            "id":"agent","provider":"test","cwd":"/work","createdAt":"now","updatedAt":"now",
            "workspaceId":"workspace","title":"Task","requiresAttention":true,
            "attentionReason":"finished","attentionTimestamp":Utc::now().to_rfc3339(),
        }))
        .unwrap();
    app.sources.agents.upsert(&record).unwrap();
    app.reconcile(center.snapshot(), false).await.unwrap();
    let scope = center.snapshot().scope.unwrap();
    let job = app
        .outbox
        .lock()
        .unwrap()
        .next(&scope, &[EVENTS.to_owned()], Utc::now().timestamp_millis())
        .unwrap();
    assert_eq!(job.entry.params["method"], "agent_attention_required");
    assert_eq!(job.entry.params["userId"], json!(visitor));
}

async fn wait_for(ready: impl Fn() -> bool) {
    tokio::time::timeout(Duration::from_secs(3), async {
        while !ready() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn background_workers_spool_offline_and_deliver_after_link_returns() {
    let (app, center, store, _directory) = application();
    center.state.send_modify(|state| state.online = false);
    let (sender, receiver) = mpsc::channel(INGRESS_EVENTS);
    let ingress = Ingress {
        state: center.state(),
        queue: sender,
        bytes: Arc::new(Semaphore::new(INGRESS_BYTES)),
        changes: app.sources.changes.clone(),
        native: true,
        overflowing: AtomicBool::new(false),
        senders: None,
    };
    let spool = app.clone();
    let spool = tokio::spawn(spool.spool(receiver));
    let delivery = app.clone();
    let delivery = tokio::spawn(async move { delivery.deliver().await });
    assert!(ingress.publish(
        "terminal_attention_required",
        &json!({"terminalId":"terminal","title":"Done","body":"Completed"})
    ));
    wait_for(|| {
        store.document.lock().unwrap()["events"]
            .as_array()
            .is_some_and(|events| events.len() == 1)
    })
    .await;
    assert!(center.calls.lock().unwrap().is_empty());
    center.state.send_modify(|state| state.online = true);
    wait_for(|| center.calls.lock().unwrap().len() >= 4).await;
    assert_eq!(
        center
            .calls
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, method, _)| *method == EVENTS)
            .count(),
        1
    );
    app.cancel.cancel();
    tokio::time::timeout(Duration::from_secs(3), async {
        spool.await.unwrap();
        delivery.await.unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn migration_default_publishes_events_without_claiming_legacy_native_notifications() {
    let (mut app, center, _store, _directory) = application();
    Arc::get_mut(&mut app).unwrap().native = false;
    let (sender, mut receiver) = mpsc::channel(INGRESS_EVENTS);
    let ingress = Ingress {
        state: center.state(),
        queue: sender,
        bytes: Arc::new(Semaphore::new(INGRESS_BYTES)),
        changes: app.sources.changes.clone(),
        native: false,
        overflowing: AtomicBool::new(false),
        senders: None,
    };
    assert!(!ingress.publish(
        "terminal_attention_required",
        &json!({"terminalId":"terminal","title":"Done","body":"Completed"})
    ));
    app.store_event(&receiver.recv().await.unwrap())
        .await
        .unwrap();
    let job = app
        .outbox
        .lock()
        .unwrap()
        .next(
            center.snapshot().scope.as_ref().unwrap(),
            &methods(),
            Utc::now().timestamp_millis(),
        )
        .unwrap();
    assert!(job.entry.params.get("notification").is_none());
    assert!(app.attempt(center.snapshot()).await.unwrap());
}

#[tokio::test]
async fn attention_cleared_before_retry_is_removed_without_a_native_delivery() {
    let (app, center, _store, _directory) = application();
    let scope = center.snapshot().scope.unwrap();
    {
        let mut outbox = app.outbox.lock().unwrap();
        outbox.activate(&scope, 0).unwrap();
        outbox
            .enqueue(
                &scope,
                json!({"eventId":Uuid::new_v4(),"method":"agent_attention_required",
        "params":{"agentId":"deleted","timestamp":"now","reason":"finished"},
        "notification":{"title":"Done","body":"Completed","data":{}}}),
                Utc::now().timestamp_millis(),
            )
            .unwrap();
    }
    assert!(app.attempt(center.snapshot()).await.unwrap());
    assert!(center.calls.lock().unwrap().is_empty());
    assert!(
        app.outbox
            .lock()
            .unwrap()
            .next(&scope, &methods(), Utc::now().timestamp_millis())
            .is_none()
    );
}
