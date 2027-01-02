use super::*;
use crate::rpc::agent_execution::ExecutionState;

/// A lane state owning Agent `id` of `execution`, whose own lanes are shut down.
fn lane(execution: &AgentExecution, id: &str) -> ExecutionState {
    let template = execution.0.template.lock().unwrap();
    let lane = template.owners.agent(id).unwrap();
    let owner = template.owners.owner(lane);
    template.fork(Some(owner))
}

/// Whether [`ExecutionState::commit_drain`] rebuilds the observation of Agent `id`.
fn rebuilds(state: &mut ExecutionState, id: &str, fenced: bool) -> bool {
    let marker = json!({"final":{"id":id,"status":"marker"}});
    state.owners.publish(id, marker).unwrap();
    state.commit_drain(fenced).unwrap();
    state.owners.snapshot(id).unwrap()["status"] != "marker"
}

#[tokio::test]
async fn quiet_drains_reuse_the_observation_until_it_can_have_changed() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let created = create(&execution, &fixture).await;
    let id = created["agentId"].as_str().unwrap();
    execution.shutdown().await.unwrap();
    tokio::time::pause();
    let mut state = lane(&execution, id);
    assert!(rebuilds(&mut state, id, false), "first drain");
    assert!(!rebuilds(&mut state, id, false), "nothing changed");
    assert!(rebuilds(&mut state, id, true), "queued input");
    assert!(!rebuilds(&mut state, id, false), "input settled");

    let mut record = registry.get(id).unwrap().unwrap();
    record.title = Some("Renamed".to_owned());
    registry.upsert(&record).unwrap();
    assert!(rebuilds(&mut state, id, false), "record changed");
    assert!(!rebuilds(&mut state, id, false), "record settled");

    tokio::time::advance(Duration::from_millis(250)).await;
    assert!(rebuilds(&mut state, id, false), "audit is due");
}
