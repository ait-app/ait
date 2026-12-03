use provider_core::protocol::prompt::AgentPrompt;
use tokio::sync::broadcast::error::TryRecvError;

use super::*;
use crate::protocol::agent_execution::ActiveTurnBehavior;
use crate::storage::timeline::Timeline;

#[tokio::test]
async fn a_cancelled_turn_publishes_stopped() {
    let (mut manager, registry, _) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    let mut stopped = manager.events().subscribe_agent_stopped();
    manager.send("agent-1", "hello").await.unwrap();

    manager.cancel("agent-1").await.unwrap();
    manager.poll().await.unwrap();

    let event = stopped.try_recv().expect("stopped event");
    assert_eq!(event.agent_id, "agent-1");
    assert_eq!(
        event.at,
        registry.get("agent-1").unwrap().unwrap().updated_at
    );
    assert!(matches!(stopped.try_recv(), Err(TryRecvError::Empty)));
}

#[tokio::test]
async fn an_interrupting_prompt_does_not_publish_stopped() {
    let (manager, _, client) = make_manager();
    let mut manager = manager.with_timeline(Timeline::memory().unwrap());
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    let mut stopped = manager.events().subscribe_agent_stopped();
    manager.send("agent-1", "running").await.unwrap();

    manager
        .deliver(
            "agent-1",
            &AgentPrompt::text("newer"),
            ActiveTurnBehavior::Interrupt,
        )
        .await
        .unwrap();
    manager.poll().await.unwrap();
    manager.dispatch_pending_inputs().await.unwrap();

    assert_eq!(client.0.lock().unwrap().start_calls, 2);
    assert!(matches!(stopped.try_recv(), Err(TryRecvError::Empty)));
}
