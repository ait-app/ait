use super::*;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const ROOT: &str = "00000000-0000-4000-8000-000000000001";
const CHILD: &str = "00000000-0000-4000-8000-000000000002";

#[tokio::test]
async fn child_subscription_loads_existing_trajectory_before_queued_stream_updates() {
    let (client, server) = fixture().await;
    let stream = client.subscribe(CHILD).await.unwrap();
    let (events, _) = mpsc::channel(1);
    let (updates, mut incoming) = mpsc::channel(4);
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
        children: children::Projection::default(),
        history_source: None,
    };
    actor.listen(CHILD.into(), stream);
    let (first, second) = tokio::time::timeout(std::time::Duration::from_secs(3), async {
        (
            incoming.recv().await.unwrap(),
            incoming.recv().await.unwrap(),
        )
    })
    .await
    .unwrap();
    assert_eq!(first.0, CHILD);
    assert_eq!(
        first.1.unwrap()["trajectory"]["steps"][0]["metadata"]["toolCall"]["name"],
        "read_file"
    );
    assert_eq!(second.1.unwrap()["update"]["fullyIdle"], true);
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
            let (body, content_type) = response(expected);
            socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).as_bytes()).await.unwrap();
            socket.write_all(&body).await.unwrap();
        }
    });
    let client = Client {
        http: reqwest::Client::builder().no_proxy().build().unwrap(),
        origin,
        root: ROOT.into(),
        _log: Arc::new(tempfile::NamedTempFile::new().unwrap()),
    };
    (client, server)
}

fn response(method: &str) -> (Vec<u8>, &'static str) {
    if method == "StreamAgentStateUpdates" {
        let body = serde_json::to_vec(
            &json!({"update":{"fullyIdle":true,"mainTrajectoryUpdate":{"stepsUpdate":{}}}}),
        )
        .unwrap();
        let mut frame = vec![0];
        frame.extend_from_slice(&u32::try_from(body.len()).unwrap().to_be_bytes());
        frame.extend(body);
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
    let bridge = Bridge {
        state,
        controls,
        events: receiver,
        task: tokio::spawn(async {}),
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
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (release, wait_release) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(async move {
        let mut wait_release = Some(wait_release);
        let mut stream_task = None;
        for expected in ["StreamAgentStateUpdates", "GetCascadeTrajectory"] {
            let (mut socket, _) = listener.accept().await.unwrap();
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
            if expected == "StreamAgentStateUpdates" {
                let wait = wait_release.take().unwrap();
                stream_task = Some(tokio::spawn(async move {
                    let body = serde_json::to_vec(&json!({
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
                    }))
                    .unwrap();
                    let mut frame = vec![0];
                    frame.extend_from_slice(&u32::try_from(body.len()).unwrap().to_be_bytes());
                    frame.extend(body);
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
        _log: Arc::new(tempfile::NamedTempFile::new().unwrap()),
    };
    let mut bridge = Bridge::open(
        client,
        "/workspace".into(),
        runtime("gemini-pro-orchestrator-neon"),
        None,
    )
    .await
    .unwrap();
    assert!(bridge.connected());
    let first = tokio::time::timeout(std::time::Duration::from_secs(5), bridge.events.recv())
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
    let second = tokio::time::timeout(std::time::Duration::from_secs(5), bridge.events.recv())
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
