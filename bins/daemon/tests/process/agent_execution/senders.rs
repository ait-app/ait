//! The connection, never the client, says who sent the input an Agent's timeline shows.

use super::*;

/// The `sender` of each `user_message` of Agent `id`, oldest first, once its turn has ended.
async fn senders(client: &mut super::super::transport::Socket, id: &str) -> Vec<Value> {
    request(client, "agent.finish.wait.request", json!({"agentId":id})).await;
    let timeline = request(client, "agent.timeline.get.request", json!({"agentId":id})).await;
    timeline["result"]["entries"]
        .as_array()
        .unwrap_or_else(|| panic!("timeline entries: {timeline}"))
        .iter()
        .filter(|entry| entry["item"]["type"] == "user_message")
        .map(|entry| entry["item"]["sender"].clone())
        .collect()
}

#[tokio::test]
async fn an_owner_connection_signs_its_input_whatever_the_client_claims() {
    let super::super::native::NativeFixture { root, cwd, path } =
        super::super::native::NativeFixture::new();
    let state = root.path().join("state");
    let log = root.path().join("server.log");
    let mut process = start_with_path(&state, &log, Some(&path));
    let address = ready(&mut process, &log).await;
    let mut methods = METHODS.to_vec();
    methods.push("agent.timeline.get.request");
    let mut client = connect(&address, &methods).await;
    let workspace = request(&mut client, "workspace.open.request", json!({"cwd":cwd})).await;
    assert_eq!(workspace["type"], "response", "{workspace}");
    let forged = json!({"kind":"guest","userId":"0195e6a0-0000-7000-8000-000000000001",
        "displayName":"Somebody else"});
    let created = request(
        &mut client,
        "agent.create.request",
        json!({"config":{"provider":"codex","cwd":cwd},"initialPrompt":"hello","sender":forged}),
    )
    .await;
    assert_eq!(created["type"], "response", "{created}");
    let id = created["result"]["agentId"].as_str().unwrap().to_owned();
    // No center has named this Host's account, so the owner is known by kind alone.
    let owner = json!({"kind":"owner"});
    assert_eq!(
        senders(&mut client, &id).await,
        std::slice::from_ref(&owner)
    );
    let sent = request(
        &mut client,
        "agent.message.send.request",
        json!({"agentId":id,"text":"again","sender":forged}),
    )
    .await;
    assert_eq!(sent["result"]["accepted"], true, "{sent}");
    assert_eq!(senders(&mut client, &id).await, [owner.clone(), owner]);
    terminate(&mut process).await;
}
