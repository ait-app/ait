use provider_core::protocol::{prompt::AgentPrompt, timeline::NativeItem};

use super::*;
use crate::protocol::agent_execution::{ActiveTurnBehavior, QueueUpdateAction, QueueUpdateRequest};
use crate::service::agent_manager::delivery::DeliveryPlacement;
use crate::storage::timeline::Timeline;
use crate::storage::timeline::inbox::Receipt;

fn message(id: &str, text: &str) -> AgentPrompt {
    AgentPrompt {
        client_message_id: Some(id.into()),
        ..AgentPrompt::text(text)
    }
}

fn queue_request(
    message_id: &str,
    action: QueueUpdateAction,
    text: Option<&str>,
) -> QueueUpdateRequest {
    QueueUpdateRequest {
        agent_id: "agent-1".into(),
        message_id: message_id.into(),
        action,
        text: text.map(str::to_owned),
    }
}

fn subscribe(
    timeline: &Timeline,
) -> (
    tokio::sync::mpsc::Receiver<model::outbound::Queued>,
    model::events::Subscription,
) {
    let (outbound, receiver) = model::outbound::Outbound::new();
    let subscription = timeline.events().subscribe(
        "observer".into(),
        std::collections::BTreeSet::from(["agent-1".into()]),
        outbound,
    );
    subscription.activate().unwrap();
    (receiver, subscription)
}

fn drain_queue_events(
    receiver: &mut tokio::sync::mpsc::Receiver<model::outbound::Queued>,
) -> Vec<Value> {
    let mut events = Vec::new();
    while let Ok(frame) = receiver.try_recv() {
        let model::outbound::Frame::Text(text) = frame.message else {
            continue;
        };
        let value: Value = serde_json::from_str(&text).unwrap();
        if value["method"] == "agent_stream" && value["params"]["event"]["type"] == "queue_updated"
        {
            events.push(value["params"]["event"]["queue"].clone());
        }
    }
    events
}

async fn running_with_timeline(
    accept_rich_steer: bool,
) -> (AgentManager, MemoryRegistry, Timeline, FakeClient) {
    let (manager, registry, client) = make_manager();
    let timeline = Timeline::memory().unwrap();
    {
        let mut state = client.0.lock().unwrap();
        state.rich_steer = if accept_rich_steer {
            state.steer_result = Ok(());
            RichSteer::Accept
        } else {
            RichSteer::Reject
        };
    }
    let mut manager = manager.with_timeline(timeline.clone());
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.send("agent-1", "running").await.unwrap();
    (manager, registry, timeline, client)
}

#[tokio::test]
async fn deliver_reports_started_queued_and_steering_placements_and_retries() {
    let (mut manager, _, timeline, client) = running_with_timeline(true).await;
    let (mut events, _subscription) = subscribe(&timeline);

    let first = manager
        .deliver(
            "agent-1",
            &message("steer-1", "mid-turn"),
            ActiveTurnBehavior::Steer,
        )
        .await
        .unwrap();
    assert_eq!(first.message_id, "steer-1");
    assert_eq!(first.placement, DeliveryPlacement::Steering);
    let retried_steer = manager
        .deliver(
            "agent-1",
            &message("steer-1", "mid-turn"),
            ActiveTurnBehavior::Steer,
        )
        .await
        .unwrap();
    assert_eq!(retried_steer.placement, DeliveryPlacement::Steering);
    assert_eq!(manager.input_queue("agent-1").unwrap().next_step.len(), 1);

    let pushed = drain_queue_events(&mut events);
    assert_eq!(
        pushed.last().unwrap()["nextStep"][0]["messageId"],
        "steer-1"
    );

    // Canonical user_message retires the pending steer from nextStep.
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::Timeline(NativeItem {
            key: "native:steer-1".into(),
            turn_id: Some("native-turn".into()),
            timestamp: "2026-12-21T00:00:00Z".into(),
            item: json!({"type":"user_message","text":"mid-turn","clientMessageId":"steer-1"}),
        }));
    manager.poll().await.unwrap();
    assert!(manager.input_queue("agent-1").unwrap().next_step.is_empty());
    let pushed = drain_queue_events(&mut events);
    assert_eq!(pushed.last().unwrap()["nextStep"], json!([]));

    let queued = manager
        .deliver(
            "agent-1",
            &message("q-1", "later"),
            ActiveTurnBehavior::Queue,
        )
        .await
        .unwrap();
    assert_eq!(queued.placement, DeliveryPlacement::Queued);
    assert_eq!(
        manager
            .deliver(
                "agent-1",
                &message("q-1", "later"),
                ActiveTurnBehavior::Queue
            )
            .await
            .unwrap()
            .placement,
        DeliveryPlacement::Queued
    );

    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::Completed(None));
    manager.poll().await.unwrap();
    manager.dispatch_pending_inputs().await.unwrap();
    assert_eq!(
        manager
            .deliver(
                "agent-1",
                &message("q-1", "later"),
                ActiveTurnBehavior::Queue
            )
            .await
            .unwrap()
            .placement,
        DeliveryPlacement::Started
    );
}

#[tokio::test]
async fn refused_steer_reports_queued_and_never_interrupts() {
    let (mut manager, _, _, client) = running_with_timeline(false).await;
    let outcome = manager
        .deliver(
            "agent-1",
            &message("s-1", "note"),
            ActiveTurnBehavior::Steer,
        )
        .await
        .unwrap();
    assert_eq!(outcome.placement, DeliveryPlacement::Queued);
    assert_eq!(client.0.lock().unwrap().cancel_turn_calls, 0);
    assert_eq!(manager.input_queue("agent-1").unwrap().next_turn.len(), 1);
}

#[tokio::test]
async fn update_queue_edits_removes_and_steers_with_explicit_error_codes() {
    let (mut manager, registry, _timeline, client) = running_with_timeline(true).await;
    manager
        .deliver(
            "agent-1",
            &message("q-1", "first"),
            ActiveTurnBehavior::Queue,
        )
        .await
        .unwrap();
    manager
        .deliver(
            "agent-1",
            &message("q-2", "second"),
            ActiveTurnBehavior::Queue,
        )
        .await
        .unwrap();

    let edited = manager
        .update_queue(
            "agent-1",
            queue_request("q-1", QueueUpdateAction::Edit, Some("first edited")),
        )
        .await
        .unwrap();
    assert!(edited.accepted);
    assert_eq!(edited.queue.next_turn[0].message_id, "q-1");
    assert_eq!(edited.queue.next_turn[0].text, "first edited");
    assert_eq!(edited.queue.next_turn[1].message_id, "q-2");

    // Busy rejection requeues without dropping the item.
    client.0.lock().unwrap().steer_result = Err(AgentSessionError::Busy);
    let busy = manager
        .update_queue(
            "agent-1",
            queue_request("q-1", QueueUpdateAction::Steer, None),
        )
        .await
        .unwrap();
    assert!(!busy.accepted);
    assert_eq!(busy.code, Some("steer-unavailable"));
    assert_eq!(busy.queue.next_turn.len(), 2);

    // Accepted steer promotes q-2 into nextStep.
    client.0.lock().unwrap().steer_result = Ok(());
    let steered = manager
        .update_queue(
            "agent-1",
            queue_request("q-2", QueueUpdateAction::Steer, None),
        )
        .await
        .unwrap();
    assert!(steered.accepted);
    assert_eq!(steered.queue.next_turn.len(), 1);
    assert_eq!(steered.queue.next_step[0].message_id, "q-2");

    // Already steered item is no longer removable.
    let missing = manager
        .update_queue(
            "agent-1",
            queue_request("q-2", QueueUpdateAction::Remove, None),
        )
        .await
        .unwrap();
    assert!(!missing.accepted);
    assert_eq!(missing.code, Some("queue-item-not-found"));

    // Finish turn with q-1 still queued, then remove q-1 and confirm status becomes idle.
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::Completed(None));
    manager.poll().await.unwrap();
    assert!(manager.input_queue("agent-1").unwrap().next_step.is_empty());
    let removed = manager
        .update_queue(
            "agent-1",
            queue_request("q-1", QueueUpdateAction::Remove, None),
        )
        .await
        .unwrap();
    assert!(removed.accepted);
    assert!(removed.queue.next_turn.is_empty());
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Idle
    );
}

#[tokio::test]
async fn update_queue_uncertain_steer_fences_receipt() {
    let (mut manager, _, timeline, client) = running_with_timeline(true).await;
    manager
        .deliver(
            "agent-1",
            &message("q-3", "boom"),
            ActiveTurnBehavior::Queue,
        )
        .await
        .unwrap();
    client.0.lock().unwrap().steer_result = Err(AgentSessionError::Failed);
    assert_eq!(
        manager
            .update_queue(
                "agent-1",
                queue_request("q-3", QueueUpdateAction::Steer, None)
            )
            .await,
        Err(ErrorCode::AgentIo)
    );
    assert_eq!(
        timeline
            .input_receipt("agent-1", "q-3", &message("q-3", "boom"), "queue")
            .unwrap(),
        Some(Receipt::Uncertain)
    );
}

#[tokio::test]
async fn cancel_keep_queue_preserves_fifo_while_default_cancel_clears_it() {
    let (mut manager, _, timeline, client) = running_with_timeline(false).await;
    let (mut events, _subscription) = subscribe(&timeline);
    manager
        .deliver(
            "agent-1",
            &message("q-1", "after cancel"),
            ActiveTurnBehavior::Queue,
        )
        .await
        .unwrap();
    let _ = drain_queue_events(&mut events);

    manager.cancel_with_options("agent-1", true).await.unwrap();
    assert_eq!(manager.input_queue("agent-1").unwrap().next_turn.len(), 1);
    manager.poll().await.unwrap();
    manager.dispatch_pending_inputs().await.unwrap();
    assert!(manager.input_queue("agent-1").unwrap().next_turn.is_empty());
    assert_eq!(client.0.lock().unwrap().start_calls, 2);

    manager
        .deliver(
            "agent-1",
            &message("q-2", "dropped"),
            ActiveTurnBehavior::Queue,
        )
        .await
        .unwrap();
    let _ = drain_queue_events(&mut events);
    manager.cancel_with_options("agent-1", false).await.unwrap();
    assert!(manager.input_queue("agent-1").unwrap().next_turn.is_empty());
    let pushed = drain_queue_events(&mut events);
    assert_eq!(pushed.last().unwrap()["nextTurn"], json!([]));
}

#[tokio::test]
async fn supports_steer_flag_is_withheld_for_internal_archived_and_observed_agents() {
    let (manager, registry, _, client) = running_with_timeline(true).await;
    client.0.lock().unwrap().control_settings = Some(json!({
        "availableModes": [],
        "features": [],
        "capabilities": {"supportsSteer": true}
    }));
    let record = registry.get("agent-1").unwrap().unwrap();
    let mut snapshot = serde_json::to_value(crate::rpc::agent_runtime::snapshot(&record)).unwrap();
    manager.control_snapshot(&record, &mut snapshot);
    assert_eq!(snapshot["capabilities"]["supportsSteer"], true);

    let mut internal = record.clone();
    internal.internal = true;
    manager.control_snapshot(&internal, &mut snapshot);
    assert_eq!(snapshot["capabilities"]["supportsSteer"], false);

    let mut archived = record.clone();
    archived.archived_at = Some("2026-12-21T00:00:00Z".into());
    manager.control_snapshot(&archived, &mut snapshot);
    assert_eq!(snapshot["capabilities"]["supportsSteer"], false);

    let stored = crate::rpc::agent_runtime::snapshot(&record);
    assert_eq!(stored.capabilities.get("supportsSteer"), Some(&false));
}
