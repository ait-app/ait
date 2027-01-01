//! Holding the Agents of a Workspace while its files are replaced.

use super::*;

const WORKSPACE: &str = "wks_0123456789abcdef";

async fn status(execution: &AgentExecution, id: &Value) -> Value {
    execution
        .execute(Op::Get, json!({"agentId":id}))
        .await
        .expect("agent")["agent"]["status"]
        .clone()
}

#[tokio::test]
async fn a_pause_closes_idle_sessions_and_the_next_input_waits_for_its_end() {
    let fixture = Fixture::new();
    let gate = Gate::new(Operation::Resume);
    let execution = gated(&fixture, &gate);
    let id = create(&execution, &fixture).await["agentId"].clone();
    assert_eq!(status(&execution, &id).await, "idle");

    let pause = execution
        .pause_workspaces(vec![WORKSPACE.to_owned()])
        .await
        .expect("pause")
        .expect("no turn runs");
    assert_eq!(status(&execution, &id).await, "closed");
    let sending = {
        let execution = execution.clone();
        let params = json!({"agentId":id,"text":"hello"});
        tokio::spawn(async move { execution.execute(Op::Send, params).await })
    };
    // The other Workspace's pause goes through the same router after the input.
    let other = execution
        .pause_workspaces(vec!["wks_fedcba9876543210".to_owned()])
        .await
        .expect("pause")
        .expect("an empty Workspace");
    assert_eq!(gate.calls.load(Ordering::SeqCst), 0, "nothing may resume");
    assert!(!sending.is_finished());

    drop(pause);
    entered(&gate).await;
    gate.release.add_permits(1);
    sending.await.expect("task").expect("resumed input");
    drop(other);
    execution.shutdown().await.expect("shutdown");
}

#[tokio::test]
async fn a_pause_is_refused_while_a_turn_runs_and_leaves_it_running() {
    let fixture = Fixture::new();
    let execution = gated(&fixture, &Gate::new(Operation::Resume));
    let id = create(&execution, &fixture).await["agentId"].clone();
    execution
        .execute(Op::Send, json!({"agentId":id,"text":"hang"}))
        .await
        .expect("start turn");
    assert_eq!(status(&execution, &id).await, "running");

    let pause = execution.pause_workspaces(vec![WORKSPACE.to_owned()]).await;

    assert!(matches!(pause, Ok(None)), "{pause:?}");
    assert_eq!(status(&execution, &id).await, "running");
    execution.shutdown().await.expect("shutdown");
}
