//! Timeline pages omit input origins that a connection's client does not know.

use super::*;

#[tokio::test]
async fn agent_notice_origin_reaches_only_connections_that_know_newer_origins() {
    let fixture = Fixture::new();
    let (execution, _) = worker(&fixture);
    let created = create(&execution, &fixture).await;
    let id = created["agentId"].as_str().unwrap();
    let text = domain::input_envelope::agent_notice("Agent finished");
    execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":id,"text":text}),
        )
        .await
        .unwrap();
    execution
        .execute("agent.finish.wait.request", json!({"agentId":id}))
        .await
        .unwrap();

    for (known, origin) in [(false, None), (true, Some(json!({"kind":"agent_notice"})))] {
        let mut peer = Peer::new(&execution);
        peer.connection = Connection::new("client").with_ticket_origins(known);

        peer.dispatch("page", "agent.timeline.get.request", json!({"agentId":id}))
            .await;
        let response = peer.response("page").await;

        let item = response["result"]["entries"]
            .as_array()
            .unwrap_or_else(|| panic!("{response}"))
            .iter()
            .map(|entry| &entry["item"])
            .find(|item| item["type"] == "user_message")
            .unwrap();
        assert_eq!(item["text"], "Agent finished");
        assert_eq!(item.get("origin"), origin.as_ref(), "known: {known}");
    }
    execution.shutdown().await.unwrap();
}
