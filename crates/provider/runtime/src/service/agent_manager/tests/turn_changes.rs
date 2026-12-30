use super::*;
use crate::storage::timeline::Timeline;
use model::workspace::git::{
    TurnBaseline, TurnChangeObserver, TurnChanges, TurnCheckpoint, TurnFileChange,
};
use tokio::sync::mpsc;

#[derive(Debug)]
struct Observer;

impl TurnChangeObserver for Observer {
    fn begin(&self, cwd: &str) -> Option<Box<dyn TurnBaseline>> {
        assert_eq!(cwd, spec().cwd);
        Some(Box::new(Self))
    }
}

fn changes(checkpoint: Option<TurnCheckpoint>) -> TurnChanges {
    TurnChanges {
        files: vec![TurnFileChange {
            path: "script.txt".to_owned(),
            added: true,
            deleted: false,
            additions: 1,
            deletions: 0,
            patch: Some("@@ -0,0 +1 @@\n+new".to_owned()),
        }],
        checkpoint,
    }
}

impl TurnBaseline for Observer {
    fn finish(self: Box<Self>) -> Option<TurnChanges> {
        Some(changes(None))
    }
}

/// Files that can be saved: the end of an observed turn has a checkpoint, and every other one
/// is reported to the channel.
#[derive(Debug)]
struct Saving(mpsc::UnboundedSender<String>);

#[derive(Debug)]
struct Saved;

impl TurnChangeObserver for Saving {
    fn begin(&self, _cwd: &str) -> Option<Box<dyn TurnBaseline>> {
        Some(Box::new(Saved))
    }

    fn checkpoint(&self, cwd: &str) {
        self.0.send(cwd.to_owned()).expect("test receives");
    }
}

impl TurnBaseline for Saved {
    fn finish(self: Box<Self>) -> Option<TurnChanges> {
        Some(changes(Some(TurnCheckpoint {
            backend: "layerfs",
            commit: "abc123".to_owned(),
        })))
    }
}

fn tool(kind: &str, turn: &str) -> provider_core::protocol::timeline::NativeItem {
    provider_core::protocol::timeline::NativeItem {
        key: format!("native:{turn}:tool"),
        turn_id: Some(turn.into()),
        timestamp: "2026-12-16T00:00:00Z".into(),
        item: serde_json::json!({"type":"tool_call","name":kind,"status":"completed",
            "callId":"tool","detail":{"type":kind,"command":"generate"}}),
    }
}

#[tokio::test]
async fn ignores_background_edits_during_a_read_only_turn_and_unrelated_history() {
    let (manager, _, client) = make_manager();
    let timeline = Timeline::memory().unwrap();
    let mut manager = manager
        .with_timeline(timeline.clone())
        .with_turn_changes(Arc::new(Observer));
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.send("agent-1", "hello").await.unwrap();
    client.0.lock().unwrap().events.extend([
        AgentTurnEvent::History(vec![tool("shell", "older")]),
        AgentTurnEvent::Timeline(tool("read", "native-turn")),
        AgentTurnEvent::Completed(None),
    ]);
    manager.poll().await.unwrap();
    let (_, rows) = timeline.read("agent-1").unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|row| row.entry.item["type"] == "tool_call"));
}

#[tokio::test]
async fn records_one_snapshot_on_settlement_without_a_native_edit() {
    let (manager, _, client) = make_manager();
    let timeline = Timeline::memory().unwrap();
    let mut manager = manager
        .with_timeline(timeline.clone())
        .with_turn_changes(Arc::new(Observer));
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.send("agent-1", "hello").await.unwrap();
    client.0.lock().unwrap().events.extend([
        AgentTurnEvent::Timeline(tool("shell", "native-turn")),
        AgentTurnEvent::Completed(None),
    ]);
    manager.poll().await.unwrap();
    manager.poll().await.unwrap();
    let (_, rows) = timeline.read("agent-1").unwrap();
    let snapshots: Vec<_> = rows
        .iter()
        .filter(|row| row.entry.item["kind"] == "turn-changes")
        .collect();
    assert_eq!(snapshots.len(), 1);
    assert_eq!(snapshots[0].entry.turn_id.as_deref(), Some("native-turn"));
    assert_eq!(
        snapshots[0].entry.item["data"]["files"][0]["path"],
        "script.txt"
    );
}

#[tokio::test]
async fn cancellation_settles_the_baseline_even_after_steering() {
    let (manager, _, client) = make_manager();
    client.0.lock().unwrap().steer_result = Ok(());
    let timeline = Timeline::memory().unwrap();
    let mut manager = manager
        .with_timeline(timeline.clone())
        .with_turn_changes(Arc::new(Observer));
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.send("agent-1", "hello").await.unwrap();
    manager.send_steering("agent-1", "more").await.unwrap();
    manager.poll().await.unwrap();
    assert!(timeline.read("agent-1").unwrap().1.is_empty());
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::History(vec![tool("edit", "native-turn")]));
    manager.poll().await.unwrap();
    manager.cancel("agent-1").await.unwrap();
    manager.poll().await.unwrap();
    let (_, rows) = timeline.read("agent-1").unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[1].entry.item["kind"], "turn-changes");
}

#[tokio::test]
async fn files_are_saved_when_an_approval_is_waited_for_and_when_any_turn_ends() {
    let (manager, _, client) = make_manager();
    let timeline = Timeline::memory().expect("timeline");
    let (saving, mut saved) = mpsc::unbounded_channel();
    let mut manager = manager
        .with_timeline(timeline.clone())
        .with_turn_changes(Arc::new(Saving(saving)));
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .expect("create");
    let push = |event| {
        let mut client = client.0.lock().expect("client");
        client.events.push_back(event);
    };

    manager.send("agent-1", "hello").await.expect("send");
    push(AgentTurnEvent::Timeline(tool("shell", "native-turn")));
    push(AgentTurnEvent::PermissionRequested(
        serde_json::json!({"id":"permission"}),
    ));
    manager.poll().await.expect("poll");
    assert_eq!(saved.recv().await, Some(spec().cwd));

    // The Timeline names the checkpoint of a turn that may have written, so no second is made.
    push(AgentTurnEvent::Completed(None));
    manager.poll().await.expect("poll");
    let (_, rows) = timeline.read("agent-1").expect("rows");
    let last = &rows.last().expect("row").entry.item;
    assert_eq!(last["kind"], "turn-changes");
    assert_eq!(
        last["data"]["checkpoint"],
        serde_json::json!({"backend":"layerfs","commit":"abc123"})
    );

    // A turn that only read adds no row, but someone else may have written meanwhile.
    manager.send("agent-1", "again").await.expect("send");
    push(AgentTurnEvent::Completed(None));
    manager.poll().await.expect("poll");
    assert_eq!(saved.recv().await, Some(spec().cwd));
    assert_eq!(timeline.read("agent-1").expect("rows").1.len(), rows.len());

    drop(manager);
    assert_eq!(saved.recv().await, None, "no other checkpoint was made");
}
