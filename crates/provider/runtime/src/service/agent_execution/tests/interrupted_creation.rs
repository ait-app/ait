//! A keyed Agent creation that a daemon restart interrupted after its Agent was saved.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use domain::creation::Receipt;
use domain::creation::protocol::{Phase, Snapshot};
use model::creation::{Creations, ReceiptStore};

use super::*;

/// Receipts that outlive a worker, as the durable store outlives the daemon process.
#[derive(Debug, Default)]
struct Receipts(Mutex<BTreeMap<String, Receipt>>);

impl ReceiptStore for Receipts {
    fn snapshots(&self) -> Result<Vec<Snapshot>, model::ErrorCode> {
        let receipts = self.0.lock().unwrap();
        Ok(receipts
            .values()
            .map(|receipt| receipt.snapshot.clone())
            .collect())
    }

    fn get(&self, id: &str) -> Result<Option<Receipt>, model::ErrorCode> {
        Ok(self.0.lock().unwrap().get(id).cloned())
    }

    fn put(&self, receipt: Receipt) -> Result<(), model::ErrorCode> {
        self.0.lock().unwrap().insert(receipt.id.clone(), receipt);
        Ok(())
    }
}

impl Receipts {
    /// Put the only receipt back to `phase`, as a process killed before its next commit
    /// leaves it; a receipt that never reached `AgentReady` holds no Agent projection.
    fn rewind(&self, phase: Phase) {
        let mut receipts = self.0.lock().unwrap();
        let receipt = receipts.values_mut().next().unwrap();
        receipt.snapshot.phase = phase;
        if phase == Phase::Accepted {
            receipt.snapshot.agent = None;
        }
    }
}

/// How many native sessions the Codex fake was asked to start.
fn native_starts(fixture: &Fixture) -> usize {
    fixture
        .requests()
        .iter()
        .filter(|request| request["method"] == "thread/start")
        .count()
}

async fn create_keyed(execution: &AgentExecution, request: &Value) -> Value {
    execution
        .execute(Operation::Create, request.clone())
        .await
        .unwrap()
}

#[tokio::test]
async fn a_retry_resumes_the_agent_saved_before_a_restart_interrupted_its_creation() {
    for phase in [Phase::Accepted, Phase::AgentReady] {
        let fixture = Fixture::new();
        let receipts = Arc::new(Receipts::default());
        let request = json!({"idempotencyKey":"hub-conversation",
            "config":{"provider":"codex","cwd":fixture.cwd}});
        let (execution, registry) =
            worker_with_creations(&fixture, Creations::with_store(receipts.clone()).unwrap());
        let created = create_keyed(&execution, &request).await;
        let id = created["agentId"].as_str().unwrap();
        execution.shutdown().await.unwrap();
        receipts.rewind(phase);
        let starts = native_starts(&fixture);

        let (restarted, _) =
            worker_with_creations(&fixture, Creations::with_store(receipts.clone()).unwrap());
        let retried = create_keyed(&restarted, &request).await;

        assert_eq!(retried["agentId"], id, "{phase:?}");
        assert_eq!(retried["agent"]["id"], id, "{phase:?}");
        assert_eq!(retried["error"], Value::Null, "{phase:?}");
        assert_eq!(retried["creation"]["phase"], "completed", "{phase:?}");
        assert!(retried["creation"].get("outcomeUnknown").is_none());
        // The saved Agent is the result: nothing is created or started again.
        assert_eq!(native_starts(&fixture), starts, "{phase:?}");
        assert_eq!(registry.list().unwrap().len(), 1, "{phase:?}");
        let replayed = create_keyed(&restarted, &request).await;
        assert_eq!(replayed["creation"], retried["creation"], "{phase:?}");
        restarted.shutdown().await.unwrap();
    }
}

#[tokio::test]
async fn an_interrupted_creation_stays_uncertain_with_a_prompt_or_without_a_saved_agent() {
    let fixture = Fixture::new();
    let receipts = Arc::new(Receipts::default());
    let prompted = json!({"idempotencyKey":"prompted","initialPrompt":"hello",
        "config":{"provider":"codex","cwd":fixture.cwd}});
    let (execution, registry) =
        worker_with_creations(&fixture, Creations::with_store(receipts.clone()).unwrap());
    let created = create_keyed(&execution, &prompted).await;
    let id = created["agentId"].as_str().unwrap().to_owned();
    execution
        .execute(Operation::Wait, json!({"agentId":id}))
        .await
        .unwrap();
    execution.shutdown().await.unwrap();
    receipts.rewind(Phase::AgentReady);

    // The Agent may have accepted the prompt, so the retry must not claim a clean result.
    let (restarted, _) =
        worker_with_creations(&fixture, Creations::with_store(receipts.clone()).unwrap());
    let retried = create_keyed(&restarted, &prompted).await;
    assert_eq!(retried["agentId"], id.as_str());
    assert_eq!(retried["creation"]["phase"], "failed");
    assert_eq!(retried["creation"]["outcomeUnknown"], true);
    assert!(retried["error"].is_string());

    // Interrupted before the Agent was saved: there is nothing to resume.
    receipts.0.lock().unwrap().clear();
    let unsaved = json!({"idempotencyKey":"unsaved",
        "config":{"provider":"codex","cwd":fixture.cwd}});
    Creations::with_store(receipts.clone())
        .unwrap()
        .begin(
            domain::creation::protocol::Kind::Agent,
            "unsaved",
            json!({"config":unsaved["config"]}),
        )
        .unwrap();
    let retried = create_keyed(&restarted, &unsaved).await;
    assert_eq!(retried["creation"]["phase"], "failed");
    assert_eq!(retried["creation"]["outcomeUnknown"], true);
    assert_eq!(retried["agent"], Value::Null);
    assert_eq!(registry.list().unwrap().len(), 1);
    restarted.shutdown().await.unwrap();
}

/// What happens to a saved Agent before the restart.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Before {
    Nothing,
    /// The Agent is archived, as an attempt does with the Agent it rejects after the save.
    Archived,
    /// The Agent that the saved one names as its parent is deleted.
    Orphaned,
}

#[tokio::test]
async fn an_interrupted_creation_stays_uncertain_when_its_saved_agent_is_not_its_whole_result() {
    let fixture = Fixture::new();
    let receipts = Arc::new(Receipts::default());
    let config = json!({"provider":"codex","cwd":fixture.cwd});
    let plain = json!({"idempotencyKey":"plain","config":config});
    // An attempt arms auto-archive after the save.
    let archiving = json!({"idempotencyKey":"archiving","autoArchive":true,"config":config});
    for (request, before) in [
        (&plain, Before::Archived),
        (&plain, Before::Orphaned),
        (&archiving, Before::Nothing),
    ] {
        receipts.0.lock().unwrap().clear();
        let (execution, _) =
            worker_with_creations(&fixture, Creations::with_store(receipts.clone()).unwrap());
        let parent = create(&execution, &fixture).await["agentId"].clone();
        let mut request = request.clone();
        if before == Before::Orphaned {
            request["callerAgentId"] = parent.clone();
        }
        receipts.0.lock().unwrap().clear();
        let created = create_keyed(&execution, &request).await;
        let id = created["agentId"].as_str().unwrap();
        let change = match before {
            Before::Nothing => None,
            Before::Archived => Some(("agent.archive.request", json!({"agentId":id}))),
            Before::Orphaned => Some(("agent.delete.request", json!({"agentId":parent}))),
        };
        if let Some((method, params)) = change {
            execution
                .execute(Operation::parse(method).unwrap(), params)
                .await
                .unwrap();
        }
        execution.shutdown().await.unwrap();
        receipts.rewind(Phase::Accepted);

        let (restarted, _) =
            worker_with_creations(&fixture, Creations::with_store(receipts.clone()).unwrap());
        let retried = create_keyed(&restarted, &request).await;

        assert_eq!(retried["agentId"], id, "{before:?}");
        assert_eq!(retried["creation"]["phase"], "failed", "{before:?}");
        assert_eq!(retried["creation"]["outcomeUnknown"], true, "{before:?}");
        restarted.shutdown().await.unwrap();
    }
}
