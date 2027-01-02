use provider_core::protocol::prompt::AgentPrompt;

use super::*;
use crate::storage::timeline::Timeline;

#[tokio::test]
async fn idle_registered_session_persists_updated_handle_before_releasing_transport() {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    client.0.lock().unwrap().handle_session_id = "native-updated".to_owned();

    manager.release_idle_sessions().await.unwrap();

    assert_eq!(client.0.lock().unwrap().release_idle_calls, 1);
    assert_eq!(client.0.lock().unwrap().close_calls, 0);
    let stored = registry.get("agent-1").unwrap().unwrap();
    assert_eq!(stored.last_status, AgentRuntimeStatus::Idle);
    assert_eq!(
        stored.persistence.as_ref().map(|h| h.session_id.as_str()),
        Some("native-updated")
    );
    assert!(manager.live_snapshot("agent-1").is_some());
}

#[tokio::test]
async fn active_or_pending_sessions_skip_idle_release() {
    let (manager, registry, client) = make_manager();
    let timeline = Timeline::memory().unwrap();
    let mut manager = manager.with_timeline(timeline.clone());
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();

    // Active turn holds transport.
    manager.send("agent-1", "work").await.unwrap();
    manager.release_idle_sessions().await.unwrap();
    assert_eq!(client.0.lock().unwrap().release_idle_calls, 0);

    // Finish turn, then check each host-side guard while idle.
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::Completed(Some("done".to_owned())));
    manager.poll().await.unwrap();

    // Pending permission holds transport.
    client
        .0
        .lock()
        .unwrap()
        .pending_permissions
        .push(json!({"id": "perm-1"}));
    manager.release_idle_sessions().await.unwrap();
    assert_eq!(client.0.lock().unwrap().release_idle_calls, 0);
    client.0.lock().unwrap().pending_permissions.clear();

    // Pending foreground work holds transport.
    client.0.lock().unwrap().session_hold = SessionHold::PendingForeground;
    manager.release_idle_sessions().await.unwrap();
    assert_eq!(client.0.lock().unwrap().release_idle_calls, 0);
    client.0.lock().unwrap().session_hold = SessionHold::None;

    // Active realtime voice holds transport.
    client.0.lock().unwrap().session_hold = SessionHold::RealtimeActive;
    manager.release_idle_sessions().await.unwrap();
    assert_eq!(client.0.lock().unwrap().release_idle_calls, 0);
    client.0.lock().unwrap().session_hold = SessionHold::None;

    // Queued next-turn input holds transport.
    timeline
        .reserve_input("agent-1", "queued-1", &AgentPrompt::text("next"), "queue")
        .unwrap();
    manager.release_idle_sessions().await.unwrap();
    assert_eq!(client.0.lock().unwrap().release_idle_calls, 0);
    timeline.cancel_inputs("agent-1").unwrap();

    // Unresolved child control holds transport.
    manager
        .live
        .get_mut("agent-1")
        .unwrap()
        .child_controls
        .insert("receipt-1".to_owned(), None);
    manager.release_idle_sessions().await.unwrap();
    assert_eq!(client.0.lock().unwrap().release_idle_calls, 0);
    manager
        .live
        .get_mut("agent-1")
        .unwrap()
        .child_controls
        .clear();

    // Exclusive operation holds transport.
    manager.live.get_mut("agent-1").unwrap().exclusive = true;
    manager.release_idle_sessions().await.unwrap();
    assert_eq!(client.0.lock().unwrap().release_idle_calls, 0);
    manager.live.get_mut("agent-1").unwrap().exclusive = false;

    // Unregistered live session holds transport.
    manager.live.get_mut("agent-1").unwrap().registered = false;
    manager.release_idle_sessions().await.unwrap();
    assert_eq!(client.0.lock().unwrap().release_idle_calls, 0);
    manager.live.get_mut("agent-1").unwrap().registered = true;

    // Once completely idle, transport is released.
    manager.release_idle_sessions().await.unwrap();
    assert_eq!(client.0.lock().unwrap().release_idle_calls, 1);
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Idle
    );
}

#[tokio::test]
async fn idle_release_failure_keeps_live_session_registered_and_usable() {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    client.0.lock().unwrap().release_idle_result = Err(AgentSessionError::Failed);

    manager.release_idle_sessions().await.unwrap();

    assert_eq!(client.0.lock().unwrap().release_idle_calls, 1);
    assert!(manager.live_snapshot("agent-1").is_some());
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Idle
    );
    manager.send("agent-1", "follow up").await.unwrap();
    assert_eq!(client.0.lock().unwrap().start_calls, 1);
}
