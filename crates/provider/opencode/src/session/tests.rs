//! Stop admission must remain independent of output backpressure and final history replay.
use std::time::Duration;

use super::*;
use crate::tests::{event, fixture, requests};

#[tokio::test]
async fn replacing_the_native_process_cancels_its_observed_background_children() {
    let (_root, client, spec) = fixture("normal");
    let mut session = open(&client, &spec, None).await.unwrap();
    session
        .children
        .lock()
        .unwrap()
        .consume(&json!({
            "method":"opencode/session/child_update","params":{"rootSessionId":session.id,
            "childSessionId":"child","parentSessionId":session.id,"depth":1,
            "type":"status","status":"running"}
        }))
        .unwrap();
    let mut connection = session.connection.take().unwrap();
    let selected = StoredAgentConfig {
        system_prompt: Some("Replacement configuration".into()),
        ..spec.config.clone()
    };

    session.prepare(&mut connection, &selected).await.unwrap();

    assert_eq!(session.subagents()[0].descriptor["status"], "canceled");
    assert!(!session.children.lock().unwrap().running());
    session.connection = Some(connection);
    session.close().await.unwrap();
}

async fn complete(session: &mut Session) {
    loop {
        match event(session).await {
            AgentTurnEvent::Completed(_) => break,
            AgentTurnEvent::Cancelled | AgentTurnEvent::Failed => panic!("turn did not complete"),
            _ => {}
        }
    }
}

#[tokio::test]
async fn image_support_is_known_during_a_turn_and_follows_a_replaced_native_process() {
    let (_root, client, mut spec) = fixture("normal");
    let mut session = open(&client, &spec, None).await.unwrap();
    let prompt = AgentPrompt {
        images: vec![provider_core::protocol::prompt::PromptImage {
            data: "aGVsbG8=".into(),
            mime_type: "image/png".into(),
        }],
        ..AgentPrompt::text("look")
    };
    session.start_input(&prompt, &spec.config).await.unwrap();
    assert!(session.connection.is_none());
    assert!(session.accepts_images());
    complete(&mut session).await;

    // A changed system prompt relaunches OpenCode, here as a build without image prompts.
    session
        .client
        .environment
        .insert("AIT_ACP_SCENARIO".into(), "no-images".into());
    spec.config.system_prompt = Some("Replacement configuration".into());
    session.start_turn("text", &spec.config).await.unwrap();
    assert!(!session.accepts_images());
    complete(&mut session).await;
    assert_eq!(
        session.start_input(&prompt, &spec.config).await,
        Err(AgentSessionError::Rejected)
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn delayed_host_polling_keeps_an_already_settled_native_outcome() {
    let (_root, client, spec) = fixture("normal");
    let mut session = open(&client, &spec, None).await.unwrap();
    let turn = session.start_turn("work", &spec.config).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while !session.task.as_ref().unwrap().is_finished() {
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    })
    .await
    .unwrap();
    session.cancel_turn(&turn).await.unwrap();
    session
        .cancellation
        .as_ref()
        .unwrap()
        .send_replace(Some(Instant::now() - CANCEL_GRACE));

    loop {
        match event(&mut session).await {
            AgentTurnEvent::Completed(_) => break,
            AgentTurnEvent::Cancelled | AgentTurnEvent::Failed => panic!("settled turn replaced"),
            _ => {}
        }
    }
    assert!(session.failure_message().is_none());
    session.close().await.unwrap();
}

#[tokio::test]
async fn cancellation_returns_while_output_is_backpressured_and_is_sent_only_once() {
    let (root, client, spec) = fixture("cancel-backpressure");
    let mut session = open(&client, &spec, None).await.unwrap();
    let turn = session.start_turn("work", &spec.config).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while session.events.capacity() != 0 {
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    })
    .await
    .unwrap();

    for _ in 0..2 {
        tokio::time::timeout(Duration::from_millis(500), session.cancel_turn(&turn))
            .await
            .expect("stop must not wait for an executor blocked on host output")
            .unwrap();
    }

    loop {
        match event(&mut session).await {
            AgentTurnEvent::Cancelled => break,
            AgentTurnEvent::Completed(_) | AgentTurnEvent::Failed => panic!("incorrect stop"),
            _ => {}
        }
    }
    assert_eq!(
        requests(&root)
            .iter()
            .filter(|request| request["method"] == "session/cancel")
            .count(),
        1
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn cancellation_during_final_replay_returns_without_rewriting_the_native_outcome() {
    let (root, client, spec) = fixture("cancel-during-replay");
    let mut session = open(&client, &spec, None).await.unwrap();
    let turn = session.start_turn("work", &spec.config).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while !root.path().join("replay.entered").exists() {
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    })
    .await
    .unwrap();

    tokio::time::timeout(Duration::from_millis(500), session.cancel_turn(&turn))
        .await
        .expect("stop must not wait for native history replay")
        .unwrap();
    std::fs::write(root.path().join("replay.release"), "").unwrap();

    for prompt in ["work", "Continue"] {
        if prompt == "Continue" {
            session.start_turn(prompt, &spec.config).await.unwrap();
        }
        loop {
            match event(&mut session).await {
                AgentTurnEvent::Completed(text) => {
                    assert_eq!(text.as_deref(), Some("authoritative answer"));
                    break;
                }
                AgentTurnEvent::Cancelled | AgentTurnEvent::Failed => {
                    panic!("native stop replaced")
                }
                _ => {}
            }
        }
    }
    assert!(
        !requests(&root)
            .iter()
            .any(|request| request["method"] == "session/cancel")
    );
    session.close().await.unwrap();
}

fn assert_opencode_pid_stopped(pid: &str) {
    let output = std::process::Command::new("ps")
        .args(["-o", "stat=", "-p", pid.trim()])
        .output()
        .unwrap();
    assert!(output.status.success() || output.status.code() == Some(1));
    let state = String::from_utf8(output.stdout).unwrap();
    assert!(
        state.trim().is_empty() || state.trim().starts_with('Z'),
        "OpenCode ACP process {pid} is still running with state {state:?}"
    );
}

#[tokio::test]
async fn release_idle_preserves_native_session_and_reconnects_via_resume_and_load() {
    for (scenario, reconnect_method) in
        [("normal", "session/resume"), ("load-only", "session/load")]
    {
        let (root, client, spec) = fixture(scenario);
        let mut session = open(&client, &spec, None).await.unwrap();
        let session_id = session.id.clone();
        session.start_turn("first", &spec.config).await.unwrap();
        complete(&mut session).await;

        let pids_before: Vec<String> = std::fs::read_to_string(root.path().join("pids.txt"))
            .unwrap()
            .lines()
            .map(str::to_owned)
            .collect();
        assert!(!pids_before.is_empty(), "{scenario}");

        session.release_idle().await.unwrap();
        assert!(session.connection.is_none(), "{scenario}");
        assert!(session.parked.is_some(), "{scenario}");
        assert!(session.accepts_images(), "{scenario}");
        for pid in &pids_before {
            assert_opencode_pid_stopped(pid);
        }

        // Idempotent when already parked.
        session.release_idle().await.unwrap();

        session.start_turn("second", &spec.config).await.unwrap();
        complete(&mut session).await;
        let pids_after: Vec<String> = std::fs::read_to_string(root.path().join("pids.txt"))
            .unwrap()
            .lines()
            .map(str::to_owned)
            .collect();
        assert_eq!(pids_after.len(), pids_before.len() + 1, "{scenario}");
        assert_ne!(pids_before.last(), pids_after.last(), "{scenario}");

        session.release_idle().await.unwrap();
        assert_opencode_pid_stopped(pids_after.last().unwrap());
        let frames = requests(&root);
        assert!(
            frames
                .iter()
                .any(|frame| frame["method"] == reconnect_method),
            "expected {reconnect_method} for {scenario}: {frames:?}"
        );
        assert!(
            frames
                .iter()
                .all(|frame| frame["method"] != "session/close"),
            "idle release must preserve the native session: {scenario}: {frames:?}"
        );
        assert_eq!(session.id, session_id, "{scenario}");
        session.close().await.unwrap();
    }
}

#[tokio::test]
async fn explicit_close_sends_native_session_close() {
    let (root, client, spec) = fixture("normal");
    let mut session = open(&client, &spec, None).await.unwrap();

    session.close().await.unwrap();

    assert_eq!(
        requests(&root)
            .iter()
            .filter(|frame| frame["method"] == "session/close")
            .count(),
        1
    );
}

#[tokio::test]
async fn release_idle_preserves_empty_session_before_first_message() {
    for model in [None, Some("local/model")] {
        let (root, client, mut spec) = fixture("empty-close-delete");
        spec.config.model = model.map(str::to_owned);
        let mut session = open(&client, &spec, None).await.unwrap();
        let session_id = session.id.clone();
        let original_pids = std::fs::read_to_string(root.path().join("pids.txt")).unwrap();
        session.release_idle().await.unwrap();
        assert!(session.connection.is_none(), "{model:?}");
        assert!(session.parked.is_some(), "{model:?}");
        for pid in original_pids.lines() {
            assert_opencode_pid_stopped(pid);
        }

        session.start_turn("first", &spec.config).await.unwrap();
        complete(&mut session).await;
        let frames = requests(&root);
        assert!(
            frames.iter().any(|frame| {
                frame["method"] == "session/resume" && frame["params"]["sessionId"] == session_id
            }),
            "first message must resume by its original identity: {frames:?}"
        );
        assert_eq!(
            frames
                .iter()
                .filter(|frame| frame["method"] == "session/new")
                .count(),
            1,
            "must not create a replacement session: {frames:?}"
        );
        assert!(
            frames.iter().all(|frame| {
                frame["method"] != "session/close" && frame["method"] != "session/set_config_option"
            }),
            "{frames:?}"
        );
        session.close().await.unwrap();
    }
}

#[tokio::test]
async fn closing_a_parked_session_keeps_native_history_and_does_not_reconnect() {
    let (root, client, mut spec) = fixture("empty-close-delete");
    spec.config.model = None;
    let mut session = open(&client, &spec, None).await.unwrap();
    session
        .start_turn("historical message", &spec.config)
        .await
        .unwrap();
    complete(&mut session).await;
    session.release_idle().await.unwrap();

    let native_path = root.path().join("native-fixture.json");
    let native_before = std::fs::read(&native_path).unwrap();
    let requests_before = requests(&root);
    let pids_before = std::fs::read(root.path().join("pids.txt")).unwrap();

    session.close().await.unwrap();

    assert_eq!(std::fs::read(&native_path).unwrap(), native_before);
    assert_eq!(requests(&root), requests_before);
    assert_eq!(
        std::fs::read(root.path().join("pids.txt")).unwrap(),
        pids_before
    );
}

#[tokio::test]
async fn release_idle_waits_for_running_background_children_before_closing() {
    let (root, client, spec) = fixture("normal");
    let mut session = open(&client, &spec, None).await.unwrap();
    session
        .children
        .lock()
        .unwrap()
        .consume(&json!({
            "method": "opencode/session/child_update",
            "params": {
                "rootSessionId": session.id,
                "childSessionId": "child",
                "parentSessionId": session.id,
                "depth": 1,
                "type": "status",
                "status": "running"
            }
        }))
        .unwrap();

    session.release_idle().await.unwrap();
    assert!(session.connection.is_some());
    assert!(session.parked.is_none());

    session
        .children
        .lock()
        .unwrap()
        .consume(&json!({
            "method": "opencode/session/child_update",
            "params": {
                "rootSessionId": session.id,
                "childSessionId": "child",
                "parentSessionId": session.id,
                "depth": 1,
                "type": "status",
                "status": "completed"
            }
        }))
        .unwrap();
    session.release_idle().await.unwrap();
    assert!(session.connection.is_none());
    assert!(session.parked.is_some());
    let pids: Vec<String> = std::fs::read_to_string(root.path().join("pids.txt"))
        .unwrap()
        .lines()
        .map(str::to_owned)
        .collect();
    assert_opencode_pid_stopped(pids.last().unwrap());
    session.close().await.unwrap();
}
