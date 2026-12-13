use super::*;

#[test]
fn invalid_effort_ids_are_rejected_before_launch() {
    let client = CodexClient::new("unused".into());
    for effort in ["", " ", " high", "high\n", "bad\0id", &"a".repeat(257)] {
        let config = StoredAgentConfig {
            thinking_option_id: Some(effort.to_owned()),
            ..Default::default()
        };
        assert_eq!(
            client.validate_config(&config),
            Err(AgentSessionError::Unavailable)
        );
    }
}

#[tokio::test]
async fn model_defined_effort_must_be_advertised_by_the_selected_model() {
    let fixture = Fixture::new();
    std::fs::write(
        fixture.cwd.join("speed-models.json"),
        json!({"data":[{"model":"custom","displayName":"Custom",
            "supportedReasoningEfforts":[{"reasoningEffort":"future-level"}]}]})
        .to_string(),
    )
    .unwrap();
    let client = fixture.client();
    let mut spec = fixture.spec();
    spec.config.thinking_option_id = Some("imaginary".into());
    for model in [None, Some("unknown".into()), Some("custom".into())] {
        spec.config.model = model;
        assert_eq!(
            client.validate_selection(&spec).await,
            Err(AgentSessionError::Rejected)
        );
    }
    spec.config.model = Some("custom".into());
    spec.config.thinking_option_id = Some("persistent".into());
    assert!(matches!(
        client.create_session(&spec).await,
        Err(AgentSessionError::Rejected)
    ));
    spec.config.thinking_option_id = Some("future-level".into());
    client.validate_selection(&spec).await.unwrap();
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("hello", &spec.config).await.unwrap();
    terminal(session.as_mut()).await.unwrap();
    spec.config.thinking_option_id = Some("persistent".into());
    assert_eq!(
        session.start_turn("invalid", &spec.config).await,
        Err(AgentSessionError::Rejected)
    );
    session.close().await.unwrap();
    let requests = fixture.requests();
    let turns: Vec<_> = requests
        .iter()
        .filter(|r| r["method"] == "turn/start")
        .collect();
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0]["params"]["effort"], "future-level");
}

#[tokio::test]
async fn the_session_catalog_decides_effort_support_even_after_host_discovery() {
    let fixture = Fixture::new();
    fixture.mode("account-catalog");
    let client = fixture.client();
    let mut spec = fixture.spec();
    let host = client.discover(&spec.cwd).await.unwrap();
    assert!(!discovery::supports_effort(&host.models[0], "persistent"));
    spec.config.model = Some("offline-model".into());
    spec.config.thinking_option_id = Some("persistent".into());
    client.validate_selection(&spec).await.unwrap();
    let environment =
        serde_json::from_value(json!({"CODEX_HOME":fixture.cwd.join("agent-home")})).unwrap();
    let mut session = client
        .create_session_with_environment(&spec, &environment)
        .await
        .unwrap();
    client.discover(&spec.cwd).await.unwrap();
    session.validate_config_update(&spec.config).unwrap();
    session.start_turn("hello", &spec.config).await.unwrap();
    assert!(matches!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(_)
    ));
    session.close().await.unwrap();
    assert!(matches!(
        client.create_session(&spec).await,
        Err(AgentSessionError::Rejected)
    ));
}

#[tokio::test]
async fn persistent_effort_reaches_native_turns() {
    let fixture = Fixture::new();
    fixture.mode("workflows");
    std::fs::write(
        fixture.cwd.join("speed-models.json"),
        json!({"data":[
            {"model":"offline-model","displayName":"Astra","isDefault":true,
             "supportedReasoningEfforts":[{"reasoningEffort":"high"},{"reasoningEffort":"bad\nlevel"},
                {"reasoningEffort":"persistent","description":"Long tasks"}],
             "defaultReasoningEffort":"high"},
            {"model":"limited","displayName":"Limited","defaultReasoningEffort":"persistent",
             "supportedReasoningEfforts":[{"reasoningEffort":"high"}]}
        ]})
        .to_string(),
    )
    .unwrap();
    let client = fixture.client();
    let mut spec = fixture.spec();
    let details = client.discover(&spec.cwd).await.unwrap();
    let models = &details.models;
    let model = models.iter().find(|m| m["isDefault"] == true).unwrap();
    assert_eq!(model["thinkingOptions"][1]["id"], "persistent");
    assert_eq!(model["thinkingOptions"][1]["description"], "Long tasks");
    assert_eq!(model["defaultThinkingOptionId"], "high");
    let limited = models.iter().find(|m| m["id"] == "limited").unwrap();
    assert_eq!(
        limited["thinkingOptions"],
        json!([{"id":"high","label":"high"}])
    );
    assert_eq!(limited["supportsFastMode"], false);
    assert!(limited.get("defaultThinkingOptionId").is_none());
    spec.config.model = Some("offline-model".into());
    spec.config.thinking_option_id = Some("persistent".into());
    client.validate_config(&spec.config).unwrap();
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("hello", &spec.config).await.unwrap();
    terminal(session.as_mut()).await.unwrap();
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();
    let mut session = client
        .resume_session(&handle, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    spec.config.feature_values = Some(std::collections::BTreeMap::from([(
        "plan_mode".into(),
        json!(true),
    )]));
    session.start_turn("plan", &spec.config).await.unwrap();
    terminal(session.as_mut()).await.unwrap();
    assert_eq!(
        session
            .runtime_info()
            .await
            .unwrap()
            .thinking_option_id
            .as_deref(),
        Some("persistent")
    );
    session.close().await.unwrap();
    let requests = fixture.requests();
    for method in ["thread/start", "thread/resume"] {
        let start = requests.iter().find(|r| r["method"] == method).unwrap();
        assert_eq!(
            start["params"]["config"]["model_reasoning_effort"],
            "persistent"
        );
    }
    let turns: Vec<_> = requests
        .iter()
        .filter(|r| r["method"] == "turn/start")
        .collect();
    assert_eq!(turns.len(), 2);
    assert_eq!(turns[0]["params"]["effort"], "persistent");
    assert_eq!(turns[1]["params"]["effort"], "persistent");
    assert_eq!(
        turns[1]["params"]["collaborationMode"]["settings"]["reasoning_effort"],
        "persistent"
    );
}

#[tokio::test]
async fn switching_to_and_from_persistent_applies_to_the_next_turn() {
    use provider::testing::{request, worker_at};

    let fixture = Fixture::new();
    fixture.mode("workflows");
    let (execution, _) = worker_at(
        fixture.root.path(),
        &fixture.cwd,
        model::creation::Creations::default(),
        Box::new(fixture.client()),
    );
    let created = request(
        &execution,
        "agent.create.request",
        json!({"config":{
            "provider":"codex","cwd":fixture.cwd,"model":"offline-model","thinkingOptionId":"high"
        }}),
    )
    .await;
    let id = created["agentId"].as_str().unwrap();
    let rejected = request(
        &execution,
        "agent.thinking.set.request",
        json!({"agentId":id,"thinkingOptionId":"medium"}),
    )
    .await;
    assert_eq!(rejected["accepted"], false);
    for effort in ["persistent", "ultra"] {
        let result = request(
            &execution,
            "agent.thinking.set.request",
            json!({"agentId":id,"thinkingOptionId":effort}),
        )
        .await;
        assert_eq!(result["accepted"], true);
        request(
            &execution,
            "agent.message.send.request",
            json!({"agentId":id,"text":effort}),
        )
        .await;
        let done = request(
            &execution,
            "agent.finish.wait.request",
            json!({"agentId":id}),
        )
        .await;
        assert_eq!(done["lastMessage"], format!("Echo: {effort}"));
    }
    execution.shutdown().await.unwrap();
    let requests = fixture.requests();
    assert_eq!(
        requests
            .iter()
            .filter(|r| r["method"] == "model/list")
            .count(),
        1
    );
    let efforts: Vec<_> = requests
        .iter()
        .filter(|r| r["method"] == "turn/start")
        .map(|r| r["params"]["effort"].as_str().unwrap())
        .collect();
    assert_eq!(efforts, ["persistent", "ultra"]);
}

#[tokio::test]
async fn native_effort_is_preserved_and_updates_only_for_the_current_thread() {
    let fixture = Fixture::new();
    fixture.mode("native-effort");
    let spec = fixture.spec();
    let mut session = fixture.client().create_session(&spec).await.unwrap();
    assert_eq!(
        session
            .runtime_info()
            .await
            .unwrap()
            .thinking_option_id
            .as_deref(),
        Some("persistent")
    );
    session.start_turn("hello", &spec.config).await.unwrap();
    let AgentTurnEvent::RuntimeInfo(info) = terminal(session.as_mut()).await.unwrap() else {
        panic!("expected one effective effort update");
    };
    assert_eq!(info.thinking_option_id.as_deref(), Some("high"));
    assert!(matches!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(_)
    ));
    assert_eq!(session.runtime_info().await.unwrap(), info);
    session.close().await.unwrap();
}
