use super::*;

fn guest() -> Value {
    json!({"kind":"guest","userId":"0195e6a0-0000-7000-8000-000000000001","displayName":"Vera"})
}

/// The `user_message` items of Agent `id`, oldest first, as a client pages them.
async fn user_messages(execution: &AgentExecution, id: &str) -> Vec<Value> {
    execution
        .execute("agent.finish.wait.request", json!({"agentId":id}))
        .await
        .unwrap();
    let page = execution
        .execute("agent.timeline.get.request", json!({"agentId":id}))
        .await
        .unwrap();
    page["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["item"].clone())
        .filter(|item| item["type"] == "user_message")
        .collect()
}

#[tokio::test]
async fn a_sent_message_shows_the_sender_the_caller_named() {
    let fixture = Fixture::new();
    let (execution, _) = worker(&fixture);
    let created = create(&execution, &fixture).await;
    let id = created["agentId"].as_str().unwrap();
    for (text, extra) in [
        ("with an ID", json!({"messageId":"named","sender":guest()})),
        ("without an ID", json!({"sender":{"kind":"owner"}})),
        ("from nobody", json!({"messageId":"unsigned"})),
    ] {
        let mut params = json!({"agentId":id,"text":text});
        for (key, value) in extra.as_object().unwrap() {
            params[key.as_str()] = value.clone();
        }
        let sent = execution
            .execute("agent.message.send.request", params)
            .await
            .unwrap();
        assert_eq!(sent["accepted"], true);
        let messages = user_messages(&execution, id).await;
        let last = messages.last().unwrap();
        assert_eq!(last["text"], text);
        assert_eq!(last.get("sender"), extra.get("sender"), "{last}");
    }
    // A retry under another name is the same input, and keeps its first sender.
    execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":id,"text":"with an ID","messageId":"named","sender":{"kind":"owner"}}),
        )
        .await
        .unwrap();
    assert_eq!(user_messages(&execution, id).await[0]["sender"], guest());
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn an_initial_prompt_shows_who_created_the_agent() {
    let fixture = Fixture::new();
    let (execution, _) = worker(&fixture);
    let request = |sender: Value| {
        json!({"config":{"provider":"codex","cwd":fixture.cwd},"initialPrompt":"hello",
            "idempotencyKey":"creation","sender":sender})
    };
    let created = execution
        .execute("agent.create.request", request(guest()))
        .await
        .unwrap();
    let id = created["agentId"].as_str().unwrap();
    let messages = user_messages(&execution, id).await;
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0]["sender"], guest());
    // Who retries a creation does not make it another creation.
    let retried = execution
        .execute("agent.create.request", request(json!({"kind":"owner"})))
        .await
        .unwrap();
    assert_eq!(retried["agentId"], created["agentId"]);
    assert_eq!(user_messages(&execution, id).await[0]["sender"], guest());
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn a_sender_must_be_an_object() {
    let fixture = Fixture::new();
    let (execution, _) = worker(&fixture);
    let created = create(&execution, &fixture).await;
    let id = created["agentId"].as_str().unwrap();
    let refused = execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":id,"text":"hello","sender":"vera"}),
        )
        .await;
    assert_eq!(refused, Err(ErrorCode::InvalidMessage));
    execution.shutdown().await.unwrap();
}
