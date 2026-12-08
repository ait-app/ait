use super::*;

fn launched_workspaces(client: &FakeClient) -> (Vec<Option<String>>, Vec<Option<String>>) {
    let state = client.0.lock().unwrap();
    let workspaces = |specs: &[AgentSessionSpec]| {
        specs
            .iter()
            .map(|spec| spec.workspace_id.clone())
            .collect::<Vec<_>>()
    };
    (
        workspaces(&state.create_specs),
        workspaces(&state.resume_specs),
    )
}

#[tokio::test]
async fn native_launches_name_the_workspace_that_owns_the_agent() {
    let (mut manager, _registry, client) = make_manager();
    let registration = AgentRegistration {
        workspace_id: Some("workspace-1".to_owned()),
        ..AgentRegistration::default()
    };
    manager
        .create("agent-1", &spec(), registration)
        .await
        .unwrap();
    manager.close("agent-1").await.unwrap();
    manager.resume("agent-1").await.unwrap();

    assert_eq!(
        launched_workspaces(&client),
        (
            vec![Some("workspace-1".to_owned())],
            vec![Some("workspace-1".to_owned())]
        )
    );
    manager.close_all().await.unwrap();
}

#[tokio::test]
async fn native_launches_outside_a_workspace_name_none() {
    let (mut manager, _registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.close("agent-1").await.unwrap();
    manager.resume("agent-1").await.unwrap();

    assert_eq!(launched_workspaces(&client), (vec![None], vec![None]));
    manager.close_all().await.unwrap();
}
