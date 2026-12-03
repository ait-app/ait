use provider_core::protocol::prompt::AgentPrompt;

use super::*;
use crate::protocol::agent_execution::ActiveTurnBehavior;
use crate::storage::timeline::Timeline;
use crate::storage::timeline::inbox::Receipt;

fn notice() -> AgentPrompt {
    AgentPrompt {
        client_message_id: Some("notice-1".into()),
        ..AgentPrompt::text("notice")
    }
}

#[tokio::test]
async fn idle_delivery_is_refused_while_a_turn_runs() {
    let (manager, _, client) = make_manager();
    let timeline = Timeline::memory().unwrap();
    let mut manager = manager.with_timeline(timeline.clone());
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.send("agent-1", "running").await.unwrap();
    let turn = manager.active_turn("agent-1").unwrap().to_owned();

    let result = manager
        .deliver("agent-1", &notice(), ActiveTurnBehavior::Idle)
        .await;
    manager.poll().await.unwrap();

    assert_eq!(result, Err(ErrorCode::CatalogBusy));
    assert_eq!(manager.active_turn("agent-1"), Some(turn.as_str()));
    assert_eq!(
        timeline
            .input_delivery_state("agent-1", "notice-1")
            .unwrap(),
        None
    );
    let state = client.0.lock().unwrap();
    assert_eq!(state.start_calls, 1);
    assert!(state.steer_calls.is_empty());
}

#[tokio::test]
async fn idle_delivery_starts_a_turn_on_an_idle_agent() {
    let (manager, _, client) = make_manager();
    let timeline = Timeline::memory().unwrap();
    let mut manager = manager.with_timeline(timeline.clone());
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();

    manager
        .deliver("agent-1", &notice(), ActiveTurnBehavior::Idle)
        .await
        .unwrap();

    assert!(manager.active_turn("agent-1").is_some());
    assert_eq!(client.0.lock().unwrap().start_calls, 1);
    assert_eq!(
        timeline
            .input_receipt("agent-1", "notice-1", &notice(), "idle")
            .unwrap(),
        Some(Receipt::Accepted)
    );
}
