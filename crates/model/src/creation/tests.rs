use std::sync::atomic::{AtomicBool, Ordering};

use super::*;

#[derive(Debug, Default)]
struct Store {
    receipts: Mutex<BTreeMap<String, Receipt>>,
    fail: AtomicBool,
}

#[derive(Debug, Default)]
struct Publisher(Mutex<Vec<String>>);

impl crate::hub::EventPublisher for Publisher {
    fn publish(&self, method: &str, _: &Value) -> bool {
        self.0.lock().unwrap().push(method.to_owned());
        false
    }
}

#[test]
fn host_publisher_observes_only_committed_creation_receipts() {
    let store = Arc::new(Store::default());
    let creations = Creations::with_store(store.clone()).unwrap();
    let publisher = Arc::new(Publisher::default());
    creations.set_publisher(publisher.clone());
    store.fail.store(true, Ordering::Relaxed);
    assert!(creations.begin(Kind::Agent, "failed", json!({})).is_err());
    assert!(publisher.0.lock().unwrap().is_empty());
    store.fail.store(false, Ordering::Relaxed);
    creations.begin(Kind::Agent, "accepted", json!({})).unwrap();
    assert_eq!(
        publisher.0.lock().unwrap().as_slice(),
        &["agent.create.update"]
    );
}

impl ReceiptStore for Store {
    fn snapshots(&self) -> Result<Vec<Snapshot>, ErrorCode> {
        Ok(self
            .receipts
            .lock()
            .unwrap()
            .values()
            .map(|receipt| receipt.snapshot.clone())
            .collect())
    }

    fn get(&self, id: &str) -> Result<Option<Receipt>, ErrorCode> {
        Ok(self.receipts.lock().unwrap().get(id).cloned())
    }

    fn put(&self, receipt: Receipt) -> Result<(), ErrorCode> {
        if self.fail.load(Ordering::SeqCst) {
            return Err(ErrorCode::RegistryIo);
        }
        self.receipts
            .lock()
            .unwrap()
            .insert(receipt.id.clone(), receipt);
        Ok(())
    }
}

#[test]
fn injected_persistence_failure_does_not_claim_resources_or_publish_progress() {
    let store = Arc::new(Store::default());
    let creations = Creations::with_store(store.clone()).unwrap();
    let (outbound, mut receiver) = Outbound::new();
    let observer = creations.observe(Kind::Agent, "one", outbound).unwrap();
    observer.activate().unwrap();
    store.fail.store(true, Ordering::SeqCst);
    let intent = json!({"agentId":"reserved-agent"});
    assert!(matches!(
        creations.begin(Kind::Agent, "one", intent.clone()),
        Err(ErrorCode::RegistryIo)
    ));
    assert!(receiver.try_recv().is_err());
    assert!(store.snapshots().unwrap().is_empty());

    store.fail.store(false, Ordering::SeqCst);
    let admitted = creations.begin(Kind::Agent, "two", intent).unwrap();
    assert!(admitted.execute);
    assert_eq!(
        admitted.snapshot.agent_id.as_deref(),
        Some("reserved-agent")
    );
    assert_eq!(store.snapshots().unwrap().len(), 1);
}

/// A coordinator over `store` as a restarted process opens it: nothing is running.
fn restarted(store: &Arc<Store>) -> Creations {
    Creations::with_store(store.clone()).unwrap()
}

#[test]
fn interrupted_agent_creation_completes_with_its_saved_agent() {
    let store = Arc::new(Store::default());
    let intent = json!({"agentId":"saved-agent"});
    let admitted = Creations::with_store(store.clone())
        .unwrap()
        .begin(Kind::Agent, "key", intent.clone())
        .unwrap();
    assert!(admitted.execute);

    let creations = restarted(&store);
    let publisher = Arc::new(Publisher::default());
    creations.set_publisher(publisher.clone());
    let replayed = creations.begin(Kind::Agent, "key", intent.clone()).unwrap();
    assert!(!replayed.execute);
    assert_eq!(replayed.snapshot.phase, Phase::Failed);
    assert!(replayed.snapshot.outcome_unknown);

    let agent = json!({"id":"saved-agent","workspaceId":"workspace"});
    let completed = creations
        .complete_interrupted(&replayed.snapshot, &agent)
        .unwrap();

    assert_eq!(completed.phase, Phase::Completed);
    assert_eq!(completed.revision, replayed.snapshot.revision + 1);
    assert_eq!(completed.error, None);
    assert!(!completed.outcome_unknown);
    assert_eq!(completed.agent, Some(agent));
    assert_eq!(completed.workspace_id.as_deref(), Some("workspace"));
    assert_eq!(
        publisher.0.lock().unwrap().as_slice(),
        &["agent.create.update"]
    );
    // The completion is durable: the next process replays it as the result.
    let again = restarted(&store).begin(Kind::Agent, "key", intent).unwrap();
    assert!(!again.execute);
    assert_eq!(again.snapshot, completed);
}

#[test]
fn only_an_interrupted_agent_creation_is_completed_from_a_saved_agent() {
    let store = Arc::new(Store::default());
    let creations = Creations::with_store(store.clone()).unwrap();
    let agent = json!({"id":"agent"});

    // Still running in this process.
    let running = creations.begin(Kind::Agent, "running", json!({})).unwrap();
    let unchanged = creations
        .complete_interrupted(&running.snapshot, &agent)
        .unwrap();
    assert_eq!(unchanged, running.snapshot);

    // Failed with a recorded error: terminal receipts never change.
    let failed = creations.begin(Kind::Agent, "failed", json!({})).unwrap();
    let failed = creations
        .advance(&failed.snapshot, Phase::Failed, None, Some("boom".into()))
        .unwrap();
    let unchanged = creations.complete_interrupted(&failed, &agent).unwrap();
    assert_eq!(unchanged, failed);

    // An interrupted Workspace creation keeps its unknown outcome.
    let workspace = creations
        .begin(Kind::Workspace, "workspace", json!({}))
        .unwrap();
    let interrupted = restarted(&store)
        .complete_interrupted(&workspace.snapshot, &agent)
        .unwrap();
    assert_eq!(interrupted.phase, Phase::Failed);
    assert!(interrupted.outcome_unknown);
    assert_eq!(interrupted.agent, None);

    let unknown = Snapshot {
        idempotency_key: "never-began".to_owned(),
        ..running.snapshot
    };
    assert_eq!(
        creations.complete_interrupted(&unknown, &agent),
        Err(ErrorCode::InvalidMessage)
    );
}

#[test]
fn a_failed_write_leaves_an_interrupted_creation_uncertain() {
    let store = Arc::new(Store::default());
    let admitted = Creations::with_store(store.clone())
        .unwrap()
        .begin(Kind::Agent, "key", json!({}))
        .unwrap();
    let creations = restarted(&store);
    store.fail.store(true, Ordering::SeqCst);

    assert_eq!(
        creations.complete_interrupted(&admitted.snapshot, &json!({"id":"agent"})),
        Err(ErrorCode::RegistryIo)
    );

    store.fail.store(false, Ordering::SeqCst);
    let replayed = creations.snapshot(Kind::Agent, "key").unwrap().unwrap();
    assert_eq!(replayed.phase, Phase::Failed);
    assert!(replayed.outcome_unknown);
}
