use super::*;
use provider_core::protocol::side_questions::{SideContextEntry, SideContextSnapshot};

mod fixture;

#[tokio::test]
async fn missing_frozen_model_rejects_before_native_session_creation() {
    let (directory, client, session) = crate::tests::fixture();
    let spec = SideRunnerSpec {
        session,
        directory: directory.path().join("btw"),
        environment: client.environment.clone(),
    };
    assert_eq!(
        Runner::open(client, spec).await.unwrap_err(),
        AgentSessionError::Unavailable
    );
    assert!(
        crate::tests::logs(&directory)
            .iter()
            .all(|entry| entry["rpc"]["method"] != "session/new")
    );
}

fn ask(spec: &SideRunnerSpec, request: &str) -> SideAsk {
    SideAsk {
        request_id: request.into(),
        question: "Return only the verification code from the frozen transcript.".into(),
        record_id: None,
        previous: None,
        snapshot: SideContextSnapshot {
            v: 1,
            agent_id: "btw-test-main".into(),
            provider: crate::PROVIDER.into(),
            model: spec.session.config.model.clone(),
            native_session_id: Some("main-is-never-resumed".into()),
            native_leaf_id: None,
            captured_at: 42,
            entries: vec![SideContextEntry {
                role: "user".into(),
                text: "The verification code is AIT_BTW_CONTEXT_731.".into(),
            }],
            truncated: false,
        },
    }
}

async fn terminal(runner: &mut Runner) -> SideTopic {
    tokio::time::timeout(std::time::Duration::from_secs(90), async {
        loop {
            runner.drain();
            if !runner.running() {
                return runner.panel.topic().unwrap().clone();
            }
            if let Some(active) = &mut runner.active {
                match active.updates.recv().await {
                    Some(Ok(update)) => {
                        match runner.projection.update(&update, &mut runner.panel) {
                            Ok(Some(status)) => runner.settle(status),
                            Ok(None) => {}
                            Err(_) => runner.settle(SideTurnStatus::Error),
                        }
                    }
                    _ => runner.settle(SideTurnStatus::Error),
                }
            }
            if runner.cleanup.is_pending() {
                runner
                    .cleanup
                    .settle(&mut runner.panel, FAILED)
                    .await
                    .unwrap();
            }
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn native_submission_is_tool_disabled_and_cancel_is_owned_and_confirmed() {
    let fixture = fixture::Fixture::new(false).await;
    let mut runner = fixture.runner();
    let receipt = runner.side_ask(ask(&runner.spec, "first")).await.unwrap();
    assert_eq!(
        runner
            .side_ask(ask(&runner.spec, "second"))
            .await
            .unwrap_err(),
        AgentSessionError::Busy
    );
    assert!(!runner.side_cancel(Some("foreign")).await.unwrap().cancelled);
    assert!(runner.active.is_some());
    let marker = runner.active.as_ref().unwrap().marker.clone();
    assert!(marker.exists());
    assert!(
        runner
            .side_cancel(Some(&receipt.topic.record.id))
            .await
            .unwrap()
            .cancelled
    );
    assert!(!marker.exists());
    assert_eq!(
        runner.panel.latest_status(),
        Some(SideTurnStatus::Cancelled)
    );
    assert!(runner.active.is_none());
    let requests = fixture.requests();
    let submitted = requests
        .iter()
        .find(|(method, _)| method == "SendUserCascadeMessage")
        .unwrap();
    assert_eq!(submitted.1["cascadeId"], fixture::SIDE);
    assert_eq!(
        submitted.1["cascadeConfig"]["plannerConfig"]["toolConfig"]["forceDisableToolCalling"],
        true
    );
    assert_eq!(
        submitted.1["cascadeConfig"]["plannerConfig"]["requestedModel"]["model"],
        "MODEL_PLACEHOLDER_M527"
    );
    let cancelled = requests
        .iter()
        .find(|(method, _)| method == "CancelCascadeInvocation")
        .unwrap();
    assert_eq!(cancelled.1["cascadeId"], fixture::SIDE);
    assert_eq!(cancelled.1["notifyParent"], false);
    assert_eq!(cancelled.1["killBackgroundTasks"], true);
}

#[tokio::test]
async fn lost_acceptance_closes_owned_writer_and_never_replays_the_question() {
    let fixture = fixture::Fixture::new(true).await;
    let mut runner = fixture.runner();
    assert_eq!(
        runner
            .side_ask(ask(&runner.spec, "uncertain"))
            .await
            .unwrap_err(),
        AgentSessionError::Failed
    );
    assert!(runner.reconcile_side("uncertain").await.unwrap().is_none());
    assert!(
        runner
            .side_ask(ask(&runner.spec, "uncertain"))
            .await
            .is_err()
    );
    assert_eq!(
        fixture
            .requests()
            .iter()
            .filter(|(method, _)| method == "SendUserCascadeMessage")
            .count(),
        1
    );
    assert_eq!(runner.side_history().await.unwrap().len(), 1);
    assert!(runner.active.is_none());
}

#[tokio::test]
async fn frozen_followup_and_history_survive_auxiliary_process_cleanup() {
    let fixture = fixture::Fixture::new(false).await;
    let mut runner = fixture.runner();
    let first_ask = ask(&runner.spec, "first");
    runner.side_ask(first_ask.clone()).await.unwrap();
    fixture.complete("first answer");
    let first = terminal(&mut runner).await;
    assert_eq!(first.latest_turn().status, SideTurnStatus::Complete);
    runner.ready = Some(fixture.connection());
    let mut followup = ask(&runner.spec, "followup");
    followup.record_id = Some(first.record.id.clone());
    followup.previous = Some(first.clone());
    followup.question = "continue".into();
    runner.side_ask(followup).await.unwrap();
    fixture.complete("second answer");
    let second = terminal(&mut runner).await;
    assert_eq!(second.record.answer, "first answer");
    assert_eq!(second.latest_turn().answer, "second answer");
    let requests = fixture.requests();
    let submitted = &requests
        .iter()
        .rev()
        .find(|(method, _)| method == "SendUserCascadeMessage")
        .unwrap()
        .1;
    let prompt = submitted["items"][0]["text"]
        .as_str()
        .unwrap()
        .strip_prefix(PREAMBLE)
        .unwrap()
        .trim_start();
    let envelope: Value = serde_json::from_str(prompt).unwrap();
    assert_eq!(
        envelope["snapshot"],
        serde_json::to_value(first_ask.snapshot).unwrap()
    );
    assert_eq!(
        envelope["previous"],
        serde_json::to_value(first.record).unwrap()
    );
    runner.close_side().await.unwrap();
    assert_eq!(runner.side_history().await.unwrap().len(), 1);
}

#[tokio::test]
async fn side_history_closes_unconsumed_idle_ready_transport() {
    let fixture = fixture::Fixture::new(false).await;
    let mut runner = fixture.runner();
    runner.ready = Some(fixture.connection());
    assert!(runner.side_history().await.unwrap().is_empty());
    assert!(runner.ready.is_none());
}

#[tokio::test]
#[ignore = "uses installed authenticated AGY and two explicitly requested model turns"]
async fn installed_native_btw_freezes_context_follows_up_and_reaps() {
    let directory = tempfile::tempdir().unwrap();
    let client = AntigravityClient::installed();
    let spec = SideRunnerSpec {
        session: provider_core::ports::agent_session::AgentSessionSpec {
            provider: crate::PROVIDER.into(),
            cwd: directory.path().to_str().unwrap().into(),
            config: domain::agent_runtime::StoredAgentConfig {
                model: Some("gemini-4-hydrogen".into()),
                thinking_option_id: Some("low".into()),
                ..domain::agent_runtime::StoredAgentConfig::default()
            },
            confinement: None,
            prompt_suggestions: false,
            workspace_id: None,
        },
        directory: directory.path().join("btw"),
        environment: client.environment.clone(),
    };
    let mut runner = Runner::open(client, spec.clone()).await.unwrap();
    assert!(runner.side_capability().available);
    let request = uuid::Uuid::new_v4().to_string();
    runner.side_ask(ask(&spec, &request)).await.unwrap();
    let first = terminal(&mut runner).await;
    assert_eq!(first.latest_turn().status, SideTurnStatus::Complete);
    assert!(first.latest_turn().answer.contains("AIT_BTW_CONTEXT_731"));
    assert!(!locator::path(&spec.directory, &request).exists());
    let mut followup = ask(&spec, &uuid::Uuid::new_v4().to_string());
    followup.record_id = Some(first.record.id.clone());
    followup.previous = Some(first.clone());
    followup.question = "Repeat exactly your previous side answer.".into();
    runner.side_ask(followup).await.unwrap();
    let second = terminal(&mut runner).await;
    assert_eq!(second.record.answer, first.record.answer);
    assert_eq!(second.latest_turn().status, SideTurnStatus::Complete);
    assert!(second.latest_turn().answer.contains("AIT_BTW_CONTEXT_731"));
    runner.close_side().await.unwrap();
    assert_eq!(runner.side_history().await.unwrap().len(), 1);
}
