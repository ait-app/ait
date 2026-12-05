use super::*;

async fn send(execution: &AgentExecution, id: &str, text: &str, steer: bool) -> Value {
    let mut params = json!({"agentId":id,"text":text});
    if steer {
        params["activeTurnBehavior"] = json!("steer");
    }
    execution
        .execute("agent.message.send.request", params)
        .await
        .unwrap()
}

async fn page(execution: &AgentExecution, id: &str) -> Value {
    execution
        .execute(
            "agent.timeline.get.request",
            json!({"agentId":id,"limit":0}),
        )
        .await
        .unwrap()
}

fn assistant(page: &Value) -> String {
    page["entries"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entry| entry["item"]["type"] == "assistant_message")
        .map(|entry| entry["item"]["text"].as_str().unwrap())
        .collect()
}

async fn assert_completed_turn(execution: &AgentExecution, id: &str, completed: &Value) {
    assert_eq!(completed["agent"].get("activeTurn"), Some(&Value::Null));
    let prepared = execution
        .execute(
            "internal.agent.directory.prepare",
            json!({"scope":"active"}),
        )
        .await
        .unwrap();
    let directory_agent = &prepared["entries"][0]["agent"];
    assert_eq!(directory_agent["id"], id);
    assert_eq!(directory_agent["status"], "idle");
    assert_eq!(directory_agent.get("activeTurn"), Some(&Value::Null));
}

#[tokio::test]
async fn large_generated_image_preserves_execution_and_history_refresh() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let created = create(&execution, &fixture).await;
    let id = created["agentId"].as_str().unwrap();
    assert_eq!(
        send(&execution, id, "large-generated-image", false).await["accepted"],
        true
    );
    let finished = execution
        .execute("agent.finish.wait.request", json!({"agentId":id}))
        .await
        .unwrap();
    assert_eq!(finished["status"], "idle");
    assert!(registry.get(id).unwrap().unwrap().last_error.is_none());
    let completed = page(&execution, id).await;
    let image = format!(
        "![Image]({}/generated.png)",
        fixture.cwd.canonicalize().unwrap().display()
    );
    assert!(assistant(&completed).contains(&image));
    assert!(serde_json::to_vec(&completed).unwrap().len() < 8192);
    execution
        .execute("agent.refresh.request", json!({"agentId":id}))
        .await
        .unwrap();
    assert!(assistant(&page(&execution, id).await).contains(&image));
    assert_eq!(send(&execution, id, "next", false).await["accepted"], true);
    assert_eq!(
        execution
            .execute("agent.finish.wait.request", json!({"agentId":id}))
            .await
            .unwrap()["status"],
        "idle"
    );
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn streaming_is_durable_searchable_and_steering_stays_in_one_native_turn() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let created = create(&execution, &fixture).await;
    let id = created["agentId"].as_str().unwrap();
    assert_eq!(created["agent"]["capabilities"]["supportsStreaming"], true);
    assert_eq!(
        send(&execution, id, "stream", false).await["accepted"],
        true
    );
    let partial = tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let page = page(&execution, id).await;
            if assistant(&page) == "Echo: " {
                break page;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await;
    assert!(
        partial.is_ok(),
        "partial stream timed out: {}",
        page(&execution, id).await
    );
    let partial = partial.unwrap();
    assert_eq!(
        registry.get(id).unwrap().unwrap().last_status,
        domain::agent_runtime::AgentRuntimeStatus::Running
    );
    assert!(
        partial["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["item"]["detail"]["output"] == "offline output")
    );
    assert_eq!(
        execution
            .execute(
                "internal.voice.send",
                json!({"agentId":id,"text":"ordinary busy"})
            )
            .await
            .unwrap()["accepted"],
        false
    );
    assert_eq!(
        send(&execution, id, "continue", true).await["accepted"],
        true
    );
    let finished = execution
        .execute("agent.finish.wait.request", json!({"agentId":id}))
        .await
        .unwrap();
    assert_eq!(finished["status"], "idle");
    assert_eq!(finished["lastMessage"], "Echo: stream + continue");
    let completed = page(&execution, id).await;
    assert_completed_turn(&execution, id, &completed).await;
    assert_eq!(assistant(&completed), "Echo: stream + continue");
    assert_eq!(completed["epoch"], partial["epoch"]);
    assert!(partial["agent"]["activeTurn"]["turnId"].is_string());
    let search = execution
        .execute(
            "agent.timeline.search.request",
            json!({"agentId":id,"query":"stream + continue"}),
        )
        .await
        .unwrap();
    assert_eq!(search["locations"].as_array().unwrap().len(), 1);
    // The steering input appears between the prefix and the remaining assistant text.
    // Paseo chat Find searches display blocks and cannot span that user message.
    let across_input = execution
        .execute(
            "agent.timeline.search.request",
            json!({"agentId":id,"query":"Echo: stream"}),
        )
        .await
        .unwrap();
    assert_eq!(across_input["locations"], json!([]));
    let requests = fixture.requests();
    assert_eq!(
        requests
            .iter()
            .filter(|r| r["method"] == "turn/start")
            .count(),
        1
    );
    let steer = requests
        .iter()
        .find(|r| r["method"] == "turn/steer")
        .unwrap();
    assert_eq!(
        steer["params"]["expectedTurnId"],
        partial["entries"][0]["turnId"]
    );
    execution.shutdown().await.unwrap();
    let (restarted, _) = worker(&fixture);
    assert_eq!(page(&restarted, id).await["entries"], completed["entries"]);
    restarted.shutdown().await.unwrap();
}

#[tokio::test]
async fn steer_rejection_preserves_turn_but_ambiguous_admission_closes_it() {
    for mode in [
        "steer-reject",
        "steer-completed",
        "steer-wrong-id",
        "steer-exit",
        "steer-ambiguous",
    ] {
        let fixture = Fixture::new();
        fixture.mode(mode);
        let (execution, _) = worker(&fixture);
        let created = create(&execution, &fixture).await;
        let id = created["agentId"].as_str().unwrap();
        send(&execution, id, "hang", false).await;
        assert_eq!(
            send(&execution, id, "continue", true).await["accepted"],
            matches!(mode, "steer-reject" | "steer-completed"),
            "{mode}"
        );
        if mode == "steer-reject" {
            // A refused steer waits behind the running turn instead of interrupting it (ADR-346).
            assert!(execution.timeline().has_queued_input(id).unwrap());
            assert!(
                !fixture
                    .requests()
                    .iter()
                    .any(|r| r["method"] == "turn/interrupt")
            );
            execution.shutdown().await.unwrap();
            continue;
        }
        let expected = match mode {
            "steer-completed" => "idle",
            _ => "error",
        };
        assert_eq!(
            execution
                .execute("agent.finish.wait.request", json!({"agentId":id}))
                .await
                .unwrap()["status"],
            expected,
            "{mode}"
        );
        assert_eq!(
            fixture
                .requests()
                .iter()
                .filter(|r| r["method"] == "turn/start")
                .count(),
            if mode == "steer-completed" { 2 } else { 1 }
        );
        execution.shutdown().await.unwrap();
    }
}

#[tokio::test]
async fn steer_validation_preserves_permissions_and_idle_selection_starts_a_turn() {
    let fixture = Fixture::new();
    let (execution, _) = worker(&fixture);
    let created = create(&execution, &fixture).await;
    let id = created["agentId"].as_str().unwrap();
    assert_eq!(send(&execution, id, "hello", true).await["accepted"], true);
    execution
        .execute("agent.finish.wait.request", json!({"agentId":id}))
        .await
        .unwrap();
    send(&execution, id, "permit-command", false).await;
    let permission = controls::pending(&execution, id).await;
    for text in [""] {
        assert_eq!(send(&execution, id, text, true).await["accepted"], false);
    }
    assert_eq!(controls::pending(&execution, id).await, permission);
    assert_eq!(
        execution
            .execute(
                "agent.message.send.request",
                json!({"agentId":id,"text":"next","activeTurnBehavior":"unsupported"})
            )
            .await,
        Err(ErrorCode::InvalidMessage)
    );
    execution
        .execute(
            "agent.permission.resolve.request",
            json!({"agentId":id,"requestId":permission["id"],"response":{"behavior":"deny"}}),
        )
        .await
        .unwrap();
    execution
        .execute("agent.finish.wait.request", json!({"agentId":id}))
        .await
        .unwrap();
    assert!(
        !fixture
            .requests()
            .iter()
            .any(|r| r["method"] == "turn/steer")
    );
    execution.shutdown().await.unwrap();
}
