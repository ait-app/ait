//! Opt-in smoke test against authenticated local AGY; no tools are requested.

use super::*;

#[tokio::test]
#[ignore = "requires authenticated AGY; reads native account quotas without a model turn"]
async fn authenticated_account_quota_without_model_execution() {
    let report = AntigravityClient::installed().usage().await.unwrap();
    assert_eq!(report["status"], "available");
    let windows = report["windows"].as_array().unwrap();
    assert_ne!(windows.as_slice(), &[] as &[Value]);
    for window in windows {
        let remaining = window["remainingPct"].as_f64().unwrap();
        let used = window["usedPct"].as_f64().unwrap();
        assert!((0.0..=100.0).contains(&remaining));
        assert!((used + remaining - 100.0).abs() < f64::EPSILON);
    }
}

#[tokio::test]
#[ignore = "requires authenticated AGY; starts native sessions without a model turn"]
async fn authenticated_model_starts_with_its_default_thinking_level() {
    let client = AntigravityClient::installed();
    let directory = tempfile::tempdir().unwrap();
    let cwd = directory.path().canonicalize().unwrap();
    let mut spec = AgentSessionSpec {
        provider: PROVIDER.to_owned(),
        cwd: cwd.to_str().unwrap().to_owned(),
        config: StoredAgentConfig::default(),
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    };
    let models = client.discover(&spec.cwd).await.unwrap().models;
    for model in &models {
        let options = model["thinkingOptions"].as_array().unwrap();
        let default = &model["defaultThinkingOptionId"];
        assert_eq!(default.is_null(), options.is_empty(), "{model}");
        assert!(
            options.is_empty() || options.iter().any(|option| option["id"] == *default),
            "{model}"
        );
    }
    // A start costs two native launches, so one model and effort covers the arguments.
    let model = models
        .iter()
        .find(|model| model["thinkingOptions"] != json!([]))
        .unwrap();
    spec.config.model = model["id"].as_str().map(str::to_owned);
    spec.config.thinking_option_id = model["defaultThinkingOptionId"].as_str().map(str::to_owned);
    let mut session = client.create_session(&spec).await.unwrap();
    let runtime = session.runtime_info().await.unwrap();
    assert_eq!(runtime.model, spec.config.model);
    assert_eq!(runtime.thinking_option_id, spec.config.thinking_option_id);
    session.close().await.unwrap();
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[tokio::test]
#[ignore = "requires authenticated AGY; starts a confined native session without a model turn"]
async fn authenticated_session_starts_in_a_sandboxed_worktree() {
    let client = AntigravityClient::installed();
    let directory = tempfile::tempdir().unwrap();
    let cwd = directory.path().canonicalize().unwrap();
    std::fs::create_dir_all(cwd.join(".git")).unwrap();
    let workspace = serde_json::from_value(json!({
        "workspaceId": "wks_0123456789abcdef",
        "projectId": "prj_1",
        "kind": "worktree",
        "cwd": cwd,
        "worktreeRoot": cwd,
        "displayName": "sandbox",
        "createdAt": "2026-01-01T00:00:00Z",
        "updatedAt": "2026-01-01T00:00:00Z",
        "archivedAt": null,
        "sandbox": "worktree_writes"
    }))
    .unwrap();
    let spec = AgentSessionSpec {
        provider: PROVIDER.to_owned(),
        cwd: cwd.to_str().unwrap().to_owned(),
        config: StoredAgentConfig::default(),
        confinement: domain::workspace::sandbox::WriteConfinement::for_workspace(&workspace),
        prompt_suggestions: false,
        workspace_id: None,
    };
    let mut session = client.create_session(&spec).await.unwrap();
    let runtime = session.runtime_info().await.unwrap();
    assert_eq!(runtime.provider, PROVIDER);
    session.close().await.unwrap();
}

async fn next_event(session: &mut dyn AgentSession) -> AgentTurnEvent {
    loop {
        if let Some(event) = session.poll_turn().unwrap() {
            return event;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

async fn answer(session: &mut dyn AgentSession) -> String {
    tokio::time::timeout(Duration::from_secs(90), async {
        loop {
            match next_event(session).await {
                AgentTurnEvent::Completed(Some(text)) => return text,
                AgentTurnEvent::Failed | AgentTurnEvent::Cancelled => {
                    panic!("native turn failed")
                }
                _ => {}
            }
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires authenticated AGY and explicitly consumes one model turn"]
async fn authenticated_turn_follows_a_message_steered_while_a_tool_runs() {
    let client = AntigravityClient::installed();
    let directory = tempfile::tempdir().unwrap();
    let cwd = directory.path().canonicalize().unwrap();
    let spec = AgentSessionSpec {
        provider: PROVIDER.to_owned(),
        cwd: cwd.to_str().unwrap().to_owned(),
        config: StoredAgentConfig {
            mode_id: Some("full-access".to_owned()),
            ..Default::default()
        },
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    };
    let mut session = client.create_session(&spec).await.unwrap();
    assert_eq!(
        session.control_settings(&spec.config).unwrap()["capabilities"]["supportsSteer"],
        json!(true)
    );
    let turn = session
        .start_turn(
            "Run the shell command `sleep 8`, wait for it, then reply with exactly ORIGINAL.",
            &spec.config,
        )
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            if let AgentTurnEvent::Timeline(entry) = next_event(session.as_mut()).await
                && entry.item["type"] == "tool_call"
            {
                break;
            }
        }
    })
    .await
    .unwrap();
    session
        .steer_turn(
            &turn,
            "Change of plan: after the command, reply with exactly STEERED.",
        )
        .await
        .unwrap();
    assert!(answer(session.as_mut()).await.contains("STEERED"));
    session.close().await.unwrap();
}

async fn wait_for_schedule_background_wait(session: &mut dyn AgentSession) -> Option<String> {
    let mut schedule_call_id = None::<String>;
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            if let Ok(runtime) = session.runtime_info().await
                && runtime
                    .extra
                    .as_ref()
                    .and_then(|extra| extra.get("backgroundTasks"))
                    .is_some_and(|bg| {
                        bg["waiting"] == json!(true)
                            && bg["tasks"].as_array().is_some_and(|tasks| {
                                tasks.iter().any(|task| task["kind"] == "schedule")
                            })
                    })
            {
                break;
            }
            if let Ok(AgentTurnEvent::Progress { entry, .. } | AgentTurnEvent::Timeline(entry)) =
                tokio::time::timeout(Duration::from_millis(50), next_event(session)).await
                && entry.item["type"] == "tool_call"
                && entry.item["name"] == "schedule"
            {
                schedule_call_id = entry.item["callId"].as_str().map(str::to_owned);
            }
        }
    })
    .await
    .unwrap();
    schedule_call_id
}

async fn wait_for_steered_image_reply(session: &mut dyn AgentSession) {
    let mut saw_steered_user = false;
    let mut saw_steered_reply = false;
    tokio::time::timeout(Duration::from_secs(60), async {
        while !(saw_steered_user && saw_steered_reply) {
            match next_event(session).await {
                AgentTurnEvent::Timeline(entry)
                    if entry.item["type"] == "user_message"
                        && entry.item["text"]
                            .as_str()
                            .is_some_and(|text| text.contains("IMG_STEER_OK")) =>
                {
                    assert_eq!(entry.item["imageSources"].as_array().map(Vec::len), Some(1));
                    saw_steered_user = true;
                }
                AgentTurnEvent::Progress { entry, .. } | AgentTurnEvent::Timeline(entry)
                    if entry.item["type"] == "assistant_message"
                        && entry.item["text"]
                            .as_str()
                            .is_some_and(|text| text.contains("IMG_STEER_OK")) =>
                {
                    saw_steered_reply = true;
                }
                _ => {}
            }
        }
    })
    .await
    .unwrap();
}

async fn assert_clean_schedule_cancel(
    session: &mut dyn AgentSession,
    schedule_call_id: Option<&str>,
) {
    let mut saw_canceled_schedule = false;
    let mut observed = Vec::new();
    tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            match next_event(session).await {
                AgentTurnEvent::Timeline(entry)
                    if entry.item["type"] == "tool_call"
                        && (schedule_call_id == entry.item["callId"].as_str()
                            || entry.item["name"] == "schedule") =>
                {
                    observed.push(entry.item.clone());
                    assert_ne!(entry.item["status"], json!("failed"), "{entry:?}");
                    if entry.item["status"] == json!("canceled") {
                        assert_eq!(entry.item["error"], Value::Null, "{entry:?}");
                        saw_canceled_schedule = true;
                    }
                }
                AgentTurnEvent::Cancelled => break,
                AgentTurnEvent::Completed(_) | AgentTurnEvent::Failed => {
                    panic!("expected cancelled turn after cancel_turn")
                }
                _ => {}
            }
        }
    })
    .await
    .unwrap();
    assert!(
        saw_canceled_schedule,
        "expected canceled schedule card, saw: {observed:?} (schedule_call_id={schedule_call_id:?})"
    );
}

#[tokio::test]
#[ignore = "requires authenticated AGY and explicitly consumes two model turns"]
async fn authenticated_waiting_schedule_supports_image_steer_and_clean_cancel_reuse() {
    let client = AntigravityClient::installed();
    let directory = tempfile::tempdir().unwrap();
    let cwd = directory.path().canonicalize().unwrap();
    let cwd_str = cwd.to_str().unwrap().to_owned();
    let models = client.discover(&cwd_str).await.unwrap().models;
    let model = models
        .iter()
        .find(|model| model["id"] == "gemini-helium-low")
        .or_else(|| {
            models
                .iter()
                .find(|model| model["thinkingOptions"][0]["id"] == "low")
        })
        .unwrap_or(&models[0]);
    let spec = AgentSessionSpec {
        provider: PROVIDER.to_owned(),
        cwd: cwd_str,
        config: StoredAgentConfig {
            model: model["id"].as_str().map(str::to_owned),
            thinking_option_id: model["thinkingOptions"][0]["id"]
                .as_str()
                .map(str::to_owned),
            mode_id: Some("full-access".to_owned()),
            ..Default::default()
        },
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    };
    let mut session = client.create_session(&spec).await.unwrap();
    let turn = session
        .start_turn(
            "Call the schedule tool once with DurationSeconds 60 and Prompt \"ping\", then stop calling tools and wait for the timer.",
            &spec.config,
        )
        .await
        .unwrap();

    let schedule_call_id = wait_for_schedule_background_wait(session.as_mut()).await;

    let steer_prompt = AgentPrompt {
        text: "Do not cancel or wait for the timer. Inspect the attached red image and reply with exactly IMG_STEER_OK.".to_owned(),
        images: vec![PromptImage {
            data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==".to_owned(),
            mime_type: "image/png".to_owned(),
        }],
        client_message_id: Some("live-image-steer".to_owned()),
        ..Default::default()
    };
    session.steer_input(&turn, &steer_prompt).await.unwrap();
    wait_for_steered_image_reply(session.as_mut()).await;

    session.cancel_turn(&turn).await.unwrap();
    assert_clean_schedule_cancel(session.as_mut(), schedule_call_id.as_deref()).await;

    session
        .start_turn(
            "Reply with exactly REUSE_AFTER_CANCEL_OK. Do not use tools.",
            &spec.config,
        )
        .await
        .unwrap();
    assert!(
        answer(session.as_mut())
            .await
            .contains("REUSE_AFTER_CANCEL_OK")
    );
    session.close().await.unwrap();
}

#[tokio::test]
#[ignore = "requires authenticated AGY and explicitly consumes three model turns"]
async fn authenticated_multi_turn_and_resume() {
    let client = AntigravityClient::installed();
    assert!(client.is_available().await.unwrap());
    let directory = tempfile::tempdir().unwrap();
    let cwd = directory
        .path()
        .canonicalize()
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned();
    let models = client.discover(&cwd).await.unwrap().models;
    let model = models
        .iter()
        .find(|model| model["thinkingOptions"][0]["id"] == "low")
        .unwrap_or(&models[0]);
    let spec = AgentSessionSpec {
        provider: PROVIDER.to_owned(),
        cwd,
        config: StoredAgentConfig {
            model: model["id"].as_str().map(str::to_owned),
            thinking_option_id: model["thinkingOptions"][0]["id"]
                .as_str()
                .map(str::to_owned),
            mode_id: Some("plan".to_owned()),
            ..Default::default()
        },
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    };
    let mut session = client.create_session(&spec).await.unwrap();
    let handle = session.persistence().unwrap();
    session
        .start_turn(
            "Remember the code agy-provider-smoke. Reply with exactly that code. Do not use tools.",
            &spec.config,
        )
        .await
        .unwrap();
    assert!(
        answer(session.as_mut())
            .await
            .contains("agy-provider-smoke")
    );
    session
        .start_turn(
            "Repeat the code I asked you to remember. Nothing else. Do not use tools.",
            &spec.config,
        )
        .await
        .unwrap();
    assert!(
        answer(session.as_mut())
            .await
            .contains("agy-provider-smoke")
    );
    let checkpoint = session.persistence().unwrap();
    assert_eq!(checkpoint.session_id, handle.session_id);
    session.close().await.unwrap();
    let mut resumed = client
        .resume_session(&checkpoint, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    resumed
        .start_turn(
            "Repeat the code I asked you to remember. Nothing else. Do not use tools.",
            &spec.config,
        )
        .await
        .unwrap();
    assert!(
        answer(resumed.as_mut())
            .await
            .contains("agy-provider-smoke")
    );
    assert_eq!(resumed.persistence().unwrap().session_id, handle.session_id);
    resumed.close().await.unwrap();
}
