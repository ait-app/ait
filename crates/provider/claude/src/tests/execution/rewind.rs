use super::*;

#[tokio::test]
async fn native_file_and_combined_rewind_preserve_the_source_conversation() {
    let fixture = Workbench::new();
    let execution = worker(&fixture);
    let created = request(
        &execution,
        "agent.create.request",
        json!({"config":{"provider":"claude","cwd":fixture.cwd,"modeId":"default"}}),
    )
    .await;
    let id = created["agentId"].as_str().unwrap().to_owned();
    let original = created["agent"]["persistence"]["sessionId"].clone();
    for text in ["first", "second"] {
        assert_eq!(
            request(
                &execution,
                "agent.message.send.request",
                json!({"agentId":id,"text":text,"messageId":text})
            )
            .await["accepted"],
            true
        );
        request(
            &execution,
            "agent.finish.wait.request",
            json!({"agentId":id}),
        )
        .await;
    }
    let page = request(
        &execution,
        "agent.timeline.get.request",
        json!({"agentId":id}),
    )
    .await;
    let target = page["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["item"]["clientMessageId"] == "second")
        .unwrap()["item"]["messageId"]
        .clone();
    assert_rewind(&execution, &fixture, &id, &target, &original).await;
    execution.shutdown().await.unwrap();
}

async fn assert_rewind(
    execution: &AgentExecution,
    fixture: &Workbench,
    id: &str,
    target: &Value,
    original: &Value,
) {
    std::fs::write(fixture.cwd.join("tracked.txt"), "changed").unwrap();
    assert_eq!(
        request(
            execution,
            "agent.rewind.request",
            json!({"agentId":id,"messageId":target,"mode":"files"})
        )
        .await["ok"],
        true
    );
    assert_eq!(
        std::fs::read_to_string(fixture.cwd.join("tracked.txt")).unwrap(),
        "checkpoint restored"
    );
    let snapshot = request(execution, "agent.get.request", json!({"agentId":id})).await;
    assert_eq!(
        snapshot["agent"]["runtimeInfo"]["sessionId"], *original,
        "{snapshot}"
    );
    std::fs::write(fixture.cwd.join("tracked.txt"), "changed again").unwrap();
    assert_eq!(
        request(
            execution,
            "agent.rewind.request",
            json!({"agentId":id,"messageId":target,"mode":"both"})
        )
        .await["ok"],
        true
    );
    assert_eq!(
        std::fs::read_to_string(fixture.cwd.join("tracked.txt")).unwrap(),
        "checkpoint restored"
    );
    let snapshot = request(execution, "agent.get.request", json!({"agentId":id})).await;
    assert_ne!(snapshot["agent"]["runtimeInfo"]["sessionId"], *original);
    let page = request(
        execution,
        "agent.timeline.get.request",
        json!({"agentId":id}),
    )
    .await;
    assert!(
        !page["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["item"]["text"] == "second")
    );
    let sent = request(
        execution,
        "agent.message.send.request",
        json!({"agentId":id,"text":"after rewind"}),
    )
    .await;
    assert_eq!(sent["accepted"], true);
    assert_eq!(
        request(
            execution,
            "agent.finish.wait.request",
            json!({"agentId":id})
        )
        .await["lastMessage"],
        "Claude: after rewind"
    );
}

#[derive(Debug)]
struct EventCapture(tokio::sync::mpsc::UnboundedSender<(String, Value)>);

impl model::hub::EventPublisher for EventCapture {
    fn publish(&self, method: &str, params: &Value) -> bool {
        let _ = self.0.send((method.to_owned(), params.clone()));
        false
    }
}

async fn wait_event(
    rx: &mut tokio::sync::mpsc::UnboundedReceiver<(String, Value)>,
    predicate: impl Fn(&str, &Value) -> bool,
) {
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        while let Some((method, params)) = rx.recv().await {
            if predicate(&method, &params) {
                return;
            }
        }
        panic!("event channel closed before expected event arrived");
    })
    .await
    .expect("timed out waiting for expected timeline event");
}

async fn start_held_tool_session() -> (
    Workbench,
    AgentExecution,
    tokio::sync::mpsc::UnboundedReceiver<(String, Value)>,
    String,
    Value,
) {
    let fixture = Workbench::new();
    let execution = worker(&fixture);
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    execution.set_timeline_publisher(std::sync::Arc::new(EventCapture(tx)));
    let created = request(
        &execution,
        "agent.create.request",
        json!({"config":{"provider":"claude","cwd":fixture.cwd,"modeId":"default"}}),
    )
    .await;
    let id = created["agentId"].as_str().unwrap().to_owned();
    let original = created["agent"]["persistence"]["sessionId"].clone();
    assert_eq!(
        request(
            &execution,
            "agent.message.send.request",
            json!({"agentId":id,"text":"tool-hold","messageId":"turn-1"})
        )
        .await["accepted"],
        true
    );
    wait_event(&mut rx, |_, params| {
        params.to_string().contains("call-tool-hold")
    })
    .await;
    (fixture, execution, rx, id, original)
}

async fn message_id_for_client(
    execution: &AgentExecution,
    agent_id: &str,
    client_id: &str,
) -> Value {
    let page = request(
        execution,
        "agent.timeline.get.request",
        json!({"agentId":agent_id}),
    )
    .await;
    page["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["item"]["clientMessageId"] == client_id)
        .unwrap()["item"]["messageId"]
        .clone()
}

#[tokio::test]
async fn rewinding_unabsorbed_steer_succeeds_both_after_cancel_and_while_running() {
    for cancel_first in [true, false] {
        let (_fixture, execution, mut rx, id, original) = start_held_tool_session().await;
        assert_eq!(
            request(
                &execution,
                "agent.message.send.request",
                json!({
                    "agentId": id,
                    "text": "unabsorbed-steer",
                    "messageId": "client-steer-1",
                    "activeTurnBehavior": "steer"
                })
            )
            .await["accepted"],
            true
        );
        wait_event(&mut rx, |_, params| {
            params["event"]["type"] == "timeline"
                && params["event"]["item"]["clientMessageId"] == "client-steer-1"
        })
        .await;
        let steer_id = message_id_for_client(&execution, &id, "client-steer-1").await;

        if cancel_first {
            request(&execution, "agent.cancel.request", json!({"agentId":id})).await;
            wait_event(&mut rx, |_, params| {
                params["event"]["type"] == "turn_canceled"
            })
            .await;
        }

        let rewound = request(
            &execution,
            "agent.rewind.request",
            json!({"agentId":id,"messageId":steer_id,"mode":"both"}),
        )
        .await;
        assert_eq!(
            rewound["ok"], true,
            "cancel_first={cancel_first}: {rewound}"
        );

        let snapshot = request(&execution, "agent.get.request", json!({"agentId":id})).await;
        assert_ne!(snapshot["agent"]["runtimeInfo"]["sessionId"], original);
        let page = request(
            &execution,
            "agent.timeline.get.request",
            json!({"agentId":id}),
        )
        .await;
        let entries = page["entries"].as_array().unwrap();
        assert!(
            entries
                .iter()
                .any(|entry| entry["item"]["text"] == "Running tool")
        );
        assert!(!entries.iter().any(|entry| {
            entry["item"]["text"] == "unabsorbed-steer"
                || entry["item"]["text"] == "No response requested."
        }));

        assert_eq!(
            request(
                &execution,
                "agent.message.send.request",
                json!({"agentId":id,"text":"keep going"})
            )
            .await["accepted"],
            true
        );
        assert_eq!(
            request(
                &execution,
                "agent.finish.wait.request",
                json!({"agentId":id})
            )
            .await["lastMessage"],
            "Claude: keep going"
        );
        execution.shutdown().await.unwrap();
    }
}

#[tokio::test]
async fn rewinding_absorbed_mid_turn_steer_and_rejecting_unknown_message_return_clean_outcomes() {
    let (_fixture, execution, _rx, id, _original) = start_held_tool_session().await;
    assert_eq!(
        request(
            &execution,
            "agent.message.send.request",
            json!({
                "agentId": id,
                "text": "absorb-steer",
                "messageId": "client-absorbed",
                "activeTurnBehavior": "steer"
            })
        )
        .await["accepted"],
        true
    );
    assert_eq!(
        request(
            &execution,
            "agent.finish.wait.request",
            json!({"agentId":id})
        )
        .await["lastMessage"],
        "Claude: absorbed absorb-steer"
    );
    let steer_id = message_id_for_client(&execution, &id, "client-absorbed").await;

    // Unknown target rejects as InvalidMessage rather than opaque AgentIo.
    let unknown = request(
        &execution,
        "agent.rewind.request",
        json!({
            "agentId": id,
            "messageId": uuid::Uuid::new_v4().to_string(),
            "mode": "conversation"
        }),
    )
    .await;
    assert_eq!(unknown["ok"], false);
    assert_eq!(unknown["error"], "InvalidMessage");

    // Rewinding the absorbed mid-turn steer preserves the completed tool call and drops the steer.
    let rewound = request(
        &execution,
        "agent.rewind.request",
        json!({"agentId":id,"messageId":steer_id,"mode":"both"}),
    )
    .await;
    assert_eq!(rewound["ok"], true, "{rewound}");
    let page = request(
        &execution,
        "agent.timeline.get.request",
        json!({"agentId":id}),
    )
    .await;
    let entries = page["entries"].as_array().unwrap();
    assert!(
        entries
            .iter()
            .any(|entry| entry["item"]["callId"] == "call-tool-hold"
                && entry["item"]["status"] == "completed")
    );
    assert!(
        !entries
            .iter()
            .any(|entry| entry["item"]["text"] == "absorb-steer")
    );
    assert_eq!(
        request(
            &execution,
            "agent.message.send.request",
            json!({"agentId":id,"text":"after absorbed rewind"})
        )
        .await["accepted"],
        true
    );
    assert_eq!(
        request(
            &execution,
            "agent.finish.wait.request",
            json!({"agentId":id})
        )
        .await["lastMessage"],
        "Claude: after absorbed rewind"
    );
    execution.shutdown().await.unwrap();
}
