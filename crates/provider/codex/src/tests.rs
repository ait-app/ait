use super::*;
use crate::session::STOP_GRACE;
use crate::testing::Fixture;
use provider_core::ports::agent_session::AgentTurnEvent;

mod configuration;
mod diagnostics;
mod input_envelope;
mod installed;
mod interruption;
mod persistence;
mod predictions;
mod progress;
mod reasoning;
mod replay;
mod unsaved;

#[tokio::test]
async fn async_questions_preserve_the_completed_assistant_answer() {
    let fixture = Fixture::new();
    let client = fixture.client();
    let spec = fixture.spec();
    let mut session = client.create_session(&spec).await.unwrap();
    session
        .start_turn("async-question-after-answer", &spec.config)
        .await
        .unwrap();
    assert!(matches!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::PermissionRequested(_)
    ));
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Final answer".into()))
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn native_default_model_remains_known_after_starting_a_turn() {
    let fixture = Fixture::new();
    let client = fixture.client();
    let spec = fixture.spec();
    let mut session = client.create_session(&spec).await.unwrap();
    let model = session.runtime_info().await.unwrap().model;
    assert_eq!(model.as_deref(), Some("offline-model"));
    session.start_turn("hello", &spec.config).await.unwrap();
    terminal(session.as_mut()).await.unwrap();
    assert_eq!(session.runtime_info().await.unwrap().model, model);
    session.close().await.unwrap();
}

#[tokio::test]
async fn custom_prompt_invocation_uses_the_session_codex_home() {
    let fixture = Fixture::new();
    let home = fixture.root.path().join("private-codex-home");
    std::fs::create_dir_all(home.join("prompts")).unwrap();
    std::fs::write(home.join("prompts/isolated.md"), "Agent-specific $1").unwrap();
    let environment = serde_json::from_value(json!({"CODEX_HOME":home})).unwrap();
    let client = fixture.client();
    let spec = fixture.spec();
    let mut session = client
        .create_session_with_environment(&spec, &environment)
        .await
        .unwrap();
    session
        .start_turn("/prompts:isolated value", &spec.config)
        .await
        .unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: Agent-specific value".into()))
    );
    session
        .start_turn("/prompts:missing remains text", &spec.config)
        .await
        .unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: /prompts:missing remains text".into()))
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn legacy_user_input_requests_can_be_answered_without_terminating_the_turn() {
    let fixture = Fixture::new();
    fixture.mode("legacy-question");
    let client = fixture.client();
    let spec = fixture.spec();
    let mut session = client.create_session(&spec).await.unwrap();
    session
        .start_turn("permit-question", &spec.config)
        .await
        .unwrap();
    let AgentTurnEvent::PermissionRequested(request) = terminal(session.as_mut()).await.unwrap()
    else {
        panic!("expected a native question");
    };
    session
        .respond_permission(
            request["id"].as_str().unwrap(),
            &json!({"behavior":"allow","updatedInput":{"answers":{"choice":"first"}}}),
        )
        .await
        .unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: approved".into()))
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn unknown_slash_text_and_root_paths_reach_codex_unchanged() {
    let fixture = Fixture::new();
    let client = fixture.client();
    let spec = fixture.spec();
    let mut session = client.create_session(&spec).await.unwrap();
    for text in ["/unknown explain this", "/tmp is a directory"] {
        session.start_turn(text, &spec.config).await.unwrap();
        assert_eq!(
            terminal(session.as_mut()).await.unwrap(),
            AgentTurnEvent::Completed(Some(format!("Echo: {text}")))
        );
    }
    session.close().await.unwrap();
    let sent: Vec<_> = fixture
        .requests()
        .into_iter()
        .filter(|request| request["method"] == "turn/start")
        .map(|request| request["params"]["input"].clone())
        .collect();
    assert_eq!(sent[0][0]["text"], "/unknown explain this");
    assert_eq!(sent[1][0]["text"], "/tmp is a directory");
}

#[tokio::test]
async fn cancelling_a_pending_goal_pauses_native_work_once_and_releases_admission() {
    let fixture = Fixture::new();
    fixture.mode("workflows");
    let client = fixture.client();
    let mut session = client.create_session(&fixture.spec()).await.unwrap();
    let mut prompt = provider_core::protocol::prompt::AgentPrompt::text("/goal waiting fixture");
    prompt.client_message_id = Some("goal-request".to_owned());
    session.out_of_band(&prompt).await.unwrap();
    assert!(session.pending_foreground());
    session.cancel_pending().await.unwrap();
    session.cancel_pending().await.unwrap();
    assert!(!session.pending_foreground());
    let requests = fixture.requests();
    let goals: Vec<_> = requests
        .iter()
        .filter(|request| request["method"] == "thread/goal/set")
        .collect();
    assert_eq!(goals.len(), 2);
    assert_eq!(goals[1]["params"]["status"], "paused");
    session.close().await.unwrap();
}

#[tokio::test]
async fn cancelling_a_turn_resolves_its_async_questions_and_rejects_late_answers() {
    let fixture = Fixture::new();
    let client = fixture.client();
    let mut session = client.create_session(&fixture.spec()).await.unwrap();
    let turn = session
        .start_turn("async-question-running", &fixture.spec().config)
        .await
        .unwrap();
    let requested = terminal(session.as_mut()).await.unwrap();
    assert!(matches!(requested, AgentTurnEvent::PermissionRequested(_)));
    let pending = session.pending_permissions();
    assert_eq!(pending.len(), 1);
    session.cancel_turn(&turn).await.unwrap();
    let resolved = terminal(session.as_mut()).await.unwrap();
    assert_eq!(
        resolved,
        AgentTurnEvent::PermissionResolved(pending[0]["id"].as_str().unwrap().to_owned())
    );
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Cancelled
    );
    assert_eq!(session.pending_permissions(), [] as [Value; 0]);
    assert_eq!(
        session
            .respond_permission(
                pending[0]["id"].as_str().unwrap(),
                &json!({"behavior":"deny"})
            )
            .await,
        Err(AgentSessionError::Rejected)
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn text_steering_preserves_the_active_turn_and_rejects_a_stale_turn_id() {
    let fixture = Fixture::new();
    let client = fixture.client();
    let mut session = client.create_session(&fixture.spec()).await.unwrap();
    let turn = session
        .start_turn("hang", &fixture.spec().config)
        .await
        .unwrap();
    assert_eq!(
        session.steer_turn("stale", "ignored").await,
        Err(AgentSessionError::Rejected)
    );
    session.steer_turn(&turn, "new direction").await.unwrap();
    assert!(matches!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(_)
    ));
    let requests = fixture.requests();
    let steers: Vec<_> = requests
        .iter()
        .filter(|request| request["method"] == "turn/steer")
        .collect();
    assert_eq!(steers.len(), 1);
    assert_eq!(steers[0]["params"]["expectedTurnId"], turn);
    session.close().await.unwrap();
}

fn process_is_running(pid: u32) -> bool {
    let output = std::process::Command::new("ps")
        .args(["-o", "stat=", "-p", &pid.to_string()])
        .output()
        .unwrap();
    assert!(output.status.success() || output.status.code() == Some(1));
    let state = String::from_utf8(output.stdout).unwrap();
    // An orphan can remain a zombie until its new parent reaps it on Linux.
    !state.trim().is_empty() && !state.trim().starts_with('Z')
}

async fn terminal(session: &mut dyn AgentSession) -> Result<AgentTurnEvent, AgentSessionError> {
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if let Some(event) = session.poll_turn()?
                && !matches!(event, AgentTurnEvent::Timeline(_))
            {
                return Ok(event);
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn native_create_text_turn_cancel_resume_and_history_are_distinct() {
    let fixture = Fixture::new();
    let client = fixture.client();
    assert!(client.is_available().await.unwrap());
    let mut spec = fixture.spec();
    spec.config.model = Some("test-model".to_owned());
    spec.config.thinking_option_id = Some("high".to_owned());
    spec.config.system_prompt = Some("test instructions".to_owned());
    let mut session = client.create_session(&spec).await.unwrap();
    let handle = session.persistence().unwrap();
    assert_eq!(session.provider(), "codex");
    assert_eq!(
        session.runtime_info().await.unwrap().model.as_deref(),
        Some("offline-model")
    );
    assert_eq!(
        session.runtime_info().await.unwrap().mode_id.as_deref(),
        Some("auto")
    );
    session
        .start_turn("hello", &fixture.spec().config)
        .await
        .unwrap();
    assert!(
        session
            .start_turn("busy", &fixture.spec().config)
            .await
            .is_err()
    );
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: hello".to_owned()))
    );
    let turn = session
        .start_turn("hang", &fixture.spec().config)
        .await
        .unwrap();
    assert!(session.cancel_turn("wrong").await.is_err());
    session.cancel_turn(&turn).await.unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Cancelled
    );
    session.close().await.unwrap();
    session.close().await.unwrap();
    let mut resumed = client
        .resume_session(&handle, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    assert_eq!(resumed.persistence(), Some(handle.clone()));
    assert!(resumed.accepts_images());
    resumed
        .start_turn("again", &fixture.spec().config)
        .await
        .unwrap();
    assert!(matches!(
        terminal(resumed.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(_)
    ));
    resumed.close().await.unwrap();
    let mut history = client
        .resume_session(&handle, &spec, AgentResumePurpose::History)
        .await
        .unwrap();
    assert!(!history.accepts_images());
    assert!(
        history
            .start_turn("forbidden", &fixture.spec().config)
            .await
            .is_err()
    );
    assert_eq!(history.poll_turn().unwrap(), None);
    history.close().await.unwrap();
    let requests = fixture.requests();
    let start = requests
        .iter()
        .find(|request| request["method"] == "thread/start")
        .unwrap();
    assert_eq!(start["params"]["sandbox"], "workspace-write");
    assert_eq!(start["params"]["approvalPolicy"], "on-request");
    assert_eq!(
        start["params"]["developerInstructions"],
        "test instructions"
    );
    assert!(
        requests
            .iter()
            .any(|request| request["method"] == "thread/resume")
    );
    assert_eq!(requests.last().unwrap()["method"], "thread/read");
}

#[test]
fn default_mode_is_auto_and_explicit_read_only_stays_read_only() {
    let client = CodexClient::new("codex".into());
    assert_eq!(
        client
            .modes()
            .iter()
            .find(|mode| mode["isDefault"] == true)
            .and_then(|mode| mode["id"].as_str()),
        Some("auto")
    );
    let default_config = StoredAgentConfig::default();
    let default_policy = controls::policy(&default_config, false);
    assert_eq!(default_policy.0, "on-request");
    assert_eq!(default_policy.1, "workspace-write");
    let read_only_config = StoredAgentConfig {
        mode_id: Some("read-only".into()),
        ..Default::default()
    };
    let read_only_policy = controls::policy(&read_only_config, false);
    assert_eq!(read_only_policy.0, "never");
    assert_eq!(read_only_policy.1, "read-only");
}

#[tokio::test]
async fn malformed_timeout_error_and_missing_identity_close_without_exposing_native_errors() {
    for mode in [
        "malformed",
        "oversize",
        "wrong-id",
        "error",
        "timeout",
        "missing-thread",
    ] {
        let fixture = Fixture::new();
        fixture.mode(mode);
        let mut client = fixture.client();
        if mode == "timeout" {
            client.deadline = Duration::from_millis(300);
        }
        let error = client.create_session(&fixture.spec()).await.unwrap_err();
        assert_eq!(
            error,
            if mode == "error" {
                AgentSessionError::Rejected
            } else {
                AgentSessionError::Failed
            },
            "{mode}"
        );
        assert!(!error.to_string().contains("sensitive"));
    }
}

#[tokio::test]
async fn failed_turn_exit_and_permission_requests_have_explicit_terminal_outcomes() {
    for text in ["fail", "exit", "approval"] {
        let fixture = Fixture::new();
        let client = fixture.client();
        let mut session = client.create_session(&fixture.spec()).await.unwrap();
        session
            .start_turn(text, &fixture.spec().config)
            .await
            .unwrap();
        let outcome = terminal(session.as_mut()).await;
        if text == "fail" {
            assert_eq!(outcome.unwrap(), AgentTurnEvent::Failed);
        } else {
            assert!(outcome.is_err());
        }
        session.close().await.unwrap();
    }
}

#[tokio::test]
async fn capacity_failure_is_classified_for_one_manager_owned_terminal_notice() {
    let fixture = Fixture::new();
    let client = fixture.client();
    let mut session = client.create_session(&fixture.spec()).await.unwrap();
    session
        .start_turn("capacity", &fixture.spec().config)
        .await
        .unwrap();
    loop {
        match tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if let Some(event) = session.poll_turn().unwrap() {
                    break event;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap()
        {
            AgentTurnEvent::Failed => break,
            AgentTurnEvent::Timeline(entry) => assert_ne!(entry.item["type"], "error"),
            _ => {}
        }
    }
    assert_eq!(
        session.failure_diagnostic().unwrap().category,
        provider_core::ports::diagnostics::Category::Capacity
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn classified_native_errors_are_safe_and_recovered_retries_are_not_failures() {
    use provider_core::ports::diagnostics::Category;
    for (text, expected) in [
        ("auth-error", Some(Category::Authentication)),
        ("quota-error", Some(Category::Quota)),
        ("retry-success", None),
    ] {
        let fixture = Fixture::new();
        let client = fixture.client();
        let mut session = client.create_session(&fixture.spec()).await.unwrap();
        session
            .start_turn(text, &fixture.spec().config)
            .await
            .unwrap();
        let terminal = tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                match session.poll_turn().unwrap() {
                    Some(event @ (AgentTurnEvent::Failed | AgentTurnEvent::Completed(_))) => {
                        break event;
                    }
                    _ => tokio::time::sleep(Duration::from_millis(5)).await,
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(
            session
                .failure_diagnostic()
                .map(|diagnostic| diagnostic.category),
            expected
        );
        assert_eq!(
            matches!(terminal, AgentTurnEvent::Failed),
            expected.is_some()
        );
        assert!(!format!("{:?}", session.failure_diagnostic()).contains("secret"));
        session.close().await.unwrap();
    }
}

#[tokio::test]
async fn rejects_unsupported_options_missing_executable_and_mismatched_resume_identity() {
    let fixture = Fixture::new();
    let missing = CodexClient::new(fixture.root.path().join("absent"));
    assert!(!missing.is_available().await.unwrap());
    assert_eq!(
        missing.create_session(&fixture.spec()).await.unwrap_err(),
        AgentSessionError::Unavailable
    );
    let client = fixture.client();
    let mut spec = fixture.spec();
    spec.config.mode_id = Some("bypassPermissions".to_owned());
    assert_eq!(
        client.create_session(&spec).await.unwrap_err(),
        AgentSessionError::Unavailable
    );
    fixture.mode("wrong-thread");
    let handle = AgentPersistenceHandle {
        provider: "codex".to_owned(),
        session_id: "expected".to_owned(),
        native_handle: None,
        metadata: None,
    };
    assert!(
        client
            .resume_session(&handle, &fixture.spec(), AgentResumePurpose::Interactive)
            .await
            .is_err()
    );
    let wrong_provider = AgentPersistenceHandle {
        provider: "other".to_owned(),
        ..handle
    };
    assert!(
        client
            .resume_session(
                &wrong_provider,
                &fixture.spec(),
                AgentResumePurpose::History
            )
            .await
            .is_err()
    );
}

#[tokio::test]
async fn completion_racing_interruption_keeps_the_native_connection_usable() {
    let fixture = Fixture::new();
    fixture.mode("interrupt-completed");
    let client = fixture.client();
    let mut session = client.create_session(&fixture.spec()).await.unwrap();
    let turn = session
        .start_turn("hang", &fixture.spec().config)
        .await
        .unwrap();
    session.cancel_turn(&turn).await.unwrap();
    assert!(session.failure_diagnostic().is_none());
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: raced".to_owned()))
    );
    session
        .start_turn("next", &fixture.spec().config)
        .await
        .unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: next".to_owned()))
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn closing_or_dropping_a_session_terminates_its_tool_process_group() {
    for close in [true, false] {
        let fixture = Fixture::new();
        let mut session = fixture
            .client()
            .create_session(&fixture.spec())
            .await
            .unwrap();
        session
            .start_turn("child", &fixture.spec().config)
            .await
            .unwrap();
        let pid = tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if let Ok(pid) = std::fs::read_to_string(fixture.cwd.join("child.pid"))
                    && let Ok(pid) = pid.trim().parse::<u32>()
                {
                    break pid;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        assert!(process_is_running(pid));
        if close {
            session.close().await.unwrap();
        }
        drop(session);
        tokio::time::timeout(Duration::from_secs(3), async {
            while process_is_running(pid) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("tool process is still running after session close");
    }
}

#[tokio::test]
async fn uninstalled_adapter_still_imports_sessions_and_hosts_bot_sessions_natively() {
    let root = tempfile::tempdir().unwrap();
    let client = CodexClient::new(root.path().join("missing-provider"));

    assert!(!client.is_available().await.unwrap());
    assert!(client.supports_session_import());
    assert!(client.supports_prompt_suggestions());
    assert_eq!(
        client.bot_session_support(),
        BotSessionSupport {
            instructions: InstructionDelivery::SystemPrompt,
            read_only_mode: Some("read-only"),
            tool_preapproval: true,
            ait_tools: true,
        }
    );
}

#[tokio::test]
async fn accepted_controls_echo_the_client_receipt_without_a_rewind_target() {
    let fixture = Fixture::new();
    fixture.mode("workflows");
    let client = fixture.client();
    let mut session = client.create_session(&fixture.spec()).await.unwrap();
    let mut prompt = provider_core::protocol::prompt::AgentPrompt::text("/goal clear");
    prompt.client_message_id = Some("clear-goal".to_owned());

    session.out_of_band(&prompt).await.unwrap();
    let mut entries = Vec::new();
    while let Some(event) = session.poll_turn().unwrap() {
        if let AgentTurnEvent::Timeline(entry) = event {
            entries.push(entry);
        }
    }
    assert_eq!(entries.len(), 2);
    assert_eq!(
        entries[0].item,
        json!({"type":"user_message","clientMessageId":"clear-goal","text":"/goal clear"})
    );
    assert_eq!(entries[1].item["text"], "Goal cleared.");
    assert_eq!(entries[0].turn_id, entries[1].turn_id);

    let mut rejected = provider_core::protocol::prompt::AgentPrompt::text("/compact invalid");
    rejected.client_message_id = Some("bad-compact".to_owned());
    assert_eq!(
        session.out_of_band(&rejected).await,
        Err(AgentSessionError::Rejected)
    );
    let metadata = session.persistence().unwrap().metadata.unwrap();
    assert_eq!(metadata["controlNotes"], json!(entries));
    session.close().await.unwrap();
}

#[tokio::test]
async fn goal_runtime_snapshot_tracks_native_mutations_and_restores_without_a_prompt() {
    let fixture = Fixture::new();
    fixture.mode("workflows");
    let client = fixture.client();
    let spec = fixture.spec();
    let mut session = client.create_session(&spec).await.unwrap();
    for (index, (text, objective, status)) in [
        ("/goal Ship feature", "Ship feature", "active"),
        ("/goal pause", "Ship feature", "paused"),
        ("/goal set pause", "pause", "paused"),
        ("/goal resume", "pause", "active"),
    ]
    .into_iter()
    .enumerate()
    {
        let mut prompt = provider_core::protocol::prompt::AgentPrompt::text(text);
        prompt.client_message_id = Some(format!("goal-{index}"));
        session.out_of_band(&prompt).await.unwrap();
        let info = session.runtime_info().await.unwrap();
        let goal = &info.extra.unwrap()["goal"];
        assert_eq!(goal["objective"], objective);
        assert_eq!(goal["status"], status);
        assert_eq!(goal["actions"]["edit"], true);
    }
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();
    let mut session = client
        .resume_session(&handle, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    assert_eq!(
        session.runtime_info().await.unwrap().extra.unwrap()["goal"]["objective"],
        "pause"
    );
    let mut prompt = provider_core::protocol::prompt::AgentPrompt::text("/goal clear");
    prompt.client_message_id = Some("goal-clear".to_owned());
    session.out_of_band(&prompt).await.unwrap();
    assert!(session.runtime_info().await.unwrap().extra.unwrap()["goal"].is_null());
    session.close().await.unwrap();
    assert_eq!(
        fixture
            .requests()
            .iter()
            .filter(|request| request["method"] == "turn/start")
            .count(),
        0
    );
}
