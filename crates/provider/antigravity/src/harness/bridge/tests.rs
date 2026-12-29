use super::*;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const ROOT: &str = "00000000-0000-4000-8000-000000000001";
const CHILD: &str = "00000000-0000-4000-8000-000000000002";

fn text_steer<'a>(text: &'a str, id: &'a str) -> SteerInput<'a> {
    SteerInput {
        text,
        media: &[],
        client_message_id: Some(id),
    }
}

#[tokio::test]
async fn child_subscription_loads_existing_trajectory_before_queued_stream_updates() {
    let (client, server) = fixture().await;
    let stream = client.subscribe(CHILD).await.unwrap();
    let (events, _) = mpsc::channel(1);
    let (updates, mut incoming) = mpsc::channel(4);
    let (baseline_tx, _baseline_rx) = watch::channel(Some(true));
    let mut actor = Actor {
        client,
        cwd: "/workspace".into(),
        runtime: StoredAgentRuntimeInfo {
            provider: "antigravity".into(),
            session_id: Some(ROOT.into()),
            model: None,
            thinking_option_id: None,
            mode_id: None,
            extra: None,
        },
        state: Arc::new(Mutex::new(State::default())),
        events,
        updates,
        streams: JoinSet::new(),
        orchestration: orchestration::Observation::default(),
        background: background::Observation::default(),
        children: children::Projection::default(),
        history_source: None,
        resumed: false,
        baseline_tx,
    };
    actor.listen(CHILD.into(), stream);
    let (first, second) = tokio::time::timeout(Duration::from_secs(3), async {
        (
            incoming.recv().await.unwrap(),
            incoming.recv().await.unwrap(),
        )
    })
    .await
    .unwrap();
    assert_eq!(first.0, CHILD);
    let StreamMessage::Update(first_update) = first.1 else {
        panic!("expected child trajectory snapshot update");
    };
    let StreamMessage::Update(second_update) = second.1 else {
        panic!("expected child stream update");
    };
    assert_eq!(
        first_update["trajectory"]["steps"][0]["metadata"]["toolCall"]["name"],
        "read_file"
    );
    assert_eq!(second_update["update"]["fullyIdle"], true);
    server.await.unwrap();
}

async fn fixture() -> (Client, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        for expected in [
            "GetConversationMetadata",
            "StreamAgentStateUpdates",
            "GetConversationMetadata",
            "GetCascadeTrajectory",
        ] {
            let (mut socket, _) = listener.accept().await.unwrap();
            read_request(&mut socket, expected).await;
            let (body, content_type) = response(expected);
            socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).as_bytes()).await.unwrap();
            socket.write_all(&body).await.unwrap();
        }
    });
    let client = Client {
        http: reqwest::Client::builder().no_proxy().build().unwrap(),
        origin,
        root: ROOT.into(),
        initial_num_steps: None,
        _log: Arc::new(tempfile::NamedTempFile::new().unwrap()),
    };
    (client, server)
}

fn response(method: &str) -> (Vec<u8>, &'static str) {
    if method == "StreamAgentStateUpdates" {
        let frame = connect_frame(&json!({
            "update": {"fullyIdle": true, "mainTrajectoryUpdate": {"stepsUpdate": {}}}
        }));
        return (frame, "application/connect+json");
    }
    let body = if method == "GetConversationMetadata" {
        json!({"metadata":{"rootConversationId":ROOT}})
    } else {
        json!({"trajectory":{"steps":[{
            "type":"CORTEX_STEP_TYPE_VIEW_FILE","status":"CORTEX_STEP_STATUS_DONE",
            "metadata":{"toolCall":{"id":"read-once","name":"read_file"}}
        }]}})
    };
    (serde_json::to_vec(&body).unwrap(), "application/json")
}

async fn read_request(socket: &mut tokio::net::TcpStream, expected: &str) {
    let mut headers = Vec::new();
    while !headers.ends_with(b"\r\n\r\n") {
        headers.push(socket.read_u8().await.unwrap());
    }
    let headers = String::from_utf8(headers).unwrap();
    assert!(headers.lines().next().unwrap().contains(expected));
    let length: usize = headers
        .lines()
        .find_map(|line| {
            line.to_ascii_lowercase()
                .strip_prefix("content-length:")
                .map(|value| value.trim().parse().unwrap())
        })
        .unwrap();
    let mut request = vec![0; length];
    socket.read_exact(&mut request).await.unwrap();
}

fn connect_frame(payload: &Value) -> Vec<u8> {
    let body = serde_json::to_vec(payload).unwrap();
    let mut frame = vec![0];
    frame.extend_from_slice(&u32::try_from(body.len()).unwrap().to_be_bytes());
    frame.extend(body);
    frame
}

#[test]
fn recovery_publishes_unknown_without_a_role_pair_before_disconnect_consumes_it() {
    for model in [
        "gemini-pro-orchestrator-neon",
        "gemini-pro-orchestrator",
        "gemini-pro-orchestrator-argon",
    ] {
        let mut runtime = runtime(model);
        let snapshot = json!({"trajectory":{"cascadeId":ROOT,"trajectoryId":ROOT,
            "steps":[{"metadata":{"executionId":"execution-1",
                "generatorModel":"MODEL_PLACEHOLDER_M537"}}]}});
        let mut observation = orchestration::Observation::default();
        let current = observation.update(&snapshot).unwrap();
        assert_eq!(current["execution"]["state"], "current");
        assert!(current.get("configuration").is_none());
        assert!(relevant(&current, &runtime));

        let observed = observation.update(&snapshot);
        let recovered = observation.unknown().or(observed).unwrap();
        assert_eq!(recovered["execution"]["state"], "unknown");
        assert!(recovered["execution"].get("model").is_none());
        assert!(recovered.get("configuration").is_none());
        // The model-selection branch must allow publication even before a stored projection exists.
        assert!(relevant(&recovered, &runtime));
        runtime
            .extra
            .get_or_insert_default()
            .insert("orchestration".into(), recovered);

        // The outer disconnect cannot supply a second copy: recovery must publish the first one.
        assert!(observation.unknown().is_none());
        assert_eq!(
            runtime.extra.as_ref().unwrap()["orchestration"]["execution"]["state"],
            "unknown"
        );
    }
}

#[test]
fn lost_orchestration_facts_remain_relevant_after_the_selected_model_changes() {
    let mut runtime = runtime("ordinary-model");
    let unknown = json!({"execution":{"id":"previous-execution","role":null,"state":"unknown"}});
    assert!(!relevant(&unknown, &runtime));
    runtime.extra = Some(BTreeMap::from([(
        "orchestration".into(),
        json!({
            "execution":{"id":"previous-execution","role":"executor","state":"current"}
        }),
    )]));
    assert!(relevant(&unknown, &runtime));
    runtime
        .extra
        .as_mut()
        .unwrap()
        .insert("orchestration".into(), unknown.clone());
    assert_eq!(runtime.extra.as_ref().unwrap()["orchestration"], unknown);

    runtime.extra = None;
    let configured = json!({"configuration":{"access":"readonly"},
        "execution":{"id":"execution-2","role":null,"state":"unknown"}});
    assert!(relevant(&configured, &runtime));
}

#[tokio::test]
async fn disconnected_child_calls_are_not_attributed_to_the_child() {
    let (controls, _commands) = mpsc::channel(1);
    let (_events, receiver) = mpsc::channel(1);
    let mut child = children::descriptor(
        CHILD,
        children::Parent {
            id: ROOT,
            root: ROOT,
            cwd: "/workspace",
        },
        "child",
        &json!({"metadata": {
            "parentConversationId": ROOT,
            "rootConversationId": ROOT,
            "createdAt": "2026-12-01T00:00:00Z"
        }}),
    )
    .unwrap();
    child.descriptor["observationState"] = json!("unknown");
    child.descriptor["observationStale"] = json!(true);
    let state = Arc::new(Mutex::new(State {
        children: BTreeMap::from([(CHILD.into(), child)]),
        connected: true,
        calls: BTreeMap::from([(CHILD.into(), BTreeSet::from(["call".into()]))]),
        ..State::default()
    }));
    let (_baseline_tx, baseline) = watch::channel(Some(true));
    let bridge = Bridge {
        client: Client {
            http: reqwest::Client::builder().no_proxy().build().unwrap(),
            origin: "http://127.0.0.1:1".into(),
            root: ROOT.into(),
            initial_num_steps: None,
            _log: Arc::new(tempfile::NamedTempFile::new().unwrap()),
        },
        state,
        baseline,
        controls,
        events: receiver,
        task: tokio::spawn(async {}),
        control_task: tokio::spawn(async {}),
    };

    assert_eq!(
        bridge.requester(&format!("{CHILD}:call")),
        provider_core::ports::controls::PermissionRequester::Unknown
    );
    assert_eq!(
        bridge.control(CHILD, Some("stop")),
        Err(AgentSessionError::Rejected)
    );
}

#[tokio::test]
async fn root_stream_error_disables_bridge_and_marks_orchestration_unknown() {
    let (client, release, server) = failing_root_stream_fixture().await;
    let mut bridge = Bridge::open(
        client,
        "/workspace".into(),
        runtime("gemini-pro-orchestrator-neon"),
        None,
        false,
    )
    .await
    .unwrap();
    assert!(bridge.connected());
    let first = tokio::time::timeout(Duration::from_secs(5), bridge.events.recv())
        .await
        .unwrap()
        .unwrap();
    let AgentTurnEvent::RuntimeInfo(info) = first else {
        panic!("expected initial orchestration RuntimeInfo");
    };
    assert_eq!(
        info.extra.as_ref().unwrap()["orchestration"]["execution"]["state"],
        "current"
    );
    assert!(bridge.connected());

    release.send(()).unwrap();
    let second = tokio::time::timeout(Duration::from_secs(5), bridge.events.recv())
        .await
        .unwrap()
        .unwrap();
    let AgentTurnEvent::RuntimeInfo(info) = second else {
        panic!("expected unknown orchestration RuntimeInfo after stream error");
    };
    assert_eq!(
        info.extra.as_ref().unwrap()["orchestration"]["execution"]["state"],
        "unknown"
    );
    assert!(!bridge.connected());
    server.await.unwrap();
}

async fn failing_root_stream_fixture() -> (
    Client,
    tokio::sync::oneshot::Sender<()>,
    tokio::task::JoinHandle<()>,
) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (release, wait_release) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(async move {
        let mut wait_release = Some(wait_release);
        let mut stream_task = None;
        for expected in ["StreamAgentStateUpdates", "GetCascadeTrajectory"] {
            let (mut socket, _) = listener.accept().await.unwrap();
            read_request(&mut socket, expected).await;
            if expected == "StreamAgentStateUpdates" {
                let wait = wait_release.take().unwrap();
                stream_task = Some(tokio::spawn(async move {
                    let frame = connect_frame(&json!({
                        "update": {
                            "conversationId": ROOT,
                            "trajectoryId": ROOT,
                            "mainTrajectoryUpdate": {
                                "stepsUpdate": {
                                    "indices": [0],
                                    "steps": [{"metadata": {
                                        "executionId": "exec-1",
                                        "generatorModel": "MODEL_PLACEHOLDER_M537"
                                    }}]
                                }
                            }
                        }
                    }));
                    socket
                        .write_all(
                            format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/connect+json\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n",
                                frame.len()
                            )
                            .as_bytes(),
                        )
                        .await
                        .unwrap();
                    socket.write_all(&frame).await.unwrap();
                    socket.write_all(b"\r\n").await.unwrap();
                    let _ = wait.await;
                    // Close without a valid end frame so the reader observes a stream error.
                    drop(socket);
                }));
            } else {
                let body = serde_json::to_vec(&json!({"trajectory": {"cascadeId": ROOT}})).unwrap();
                socket
                    .write_all(
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
                socket.write_all(&body).await.unwrap();
            }
        }
        stream_task.unwrap().await.unwrap();
    });
    let client = Client {
        http: reqwest::Client::builder().no_proxy().build().unwrap(),
        origin,
        root: ROOT.into(),
        initial_num_steps: None,
        _log: Arc::new(tempfile::NamedTempFile::new().unwrap()),
    };
    (client, release, server)
}

fn runtime(model: &str) -> StoredAgentRuntimeInfo {
    StoredAgentRuntimeInfo {
        provider: "antigravity".into(),
        session_id: Some(ROOT.into()),
        model: Some(model.into()),
        thinking_option_id: None,
        mode_id: None,
        extra: None,
    }
}

async fn read_http_json(socket: &mut tokio::net::TcpStream) -> (String, Value) {
    let mut headers = Vec::new();
    while !headers.ends_with(b"\r\n\r\n") {
        headers.push(socket.read_u8().await.unwrap());
    }
    let headers = String::from_utf8(headers).unwrap();
    let method = headers
        .lines()
        .next()
        .unwrap()
        .split_whitespace()
        .nth(1)
        .unwrap()
        .to_owned();
    let length: usize = headers
        .lines()
        .find_map(|line| {
            line.to_ascii_lowercase()
                .strip_prefix("content-length:")
                .map(|value| value.trim().parse().unwrap())
        })
        .unwrap();
    let mut body = vec![0; length];
    socket.read_exact(&mut body).await.unwrap();
    let payload = if body.is_empty() {
        Value::Null
    } else if headers
        .to_ascii_lowercase()
        .contains("application/connect+json")
        && body.len() >= 5
    {
        serde_json::from_slice(&body[5..]).unwrap()
    } else {
        serde_json::from_slice(&body).unwrap()
    };
    (method, payload)
}

async fn write_http_json(socket: &mut tokio::net::TcpStream, status: &str, body: &Value) {
    let bytes = serde_json::to_vec(body).unwrap();
    socket
        .write_all(
            format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                bytes.len()
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    socket.write_all(&bytes).await.unwrap();
}

async fn write_connect_chunk(socket: &mut tokio::net::TcpStream, payload: &Value) {
    let frame = connect_frame(payload);
    socket
        .write_all(format!("{:x}\r\n", frame.len()).as_bytes())
        .await
        .unwrap();
    socket.write_all(&frame).await.unwrap();
    socket.write_all(b"\r\n").await.unwrap();
    socket.flush().await.unwrap();
}

fn test_client(origin: String) -> Client {
    Client {
        http: reqwest::Client::builder().no_proxy().build().unwrap(),
        origin,
        root: ROOT.into(),
        initial_num_steps: None,
        _log: Arc::new(tempfile::NamedTempFile::new().unwrap()),
    }
}

async fn spawn_connect_stream(
    mut socket: tokio::net::TcpStream,
    mut rx: mpsc::Receiver<Value>,
) -> tokio::task::JoinHandle<()> {
    socket
        .write_all(
            b"HTTP/1.1 200 OK\r\nContent-Type: application/connect+json\r\nTransfer-Encoding: chunked\r\n\r\n",
        )
        .await
        .unwrap();
    tokio::spawn(async move {
        while let Some(frame) = rx.recv().await {
            write_connect_chunk(&mut socket, &frame).await;
        }
    })
}

fn root_step_update(
    execution_id: &str,
    step_index: u64,
    model: &str,
    cascade_config: Option<&Value>,
) -> Value {
    let mut update = json!({
        "conversationId": ROOT,
        "trajectoryId": ROOT,
        "mainTrajectoryUpdate": {
            "stepsUpdate": {
                "indices": [step_index],
                "steps": [{"metadata": {"executionId": execution_id, "generatorModel": model}}]
            }
        }
    });
    if let Some(config) = cascade_config {
        update["executorMetadata"] = json!({
            "executionId": execution_id,
            "cascadeConfig": config
        });
    }
    json!({"update": update})
}

async fn next_bridge_event(bridge: &mut Bridge) -> AgentTurnEvent {
    tokio::time::timeout(Duration::from_secs(5), bridge.events.recv())
        .await
        .unwrap()
        .unwrap()
}

fn register_child(bridge: &Bridge, id: &str, config: Option<&Value>) {
    let child = children::descriptor(
        id,
        children::Parent {
            id: ROOT,
            root: ROOT,
            cwd: "/workspace",
        },
        "child",
        &json!({"metadata": {
            "parentConversationId": ROOT,
            "rootConversationId": ROOT,
            "createdAt": "2026-12-01T00:00:00Z"
        }}),
    )
    .unwrap();
    let mut state = bridge.state.lock().unwrap();
    state.children.insert(id.into(), child);
    if let Some(config) = config {
        state
            .child_configs
            .insert(id.into(), CascadeConfig::from_value(config).unwrap());
    }
}

#[tokio::test]
async fn steer_root_forwards_first_turn_cascade_config_and_ignores_worker_override() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (stream_tx, mut stream_rx) = mpsc::channel::<Value>(4);
    let (steer_tx, steer_rx) = tokio::sync::oneshot::channel::<Value>();
    let server = tokio::spawn(async move {
        let mut steer_tx = Some(steer_tx);
        let mut stream_task = None;
        for _ in 0..3 {
            let (mut socket, _) = listener.accept().await.unwrap();
            let (path, payload) = read_http_json(&mut socket).await;
            if path.ends_with("/StreamAgentStateUpdates") {
                let rx = std::mem::replace(&mut stream_rx, mpsc::channel(1).1);
                stream_task = Some(spawn_connect_stream(socket, rx).await);
            } else if path.ends_with("/GetCascadeTrajectory") {
                write_http_json(
                    &mut socket,
                    "200 OK",
                    &json!({"trajectory": {"cascadeId": ROOT, "executorMetadatas": []}}),
                )
                .await;
            } else if path.ends_with("/SendUserCascadeMessage") {
                if let Some(tx) = steer_tx.take() {
                    let _ = tx.send(payload);
                }
                write_http_json(&mut socket, "200 OK", &json!({})).await;
            } else {
                panic!("unexpected harness call: {path}");
            }
        }
        stream_task
    });

    let mut bridge = Bridge::open(
        test_client(origin),
        "/workspace".into(),
        runtime("gemini-pro-orchestrator-neon"),
        None,
        false,
    )
    .await
    .unwrap();
    bridge.begin_turn().await;

    let full_access = json!({
        "dynamicWorkspaceUris": ["file:///workspace"],
        "executorConfig": {"commandAssessorConfig": {"mode": "jetski_mode_turbo"}},
        "plannerConfig": {
            "planModel": "MODEL_PLACEHOLDER_M537",
            "planExecuteConfig": {"executionModel": "MODEL_PLACEHOLDER_M669"},
            "toolConfig": {"permissionConfig": {"effectivePermissionPreset": 3}},
            "customizationDiscoveryConfig": {"mcp": {"servers": [{"name": "ait"}]}}
        }
    });
    let worker_override = json!({
        "plannerConfig": {
            "planModel": "MODEL_PLACEHOLDER_M669",
            "planExecuteConfig": {"executionModel": "MODEL_PLACEHOLDER_M669"}
        }
    });

    // Deliver the ACP turn's initial execution followed by an Orchestrator worker segment.
    stream_tx
        .send(root_step_update(
            "exec-turn-1",
            0,
            "MODEL_PLACEHOLDER_M537",
            Some(&full_access),
        ))
        .await
        .unwrap();
    let _ = next_bridge_event(&mut bridge).await;
    stream_tx
        .send(root_step_update(
            "exec-worker-2",
            1,
            "MODEL_PLACEHOLDER_M669",
            Some(&worker_override),
        ))
        .await
        .unwrap();
    let _ = next_bridge_event(&mut bridge).await;

    bridge
        .steer_root(&SteerInput {
            text: "keep running full access",
            media: &[],
            client_message_id: Some("msg-1"),
        })
        .await
        .unwrap();
    let sent = tokio::time::timeout(Duration::from_secs(5), steer_rx)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(sent["cascadeId"], ROOT);
    assert_eq!(sent["clientMessageId"], "msg-1");
    assert_eq!(sent["cascadeConfig"], full_access);

    drop(stream_tx);
    drop(bridge);
    if let Some(task) = server.await.unwrap() {
        let _ = task.await;
    }
}

#[tokio::test]
async fn resumed_session_ignores_historical_cascade_config_and_fails_closed_until_new_execution() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (stream_tx, mut stream_rx) = mpsc::channel::<Value>(2);
    let (steer_tx, steer_rx) = tokio::sync::oneshot::channel::<Value>();
    let old_default = json!({"executorConfig": {"mode": "jetski_mode_default"}});
    let new_full_access = json!({
        "dynamicWorkspaceUris": ["file:///workspace"],
        "executorConfig": {"mode": "jetski_mode_turbo"}
    });
    let (old_clone, new_clone) = (old_default.clone(), new_full_access.clone());

    let server = tokio::spawn(async move {
        let mut steer_tx = Some(steer_tx);
        let mut trajectory_calls = 0usize;
        let mut send_calls = 0usize;
        let mut stream_task = None;
        for _ in 0..8 {
            let (mut socket, _) = listener.accept().await.unwrap();
            let (path, payload) = read_http_json(&mut socket).await;
            if path.ends_with("/StreamAgentStateUpdates") {
                let rx = std::mem::replace(&mut stream_rx, mpsc::channel(1).1);
                stream_task = Some(spawn_connect_stream(socket, rx).await);
            } else if path.ends_with("/GetCascadeTrajectoryExecutorMetadatas") {
                write_http_json(&mut socket, "404 Not Found", &json!({})).await;
            } else if path.ends_with("/GetCascadeTrajectory") {
                trajectory_calls += 1;
                let executors = if trajectory_calls <= 2 {
                    json!([{"executionId": "exec-old", "cascadeConfig": old_clone}])
                } else {
                    json!([
                        {"executionId": "exec-old", "cascadeConfig": old_clone},
                        {"executionId": "exec-new", "cascadeConfig": new_clone}
                    ])
                };
                write_http_json(
                    &mut socket,
                    "200 OK",
                    &json!({"trajectory": {"cascadeId": ROOT, "executorMetadatas": executors}}),
                )
                .await;
            } else if path.ends_with("/SendUserCascadeMessage") {
                send_calls += 1;
                if let Some(tx) = steer_tx.take() {
                    let _ = tx.send(payload);
                }
                write_http_json(&mut socket, "200 OK", &json!({})).await;
            } else {
                panic!("unexpected harness call: {path}");
            }
        }
        (send_calls, stream_task)
    });

    let bridge = Bridge::open(
        test_client(origin),
        "/workspace".into(),
        runtime("gemini-4-neon"),
        None,
        true,
    )
    .await
    .unwrap();
    bridge.begin_turn().await;

    assert_eq!(
        bridge
            .steer_root(&SteerInput {
                text: "too early",
                media: &[],
                client_message_id: Some("msg-early"),
            })
            .await,
        Err(AgentSessionError::Busy)
    );
    assert!(bridge.connected());

    bridge
        .steer_root(&SteerInput {
            text: "now ready",
            media: &[],
            client_message_id: Some("msg-ready"),
        })
        .await
        .unwrap();
    let sent = tokio::time::timeout(Duration::from_secs(5), steer_rx)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(sent["clientMessageId"], "msg-ready");
    assert_eq!(sent["cascadeConfig"], new_full_access);
    assert_ne!(sent["cascadeConfig"], old_default);

    drop(stream_tx);
    drop(bridge);
    let (send_calls, stream_task) = server.await.unwrap();
    assert_eq!(send_calls, 1);
    if let Some(task) = stream_task {
        let _ = task.await;
    }
}

#[tokio::test]
async fn steer_root_defers_as_busy_when_trajectory_fallback_errors_without_failing_bridge() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (stream_tx, mut stream_rx) = mpsc::channel::<Value>(1);

    let server = tokio::spawn(async move {
        let mut stream_task = None;
        let mut trajectory_calls = 0usize;
        for _ in 0..3 {
            let (mut socket, _) = listener.accept().await.unwrap();
            let (path, _) = read_http_json(&mut socket).await;
            if path.ends_with("/StreamAgentStateUpdates") {
                let rx = std::mem::replace(&mut stream_rx, mpsc::channel(1).1);
                stream_task = Some(spawn_connect_stream(socket, rx).await);
            } else if path.ends_with("/GetCascadeTrajectoryExecutorMetadatas") {
                write_http_json(&mut socket, "500 Internal Server Error", &json!({})).await;
            } else if path.ends_with("/GetCascadeTrajectory") {
                trajectory_calls += 1;
                if trajectory_calls == 1 {
                    write_http_json(
                        &mut socket,
                        "200 OK",
                        &json!({"trajectory": {"cascadeId": ROOT, "executorMetadatas": []}}),
                    )
                    .await;
                } else {
                    write_http_json(&mut socket, "500 Internal Server Error", &json!({})).await;
                }
            } else {
                panic!("SendUserCascadeMessage must not be sent without cascadeConfig: {path}");
            }
        }
        stream_task
    });

    let bridge = Bridge::open(
        test_client(origin),
        "/workspace".into(),
        runtime("gemini-4-neon"),
        None,
        false,
    )
    .await
    .unwrap();
    bridge.begin_turn().await;

    assert_eq!(
        bridge
            .steer_root(&SteerInput {
                text: "fallback error",
                media: &[],
                client_message_id: Some("msg-err"),
            })
            .await,
        Err(AgentSessionError::Busy)
    );
    assert!(bridge.connected());

    drop(stream_tx);
    drop(bridge);
    if let Some(task) = server.await.unwrap() {
        let _ = task.await;
    }
}

async fn run_child_guide_server(
    listener: tokio::net::TcpListener,
    mut stream_rx: mpsc::Receiver<Value>,
    child_config: Value,
    guide_started_tx: tokio::sync::oneshot::Sender<Value>,
    release_guide_rx: tokio::sync::oneshot::Receiver<()>,
) -> (
    Option<tokio::task::JoinHandle<()>>,
    Option<tokio::task::JoinHandle<()>>,
) {
    let mut guide_started_tx = Some(guide_started_tx);
    let mut release_guide_rx = Some(release_guide_rx);
    let mut stream_task = None;
    let mut guide_task = None;
    for _ in 0..6 {
        let (mut socket, _) = listener.accept().await.unwrap();
        let (path, payload) = read_http_json(&mut socket).await;
        if path.ends_with("/StreamAgentStateUpdates") {
            let rx = std::mem::replace(&mut stream_rx, mpsc::channel(1).1);
            stream_task = Some(spawn_connect_stream(socket, rx).await);
        } else if path.ends_with("/GetConversationMetadata") {
            write_http_json(
                &mut socket,
                "200 OK",
                &json!({"metadata": {"rootConversationId": ROOT}}),
            )
            .await;
        } else if path.ends_with("/GetCascadeTrajectoryExecutorMetadatas") {
            let target = payload["cascadeId"].as_str().unwrap_or_default();
            let executors = if target == CHILD {
                json!([{"executionId": "child-exec-1", "cascadeConfig": child_config}])
            } else {
                json!([])
            };
            write_http_json(
                &mut socket,
                "200 OK",
                &json!({"executorMetadata": executors}),
            )
            .await;
        } else if path.ends_with("/GetCascadeTrajectory") {
            let target = payload["cascadeId"].as_str().unwrap_or_default();
            let executors = if target == CHILD {
                json!([{"executionId": "child-exec-1", "cascadeConfig": child_config}])
            } else {
                json!([])
            };
            write_http_json(
                &mut socket,
                "200 OK",
                &json!({"trajectory": {"cascadeId": target, "executorMetadatas": executors}}),
            )
            .await;
        } else if path.ends_with("/SendUserCascadeMessage") {
            assert_eq!(payload["cascadeId"], CHILD);
            if let Some(tx) = guide_started_tx.take() {
                let _ = tx.send(payload);
            }
            let release = release_guide_rx.take().unwrap();
            guide_task = Some(tokio::spawn(async move {
                let _ = release.await;
                write_http_json(&mut socket, "200 OK", &json!({})).await;
            }));
        } else {
            panic!("unexpected harness call: {path}");
        }
    }
    (stream_task, guide_task)
}

#[tokio::test]
async fn child_guide_forwards_child_config_rejects_when_missing_and_does_not_block_observations() {
    let child_missing = "00000000-0000-4000-8000-000000000003";
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (stream_tx, stream_rx) = mpsc::channel::<Value>(4);
    let (guide_started_tx, guide_started_rx) = tokio::sync::oneshot::channel::<Value>();
    let (release_guide_tx, release_guide_rx) = tokio::sync::oneshot::channel::<()>();
    let child_config = json!({
        "plannerConfig": {
            "planModel": "MODEL_CHILD_ONLY",
            "toolConfig": {"permissionConfig": {"effectivePermissionPreset": 1}}
        }
    });
    let server = tokio::spawn(run_child_guide_server(
        listener,
        stream_rx,
        child_config.clone(),
        guide_started_tx,
        release_guide_rx,
    ));

    let mut bridge = Bridge::open(
        test_client(origin),
        "/workspace".into(),
        runtime("gemini-pro-orchestrator-neon"),
        None,
        false,
    )
    .await
    .unwrap();
    register_child(&bridge, CHILD, Some(&child_config));
    register_child(&bridge, child_missing, None);

    // Start a slow child guide; verify root observations continue refreshing while it is in flight.
    let accepted = bridge.control(CHILD, Some("keep scoped")).unwrap();
    let sent = tokio::time::timeout(Duration::from_secs(5), guide_started_rx)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(sent["cascadeConfig"], child_config);

    stream_tx
        .send(root_step_update(
            "root-exec-1",
            0,
            "MODEL_PLACEHOLDER_M537",
            None,
        ))
        .await
        .unwrap();
    assert!(matches!(
        next_bridge_event(&mut bridge).await,
        AgentTurnEvent::RuntimeInfo(_)
    ));

    // Now let the first guide complete and verify a child without cascadeConfig is rejected.
    let rejected = bridge.control(child_missing, Some("must reject")).unwrap();
    release_guide_tx.send(()).unwrap();

    assert_eq!(
        next_bridge_event(&mut bridge).await,
        AgentTurnEvent::ChildControl {
            token: accepted.token,
            outcome: ChildControlOutcome::Guide(Ok(ChildGuideOutcome::Accepted)),
        }
    );
    assert_eq!(
        next_bridge_event(&mut bridge).await,
        AgentTurnEvent::ChildControl {
            token: rejected.token,
            outcome: ChildControlOutcome::Guide(Err(ChildControlFailure::Rejected)),
        }
    );

    drop(stream_tx);
    drop(bridge);
    let (stream_task, guide_task) = server.await.unwrap();
    if let Some(task) = guide_task {
        let _ = task.await;
    }
    if let Some(task) = stream_task {
        let _ = task.await;
    }
}

async fn write_oversized_connect_frame(socket: &mut tokio::net::TcpStream, size: usize) {
    let mut header = vec![0];
    header.extend_from_slice(&u32::try_from(size).unwrap().to_be_bytes());
    let chunk = vec![b' '; 64 * 1024];
    let total = header.len() + size;
    socket
        .write_all(format!("{total:x}\r\n").as_bytes())
        .await
        .unwrap();
    socket.write_all(&header).await.unwrap();
    let mut remaining = size;
    while remaining > 0 {
        let take = remaining.min(chunk.len());
        socket.write_all(&chunk[..take]).await.unwrap();
        remaining -= take;
    }
    socket.write_all(b"\r\n").await.unwrap();
    socket.flush().await.unwrap();
}

async fn write_oversized_json_body(socket: &mut tokio::net::TcpStream, size: usize) {
    let headers = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {size}\r\nConnection: close\r\n\r\n"
    );
    let _ = socket.write_all(headers.as_bytes()).await;
    let chunk = vec![b' '; 64 * 1024];
    let mut remaining = size;
    while remaining > 0 {
        let take = remaining.min(chunk.len());
        if socket.write_all(&chunk[..take]).await.is_err() {
            break;
        }
        remaining -= take;
    }
}

async fn run_oversized_resumed_server(
    listener: tokio::net::TcpListener,
    mut stream_rx: mpsc::Receiver<Value>,
    old_config: Value,
    new_config: Value,
    steer_tx: tokio::sync::oneshot::Sender<Value>,
) -> Option<tokio::task::JoinHandle<()>> {
    let mut steer_tx = Some(steer_tx);
    let mut exec_calls = 0usize;
    let mut stream_task = None;
    for _ in 0..6 {
        let (mut socket, _) = listener.accept().await.unwrap();
        let (path, payload) = read_http_json(&mut socket).await;
        if path.ends_with("/StreamAgentStateUpdates") {
            let mut rx = std::mem::replace(&mut stream_rx, mpsc::channel(1).1);
            socket
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: application/connect+json\r\nTransfer-Encoding: chunked\r\n\r\n",
                )
                .await
                .unwrap();
            stream_task = Some(tokio::spawn(async move {
                // Initial snapshot exceeds MAX_BODY (16 MiB), as on long resumed conversations.
                write_oversized_connect_frame(&mut socket, super::super::MAX_BODY + 1024).await;
                while let Some(frame) = rx.recv().await {
                    write_connect_chunk(&mut socket, &frame).await;
                }
            }));
        } else if path.ends_with("/GetCascadeTrajectoryExecutorMetadatas") {
            exec_calls += 1;
            let body = if exec_calls == 1 {
                assert!(payload.get("executorMetadataOffset").is_none());
                json!({"executorMetadata": [{"executionId": "exec-old", "cascadeConfig": old_config}]})
            } else if exec_calls == 2 {
                assert_eq!(payload["executorMetadataOffset"], 1);
                json!({})
            } else {
                assert_eq!(payload["executorMetadataOffset"], 1);
                json!({"executorMetadata": [{"executionId": "exec-new", "cascadeConfig": new_config}]})
            };
            write_http_json(&mut socket, "200 OK", &body).await;
        } else if path.ends_with("/GetCascadeTrajectory") {
            write_oversized_json_body(&mut socket, super::super::MAX_BODY + 1024).await;
        } else if path.ends_with("/SendUserCascadeMessage") {
            if let Some(tx) = steer_tx.take() {
                let _ = tx.send(payload);
            }
            write_http_json(&mut socket, "200 OK", &json!({})).await;
        } else {
            panic!("unexpected harness call: {path}");
        }
    }
    stream_task
}

#[tokio::test]
async fn resumed_session_with_oversized_initial_trajectory_and_stream_frame_stays_connected_and_steers()
 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (stream_tx, stream_rx) = mpsc::channel::<Value>(4);
    let (steer_tx, steer_rx) = tokio::sync::oneshot::channel::<Value>();
    let old_default = json!({"executorConfig": {"mode": "jetski_mode_default"}});
    let new_full_access = json!({
        "dynamicWorkspaceUris": ["file:///workspace"],
        "executorConfig": {"mode": "jetski_mode_turbo"}
    });
    let server = tokio::spawn(run_oversized_resumed_server(
        listener,
        stream_rx,
        old_default.clone(),
        new_full_access.clone(),
        steer_tx,
    ));

    let mut bridge = Bridge::open(
        test_client(origin),
        "/workspace".into(),
        runtime("gemini-pro-orchestrator-neon"),
        None,
        true,
    )
    .await
    .unwrap();
    bridge.begin_turn().await;

    // A live incremental frame after the skipped oversized initial snapshot is still observed.
    stream_tx
        .send(root_step_update(
            "exec-new",
            1056,
            "MODEL_PLACEHOLDER_M537",
            None,
        ))
        .await
        .unwrap();
    assert!(matches!(
        next_bridge_event(&mut bridge).await,
        AgentTurnEvent::RuntimeInfo(_)
    ));
    assert!(bridge.connected());

    bridge
        .steer_root(&SteerInput {
            text: "steer after oversized snapshot",
            media: &[],
            client_message_id: Some("msg-long-conv"),
        })
        .await
        .unwrap();
    let sent = tokio::time::timeout(Duration::from_secs(5), steer_rx)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(sent["cascadeId"], ROOT);
    assert_eq!(sent["clientMessageId"], "msg-long-conv");
    assert_eq!(sent["cascadeConfig"], new_full_access);
    assert_ne!(sent["cascadeConfig"], old_default);

    drop(stream_tx);
    drop(bridge);
    if let Some(task) = server.await.unwrap() {
        let _ = task.await;
    }
}

fn user_input_step_update(
    step_index: u64,
    user_config: &Value,
    last_user_config: Option<&Value>,
) -> Value {
    let mut user_input = json!({"userConfig": user_config});
    if let Some(previous) = last_user_config {
        user_input["lastUserConfig"] = previous.clone();
    }
    json!({
        "update": {
            "conversationId": ROOT,
            "trajectoryId": ROOT,
            "mainTrajectoryUpdate": {
                "stepsUpdate": {
                    "indices": [step_index],
                    "steps": [{
                        "type": "CORTEX_STEP_TYPE_USER_INPUT",
                        "userInput": user_input
                    }]
                }
            }
        }
    })
}

#[tokio::test]
async fn steer_root_uses_active_turn_user_input_config_while_executor_metadata_is_empty() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (stream_tx, mut stream_rx) = mpsc::channel::<Value>(4);
    let (steer_tx, steer_rx) = tokio::sync::oneshot::channel::<Value>();
    let server = tokio::spawn(async move {
        let mut steer_tx = Some(steer_tx);
        let mut stream_task = None;
        for _ in 0..3 {
            let (mut socket, _) = listener.accept().await.unwrap();
            let (path, payload) = read_http_json(&mut socket).await;
            if path.ends_with("/StreamAgentStateUpdates") {
                let rx = std::mem::replace(&mut stream_rx, mpsc::channel(1).1);
                stream_task = Some(spawn_connect_stream(socket, rx).await);
            } else if path.ends_with("/GetCascadeTrajectory") {
                write_http_json(
                    &mut socket,
                    "200 OK",
                    &json!({"trajectory": {"cascadeId": ROOT, "executorMetadatas": []}}),
                )
                .await;
            } else if path.ends_with("/SendUserCascadeMessage") {
                if let Some(tx) = steer_tx.take() {
                    let _ = tx.send(payload);
                }
                write_http_json(&mut socket, "200 OK", &json!({})).await;
            } else {
                panic!("unexpected harness call: {path}");
            }
        }
        stream_task
    });

    let mut bridge = Bridge::open(
        test_client(origin),
        "/workspace".into(),
        runtime("gemini-pro-orchestrator-neon"),
        None,
        false,
    )
    .await
    .unwrap();
    bridge.begin_turn().await;

    let acp_user_config = json!({
        "dynamicWorkspaceUris": ["file:///workspace"],
        "executorConfig": {"useCoreDirect": true},
        "plannerConfig": {
            "planModel": "MODEL_PLACEHOLDER_M537",
            "toolConfig": {
                "runCommand": {
                    "autoCommandConfig": {"autoExecutionPolicy": "CASCADE_COMMANDS_AUTO_EXECUTION_EAGER"},
                    "enableTerminalSandbox": false
                }
            }
        }
    });
    let worker_override = json!({
        "plannerConfig": {"planModel": "MODEL_PLACEHOLDER_M669"}
    });

    // AGY 1.6.4 emits empty executorMetadata at turn start, then stepsUpdate with userConfig
    // before any tool call finishes; executorMetadatas remains empty while the command runs.
    stream_tx
        .send(json!({"update": {"conversationId": ROOT, "executorMetadata": {}}}))
        .await
        .unwrap();
    stream_tx
        .send(user_input_step_update(0, &acp_user_config, None))
        .await
        .unwrap();
    stream_tx
        .send(root_step_update(
            "exec-worker",
            1,
            "MODEL_PLACEHOLDER_M669",
            Some(&worker_override),
        ))
        .await
        .unwrap();
    let _ = next_bridge_event(&mut bridge).await;

    bridge
        .steer_root(&SteerInput {
            text: "steer while command runs",
            media: &[],
            client_message_id: Some("msg-running-cmd"),
        })
        .await
        .unwrap();
    let sent = tokio::time::timeout(Duration::from_secs(5), steer_rx)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(sent["cascadeId"], ROOT);
    assert_eq!(sent["clientMessageId"], "msg-running-cmd");
    assert_eq!(sent["cascadeConfig"], acp_user_config);

    drop(stream_tx);
    drop(bridge);
    if let Some(task) = server.await.unwrap() {
        let _ = task.await;
    }
}

async fn run_resumed_step_fallback_server(
    listener: tokio::net::TcpListener,
    mut stream_rx: mpsc::Receiver<Value>,
    old_config: Value,
    new_config: Value,
    step_ready: Arc<std::sync::atomic::AtomicBool>,
    steer_tx: tokio::sync::oneshot::Sender<Value>,
) -> Option<tokio::task::JoinHandle<()>> {
    let mut steer_tx = Some(steer_tx);
    let mut stream_task = None;
    loop {
        let Ok((mut socket, _)) = listener.accept().await else {
            break;
        };
        let (path, payload) = read_http_json(&mut socket).await;
        if path.ends_with("/StreamAgentStateUpdates") {
            let mut rx = std::mem::replace(&mut stream_rx, mpsc::channel(1).1);
            socket
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: application/connect+json\r\nTransfer-Encoding: chunked\r\n\r\n",
                )
                .await
                .unwrap();
            stream_task = Some(tokio::spawn(async move {
                write_oversized_connect_frame(&mut socket, super::super::MAX_BODY + 1024).await;
                while let Some(frame) = rx.recv().await {
                    write_connect_chunk(&mut socket, &frame).await;
                }
            }));
        } else if path.ends_with("/GetCascadeTrajectoryExecutorMetadatas") {
            let body = if payload.get("executorMetadataOffset").is_none() {
                json!({"executorMetadata": [{"executionId": "exec-old", "cascadeConfig": old_config}]})
            } else {
                json!({})
            };
            write_http_json(&mut socket, "200 OK", &body).await;
        } else if path.ends_with("/GetCascadeTrajectory") {
            write_oversized_json_body(&mut socket, super::super::MAX_BODY + 1024).await;
        } else if path.ends_with("/GetCascadeTrajectorySteps") {
            assert_eq!(payload["stepOffset"], 4);
            let body = if step_ready.load(std::sync::atomic::Ordering::Acquire) {
                json!({"steps": [{
                    "type": "CORTEX_STEP_TYPE_USER_INPUT",
                    "userInput": {"userConfig": new_config, "lastUserConfig": old_config}
                }]})
            } else {
                json!({})
            };
            write_http_json(&mut socket, "200 OK", &body).await;
        } else if path.ends_with("/SendUserCascadeMessage") {
            if let Some(tx) = steer_tx.take() {
                let _ = tx.send(payload);
            }
            write_http_json(&mut socket, "200 OK", &json!({})).await;
            break;
        } else {
            panic!("unexpected harness call: {path}");
        }
    }
    stream_task
}

#[tokio::test]
async fn resumed_oversized_session_steers_from_paged_steps_and_ignores_historical_steps() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (stream_tx, stream_rx) = mpsc::channel::<Value>(4);
    let (steer_tx, steer_rx) = tokio::sync::oneshot::channel::<Value>();
    let step_ready = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let old_default = json!({"executorConfig": {"mode": "jetski_mode_default"}});
    let new_full_access = json!({
        "dynamicWorkspaceUris": ["file:///workspace"],
        "executorConfig": {"useCoreDirect": true}
    });
    let server = tokio::spawn(run_resumed_step_fallback_server(
        listener,
        stream_rx,
        old_default.clone(),
        new_full_access.clone(),
        step_ready.clone(),
        steer_tx,
    ));

    let mut client = test_client(origin);
    client.initial_num_steps = Some(4);
    let mut bridge = Bridge::open(
        client,
        "/workspace".into(),
        runtime("gemini-pro-orchestrator-neon"),
        None,
        true,
    )
    .await
    .unwrap();
    bridge.begin_turn().await;

    // A historical step index (< 4) must never latch the pre-resume config.
    stream_tx
        .send(user_input_step_update(0, &old_default, None))
        .await
        .unwrap();
    stream_tx
        .send(root_step_update(
            "exec-old",
            3,
            "MODEL_PLACEHOLDER_M537",
            None,
        ))
        .await
        .unwrap();
    let _ = next_bridge_event(&mut bridge).await;

    assert_eq!(
        bridge
            .steer_root(&SteerInput {
                text: "too early",
                media: &[],
                client_message_id: Some("msg-early"),
            })
            .await,
        Err(AgentSessionError::Busy)
    );
    step_ready.store(true, std::sync::atomic::Ordering::Release);
    bridge
        .steer_root(&SteerInput {
            text: "now ready",
            media: &[],
            client_message_id: Some("msg-ready"),
        })
        .await
        .unwrap();
    let sent = tokio::time::timeout(Duration::from_secs(5), steer_rx)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(sent["clientMessageId"], "msg-ready");
    assert_eq!(sent["cascadeConfig"], new_full_access);
    assert_ne!(sent["cascadeConfig"], old_default);

    drop(stream_tx);
    drop(bridge);
    if let Some(task) = server.await.unwrap() {
        let _ = task.await;
    }
}

#[tokio::test]
async fn multi_turn_session_advances_step_baseline_and_latches_each_turns_user_config() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (stream_tx, mut stream_rx) = mpsc::channel::<Value>(8);
    let (steer_tx, mut steer_rx) = mpsc::channel::<Value>(2);
    let server = tokio::spawn(async move {
        let mut stream_task = None;
        for _ in 0..4 {
            let (mut socket, _) = listener.accept().await.unwrap();
            let (path, payload) = read_http_json(&mut socket).await;
            if path.ends_with("/StreamAgentStateUpdates") {
                let rx = std::mem::replace(&mut stream_rx, mpsc::channel(1).1);
                stream_task = Some(spawn_connect_stream(socket, rx).await);
            } else if path.ends_with("/GetCascadeTrajectory") {
                write_http_json(
                    &mut socket,
                    "200 OK",
                    &json!({"trajectory": {"cascadeId": ROOT, "executorMetadatas": []}}),
                )
                .await;
            } else if path.ends_with("/SendUserCascadeMessage") {
                let _ = steer_tx.send(payload).await;
                write_http_json(&mut socket, "200 OK", &json!({})).await;
            } else {
                panic!("unexpected harness call: {path}");
            }
        }
        stream_task
    });

    let mut bridge = Bridge::open(
        test_client(origin),
        "/workspace".into(),
        runtime("gemini-pro-orchestrator-neon"),
        None,
        false,
    )
    .await
    .unwrap();
    let turn1_cfg = json!({"plannerConfig": {"planModel": "MODEL_TURN_1"}});
    let turn2_cfg = json!({"plannerConfig": {"planModel": "MODEL_TURN_2"}});

    bridge.begin_turn().await;
    stream_tx
        .send(user_input_step_update(0, &turn1_cfg, None))
        .await
        .unwrap();
    stream_tx
        .send(root_step_update(
            "exec-1",
            1,
            "MODEL_PLACEHOLDER_M537",
            None,
        ))
        .await
        .unwrap();
    let _ = next_bridge_event(&mut bridge).await;
    bridge
        .steer_root(&text_steer("steer t1", "msg-1"))
        .await
        .unwrap();
    bridge.end_turn();

    bridge.begin_turn().await;
    // Re-emitted step 0 must be ignored because Turn 2's baseline is 2.
    stream_tx
        .send(user_input_step_update(0, &turn1_cfg, None))
        .await
        .unwrap();
    stream_tx
        .send(user_input_step_update(2, &turn2_cfg, Some(&turn1_cfg)))
        .await
        .unwrap();
    stream_tx
        .send(root_step_update(
            "exec-2",
            3,
            "MODEL_PLACEHOLDER_M669",
            None,
        ))
        .await
        .unwrap();
    let _ = next_bridge_event(&mut bridge).await;
    bridge
        .steer_root(&text_steer("steer t2", "msg-2"))
        .await
        .unwrap();

    let first = tokio::time::timeout(Duration::from_secs(5), steer_rx.recv())
        .await
        .unwrap()
        .unwrap();
    let second = tokio::time::timeout(Duration::from_secs(5), steer_rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(first["cascadeConfig"], turn1_cfg);
    assert_eq!(second["cascadeConfig"], turn2_cfg);

    drop(stream_tx);
    drop(bridge);
    if let Some(task) = server.await.unwrap() {
        let _ = task.await;
    }
}

#[tokio::test]
async fn bridge_publishes_background_tasks_in_runtime_info_and_clears_on_disconnect() {
    let (stream_tx, stream_rx) = mpsc::channel::<Value>(8);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());

    let server = tokio::spawn(async move {
        let mut stream_rx = Some(stream_rx);
        let mut stream_task = None;
        for _ in 0..2 {
            let (mut socket, _) = listener.accept().await.unwrap();
            let (path, _) = read_http_json(&mut socket).await;
            if path.ends_with("/StreamAgentStateUpdates") {
                stream_task = Some(spawn_connect_stream(socket, stream_rx.take().unwrap()).await);
            } else if path.ends_with("/GetCascadeTrajectory") {
                write_http_json(
                    &mut socket,
                    "200 OK",
                    &json!({"trajectory": {"cascadeId": ROOT}}),
                )
                .await;
            }
        }
        stream_task
    });

    let mut bridge = Bridge::open(
        test_client(origin),
        "/workspace".into(),
        runtime("gemini-helium"),
        None,
        false,
    )
    .await
    .unwrap();

    stream_tx
        .send(json!({
            "update": {
                "status": "CASCADE_RUN_STATUS_IDLE",
                "backgroundTasksUpdate": {
                    "totalLength": 1,
                    "indices": [0],
                    "backgroundTasks": [{
                        "taskSnapshot": {
                            "taskId": "task-1",
                            "toolName": "schedule",
                            "toolSummary": "60m check",
                            "description": "Timer: 3600s",
                            "isDaemon": false
                        }
                    }]
                }
            }
        }))
        .await
        .unwrap();

    let AgentTurnEvent::RuntimeInfo(info) = next_bridge_event(&mut bridge).await else {
        panic!("expected RuntimeInfo with backgroundTasks");
    };
    let bg = &info.extra.as_ref().unwrap()["backgroundTasks"];
    assert_eq!(bg["waiting"], true);
    assert_eq!(bg["tasks"][0]["summary"], "60m check");

    let mut snapshot = runtime("gemini-helium");
    bridge.runtime(&mut snapshot);
    assert_eq!(snapshot.extra.unwrap()["backgroundTasks"], *bg);

    // Closing the stream disconnects the bridge and clears backgroundTasks from runtimeInfo.
    drop(stream_tx);
    let AgentTurnEvent::RuntimeInfo(cleared) = next_bridge_event(&mut bridge).await else {
        panic!("expected RuntimeInfo clearing backgroundTasks on disconnect");
    };
    assert!(
        cleared
            .extra
            .as_ref()
            .and_then(|extra| extra.get("backgroundTasks"))
            .is_none()
    );

    drop(bridge);
    if let Some(task) = server.await.unwrap() {
        let _ = task.await;
    }
}
