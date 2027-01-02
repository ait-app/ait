//! Idle ACP process release and transparent `session/resume` reconnection for `MiniMax` Code.

use super::*;
use provider::testing::{Workbench, request};

fn assert_pid_stopped(pid: &str) {
    let output = std::process::Command::new("ps")
        .args(["-o", "stat=", "-p", pid.trim()])
        .output()
        .unwrap();
    assert!(output.status.success() || output.status.code() == Some(1));
    let state = String::from_utf8(output.stdout).unwrap();
    assert!(
        state.trim().is_empty() || state.trim().starts_with('Z'),
        "MiniMax ACP process {pid} is still running with state {state:?}"
    );
}

fn requests(root: &std::path::Path) -> Vec<Value> {
    std::fs::read_to_string(root.join("requests.jsonl"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

async fn finish_yield(session: &mut dyn AgentSession) -> Vec<AgentTurnEvent> {
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut events = Vec::new();
        loop {
            if let Some(event) = session.poll_turn().unwrap() {
                let terminal = matches!(
                    event,
                    AgentTurnEvent::Completed(_)
                        | AgentTurnEvent::Failed
                        | AgentTurnEvent::Cancelled
                );
                events.push(event);
                if terminal {
                    return events;
                }
            } else {
                tokio::task::yield_now().await;
            }
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn release_idle_closes_process_and_reconnects_on_next_turn_with_config_change() {
    let (root, client, mut spec) = fixture();
    let mut session = client.create_session(&spec).await.unwrap();
    let handle = session.persistence().unwrap();

    session.start_turn("remember", &spec.config).await.unwrap();
    assert_eq!(
        finish_yield(session.as_mut()).await.last(),
        Some(&AgentTurnEvent::Completed(Some("remembered".into())))
    );
    let first_pid = std::fs::read_to_string(root.path().join("pid")).unwrap();

    session.release_idle().await.unwrap();
    assert_pid_stopped(&first_pid);
    // Repeated idle release is idempotent and preserves session metadata.
    session.release_idle().await.unwrap();
    assert!(session.accepts_images());
    assert_eq!(session.persistence().unwrap(), handle);
    assert_eq!(
        requests(root.path())
            .iter()
            .filter(|frame| frame["method"] == "session/close")
            .count(),
        1
    );

    // Next turn with a model change reconnects via session/resume and applies the config.
    spec.config.model = Some("minimax/pro".into());
    session.start_turn("recall", &spec.config).await.unwrap();
    assert_eq!(
        finish_yield(session.as_mut()).await.last(),
        Some(&AgentTurnEvent::Completed(Some("remembered".into())))
    );
    assert_eq!(
        session.runtime_info().await.unwrap().model.as_deref(),
        Some("minimax/pro")
    );
    let second_pid = std::fs::read_to_string(root.path().join("pid")).unwrap();
    assert_ne!(first_pid, second_pid);

    session.release_idle().await.unwrap();
    assert_pid_stopped(&second_pid);
    let frames = requests(root.path());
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

#[tokio::test]
async fn release_idle_skips_active_turn_and_pending_permissions() {
    let (root, client, spec) = fixture();
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("approve", &spec.config).await.unwrap();

    let permission = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Some(AgentTurnEvent::PermissionRequested(request)) = session.poll_turn().unwrap()
            {
                break request;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    // Active turn with pending permission must not be released.
    session.release_idle().await.unwrap();
    assert_eq!(
        requests(root.path())
            .iter()
            .filter(|frame| frame["method"] == "session/close")
            .count(),
        0
    );

    session
        .respond_permission(
            permission["id"].as_str().unwrap(),
            &json!({"behavior": "allow"}),
        )
        .await
        .unwrap();
    assert_eq!(
        finish_yield(session.as_mut()).await.last(),
        Some(&AgentTurnEvent::Completed(Some("approved".into())))
    );
    let pid = std::fs::read_to_string(root.path().join("pid")).unwrap();
    session.release_idle().await.unwrap();
    assert_pid_stopped(&pid);
    assert_eq!(
        requests(root.path())
            .iter()
            .filter(|frame| frame["method"] == "session/close")
            .count(),
        1
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn execution_worker_releases_process_on_idle_and_reconnects_on_followup() {
    let fixture = Workbench::new();
    let program = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/tests/fixtures/acp.py");
    let (execution, _) = provider::testing::worker(
        &fixture,
        model::creation::Creations::default(),
        Box::new(
            MiniMaxClient::new(program).with_image_directory(fixture.root.path().join("images")),
        ),
    );
    let created = request(
        &execution,
        "agent.create.request",
        json!({
            "config": {"provider": PROVIDER, "cwd": fixture.cwd},
            "initialPrompt": "remember"
        }),
    )
    .await;
    let id = created["agentId"].as_str().unwrap();

    let first = request(
        &execution,
        "agent.finish.wait.request",
        json!({"agentId": id}),
    )
    .await;
    assert_eq!(first["status"], "idle");
    assert_eq!(first["lastMessage"], "remembered");
    let first_pid = std::fs::read_to_string(fixture.cwd.join("pid")).unwrap();
    assert_pid_stopped(&first_pid);
    let closes_after_first = requests(&fixture.cwd)
        .iter()
        .filter(|frame| frame["method"] == "session/close")
        .count();
    assert!(closes_after_first >= 1);

    request(
        &execution,
        "agent.message.send.request",
        json!({"agentId": id, "text": "recall"}),
    )
    .await;
    let second = request(
        &execution,
        "agent.finish.wait.request",
        json!({"agentId": id}),
    )
    .await;
    assert_eq!(second["status"], "idle");
    assert_eq!(second["lastMessage"], "remembered");
    let second_pid = std::fs::read_to_string(fixture.cwd.join("pid")).unwrap();
    assert_ne!(first_pid, second_pid);
    assert_pid_stopped(&second_pid);

    let frames = requests(&fixture.cwd);
    assert!(
        frames
            .iter()
            .any(|frame| frame["method"] == "session/resume")
    );
    assert!(
        frames
            .iter()
            .filter(|frame| frame["method"] == "session/close")
            .count()
            > closes_after_first
    );
    execution.shutdown().await.unwrap();
}
