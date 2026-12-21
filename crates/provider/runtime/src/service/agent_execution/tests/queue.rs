use super::*;

#[tokio::test]
async fn send_queue_update_and_keep_queue_cancel_expose_host_queue_projection() {
    let fixture = Fixture::new();
    let (execution, _) = worker(&fixture);
    let created = create(&execution, &fixture).await;
    let id = created["agentId"].as_str().unwrap();

    let started = execution
        .execute(
            "agent.message.send.request",
            json!({"agentId": id, "text": "hang", "messageId": "m-start"}),
        )
        .await
        .unwrap();
    assert_eq!(started["accepted"], true);
    assert_eq!(started["messageId"], "m-start");
    assert_eq!(started["placement"], "started");

    let queued = execution
        .execute(
            "agent.message.send.request",
            json!({
                "agentId": id,
                "text": "queued first",
                "messageId": "m-q1",
                "activeTurnBehavior": "queue"
            }),
        )
        .await
        .unwrap();
    assert_eq!(queued["accepted"], true);
    assert_eq!(queued["messageId"], "m-q1");
    assert_eq!(queued["placement"], "queued");

    let agent = execution
        .execute("agent.get.request", json!({"agentId": id}))
        .await
        .unwrap();
    assert_eq!(
        agent["agent"]["inputQueue"]["nextTurn"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        agent["agent"]["inputQueue"]["nextTurn"][0]["messageId"],
        "m-q1"
    );
    assert_eq!(
        agent["agent"]["inputQueue"]["nextTurn"][0]["text"],
        "queued first"
    );

    let edited = execution
        .execute(
            "agent.queue.update.request",
            json!({
                "agentId": id,
                "messageId": "m-q1",
                "action": "edit",
                "text": "edited first"
            }),
        )
        .await
        .unwrap();
    assert_eq!(edited["accepted"], true);
    assert_eq!(edited["queue"]["nextTurn"][0]["text"], "edited first");

    execution
        .execute(
            "agent.cancel.request",
            json!({"agentId": id, "keepQueue": true}),
        )
        .await
        .unwrap();
    let finished = execution
        .execute("agent.finish.wait.request", json!({"agentId": id}))
        .await
        .unwrap();
    assert_eq!(finished["lastMessage"], "Echo: edited first");

    let missing = execution
        .execute(
            "agent.queue.update.request",
            json!({"agentId": id, "messageId": "m-q1", "action": "remove"}),
        )
        .await
        .unwrap();
    assert_eq!(missing["accepted"], false);
    assert_eq!(missing["code"], "queue-item-not-found");

    execution.shutdown().await.unwrap();
}
