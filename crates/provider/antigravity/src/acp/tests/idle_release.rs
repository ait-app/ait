//! Idle ACP process release and transparent `session/resume` reconnection.

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;

use super::*;

fn spawned_pids(directory: &TempDir) -> Vec<u64> {
    logs(directory)
        .into_iter()
        .filter_map(|frame| frame["pid"].as_u64())
        .collect()
}

fn method_count(directory: &TempDir, method: &str) -> usize {
    logs(directory)
        .iter()
        .filter(|frame| frame["rpc"]["method"] == method)
        .count()
}

fn assert_pid_stopped(pid: u64) {
    let output = std::process::Command::new("ps")
        .args(["-o", "stat=", "-p", &pid.to_string()])
        .output()
        .unwrap();
    assert!(output.status.success() || output.status.code() == Some(1));
    let state = String::from_utf8(output.stdout).unwrap();
    assert!(
        state.trim().is_empty() || state.trim().starts_with('Z'),
        "ACP process {pid} is still running with state {state:?}"
    );
}

fn connect_frame(value: &Value) -> Vec<u8> {
    let body = serde_json::to_vec(value).unwrap();
    let mut result = vec![0];
    result.extend_from_slice(&u32::try_from(body.len()).unwrap().to_be_bytes());
    result.extend(body);
    result
}

async fn read_http_request(socket: &mut tokio::net::TcpStream) -> String {
    let mut request = Vec::new();
    while !request.ends_with(b"\r\n\r\n") {
        request.push(socket.read_u8().await.unwrap());
    }
    let headers = String::from_utf8(request).unwrap();
    let length: usize = headers
        .lines()
        .find_map(|line| {
            line.to_ascii_lowercase()
                .strip_prefix("content-length:")
                .map(|value| value.trim().parse().unwrap())
        })
        .unwrap_or(0);
    if length > 0 {
        socket.read_exact(&mut vec![0; length]).await.unwrap();
    }
    headers
}

async fn spawn_harness_bridge(
    root: &str,
    cwd: &str,
    runtime: StoredAgentRuntimeInfo,
) -> (
    crate::harness::bridge::Bridge,
    mpsc::UnboundedSender<Value>,
    TempDir,
) {
    let home = tempfile::tempdir().unwrap();
    let log_dir = home.path().join(".gemini/antigravity-cli/log");
    std::fs::create_dir_all(&log_dir).unwrap();
    let prepared = crate::harness::Prepared::new(home.path()).unwrap();

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let log_path = std::fs::read_dir(&log_dir)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    std::fs::write(
        &log_path,
        format!("Language server listening on random port at {port} for HTTP\n"),
    )
    .unwrap();

    let (tx, rx) = mpsc::unbounded_channel::<Value>();
    let rx = std::sync::Arc::new(tokio::sync::Mutex::new(Some(rx)));
    let root_id = root.to_owned();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let root_id = root_id.clone();
            let rx = rx.clone();
            tokio::spawn(async move {
                let headers = read_http_request(&mut socket).await;
                if headers.contains("GetConversationMetadata") {
                    let body = json!({"metadata": {"rootConversationId": root_id}}).to_string();
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(response.as_bytes()).await;
                } else if headers.contains("GetCascadeTrajectory") {
                    let body =
                        json!({"trajectory": {"cascadeId": root_id, "steps": []}}).to_string();
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(response.as_bytes()).await;
                } else if headers.contains("StreamAgentStateUpdates") {
                    let Some(mut rx) = rx.lock().await.take() else {
                        return;
                    };
                    if socket
                        .write_all(
                            b"HTTP/1.1 200 OK\r\nContent-Type: application/connect+json\r\nTransfer-Encoding: chunked\r\n\r\n",
                        )
                        .await
                        .is_err()
                    {
                        return;
                    }
                    while let Some(value) = rx.recv().await {
                        let bytes = connect_frame(&value);
                        let header = format!("{:x}\r\n", bytes.len());
                        if socket.write_all(header.as_bytes()).await.is_err()
                            || socket.write_all(&bytes).await.is_err()
                            || socket.write_all(b"\r\n").await.is_err()
                            || socket.flush().await.is_err()
                        {
                            break;
                        }
                    }
                }
            });
        }
    });

    let client = prepared.bind(root).await.unwrap();
    let bridge = crate::harness::bridge::Bridge::open(client, cwd.to_owned(), runtime, None, false)
        .await
        .unwrap();
    (bridge, tx, home)
}

#[tokio::test]
async fn release_idle_closes_process_preserves_state_and_reconnects_via_resume() {
    let (directory, client, mut spec) = fixture("");
    spec.config.model = Some("gemini-test-low".to_owned());
    let mut session = open(&client, &spec, None).await.unwrap();
    let handle = session.persistence().unwrap();

    session.start_turn("first", &spec.config).await.unwrap();
    let first = finish(&mut session).await;
    assert_eq!(
        first.last(),
        Some(&AgentTurnEvent::Completed(Some("first".to_owned())))
    );
    let pids = spawned_pids(&directory);
    assert_eq!(pids.len(), 1);
    let first_pid = pids[0];

    session.release_idle().await.unwrap();
    assert!(session.transport.is_none());
    assert_eq!(method_count(&directory, "session/close"), 1);
    assert_pid_stopped(first_pid);
    // Repeated idle release while parked is a no-op and keeps session metadata intact.
    session.release_idle().await.unwrap();
    assert_eq!(method_count(&directory, "session/close"), 1);
    assert!(session.accepts_images());
    assert_eq!(session.persistence().unwrap().session_id, handle.session_id);
    assert_eq!(
        session.persistence().unwrap().metadata.as_ref().unwrap()["acpUsage"]["inputTokens"],
        10
    );
    assert_eq!(
        session.runtime_info().await.unwrap().model.as_deref(),
        Some("gemini-test")
    );

    // Next input transparently reconnects via session/resume on the same UUID.
    session.start_turn("second", &spec.config).await.unwrap();
    let second = finish(&mut session).await;
    assert_eq!(
        second.last(),
        Some(&AgentTurnEvent::Completed(Some("second".to_owned())))
    );
    assert_eq!(method_count(&directory, "session/resume"), 1);
    assert_eq!(session.persistence().unwrap().session_id, handle.session_id);
    assert_eq!(
        session.persistence().unwrap().metadata.as_ref().unwrap()["acpUsage"]["inputTokens"],
        20
    );
    let pids = spawned_pids(&directory);
    assert_eq!(pids.len(), 2);
    assert_ne!(pids[0], pids[1]);

    session.release_idle().await.unwrap();
    assert_eq!(method_count(&directory, "session/close"), 2);
    assert_pid_stopped(pids[1]);
    session.close().await.unwrap();
}

#[tokio::test]
async fn release_idle_skips_active_turn_missing_resume_and_active_daemons_until_exit() {
    // 1. Active turn keeps transport open until it settles.
    let (directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    let turn = session.start_turn("wait", &spec.config).await.unwrap();
    loop {
        if matches!(next(&mut session).await, AgentTurnEvent::Progress { entry, .. } if entry.item["type"] == "tool_call")
        {
            break;
        }
    }
    session.release_idle().await.unwrap();
    assert!(session.running.is_some());
    assert_eq!(method_count(&directory, "session/close"), 0);
    session.cancel_turn(&turn).await.unwrap();
    let _ = finish(&mut session).await;
    session.release_idle().await.unwrap();
    assert!(session.transport.is_none());
    assert_eq!(method_count(&directory, "session/close"), 1);
    assert_pid_stopped(spawned_pids(&directory)[0]);

    // 2. Missing resume capability never releases the transport while live.
    let (directory, client, spec) = fixture("missing-resume");
    let mut session = open(&client, &spec, None).await.unwrap();
    session.start_turn("hello", &spec.config).await.unwrap();
    let _ = finish(&mut session).await;
    session.release_idle().await.unwrap();
    assert!(session.transport.is_some());
    assert_eq!(method_count(&directory, "session/close"), 0);
    session.close().await.unwrap();

    // 3. Explicit IsDaemon:true shell holds ACP alive until its exit arrives while idle.
    let (directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    session
        .start_turn("daemon-idle", &spec.config)
        .await
        .unwrap();
    let _ = finish(&mut session).await;
    session.release_idle().await.unwrap();
    assert!(session.transport.is_some());
    assert_eq!(method_count(&directory, "session/close"), 0);

    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            session.service_realtime().await.unwrap();
            match session.poll_turn().unwrap() {
                Some(AgentTurnEvent::Timeline(entry))
                    if entry.item["callId"] == "server"
                        && entry.item["detail"]["exitCode"] == 3 =>
                {
                    break;
                }
                Some(_) => {}
                None => tokio::task::yield_now().await,
            }
        }
    })
    .await
    .unwrap();
    assert!(session.poll_turn().unwrap().is_none());
    session.release_idle().await.unwrap();
    assert!(session.transport.is_none());
    assert_eq!(method_count(&directory, "session/close"), 1);
    assert_pid_stopped(spawned_pids(&directory)[0]);
}

async fn wait_for_background_tasks(session: &mut Session, present: bool) {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Some(AgentTurnEvent::RuntimeInfo(info)) = session.poll_turn().unwrap()
                && info
                    .extra
                    .as_ref()
                    .and_then(|extra| extra.get("backgroundTasks"))
                    .is_some()
                    == present
            {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn release_idle_waits_for_harness_settle_and_preserves_parked_steer() {
    let (directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    let (bridge, tx, _home) = spawn_harness_bridge(&session.id, &spec.cwd, session.runtime()).await;
    session.harness = Some(bridge);

    tx.send(json!({
        "update": {
            "conversationId": session.id,
            "status": "CASCADE_RUN_STATUS_IDLE",
            "fullyIdle": false,
            "backgroundTasks": [
                {"taskId": "bg-1", "toolName": "run_command", "description": "cargo test"}
            ]
        }
    }))
    .unwrap();
    wait_for_background_tasks(&mut session, true).await;

    // Still within settle grace -> transport stays open.
    session.release_idle().await.unwrap();
    assert!(session.transport.is_some());
    assert!(matches!(session.idle, IdleState::Settling(_)));

    // Trailing fullyIdle clears backgroundTasks -> next release_idle closes immediately.
    tx.send(json!({
        "update": {
            "conversationId": session.id,
            "status": "CASCADE_RUN_STATUS_IDLE",
            "fullyIdle": true
        }
    }))
    .unwrap();
    wait_for_background_tasks(&mut session, false).await;

    session.release_idle().await.unwrap();
    assert!(session.transport.is_none());
    assert_eq!(method_count(&directory, "session/close"), 1);
    assert_pid_stopped(spawned_pids(&directory)[0]);
    // Steer capability remains advertised while parked, while child controls retract.
    let settings = session
        .control_settings(&StoredAgentConfig::default())
        .unwrap();
    assert_eq!(settings["capabilities"]["supportsSteer"], json!(true));
    assert_eq!(settings["capabilities"]["supportsChildGuide"], json!(false));
    assert_eq!(settings["capabilities"]["supportsChildStop"], json!(false));
    assert!(!session.supports_descendant_controls());
}

#[tokio::test]
async fn release_idle_clears_stale_background_tasks_after_harness_grace() {
    let (directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    let (bridge, tx, _home) = spawn_harness_bridge(&session.id, &spec.cwd, session.runtime()).await;
    session.harness = Some(bridge);
    tx.send(json!({
        "update": {
            "conversationId": session.id,
            "status": "CASCADE_RUN_STATUS_IDLE",
            "fullyIdle": false,
            "backgroundTasks": [
                {"taskId": "bg-stale", "toolName": "run_command", "description": "stale task"}
            ]
        }
    }))
    .unwrap();
    wait_for_background_tasks(&mut session, true).await;

    session.release_idle().await.unwrap();
    assert!(session.transport.is_some());
    // Simulate grace window expiration without wall-clock waiting.
    session.idle = IdleState::Settling(tokio::time::Instant::now() - HARNESS_SETTLE_GRACE);
    session.release_idle().await.unwrap();
    assert!(session.transport.is_none());
    assert_eq!(method_count(&directory, "session/close"), 1);
    assert_pid_stopped(spawned_pids(&directory)[0]);
    let cleared = session.poll_turn().unwrap();
    assert!(matches!(
        cleared,
        Some(AgentTurnEvent::RuntimeInfo(info))
            if info
                .extra
                .as_ref()
                .and_then(|extra| extra.get("backgroundTasks"))
                .is_none()
    ));
}

#[tokio::test]
async fn execution_worker_releases_acp_process_on_idle_and_reconnects_on_followup() {
    use provider::testing::{request, worker_at};

    let (directory, client, spec) = fixture("");
    let (worker, _) = worker_at(
        directory.path(),
        Path::new(&spec.cwd),
        model::creation::Creations::default(),
        Box::new(client),
    );
    let log_path = directory
        .path()
        .join("requests.jsonl")
        .to_str()
        .unwrap()
        .to_owned();
    let created = request(
        &worker,
        "agent.create.request",
        json!({
            "config": {"provider": PROVIDER, "cwd": spec.cwd},
            "env": {"AGY_FIXTURE_LOG": log_path},
            "initialPrompt": "first"
        }),
    )
    .await;
    let id = created["agentId"].as_str().unwrap();
    let handle_id = created["agent"]["persistence"]["sessionId"]
        .as_str()
        .unwrap()
        .to_owned();

    let first = request(&worker, "agent.finish.wait.request", json!({"agentId": id})).await;
    assert_eq!(first["status"], "idle");
    assert_eq!(first["lastMessage"], "first");
    // ACP process must already be closed and reaped before wait returns idle.
    let pids = spawned_pids(&directory);
    assert_eq!(pids.len(), 1);
    assert_eq!(method_count(&directory, "session/close"), 1);
    assert_pid_stopped(pids[0]);

    // Follow-up input transparently reconnects via session/resume on the same session ID.
    let sent = request(
        &worker,
        "agent.message.send.request",
        json!({"agentId": id, "text": "second"}),
    )
    .await;
    assert_eq!(sent["accepted"], true);
    let second = request(&worker, "agent.finish.wait.request", json!({"agentId": id})).await;
    assert_eq!(second["status"], "idle");
    assert_eq!(second["lastMessage"], "second");
    let pids = spawned_pids(&directory);
    assert_eq!(pids.len(), 2);
    assert_ne!(pids[0], pids[1]);
    assert_eq!(method_count(&directory, "session/close"), 2);
    assert!(logs(&directory).iter().any(|frame| {
        frame["rpc"]["method"] == "session/resume"
            && frame["rpc"]["params"]["sessionId"] == handle_id
    }));
    assert_pid_stopped(pids[1]);

    // Cancelled turn with no queued follow-up also releases the ACP process on idle.
    let sent = request(
        &worker,
        "agent.message.send.request",
        json!({"agentId": id, "text": "wait"}),
    )
    .await;
    assert_eq!(sent["accepted"], true);
    request(&worker, "agent.cancel.request", json!({"agentId": id})).await;
    let cancelled = request(&worker, "agent.finish.wait.request", json!({"agentId": id})).await;
    assert_eq!(cancelled["status"], "idle");
    let pids = spawned_pids(&directory);
    assert_eq!(pids.len(), 3);
    assert_eq!(method_count(&directory, "session/close"), 3);
    assert_pid_stopped(pids[2]);

    worker.shutdown().await.unwrap();
}
