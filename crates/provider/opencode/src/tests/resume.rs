use super::*;

#[tokio::test]
async fn inspected_resume_metadata_preserves_client_correlations() {
    let (root, client, spec) = fixture("normal");
    std::fs::write(
        root.path().join("native-fixture.json"),
        json!({"seq":1,"history":[
            {"id":"user1","type":"user","text":"first prompt"},
            {"id":"answer1","type":"assistant",
                "content":[{"type":"text","text":"authoritative answer"}]}
        ]})
        .to_string(),
    )
    .unwrap();
    let clients = json!({"user1":"client-message-1"});
    let mut handle = domain::agent_runtime::AgentPersistenceHandle {
        provider: spec.provider.clone(),
        session_id: "ses_one".into(),
        native_handle: None,
        metadata: Some(BTreeMap::from([
            ("cwd".into(), json!(spec.cwd)),
            ("opencode".into(), json!({"clients":clients})),
        ])),
    };

    let history = client.inspect_session(&handle, &spec.cwd).await.unwrap();
    assert_eq!(
        history.entries[0].item["clientMessageId"],
        "client-message-1"
    );
    assert_eq!(history.resume_metadata["opencode"]["clients"], clients);
    handle.metadata = Some(history.resume_metadata);
    let mut session = client
        .resume_session(&handle, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();

    assert_eq!(
        session.persistence().unwrap().metadata.unwrap()["opencode"]["clients"],
        clients
    );
    session.close().await.unwrap();
    assert!(
        requests(&root)
            .iter()
            .all(|request| request["method"] != "session/prompt")
    );
}

#[tokio::test]
async fn moved_native_session_settles_resumes_and_inspects_at_its_new_directory() {
    let (root, client, spec) = fixture("normal");
    // The fixture canonicalizes its cwd; macOS temporary directories sit behind /var -> /private/var.
    let moved = root
        .path()
        .canonicalize()
        .unwrap()
        .join("worktree")
        .to_string_lossy()
        .into_owned();
    let mut session = client.create_session(&spec).await.unwrap();
    session
        .start_turn("Move this session", &spec.config)
        .await
        .unwrap();
    completed(session.as_mut()).await;
    session
        .start_turn("after move", &spec.config)
        .await
        .unwrap();
    completed(session.as_mut()).await;
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();

    let mut session = client
        .resume_session(&handle, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    session
        .start_turn("after resume", &spec.config)
        .await
        .unwrap();
    completed(session.as_mut()).await;
    assert!(session.failure_diagnostic().is_none());
    session.close().await.unwrap();

    let history = client.inspect_session(&handle, &spec.cwd).await.unwrap();
    assert_eq!(history.descriptor.cwd, moved);
    assert!(
        history
            .entries
            .iter()
            .any(|entry| entry.item["text"] == "after resume")
    );
    assert!(requests(&root).iter().any(|request| {
        request["method"] == "session/load" && request["params"]["cwd"] == moved
    }));
}

#[tokio::test]
async fn resume_keeps_the_parent_model_refresh_emitted_while_replaying_a_child() {
    let root = tempfile::tempdir().unwrap();
    let cwd = root
        .path()
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let binary = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("src/tests/fixtures/resume_config_refresh.py");
    let mut client = OpenCodeClient::new(binary);
    client.environment = BTreeMap::from([("AIT_ACP_FIXTURE_ROOT".into(), cwd.clone())]);
    let spec = AgentSessionSpec {
        provider: "opencode".into(),
        cwd,
        config: StoredAgentConfig {
            model: Some("local/second".into()),
            mode_id: Some("build".into()),
            ..StoredAgentConfig::default()
        },
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    };
    let task = json!({
        "type": "tool", "id": "task-ses_child", "title": "task", "kind": "other",
        "input": {"description": "Explore", "subagent_type": "explore"},
        "output": {"metadata": {"sessionId": "ses_child", "parentSessionId": "ses_one",
            "model": {"providerID": "local", "modelID": "model"}}}
    });
    std::fs::write(
        root.path().join("native-fixture.json"),
        json!({"seq":1,"history":[
            {"id":"task-message","type":"assistant","content":[task]}
        ]})
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        root.path().join("ses_child.json"),
        json!({"seq":1,"history":[
            {"id":"user-child","type":"user","text":"child"},
            {"id":"answer-child","type":"assistant",
                "content":[{"type":"text","text":"child answer"}]}
        ]})
        .to_string(),
    )
    .unwrap();
    let handle = domain::agent_runtime::AgentPersistenceHandle {
        provider: spec.provider.clone(),
        session_id: "ses_one".into(),
        native_handle: None,
        metadata: None,
    };

    let mut session = client
        .resume_session(&handle, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();

    assert_eq!(
        session.runtime_info().await.unwrap().model.as_deref(),
        Some("local/second")
    );
    session.close().await.unwrap();
    let log = requests(&root);
    let child_load = log
        .iter()
        .position(|request| {
            request["method"] == "session/load" && request["params"]["sessionId"] == "ses_child"
        })
        .unwrap();
    let select = log
        .iter()
        .position(|request| {
            request["method"] == "session/set_config_option"
                && request["params"]["configId"] == "model"
        })
        .unwrap();
    assert!(child_load < select);
    assert_eq!(
        log.iter()
            .filter(|request| request["method"] == "session/set_config_option"
                && request["params"]["configId"] == "model")
            .count(),
        1
    );
}

#[tokio::test]
async fn long_replay_settles_only_the_new_turn_after_restart() {
    let (root, client, spec) = fixture("normal");
    let history = (1..=120).map(|index|json!({"id":format!("user{index}"),"type":"user","text":format!("prompt {index}")})).collect::<Vec<_>>();
    std::fs::write(
        root.path().join("native-fixture.json"),
        json!({"seq":120,"history":history}).to_string(),
    )
    .unwrap();
    let handle = domain::agent_runtime::AgentPersistenceHandle {
        provider: spec.provider.clone(),
        session_id: "ses_one".into(),
        native_handle: None,
        metadata: None,
    };
    let mut session = client
        .resume_session(&handle, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    let turn = session.start_turn("next", &spec.config).await.unwrap();
    let mut rows = Vec::new();
    loop {
        match event(session.as_mut()).await {
            AgentTurnEvent::Timeline(entry) => rows.push(entry),
            AgentTurnEvent::Retracted(keys) => rows.retain(|entry| !keys.contains(&entry.key)),
            AgentTurnEvent::History(_) => panic!("a partial replay must not replace earlier pages"),
            AgentTurnEvent::Completed(_) => break,
            AgentTurnEvent::Failed | AgentTurnEvent::Cancelled => panic!("new turn failed"),
            _ => {}
        }
    }
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].item["messageId"], "user121");
    assert_eq!(rows[0].item["clientMessageId"], turn);
    assert_eq!(rows[1].item["text"], "authoritative answer");
    let persisted = session.persistence().unwrap();
    assert_eq!(session::clients(&persisted).unwrap().len(), 1);
    session.close().await.unwrap();
    assert_eq!(
        requests(&root)
            .iter()
            .filter(|request| request["method"] == "session/prompt")
            .count(),
        1
    );
}

#[tokio::test]
async fn malformed_display_content_does_not_prevent_a_verified_writer_from_continuing() {
    let (root, client, spec) = fixture("normal");
    std::fs::write(
        root.path().join("native-fixture.json"),
        json!({"seq":1,"history":[
            {"id":"user1","type":"user","text":"earlier"},
            {"id":"answer1","type":"assistant","content":[{"type":"text","text":null}]}
        ]})
        .to_string(),
    )
    .unwrap();
    let handle = domain::agent_runtime::AgentPersistenceHandle {
        provider: spec.provider.clone(),
        session_id: "ses_one".into(),
        native_handle: None,
        metadata: None,
    };
    assert!(client.history_page(&handle, &spec.cwd, None).await.is_err());
    let mut session = client
        .resume_session(&handle, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    let turn = session.start_turn("continue", &spec.config).await.unwrap();
    completed(session.as_mut()).await;
    let clients = session::clients(&session.persistence().unwrap()).unwrap();
    assert_eq!(clients.len(), 1);
    assert_eq!(clients["user2"], turn);
    session.close().await.unwrap();
}
