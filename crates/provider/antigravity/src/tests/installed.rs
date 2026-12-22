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
