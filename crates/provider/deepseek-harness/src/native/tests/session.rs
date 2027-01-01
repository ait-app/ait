use super::fixture::{Fixture, next};
use provider_core::ports::agent_session::{AgentClient, AgentResumePurpose, AgentTurnEvent};
use serde_json::json;

#[tokio::test]
async fn launch_command_reaches_discovery_and_sessions_and_stays_with_the_account() {
    let fixture = Fixture::new().await;
    let args = fixture.root().join("dsh.args");
    let program = fixture.client.program.display().to_string();
    let command = std::sync::Arc::new(std::sync::Mutex::new(vec![
        program,
        "@deepseek-ai/dsh".to_owned(),
    ]));
    let settings = command.clone();
    let client = fixture
        .client
        .clone()
        .with_launch_command(move |_| Some(settings.lock().unwrap().clone()));
    let observed = || std::fs::read_to_string(&args).unwrap();

    client.discover(&fixture.spec.cwd).await.unwrap();
    assert!(observed().starts_with("@deepseek-ai/dsh\n--profile\nweb\n--no-open\n"));
    let mut session = client.create_session(&fixture.spec).await.unwrap();
    assert!(observed().starts_with("@deepseek-ai/dsh\n--profile\nweb\n"));
    let handle = session.persistence().unwrap();
    command.lock().unwrap().clear();
    session.account_usage().await.unwrap();
    assert_eq!(
        observed(),
        "@deepseek-ai/dsh\n--profile\nweb\n--dump-config\n"
    );
    session.close().await.unwrap();

    let mut resumed = client
        .resume_session(&handle, &fixture.spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    assert!(observed().starts_with("--profile\nweb\n"));
    resumed.close().await.unwrap();
}

#[tokio::test]
async fn idle_native_manual_compaction_emits_loading_and_completed_without_a_foreground_turn() {
    let fixture = Fixture::new().await;
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    fixture.history(
        1,
        "compaction/start",
        json!({"turn":null,"compactionId":"manual"}),
    );
    fixture.history(
        2,
        "compaction/end",
        json!({"turn":null,"compactionId":"manual"}),
    );
    let mut statuses = Vec::new();
    while statuses.len() < 2 {
        match next(session.as_mut()).await {
            AgentTurnEvent::Timeline(entry) if entry.item["type"] == "compaction" => {
                statuses.push(entry.item["status"].as_str().unwrap().to_owned());
            }
            AgentTurnEvent::RuntimeInfo(_) => {}
            other => panic!("unexpected idle compaction event: {other:?}"),
        }
    }
    assert_eq!(statuses, ["loading", "completed"]);
    session.close().await.unwrap();
}

#[tokio::test]
async fn failed_native_turns_preserve_safe_classified_reasons() {
    let fixture = Fixture::new().await;
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    session
        .start_turn("test", &fixture.spec.config)
        .await
        .unwrap();
    fixture.history(1, "turn/start", json!({"turn":1}));
    fixture.history(
        2,
        "turn/end",
        json!({"turn":1,"reason":{"kind":"error","message":"insufficient_quota token=secret"}}),
    );
    loop {
        if next(session.as_mut()).await == AgentTurnEvent::Failed {
            break;
        }
    }
    assert_eq!(
        session.failure_diagnostic().unwrap().category,
        provider_core::ports::diagnostics::Category::Quota
    );
    let message = session.failure_message().unwrap().into_owned();
    assert!(message.contains("insufficient_quota"));
    assert!(!message.contains("secret"));
    session.close().await.unwrap();
    assert_eq!(session.failure_message().as_deref(), Some(message.as_str()));
}

#[tokio::test]
async fn native_session_leaves_an_effort_the_model_lacks_to_the_host() {
    let mut fixture = Fixture::new().await;
    fixture.spec.config.model = Some("local/test".into());
    // The model offers `low` and `high`; `max` is a level carried over from another model.
    fixture.spec.config.thinking_option_id = Some("max".into());

    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    session
        .start_turn("hello", &fixture.spec.config)
        .await
        .unwrap();

    assert!(
        fixture
            .requests("session/selectModel")
            .iter()
            .all(|selected| selected["request"].get("reasoningEffort").is_none())
    );
    assert!(
        fixture
            .client
            .validate_selection(&fixture.spec)
            .await
            .is_err()
    );
    session.close().await.unwrap();
    fixture.spec.config.model = Some("local/missing".into());
    assert!(fixture.client.create_session(&fixture.spec).await.is_err());
}

#[tokio::test]
async fn native_permissions_questions_order_and_resume_use_exact_session() {
    let mut fixture = Fixture::new().await;
    fixture.spec.config.mode_id = Some("read-only".into());
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    assert_eq!(
        fixture.client.settings(&fixture.spec.config)["availableModes"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    assert_eq!(
        fixture.requests("commands/execute")[0]["line"],
        "/permission read-only"
    );
    fixture.spec.config.mode_id = Some("workspace-write".into());
    fixture.spec.config.thinking_option_id = Some("high".into());
    // A configuration stored before ADR-329 names its model as a JSON array.
    fixture.spec.config.model = Some(r#"["local","test"]"#.into());
    session
        .start_turn("hello", &fixture.spec.config)
        .await
        .unwrap();
    assert!(matches!(
        next(session.as_mut()).await,
        AgentTurnEvent::RuntimeInfo(_)
    ));
    let selected = &fixture.requests("session/selectModel")[0]["request"];
    assert_eq!(selected["provider"], "local");
    assert_eq!(selected["model"], "test");
    assert_eq!(selected["reasoningEffort"], "high");
    fixture.history(1, "turn/start", json!({"turn":1}));
    // Different logical streams may deliver the approval before the durable tool record.
    fixture.interaction(json!({"type":"waterfall","agentId":"session","eventId":"approval","event":"approval/request","request":{"toolName":"bash","callId":"call"}}));
    fixture.history(
        2,
        "tool/call",
        json!({"turn":1,"callId":"call","name":"bash","arguments":"{\"command\":\"pwd\"}"}),
    );
    assert!(matches!(
        next(session.as_mut()).await,
        AgentTurnEvent::Progress { .. }
    ));
    let AgentTurnEvent::PermissionRequested(request) = next(session.as_mut()).await else {
        panic!("approval");
    };
    assert_eq!(request["input"]["command"], "pwd");
    let id = request["id"].as_str().unwrap();
    session
        .respond_permission(id, &json!({"behavior":"allow"}))
        .await
        .unwrap();
    assert!(
        session
            .respond_permission(id, &json!({"behavior":"allow"}))
            .await
            .is_err()
    );
    assert!(matches!(
        next(session.as_mut()).await,
        AgentTurnEvent::PermissionResolved(_)
    ));
    assert_eq!(
        fixture.requests("$events/result")[0]["outcome"]["value"],
        "allowed-once"
    );
    fixture.history(3,"tool/result",json!({"turn":1,"message":{"content":[{"type":"tool-result","toolCallId":"call","content":[{"type":"text","text":"/workspace"}]}]}}));
    fixture.history(
        4,
        "assistant/message",
        json!({"turn":1,"message":{"id":"answer","content":[{"type":"text","text":"Done 中文"}]}}),
    );
    let AgentTurnEvent::Timeline(tool) = next(session.as_mut()).await else {
        panic!("tool must precede answer");
    };
    assert_eq!(tool.item["type"], "tool_call");
    assert!(matches!(
        next(session.as_mut()).await,
        AgentTurnEvent::Progress { .. }
    ));
    assert!(matches!(
        next(session.as_mut()).await,
        AgentTurnEvent::Timeline(_)
    ));
    answer_question(&fixture, session.as_mut()).await;
    fixture.history(
        5,
        "turn/end",
        json!({"turn":1,"reason":{"kind":"completed"}}),
    );
    assert!(matches!(
        next(session.as_mut()).await,
        AgentTurnEvent::Completed(Some(_))
    ));
    resume_without_replay(&fixture, session.as_mut()).await;
}

#[tokio::test]
async fn cancellation_expires_questions_and_allows_a_following_turn() {
    let fixture = Fixture::new().await;
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    let turn = session
        .start_turn("question", &fixture.spec.config)
        .await
        .unwrap();
    let _ = next(session.as_mut()).await;
    fixture.history(1, "turn/start", json!({"turn":1}));
    fixture.interaction(json!({"type":"waterfall","agentId":"session","eventId":"question","event":"user-questions/request","request":{"questions":[{"id":"q","question":"Why?"}]}}));
    let AgentTurnEvent::PermissionRequested(question) = next(session.as_mut()).await else {
        panic!("question");
    };
    session.cancel_turn(&turn).await.unwrap();
    fixture.interaction(json!({"type":"cancel","eventId":"question"}));
    assert!(matches!(
        next(session.as_mut()).await,
        AgentTurnEvent::PermissionResolved(_)
    ));
    assert!(
        session
            .respond_permission(
                question["id"].as_str().unwrap(),
                &json!({"behavior":"deny"})
            )
            .await
            .is_err()
    );
    fixture.history(2, "turn/end", json!({"turn":1,"reason":{"kind":"aborted"}}));
    assert!(matches!(
        next(session.as_mut()).await,
        AgentTurnEvent::Cancelled
    ));
    session
        .start_turn("continue", &fixture.spec.config)
        .await
        .unwrap();
    let _ = next(session.as_mut()).await;
    fixture.history(3, "turn/start", json!({"turn":2}));
    fixture.history(
        4,
        "turn/end",
        json!({"turn":2,"reason":{"kind":"completed"}}),
    );
    assert!(matches!(
        next(session.as_mut()).await,
        AgentTurnEvent::Completed(_)
    ));
    assert_eq!(fixture.requests("session/prompt").len(), 2);
    session.close().await.unwrap();
}

async fn answer_question(
    fixture: &Fixture,
    session: &mut dyn provider_core::ports::agent_session::AgentSession,
) {
    fixture.interaction(json!({"type":"waterfall","agentId":"session","eventId":"question","event":"user-questions/request","request":{"questions":[{"id":"choice","question":"Continue?","options":[{"label":"Yes"}]}]}}));
    let AgentTurnEvent::PermissionRequested(question) = next(session).await else {
        panic!("question");
    };
    session
        .respond_permission(
            question["id"].as_str().unwrap(),
            &json!({"behavior":"allow","updatedInput":{"answers":{"choice":"Yes"}}}),
        )
        .await
        .unwrap();
    assert!(matches!(
        next(session).await,
        AgentTurnEvent::PermissionResolved(_)
    ));
    assert_eq!(
        fixture.requests("$events/result")[1]["outcome"]["value"],
        json!({"answers":[{"id":"choice","selected":["Yes"]}]})
    );
}

#[tokio::test]
async fn denial_foreign_requests_and_context_updates_preserve_native_authority() {
    let fixture = Fixture::new().await;
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    session
        .start_turn("test", &fixture.spec.config)
        .await
        .unwrap();
    let _ = next(session.as_mut()).await;
    fixture.interaction(json!({"type":"waterfall","agentId":"foreign","eventId":"foreign","event":"approval/request","request":{"toolName":"bash"}}));
    fixture.interaction(json!({"type":"waterfall","agentId":"session","eventId":"approval","event":"approval/request","request":{"toolName":"bash","reason":"Native hook asks"}}));
    let AgentTurnEvent::PermissionRequested(approval) = next(session.as_mut()).await else {
        panic!("approval")
    };
    session
        .respond_permission(
            approval["id"].as_str().unwrap(),
            &json!({"behavior":"deny","interrupt":true}),
        )
        .await
        .unwrap();
    assert!(matches!(
        next(session.as_mut()).await,
        AgentTurnEvent::PermissionResolved(_)
    ));
    assert_eq!(fixture.requests("session/cancel").len(), 1);
    fixture.send(json!({"type":"item","streamId":"control","value":{"type":"projection","sessionId":"session","key":"contextPressure","seq":1,"value":{"projectedTokens":42,"contextWindow":1000}}}));
    let AgentTurnEvent::Usage(usage) = next(session.as_mut()).await else {
        panic!("usage")
    };
    assert_eq!(usage.context_window_used_tokens, Some(42));
    let requests = fixture.requests("$events/result");
    assert!(
        requests
            .iter()
            .any(|request| request["eventId"] == "foreign" && request["outcome"]["kind"] == "next")
    );
    assert!(requests.iter().any(
        |request| request["eventId"] == "approval" && request["outcome"]["value"] == "rejected"
    ));
    session.close().await.unwrap();
}

#[tokio::test]
async fn unknown_modes_and_invalid_prompt_do_not_admit_input() {
    let fixture = Fixture::new().await;
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    let mut config = fixture.spec.config.clone();
    config.mode_id = Some("invented".into());
    assert!(session.start_turn("hello", &config).await.is_err());
    assert_eq!(
        fixture.requests("commands/execute"),
        [] as [serde_json::Value; 0]
    );
    assert_eq!(
        fixture.requests("session/prompt"),
        [] as [serde_json::Value; 0]
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn history_gap_fails_without_resending_input() {
    let fixture = Fixture::new().await;
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    session
        .start_turn("once", &fixture.spec.config)
        .await
        .unwrap();
    let _ = next(session.as_mut()).await;
    fixture.history(2, "turn/start", json!({"turn":1}));
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            if session.poll_turn().is_err() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(fixture.requests("session/prompt").len(), 1);
    session.close().await.unwrap();
}

async fn resume_without_replay(
    fixture: &Fixture,
    session: &mut dyn provider_core::ports::agent_session::AgentSession,
) {
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();
    let mut resumed = fixture
        .client
        .resume_session(&handle, &fixture.spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    assert_eq!(
        fixture.requests("session/prompt").len(),
        1,
        "resume must not replay input"
    );
    assert_eq!(resumed.persistence().unwrap().session_id, handle.session_id);
    resumed.close().await.unwrap();
}

#[tokio::test]
async fn image_output_is_materialized_before_following_text_and_completion() {
    let fixture = Fixture::new().await;
    let client = fixture
        .client
        .clone()
        .with_image_directory(std::path::Path::new(&fixture.spec.cwd).join("images"));
    let mut session = client.create_session(&fixture.spec).await.unwrap();
    session
        .start_turn("image", &fixture.spec.config)
        .await
        .unwrap();
    let _ = next(session.as_mut()).await;
    fixture.history(1, "turn/start", json!({"turn":1}));
    fixture.history(2,"assistant/message",json!({"turn":1,"message":{"id":"answer","content":[{"type":"image","attachment":{"attachmentId":"image","mediaType":"image/png"}},{"type":"text","text":"caption"}]}}));
    fixture.history(
        3,
        "turn/end",
        json!({"turn":1,"reason":{"kind":"completed"}}),
    );
    assert!(matches!(
        next(session.as_mut()).await,
        AgentTurnEvent::Progress { .. }
    ));
    assert!(matches!(
        next(session.as_mut()).await,
        AgentTurnEvent::Progress { .. }
    ));
    let AgentTurnEvent::Timeline(item) = next(session.as_mut()).await else {
        panic!("image")
    };
    assert!(item.item["text"].as_str().unwrap().starts_with("![Image]("));
    assert!(item.item["text"].as_str().unwrap().ends_with("caption"));
    assert_eq!(
        std::fs::read_dir(std::path::Path::new(&fixture.spec.cwd).join("images"))
            .unwrap()
            .count(),
        1
    );
    assert!(matches!(
        next(session.as_mut()).await,
        AgentTurnEvent::Completed(_)
    ));
    session.close().await.unwrap();
}

#[tokio::test]
async fn separate_permission_catalog_preserves_native_choices() {
    let mut fixture = Fixture::new().await;
    fixture.set_snapshot_fields(json!({"projections":{"values":{
        "permissions":{"currentValue":"workspace-write"}
    }}}));
    fixture.spec.config.mode_id = Some("custom-policy".into());
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    assert_eq!(fixture.requests("permissionPresets/catalog").len(), 1);
    assert_eq!(
        fixture.requests("commands/execute")[0]["line"],
        "/permission custom-policy"
    );
    assert_eq!(
        session.runtime_info().await.unwrap().mode_id.as_deref(),
        Some("custom-policy")
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn embedded_permission_catalog_needs_no_new_endpoint() {
    let fixture = Fixture::new().await;
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    assert_eq!(
        fixture.requests("permissionPresets/catalog"),
        [] as [serde_json::Value; 0]
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn malformed_permission_projection_is_not_replaced_with_defaults() {
    for permissions in [
        json!({}),
        json!({"currentValue":"read-only","options":null}),
    ] {
        let fixture = Fixture::new().await;
        fixture.set_snapshot_fields(json!({"projections":{"values":{"permissions":permissions}}}));
        assert!(fixture.client.create_session(&fixture.spec).await.is_err());
        assert_eq!(
            fixture.requests("permissionPresets/catalog"),
            [] as [serde_json::Value; 0]
        );
        assert_eq!(
            fixture.requests("commands/execute"),
            [] as [serde_json::Value; 0]
        );
    }
}

/// Agent Mode runs tools inside one `run_code` program. Their approvals name the program's
/// sub-call, which the journal never records as a `tool/call`.
#[tokio::test]
async fn approvals_of_calls_inside_a_program_reach_the_user_in_either_order() {
    let fixture = Fixture::new().await;
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    session
        .start_turn("run a program", &fixture.spec.config)
        .await
        .unwrap();
    let _ = next(session.as_mut()).await;
    fixture.history(1, "turn/start", json!({"turn":1}));
    fixture.history(
        2,
        "tool/call",
        json!({"turn":1,"callId":"call","name":"run_code","arguments":"{\"code\":\"…\"}"}),
    );
    assert!(matches!(
        next(session.as_mut()).await,
        AgentTurnEvent::Progress { .. }
    ));
    let approval = |id: &str| {
        fixture.interaction(json!({"type":"waterfall","agentId":"session","eventId":id,
            "event":"approval/request","request":{"toolName":"bash","callId":id}}));
    };
    let dispatch = |seq: u64, event: &str, id: &str, command: &str| {
        fixture.history(
            seq,
            event,
            json!({"rootCallId":"call","parentCallId":"call","subCallId":id,"name":"bash",
                "arguments":{"command":command},"isError":false,"content":[]}),
        );
    };
    // The approval and the journal travel on separate streams, so either may come first.
    approval("call:ptc:1");
    dispatch(3, "tool/ptc-dispatch-start", "call:ptc:1", "pwd");
    let AgentTurnEvent::PermissionRequested(first) = next(session.as_mut()).await else {
        panic!("approval before its call");
    };
    assert_eq!(first["name"], "bash");
    assert_eq!(first["input"], json!({"command":"pwd"}));
    session
        .respond_permission(first["id"].as_str().unwrap(), &json!({"behavior":"allow"}))
        .await
        .unwrap();
    assert!(matches!(
        next(session.as_mut()).await,
        AgentTurnEvent::PermissionResolved(_)
    ));
    dispatch(4, "tool/ptc-dispatch", "call:ptc:1", "pwd");

    dispatch(5, "tool/ptc-dispatch-start", "call:ptc:2", "ls");
    // Two calls of one program can wait together; each approval shows its own input.
    dispatch(6, "tool/ptc-dispatch-start", "call:ptc:3", "id");
    approval("call:ptc:3");
    let AgentTurnEvent::PermissionRequested(third) = next(session.as_mut()).await else {
        panic!("approval after its call");
    };
    assert_eq!(third["input"], json!({"command":"id"}));
    approval("call:ptc:2");
    let AgentTurnEvent::PermissionRequested(second) = next(session.as_mut()).await else {
        panic!("approval after its call");
    };
    assert_eq!(second["input"], json!({"command":"ls"}));
    session.close().await.unwrap();
}
