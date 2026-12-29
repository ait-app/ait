//! Queued input whose session cannot start: kept and retried when the failure may pass, failed
//! at once when it cannot, and never kept for input that must not wait in the queue.

use std::time::Duration;

use provider_core::protocol::prompt::AgentPrompt;

use super::*;
use crate::protocol::agent_execution::{ActiveTurnBehavior, QueueUpdateAction, QueueUpdateRequest};
use crate::storage::timeline::Timeline;
use crate::storage::timeline::inbox::QueuedInputRetry;

fn subscribe_queue(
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

fn message(id: &str) -> AgentPrompt {
    AgentPrompt {
        client_message_id: Some(id.into()),
        ..AgentPrompt::text(id)
    }
}

/// An Agent whose session was closed, so that its next input has to start one.
async fn closed() -> (AgentManager, MemoryRegistry, Timeline, FakeClient) {
    let (manager, registry, client) = make_manager();
    let timeline = Timeline::memory().unwrap();
    let mut manager = manager.with_timeline(timeline.clone());
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.close("agent-1").await.unwrap();
    (manager, registry, timeline, client)
}

fn state(timeline: &Timeline, message: &str) -> Option<String> {
    timeline.input_delivery_state("agent-1", message).unwrap()
}

fn resumes(client: &FakeClient) -> usize {
    client.0.lock().unwrap().resume_purposes.len()
}

#[tokio::test(start_paused = true)]
async fn a_start_timeout_keeps_the_input_queued_and_retries_it_after_a_wait() {
    let (mut manager, registry, timeline, client) = closed().await;
    let mut attention = manager.events().subscribe_committed_attention();
    // What an adapter reports when the native process does not come up in time.
    client.0.lock().unwrap().resume_error = Some(AgentSessionError::Unavailable);

    let delivered = manager
        .deliver("agent-1", &message("m1"), ActiveTurnBehavior::Queue)
        .await;

    assert_eq!(
        delivered,
        Ok(crate::service::agent_manager::delivery::DeliveryOutcome {
            message_id: "m1".into(),
            placement: crate::service::agent_manager::delivery::DeliveryPlacement::Queued,
        })
    );
    assert_eq!(state(&timeline, "m1").as_deref(), Some("queued"));
    assert!(manager.has_pending_input("agent-1").unwrap());
    assert_eq!(resumes(&client), 1);
    let record = registry.get("agent-1").unwrap().unwrap();
    assert_ne!(record.last_status, AgentRuntimeStatus::Error);
    assert!(attention.try_recv().is_err(), "nothing is reported yet");

    // Drains before the wait is over do not try again.
    manager.dispatch_pending_inputs().await.unwrap();
    tokio::time::advance(Duration::from_millis(1_999)).await;
    manager.dispatch_pending_inputs().await.unwrap();
    assert_eq!(resumes(&client), 1);

    client.0.lock().unwrap().resume_error = None;
    tokio::time::advance(Duration::from_millis(1)).await;
    manager.dispatch_pending_inputs().await.unwrap();

    assert_eq!(resumes(&client), 2);
    assert_eq!(state(&timeline, "m1").as_deref(), Some("accepted"));
    assert!(manager.active_turn("agent-1").is_some());
    assert_eq!(client.0.lock().unwrap().start_calls, 1);
}

#[tokio::test(start_paused = true)]
async fn an_unavailable_provider_keeps_the_input_and_the_queue_order() {
    let (mut manager, _, timeline, client) = closed().await;
    client.0.lock().unwrap().available = false;

    for id in ["first", "second"] {
        manager
            .deliver("agent-1", &message(id), ActiveTurnBehavior::Queue)
            .await
            .unwrap();
    }
    assert_eq!(state(&timeline, "first").as_deref(), Some("queued"));
    assert_eq!(state(&timeline, "second").as_deref(), Some("queued"));

    client.0.lock().unwrap().available = true;
    tokio::time::advance(Duration::from_secs(2)).await;
    manager.dispatch_pending_inputs().await.unwrap();

    assert_eq!(state(&timeline, "first").as_deref(), Some("accepted"));
    assert_eq!(state(&timeline, "second").as_deref(), Some("queued"));
}

#[tokio::test(start_paused = true)]
async fn a_start_that_keeps_failing_fails_the_input_after_five_attempts() {
    let (mut manager, registry, timeline, client) = closed().await;
    let mut attention = manager.events().subscribe_committed_attention();
    let (mut events, _subscription) = subscribe_queue(&timeline);
    client.0.lock().unwrap().resume_error = Some(AgentSessionError::Unavailable);
    manager
        .deliver("agent-1", &message("m1"), ActiveTurnBehavior::Queue)
        .await
        .unwrap();

    assert_eq!(
        manager.input_queue("agent-1").unwrap().next_turn[0].start_retry,
        Some(QueuedInputRetry {
            attempt: 1,
            max_attempts: 5,
        })
    );
    let initial = drain_queue_events(&mut events);
    assert_eq!(
        initial.last().unwrap()["nextTurn"][0]["startRetry"],
        json!({"attempt": 1, "maxAttempts": 5})
    );

    // The waits double: 2, 4, 8 and 16 seconds.
    for (attempt, wait) in [(2, 2), (3, 4), (4, 8)] {
        tokio::time::advance(Duration::from_secs(wait)).await;
        manager.dispatch_pending_inputs().await.unwrap();
        assert_eq!(resumes(&client), attempt);
        assert_eq!(state(&timeline, "m1").as_deref(), Some("queued"));
        let pushed = drain_queue_events(&mut events);
        assert_eq!(
            pushed.last().unwrap()["nextTurn"][0]["startRetry"],
            json!({"attempt": attempt, "maxAttempts": 5})
        );
    }
    tokio::time::advance(Duration::from_secs(16)).await;
    manager.dispatch_pending_inputs().await.unwrap();

    assert_eq!(resumes(&client), 5);
    assert_eq!(state(&timeline, "m1").as_deref(), Some("rejected"));
    assert_eq!(manager.input_queue("agent-1").unwrap().next_turn, []);
    let final_events = drain_queue_events(&mut events);
    assert_eq!(final_events.last().unwrap()["nextTurn"], json!([]));
    let record = registry.get("agent-1").unwrap().unwrap();
    assert_eq!(record.last_status, AgentRuntimeStatus::Error);
    assert_eq!(
        record.last_error.as_deref(),
        Some("Queued input could not be admitted: provider session failed")
    );
    let rows = timeline.read("agent-1").unwrap().1;
    let error_entry = rows.last().unwrap();
    assert_eq!(error_entry.entry.item["type"], "error");
    assert_eq!(
        error_entry.entry.item["message"],
        "Queued input could not be admitted: provider session failed\n\nUnsent message:\nm1"
    );
    let (_, payload) = attention.try_recv().expect("the failure is reported");
    assert_eq!(payload["reason"], "error");
    // Nothing is left to retry.
    tokio::time::advance(Duration::from_mins(1)).await;
    manager.dispatch_pending_inputs().await.unwrap();
    assert_eq!(resumes(&client), 5);
}

#[tokio::test(start_paused = true)]
async fn a_start_that_stays_signed_out_is_retried_and_then_asks_for_sign_in() {
    let (mut manager, registry, timeline, client) = closed().await;
    client.0.lock().unwrap().resume_error = Some(AgentSessionError::SignInRequired);
    manager
        .deliver("agent-1", &message("m1"), ActiveTurnBehavior::Queue)
        .await
        .unwrap();

    for wait in [2, 4, 8, 16] {
        assert_eq!(state(&timeline, "m1").as_deref(), Some("queued"));
        tokio::time::advance(Duration::from_secs(wait)).await;
        manager.dispatch_pending_inputs().await.unwrap();
    }

    assert_eq!(resumes(&client), 5);
    assert_eq!(state(&timeline, "m1").as_deref(), Some("rejected"));
    let record = registry.get("agent-1").unwrap().unwrap();
    assert_eq!(
        record.last_error,
        Some(format!(
            "Queued input could not be admitted: {SIGN_IN_REQUIRED}"
        ))
    );
}

#[tokio::test(start_paused = true)]
async fn a_start_the_provider_rejects_fails_the_input_at_once() {
    let (mut manager, registry, timeline, client) = closed().await;
    let mut attention = manager.events().subscribe_committed_attention();
    client.0.lock().unwrap().resume_error = Some(AgentSessionError::Rejected);

    let delivered = manager
        .deliver("agent-1", &message("m1"), ActiveTurnBehavior::Queue)
        .await;

    assert_eq!(delivered, Err(ErrorCode::AgentIo));
    // No part of the input reached the provider, so the receipt is a definitive rejection.
    assert_eq!(state(&timeline, "m1").as_deref(), Some("rejected"));
    assert!(!manager.has_pending_input("agent-1").unwrap());
    let record = registry.get("agent-1").unwrap().unwrap();
    assert_eq!(record.last_status, AgentRuntimeStatus::Error);
    assert_eq!(
        record.last_error.as_deref(),
        Some(
            "Queued input could not be admitted: provider rejected the Agent session operation or configuration",
        )
    );
    let (_, payload) = attention.try_recv().expect("the failure is reported");
    assert_eq!(payload["reason"], "error");
    tokio::time::advance(Duration::from_mins(1)).await;
    manager.dispatch_pending_inputs().await.unwrap();
    assert_eq!(resumes(&client), 1);
}

#[tokio::test(start_paused = true)]
async fn idle_input_is_not_kept_when_its_session_is_rejected() {
    let (mut manager, _, timeline, client) = closed().await;
    client.0.lock().unwrap().resume_error = Some(AgentSessionError::Rejected);

    let delivered = manager
        .deliver("agent-1", &message("notice-1"), ActiveTurnBehavior::Idle)
        .await;

    assert_eq!(delivered, Err(ErrorCode::AgentIo));
    assert_eq!(state(&timeline, "notice-1").as_deref(), Some("rejected"));
    assert!(!manager.has_pending_input("agent-1").unwrap());
    assert_eq!(resumes(&client), 1);
}

#[tokio::test(start_paused = true)]
async fn a_missing_native_session_fails_the_input_at_once() {
    let (mut manager, registry, timeline, _) = closed().await;
    registry
        .update("agent-1", &|record| {
            let mut next = record.clone();
            next.persistence = None;
            next
        })
        .unwrap();

    let delivered = manager
        .deliver("agent-1", &message("m1"), ActiveTurnBehavior::Queue)
        .await;

    assert_eq!(delivered, Err(ErrorCode::AgentIo));
    assert_eq!(state(&timeline, "m1").as_deref(), Some("rejected"));
}

#[tokio::test(start_paused = true)]
async fn a_failed_native_write_is_never_retried() {
    let (mut manager, _, timeline, client) = closed().await;
    // The session starts, but the provider fails the input itself: it may have received it.
    client.0.lock().unwrap().start_result = Err(AgentSessionError::Failed);

    let delivered = manager
        .deliver("agent-1", &message("m1"), ActiveTurnBehavior::Queue)
        .await;

    assert_eq!(delivered, Err(ErrorCode::AgentIo));
    assert_eq!(state(&timeline, "m1").as_deref(), Some("uncertain"));
    client.0.lock().unwrap().start_result = Ok(());
    tokio::time::advance(Duration::from_mins(1)).await;
    manager.dispatch_pending_inputs().await.unwrap();
    assert_eq!(client.0.lock().unwrap().start_calls, 1);
}

#[tokio::test(start_paused = true)]
async fn idle_input_is_not_kept_when_its_session_cannot_start() {
    let (mut manager, _, timeline, client) = closed().await;
    client.0.lock().unwrap().resume_error = Some(AgentSessionError::Unavailable);

    let delivered = manager
        .deliver("agent-1", &message("notice-1"), ActiveTurnBehavior::Idle)
        .await;

    // The sender of idle input retries by itself; nothing waits in the queue meanwhile.
    assert_eq!(delivered, Err(ErrorCode::AgentIo));
    assert_eq!(state(&timeline, "notice-1").as_deref(), Some("rejected"));
    assert!(!manager.has_pending_input("agent-1").unwrap());
}

#[tokio::test(start_paused = true)]
async fn a_cancelled_input_is_not_retried() {
    let (mut manager, _, timeline, client) = closed().await;
    client.0.lock().unwrap().resume_error = Some(AgentSessionError::Unavailable);
    manager
        .deliver("agent-1", &message("m1"), ActiveTurnBehavior::Queue)
        .await
        .unwrap();

    timeline.cancel_queued_input("agent-1", "m1").unwrap();
    tokio::time::advance(Duration::from_mins(1)).await;
    manager.dispatch_pending_inputs().await.unwrap();

    assert_eq!(resumes(&client), 1);
    assert_eq!(state(&timeline, "m1").as_deref(), Some("cancelled"));
}

#[tokio::test(start_paused = true)]
async fn removing_a_retrying_input_clears_its_retry_state() {
    let (mut manager, _, timeline, client) = closed().await;
    client.0.lock().unwrap().resume_error = Some(AgentSessionError::Unavailable);
    manager
        .deliver("agent-1", &message("m1"), ActiveTurnBehavior::Queue)
        .await
        .unwrap();
    assert!(
        manager.input_queue("agent-1").unwrap().next_turn[0]
            .start_retry
            .is_some()
    );

    let removed = manager
        .update_queue(
            "agent-1",
            QueueUpdateRequest {
                agent_id: "agent-1".into(),
                message_id: "m1".into(),
                action: QueueUpdateAction::Remove,
                text: None,
            },
        )
        .await
        .unwrap();
    assert!(removed.accepted);
    assert_eq!(removed.queue.next_turn, []);
    assert_eq!(state(&timeline, "m1").as_deref(), Some("cancelled"));
}
