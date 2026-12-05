use provider_core::protocol::prompt::AgentPrompt;

use super::*;
use crate::protocol::agent_execution::ActiveTurnBehavior;
use crate::storage::timeline::Timeline;
use crate::storage::timeline::inbox::Receipt;

fn message(id: &str) -> AgentPrompt {
    AgentPrompt {
        client_message_id: Some(id.into()),
        ..AgentPrompt::text(id)
    }
}

async fn running() -> (AgentManager, Timeline, FakeClient) {
    let (manager, _, client) = make_manager();
    let timeline = Timeline::memory().unwrap();
    let mut manager = manager.with_timeline(timeline.clone());
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.send("agent-1", "running").await.unwrap();
    (manager, timeline, client)
}

/// Finish the active turn and let the next queued input start.
async fn finish(manager: &mut AgentManager, client: &FakeClient) {
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::Completed(None));
    manager.poll().await.unwrap();
    manager.dispatch_pending_inputs().await.unwrap();
}

#[tokio::test]
async fn queued_input_waits_for_the_active_turn_without_interrupting_it() {
    let (mut manager, timeline, client) = running().await;
    let turn = manager.active_turn("agent-1").unwrap().to_owned();

    manager
        .deliver("agent-1", &message("queued"), ActiveTurnBehavior::Queue)
        .await
        .unwrap();

    assert_eq!(manager.active_turn("agent-1"), Some(turn.as_str()));
    assert!(timeline.has_queued_input("agent-1").unwrap());
    {
        let state = client.0.lock().unwrap();
        assert_eq!(state.cancel_turn_calls, 0);
        assert!(state.steer_calls.is_empty());
        assert_eq!(state.start_calls, 1);
    }
    finish(&mut manager, &client).await;
    assert!(!timeline.has_queued_input("agent-1").unwrap());
    assert_eq!(
        timeline
            .input_receipt("agent-1", "queued", &message("queued"), "queue")
            .unwrap(),
        Some(Receipt::Accepted)
    );
    assert_eq!(client.0.lock().unwrap().start_calls, 2);
}

#[tokio::test]
async fn refused_steer_is_queued_instead_of_interrupting_the_turn() {
    let (mut manager, timeline, client) = running().await;
    let turn = manager.active_turn("agent-1").unwrap().to_owned();

    manager
        .deliver("agent-1", &message("steer"), ActiveTurnBehavior::Steer)
        .await
        .unwrap();

    assert_eq!(manager.active_turn("agent-1"), Some(turn.as_str()));
    assert!(timeline.has_queued_input("agent-1").unwrap());
    // A prompt with a retry identity is not plain text, so the fake provider refuses to steer it.
    assert_eq!(client.0.lock().unwrap().cancel_turn_calls, 0);
    finish(&mut manager, &client).await;
    assert!(!timeline.has_queued_input("agent-1").unwrap());
    assert_eq!(client.0.lock().unwrap().start_calls, 2);
}

#[tokio::test]
async fn steer_behind_queued_input_keeps_its_place_without_interrupting() {
    let (mut manager, timeline, client) = running().await;
    manager
        .deliver("agent-1", &message("first"), ActiveTurnBehavior::Queue)
        .await
        .unwrap();

    manager
        .deliver("agent-1", &message("second"), ActiveTurnBehavior::Steer)
        .await
        .unwrap();

    assert_eq!(client.0.lock().unwrap().cancel_turn_calls, 0);
    assert_eq!(
        timeline.input_delivery_state("agent-1", "second").unwrap(),
        timeline.input_delivery_state("agent-1", "first").unwrap()
    );
    finish(&mut manager, &client).await;
    assert_eq!(
        timeline
            .input_receipt("agent-1", "first", &message("first"), "queue")
            .unwrap(),
        Some(Receipt::Accepted)
    );
    assert!(timeline.has_queued_input("agent-1").unwrap());
}

#[tokio::test]
async fn interrupt_still_cancels_the_active_turn() {
    let (mut manager, _, client) = running().await;

    manager
        .deliver("agent-1", &message("now"), ActiveTurnBehavior::Interrupt)
        .await
        .unwrap();

    assert_eq!(client.0.lock().unwrap().cancel_turn_calls, 1);
}
