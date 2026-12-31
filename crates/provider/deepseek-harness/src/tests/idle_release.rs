//! Idle ACP process release and transparent `session/resume` reconnection for `DeepSeek` Harness.

use std::collections::BTreeSet;
use std::time::Duration;

use provider::service::agent_execution::AgentExecution;
use provider::testing::{Workbench, request};
use provider_core::ports::agent_session::{AgentClient, AgentSession, AgentTurnEvent};
use serde_json::{Value, json};

use super::{DeepSeekHarnessClient, FLASH, fixture, requests};

fn assert_pid_stopped(pid: u64) {
    let output = std::process::Command::new("ps")
        .args(["-o", "stat=", "-p", &pid.to_string()])
        .output()
        .unwrap();
    assert!(output.status.success() || output.status.code() == Some(1));
    let state = String::from_utf8(output.stdout).unwrap();
    assert!(
        state.trim().is_empty() || state.trim().starts_with('Z'),
        "DeepSeek Harness ACP process {pid} is still running with state {state:?}"
    );
}

fn logged_pids(frames: &[Value]) -> Vec<u64> {
    let mut seen = BTreeSet::new();
    let mut pids = Vec::new();
    for frame in frames {
        if let Some(pid) = frame["pid"].as_u64()
            && seen.insert(pid)
        {
            pids.push(pid);
        }
    }
    pids
}

async fn next_event(session: &mut dyn AgentSession) -> AgentTurnEvent {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Some(event) = session.poll_turn().unwrap() {
                return event;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap()
}

async fn approve_turn(session: &mut dyn AgentSession) {
    loop {
        match next_event(session).await {
            AgentTurnEvent::PermissionRequested(request) => {
                session
                    .respond_permission(
                        request["id"].as_str().unwrap(),
                        &json!({"behavior": "allow", "selectedActionId": "once"}),
                    )
                    .await
                    .unwrap();
            }
            AgentTurnEvent::Completed(text) => {
                assert_eq!(text.as_deref(), Some("Hello world"));
                return;
            }
            AgentTurnEvent::Failed | AgentTurnEvent::Cancelled => panic!("turn did not complete"),
            _ => {}
        }
    }
}

#[tokio::test]
async fn acp_session_releases_idle_transport_and_reconnects_via_resume() {
    let (directory, client, mut spec) = fixture();
    let mut session = client.create_session(&spec).await.unwrap();
    let handle = session.persistence().unwrap();

    session.start_turn("hello", &spec.config).await.unwrap();
    approve_turn(session.as_mut()).await;
    let pids = logged_pids(&requests(&directory));
    assert_eq!(pids.len(), 1);

    session.release_idle().await.unwrap();
    assert_pid_stopped(pids[0]);
    // Repeated idle release while parked is a no-op and keeps handle intact.
    session.release_idle().await.unwrap();
    assert_eq!(session.persistence().unwrap(), handle);
    assert_eq!(
        requests(&directory)
            .iter()
            .filter(|frame| frame["method"] == "session/close")
            .count(),
        1
    );

    // Next turn with an updated model reconnects via session/resume and completes.
    spec.config.model = Some(FLASH.to_owned());
    spec.config.thinking_option_id = Some("off".to_owned());
    session.start_turn("hello", &spec.config).await.unwrap();
    approve_turn(session.as_mut()).await;
    assert_eq!(
        session.runtime_info().await.unwrap().model.as_deref(),
        Some(FLASH)
    );
    let pids = logged_pids(&requests(&directory));
    assert_eq!(pids.len(), 2);

    session.release_idle().await.unwrap();
    assert_pid_stopped(pids[1]);
    let frames = requests(&directory);
    assert_eq!(
        frames
            .iter()
            .filter(|frame| frame["method"] == "session/resume")
            .count(),
        1
    );
    assert_eq!(
        frames
            .iter()
            .filter(|frame| frame["method"] == "session/close")
            .count(),
        2
    );
    session.close().await.unwrap();
}

async fn approve_first_permission(execution: &AgentExecution, id: &str) {
    let waited = request(
        execution,
        "agent.finish.wait.request",
        json!({"agentId": id}),
    )
    .await;
    assert_eq!(waited["status"], "permission");
    let permission = waited["final"]["pendingPermissions"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    request(
        execution,
        "agent.permission.resolve.request",
        json!({
            "agentId": id,
            "requestId": permission,
            "response": {"behavior": "allow", "selectedActionId": "once"}
        }),
    )
    .await;
}

fn read_frames(path: &std::path::Path) -> Vec<Value> {
    std::fs::read_to_string(path)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

#[tokio::test]
async fn execution_worker_releases_acp_process_on_idle_and_reconnects() {
    let fixture = Workbench::new();
    let log_path = fixture.root.path().join("requests.jsonl");
    let program =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/tests/fixtures/acp.cjs");
    let mut client = DeepSeekHarnessClient::new(program).with_acp_profile();
    client.environment = provider_core::ports::environment::AgentEnvironment::try_from(
        std::collections::BTreeMap::from([(
            "ACP_FIXTURE_LOG".to_owned(),
            log_path.to_str().unwrap().to_owned(),
        )]),
    )
    .unwrap();
    let execution: AgentExecution = provider::testing::worker(
        &fixture,
        model::creation::Creations::default(),
        Box::new(client),
    )
    .0;

    let created = request(
        &execution,
        "agent.create.request",
        json!({
            "config": {"provider": "deepseek-harness", "cwd": fixture.cwd},
            "env": {"ACP_FIXTURE_LOG": log_path.to_str().unwrap()},
            "initialPrompt": "hello"
        }),
    )
    .await;
    let id = created["agentId"].as_str().unwrap();

    approve_first_permission(&execution, id).await;
    let finished = request(
        &execution,
        "agent.finish.wait.request",
        json!({"agentId": id}),
    )
    .await;
    assert_eq!(finished["status"], "idle");
    assert_eq!(finished["lastMessage"], "Hello world");

    let frames = read_frames(&log_path);
    let pids = logged_pids(&frames);
    assert_eq!(pids.len(), 1);
    assert_eq!(
        frames
            .iter()
            .filter(|frame| frame["method"] == "session/close")
            .count(),
        1
    );
    assert_pid_stopped(pids[0]);

    // Follow-up input transparently reconnects via session/resume and closes again when idle.
    request(
        &execution,
        "agent.message.send.request",
        json!({"agentId": id, "text": "wait"}),
    )
    .await;
    request(&execution, "agent.cancel.request", json!({"agentId": id})).await;
    let cancelled = request(
        &execution,
        "agent.finish.wait.request",
        json!({"agentId": id}),
    )
    .await;
    assert_eq!(cancelled["status"], "idle");
    let frames = read_frames(&log_path);
    let pids = logged_pids(&frames);
    assert_eq!(pids.len(), 2);
    assert_eq!(
        frames
            .iter()
            .filter(|frame| frame["method"] == "session/resume")
            .count(),
        1
    );
    assert_eq!(
        frames
            .iter()
            .filter(|frame| frame["method"] == "session/close")
            .count(),
        2
    );
    assert_pid_stopped(pids[1]);
    execution.shutdown().await.unwrap();
}
