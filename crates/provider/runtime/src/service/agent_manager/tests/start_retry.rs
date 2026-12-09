//! Queued input whose session cannot start: kept and retried when the failure may pass, failed
//! at once when it cannot, and never kept for input that must not wait in the queue.

use std::time::Duration;

use provider_core::protocol::prompt::AgentPrompt;

use super::*;
use crate::protocol::agent_execution::ActiveTurnBehavior;
use crate::storage::timeline::Timeline;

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

    assert_eq!(delivered, Ok(()), "the input is admitted and stays queued");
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
    client.0.lock().unwrap().resume_error = Some(AgentSessionError::Unavailable);
    manager
        .deliver("agent-1", &message("m1"), ActiveTurnBehavior::Queue)
        .await
        .unwrap();

    // The waits double: 2, 4, 8 and 16 seconds.
    for (attempt, wait) in [(2, 2), (3, 4), (4, 8)] {
        tokio::time::advance(Duration::from_secs(wait)).await;
        manager.dispatch_pending_inputs().await.unwrap();
        assert_eq!(resumes(&client), attempt);
        assert_eq!(state(&timeline, "m1").as_deref(), Some("queued"));
    }
    tokio::time::advance(Duration::from_secs(16)).await;
    manager.dispatch_pending_inputs().await.unwrap();

    assert_eq!(resumes(&client), 5);
    assert_eq!(state(&timeline, "m1").as_deref(), Some("uncertain"));
    let record = registry.get("agent-1").unwrap().unwrap();
    assert_eq!(record.last_status, AgentRuntimeStatus::Error);
    assert_eq!(
        record.last_error.as_deref(),
        Some("Queued input could not be admitted: provider session failed")
    );
    let (_, payload) = attention.try_recv().expect("the failure is reported");
    assert_eq!(payload["reason"], "error");
    // Nothing is left to retry.
    tokio::time::advance(Duration::from_mins(1)).await;
    manager.dispatch_pending_inputs().await.unwrap();
    assert_eq!(resumes(&client), 5);
}

#[tokio::test(start_paused = true)]
async fn a_start_the_provider_rejects_fails_the_input_at_once() {
    let (mut manager, registry, timeline, client) = closed().await;
    client.0.lock().unwrap().resume_error = Some(AgentSessionError::Rejected);

    let delivered = manager
        .deliver("agent-1", &message("m1"), ActiveTurnBehavior::Queue)
        .await;

    assert_eq!(delivered, Err(ErrorCode::AgentIo));
    assert_eq!(state(&timeline, "m1").as_deref(), Some("uncertain"));
    assert!(!manager.has_pending_input("agent-1").unwrap());
    let record = registry.get("agent-1").unwrap().unwrap();
    assert_eq!(record.last_status, AgentRuntimeStatus::Error);
    tokio::time::advance(Duration::from_mins(1)).await;
    manager.dispatch_pending_inputs().await.unwrap();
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
    assert_eq!(state(&timeline, "m1").as_deref(), Some("uncertain"));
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
    assert_eq!(state(&timeline, "notice-1").as_deref(), Some("uncertain"));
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
