use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[test]
fn endpoint_uses_only_the_owned_http_listener() {
    assert_eq!(
        http_port("Language server listening on random port at 1 for HTTPS"),
        None
    );
    assert_eq!(
        http_port("I server.go:1] Language server listening on random port at 41749 for HTTP"),
        Some(41749)
    );
    // AGY 1.5.30 logs its gRPC listener before the HTTP one.
    assert_eq!(
        http_port(
            "Language server listening on random port at 36973 for HTTPS (gRPC)\n\
             Language server listening on random port at 45365 for HTTP"
        ),
        Some(45365)
    );
    for port in ["0", "65536", "http://example.com", "-1"] {
        assert_eq!(
            http_port(&format!(
                "Language server listening on random port at {port} for HTTP"
            )),
            None
        );
    }
}

#[test]
fn only_native_uuid_targets_are_allowed() {
    assert!(valid_id("../other").is_err());
    assert!(valid_id("http://remote/target").is_err());
    assert!(valid_id("55b9978a-459f-49b9-ae94-eb51bf4464d4").is_ok());
}

async fn response(body: Vec<u8>) -> Response {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut request = Vec::new();
        while !request.ends_with(b"\r\n\r\n") {
            request.push(stream.read_u8().await.unwrap());
        }
        let headers = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/connect+json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        stream.write_all(headers.as_bytes()).await.unwrap();
        // Deliberately fragment every header and JSON payload byte.
        for byte in body {
            stream.write_all(&[byte]).await.unwrap();
        }
    });
    HttpClient::builder()
        .no_proxy()
        .build()
        .unwrap()
        .get(format!("http://{address}"))
        .send()
        .await
        .unwrap()
}

fn frame(value: &Value) -> Vec<u8> {
    let body = serde_json::to_vec(value).unwrap();
    let mut result = vec![0];
    result.extend_from_slice(&u32::try_from(body.len()).unwrap().to_be_bytes());
    result.extend(body);
    result
}

#[tokio::test]
async fn stream_handles_fragmentation_and_multiple_frames_without_replay() {
    let mut bytes = frame(&json!({"update":{"status":"running"}}));
    bytes.extend(frame(&json!({"update":{"fullyIdle":true}})));
    let mut stream = stream::Events::new(response(bytes).await).unwrap();
    let stream::Frame::Value(first) = stream.next().await.unwrap() else {
        panic!("expected first parsed frame");
    };
    let stream::Frame::Value(second) = stream.next().await.unwrap() else {
        panic!("expected second parsed frame");
    };
    assert_eq!(first["update"]["status"], "running");
    assert_eq!(second["update"]["fullyIdle"], true);
    assert!(stream.next().await.is_err());
}

#[tokio::test]
async fn stream_skips_oversized_frame_and_continues_reading_incremental_updates() {
    let oversized = frame(&json!({"update":{"padding":"x".repeat(128)}}));
    let expected_size = oversized.len() - 5;
    let mut bytes = oversized;
    bytes.extend(frame(&json!({"update":{"status":"live"}})));
    let mut stream = stream::Events::new(response(bytes).await).unwrap();
    let first = stream.next_bounded(64, 512).await.unwrap();
    assert!(matches!(
        first,
        stream::Frame::Skipped { size } if size == expected_size
    ));
    let stream::Frame::Value(second) = stream.next_bounded(64, 512).await.unwrap() else {
        panic!("expected incremental frame after skipped snapshot");
    };
    assert_eq!(second["update"]["status"], "live");
}

#[tokio::test]
async fn stream_rejects_truncation_end_frames_and_oversized_envelopes() {
    for bytes in [
        vec![0, 0, 0, 0, 3, b'{'],
        vec![2, 0, 0, 0, 2, b'{', b'}'],
        vec![0, 1, 0, 0, 1],
        vec![0, 0x10, 0, 0, 1],
    ] {
        let mut stream = stream::Events::new(response(bytes).await).unwrap();
        assert!(stream.next().await.is_err());
    }
}

const ROOT: &str = "55b9978a-459f-49b9-ae94-eb51bf4464d4";

/// Consume one complete request and return its request line and headers.
async fn read_headers(socket: &mut tokio::net::TcpStream) -> String {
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
        .unwrap();
    socket.read_exact(&mut vec![0; length]).await.unwrap();
    headers
}

async fn metadata_server(
    replies: Vec<(&'static str, String)>,
) -> (u16, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        for (status, body) in replies {
            let (mut socket, _) = listener.accept().await.unwrap();
            let headers = read_headers(&mut socket).await;
            assert!(
                headers
                    .lines()
                    .next()
                    .unwrap()
                    .contains("GetConversationMetadata")
            );
            let response = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(response.as_bytes()).await.unwrap();
        }
    });
    (port, server)
}

fn prepare_with_log(directory: &Path, content: &str) -> (Prepared, std::path::PathBuf) {
    std::fs::create_dir_all(directory.join(".gemini/antigravity-cli/log")).unwrap();
    let prepared = Prepared::new(directory).unwrap();
    let log = prepared.log.path().to_owned();
    std::fs::write(&log, content).unwrap();
    (prepared, log)
}

#[tokio::test]
async fn bind_connects_without_version_or_descriptor_gate_when_metadata_matches() {
    let directory = tempfile::tempdir().unwrap();
    let (port, server) = metadata_server(vec![(
        "200 OK",
        json!({"metadata":{"rootConversationId":ROOT}}).to_string(),
    )])
    .await;
    let (prepared, _log) = prepare_with_log(
        directory.path(),
        &format!("Language server listening on random port at {port} for HTTP\n"),
    );
    let client = prepared.bind(ROOT).await.unwrap();
    assert_eq!(client.root, ROOT);
    server.await.unwrap();
}

/// AGY 1.6 answers 401 to every harness request without the token of its own process.
#[tokio::test]
async fn every_request_carries_the_token_given_to_the_owned_process() {
    let directory = tempfile::tempdir().unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (prepared, _log) = prepare_with_log(
        directory.path(),
        &format!("Language server listening on random port at {port} for HTTP\n"),
    );
    let mut command = tokio::process::Command::new("agy");
    prepared.configure(&mut command);
    let token = command
        .as_std()
        .get_envs()
        .find_map(|(name, value)| (name == "ANTIGRAVITY_SERVER_CSRF_TOKEN").then_some(value?))
        .expect("the owned process receives a token")
        .to_str()
        .unwrap()
        .to_owned();
    assert!(!format!("{prepared:?}").contains(&token));
    let expected = format!("x-codeium-csrf-token: {token}");
    let server = tokio::spawn(async move {
        for (method, content_type) in [
            ("GetConversationMetadata", "application/json"),
            ("SendUserCascadeMessage", "application/json"),
            ("StreamAgentStateUpdates", "application/connect+json"),
        ] {
            let (mut socket, _) = listener.accept().await.unwrap();
            let headers = read_headers(&mut socket).await;
            assert!(headers.lines().next().unwrap().contains(method));
            let status = if headers.lines().any(|line| line == expected) {
                "200 OK"
            } else {
                "401 Unauthorized"
            };
            let body = json!({"metadata":{"rootConversationId":ROOT}}).to_string();
            let response = format!(
                "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(response.as_bytes()).await.unwrap();
        }
    });

    let client = prepared.bind(ROOT).await.unwrap();
    let config = CascadeConfig::from_value(&json!({"plannerConfig":{"planModel":"MODEL_TEST"}}))
        .expect("non-empty cascadeConfig object");
    client
        .steer_root(
            &SteerInput {
                text: "adjust plan",
                media: &[],
                client_message_id: None,
            },
            &config,
        )
        .await
        .unwrap();
    client.subscribe(ROOT).await.unwrap();

    server.await.unwrap();
}

#[tokio::test]
async fn bind_fails_closed_on_missing_port_http_error_or_mismatched_root() {
    let directory = tempfile::tempdir().unwrap();
    let (missing_port, log) = prepare_with_log(directory.path(), "no listener line\n");
    assert_eq!(
        missing_port.bind(ROOT).await.unwrap_err(),
        AgentSessionError::Unavailable
    );
    assert!(!log.exists());

    let (port, server) = metadata_server(vec![
        ("404 Not Found", "{}".to_owned()),
        (
            "200 OK",
            json!({"metadata":{"rootConversationId":"00000000-0000-4000-8000-000000000099"}})
                .to_string(),
        ),
        ("500 Internal Server Error", "{}".to_owned()),
        ("200 OK", "not-json".to_owned()),
    ])
    .await;
    for expected in [
        AgentSessionError::Rejected,
        AgentSessionError::Rejected,
        AgentSessionError::Failed,
        AgentSessionError::Failed,
    ] {
        let (prepared, log) = prepare_with_log(
            directory.path(),
            &format!("Language server listening on random port at {port} for HTTP\n"),
        );
        assert_eq!(prepared.bind(ROOT).await.unwrap_err(), expected);
        assert!(!log.exists());
    }
    server.await.unwrap();
}

#[tokio::test]
async fn steer_root_posts_once_with_client_message_id_and_validates_text() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let captured = tokio::spawn(async move {
        let mut requests = Vec::new();
        for status in ["200 OK", "500 Internal Server Error"] {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buffer = Vec::new();
            while !buffer.windows(4).any(|window| window == b"\r\n\r\n") {
                buffer.push(stream.read_u8().await.unwrap());
            }
            let head = String::from_utf8_lossy(&buffer).into_owned();
            let content_len = head
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse::<usize>().ok())?
                })
                .unwrap_or(0);
            let mut body = vec![0; content_len];
            stream.read_exact(&mut body).await.unwrap();
            requests.push((head, serde_json::from_slice::<Value>(&body).unwrap()));
            let reply = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
            );
            stream.write_all(reply.as_bytes()).await.unwrap();
        }
        requests
    });

    let client = Client {
        http: HttpClient::builder().no_proxy().build().unwrap(),
        origin: format!("http://127.0.0.1:{port}"),
        root: ROOT.to_owned(),
        initial_num_steps: None,
        _log: Arc::new(NamedTempFile::new().unwrap()),
    };
    let config = CascadeConfig::from_value(&json!({
        "dynamicWorkspaceUris": ["file:///workspace"],
        "plannerConfig": {"toolConfig": {"permissionConfig": {"effectivePermissionPreset": 3}}}
    }))
    .expect("non-empty cascadeConfig object");
    assert_eq!(
        client
            .steer_root(
                &SteerInput {
                    text: "   ",
                    media: &[],
                    client_message_id: Some("msg-0"),
                },
                &config,
            )
            .await,
        Err(AgentSessionError::Rejected)
    );
    client
        .steer_root(
            &SteerInput {
                text: "adjust plan",
                media: &[],
                client_message_id: Some("msg-1"),
            },
            &config,
        )
        .await
        .unwrap();
    assert_eq!(
        client
            .steer_root(
                &SteerInput {
                    text: "retry later",
                    media: &[],
                    client_message_id: Some("msg-2"),
                },
                &config,
            )
            .await,
        Err(AgentSessionError::Failed)
    );

    let requests = captured.await.unwrap();
    assert_eq!(requests.len(), 2);
    assert!(requests[0].0.starts_with("POST /SendUserCascadeMessage "));
    assert_eq!(requests[0].1["cascadeId"], ROOT);
    assert_eq!(requests[0].1["clientMessageId"], "msg-1");
    assert_eq!(requests[0].1["items"], json!([{"text": "adjust plan"}]));
    assert!(requests[0].1.get("media").is_none());
    assert_eq!(requests[0].1["cascadeConfig"], *config.as_value());
    assert_eq!(requests[1].1["clientMessageId"], "msg-2");
    assert_eq!(requests[1].1["cascadeConfig"], *config.as_value());
}

#[tokio::test]
async fn steer_root_forwards_inline_media_with_text_or_image_only() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let captured = tokio::spawn(async move {
        let mut bodies = Vec::new();
        for _ in 0..2 {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buffer = Vec::new();
            while !buffer.windows(4).any(|window| window == b"\r\n\r\n") {
                buffer.push(stream.read_u8().await.unwrap());
            }
            let head = String::from_utf8_lossy(&buffer).into_owned();
            let content_len = head
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse::<usize>().ok())?
                })
                .unwrap_or(0);
            let mut body = vec![0; content_len];
            stream.read_exact(&mut body).await.unwrap();
            bodies.push(serde_json::from_slice::<Value>(&body).unwrap());
            let reply = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
            stream.write_all(reply.as_bytes()).await.unwrap();
        }
        bodies
    });

    let client = Client {
        http: HttpClient::builder().no_proxy().build().unwrap(),
        origin: format!("http://127.0.0.1:{port}"),
        root: ROOT.to_owned(),
        initial_num_steps: None,
        _log: Arc::new(NamedTempFile::new().unwrap()),
    };
    let config = CascadeConfig::from_value(&json!({"plannerConfig":{}})).unwrap();
    let media = vec![SteerMedia {
        mime_type: "image/png".to_owned(),
        inline_data: "aGVsbG8=".to_owned(),
    }];
    assert!(!format!("{media:?}").contains("aGVsbG8="));

    client
        .steer_root(
            &SteerInput {
                text: "inspect screenshot",
                media: &media,
                client_message_id: Some("msg-rich"),
            },
            &config,
        )
        .await
        .unwrap();
    client
        .steer_root(
            &SteerInput {
                text: "   ",
                media: &media,
                client_message_id: Some("msg-img-only"),
            },
            &config,
        )
        .await
        .unwrap();

    let bodies = captured.await.unwrap();
    assert_eq!(bodies[0]["items"], json!([{"text": "inspect screenshot"}]));
    assert_eq!(
        bodies[0]["media"],
        json!([{"mimeType": "image/png", "inlineData": "aGVsbG8="}])
    );
    assert_eq!(bodies[1]["items"], json!([]));
    assert_eq!(
        bodies[1]["media"],
        json!([{"mimeType": "image/png", "inlineData": "aGVsbG8="}])
    );
}

#[test]
fn prepared_creates_missing_log_dir_only_when_agy_state_root_exists() {
    let empty = tempfile::tempdir().unwrap();
    assert_eq!(
        Prepared::new(empty.path()).unwrap_err(),
        AgentSessionError::Unavailable
    );
    assert!(!empty.path().join(".gemini").exists());

    let installed = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(installed.path().join(".gemini/antigravity-cli")).unwrap();
    let prepared = Prepared::new(installed.path()).unwrap();
    assert!(
        installed
            .path()
            .join(".gemini/antigravity-cli/log")
            .is_dir()
    );
    drop(prepared);
}

#[test]
fn cascade_config_rejects_empty_values_and_redacts_debug_output() {
    assert!(CascadeConfig::from_value(&Value::Null).is_none());
    assert!(CascadeConfig::from_value(&json!({})).is_none());
    assert!(CascadeConfig::from_value(&json!([])).is_none());
    let secret = "Bearer super-secret-mcp-token";
    let config = CascadeConfig::from_value(&json!({
        "plannerConfig": {"authorization": secret}
    }))
    .expect("non-empty object");
    let rendered = format!("{config:?}");
    assert!(!rendered.contains(secret));
    assert!(rendered.contains("redacted"));
}

#[test]
fn connect_error_detail_extracts_status_code_and_message_without_control_chars() {
    let body = br#"{"code":"unauthenticated","message":"unauthenticated:\nmissing CSRF token","extra":"ignored"}"#;
    assert_eq!(
        connect_error_detail(
            "GetConversationMetadata",
            reqwest::StatusCode::UNAUTHORIZED,
            body
        ),
        "GetConversationMetadata HTTP 401: unauthenticated (unauthenticated:missing CSRF token)"
    );
    assert_eq!(
        connect_error_detail(
            "GetConversationMetadata",
            reqwest::StatusCode::NOT_FOUND,
            b"not-json"
        ),
        "GetConversationMetadata HTTP 404"
    );
}

#[tokio::test]
async fn executor_metadatas_uses_paged_rpc_and_falls_back_only_when_unimplemented() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        let mut requests = Vec::new();
        let replies = [
            (
                "200 OK",
                json!({"executorMetadata":[{"executionId":"exec-2","cascadeConfig":{"mode":1}}]})
                    .to_string(),
            ),
            ("200 OK", "{}".to_owned()),
            ("404 Not Found", "404 page not found".to_owned()),
            (
                "200 OK",
                json!({"trajectory":{"executorMetadatas":[
                    {"executionId":"exec-0"},
                    {"executionId":"exec-1"}
                ]}})
                .to_string(),
            ),
            ("500 Internal Server Error", "{}".to_owned()),
        ];
        for (status, body) in replies {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buffer = Vec::new();
            while !buffer.windows(4).any(|window| window == b"\r\n\r\n") {
                buffer.push(stream.read_u8().await.unwrap());
            }
            let head = String::from_utf8_lossy(&buffer).into_owned();
            let content_len = head
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse::<usize>().ok())?
                })
                .unwrap_or(0);
            let mut req_body = vec![0; content_len];
            stream.read_exact(&mut req_body).await.unwrap();
            requests.push((head, serde_json::from_slice::<Value>(&req_body).unwrap()));
            let reply = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(reply.as_bytes()).await.unwrap();
        }
        requests
    });

    let client = Client {
        http: HttpClient::builder().no_proxy().build().unwrap(),
        origin: format!("http://127.0.0.1:{port}"),
        root: ROOT.to_owned(),
        initial_num_steps: None,
        _log: Arc::new(NamedTempFile::new().unwrap()),
    };

    let (paged, from_paged) = client.executor_metadatas(ROOT, 2).await.unwrap();
    assert!(from_paged);
    assert_eq!(paged.len(), 1);
    assert_eq!(paged[0]["executionId"], "exec-2");

    let (empty, from_paged) = client.executor_metadatas(ROOT, 0).await.unwrap();
    assert!(from_paged);
    assert_eq!(empty, Vec::<Value>::new());

    let (fallback, from_paged) = client.executor_metadatas(ROOT, 1).await.unwrap();
    assert!(!from_paged);
    assert_eq!(fallback.len(), 1);
    assert_eq!(fallback[0]["executionId"], "exec-1");

    assert_eq!(
        client.executor_metadatas(ROOT, 0).await,
        Err(AgentSessionError::Failed)
    );

    let requests = server.await.unwrap();
    assert!(
        requests[0]
            .0
            .contains("GetCascadeTrajectoryExecutorMetadatas")
    );
    assert_eq!(requests[0].1["executorMetadataOffset"], 2);
    assert!(requests[1].1.get("executorMetadataOffset").is_none());
    assert!(
        requests[2]
            .0
            .contains("GetCascadeTrajectoryExecutorMetadatas")
    );
    assert!(requests[3].0.contains("GetCascadeTrajectory"));
    assert!(
        requests[4]
            .0
            .contains("GetCascadeTrajectoryExecutorMetadatas")
    );
}

#[test]
fn prepared_new_creates_missing_log_subdirectory_under_existing_cli_state() {
    let directory = tempfile::tempdir().unwrap();
    assert_eq!(
        Prepared::new(directory.path()).unwrap_err(),
        AgentSessionError::Unavailable
    );
    std::fs::create_dir_all(directory.path().join(".gemini/antigravity-cli")).unwrap();
    let prepared = Prepared::new(directory.path()).unwrap();
    assert!(
        prepared
            .log
            .path()
            .starts_with(directory.path().join(".gemini/antigravity-cli/log"))
    );
}

#[tokio::test]
async fn bind_captures_initial_num_steps_from_conversation_metadata() {
    let directory = tempfile::tempdir().unwrap();
    let (port, server) = metadata_server(vec![
        (
            "200 OK",
            json!({"metadata":{"rootConversationId":ROOT}}).to_string(),
        ),
        (
            "200 OK",
            json!({"metadata":{"rootConversationId":ROOT},"numSteps":12}).to_string(),
        ),
    ])
    .await;
    let (first, _) = prepare_with_log(
        directory.path(),
        &format!("Language server listening on random port at {port} for HTTP\n"),
    );
    assert_eq!(first.bind(ROOT).await.unwrap().initial_num_steps, Some(0));

    let (second, _) = prepare_with_log(
        directory.path(),
        &format!("Language server listening on random port at {port} for HTTP\n"),
    );
    assert_eq!(second.bind(ROOT).await.unwrap().initial_num_steps, Some(12));
    server.await.unwrap();
}

#[tokio::test]
async fn try_steps_uses_step_offset_and_treats_unimplemented_as_none() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        let mut requests = Vec::new();
        let replies = [
            (
                "200 OK",
                json!({"steps":[{"type":"CORTEX_STEP_TYPE_USER_INPUT","userInput":{"userConfig":{"executorConfig":{"useCoreDirect":true}}}}]})
                    .to_string(),
            ),
            ("200 OK", "{}".to_owned()),
            ("404 Not Found", "404 page not found".to_owned()),
            ("500 Internal Server Error", "{}".to_owned()),
        ];
        for (status, body) in replies {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buffer = Vec::new();
            while !buffer.windows(4).any(|window| window == b"\r\n\r\n") {
                buffer.push(stream.read_u8().await.unwrap());
            }
            let head = String::from_utf8_lossy(&buffer).into_owned();
            let content_len = head
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse::<usize>().ok())?
                })
                .unwrap_or(0);
            let mut req_body = vec![0; content_len];
            stream.read_exact(&mut req_body).await.unwrap();
            requests.push((head, serde_json::from_slice::<Value>(&req_body).unwrap()));
            let reply = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(reply.as_bytes()).await.unwrap();
        }
        requests
    });

    let client = Client {
        http: HttpClient::builder().no_proxy().build().unwrap(),
        origin: format!("http://127.0.0.1:{port}"),
        root: ROOT.to_owned(),
        initial_num_steps: None,
        _log: Arc::new(NamedTempFile::new().unwrap()),
    };

    let paged = client.try_steps(ROOT, 4).await.unwrap().unwrap();
    assert_eq!(paged.len(), 1);
    assert_eq!(paged[0]["type"], "CORTEX_STEP_TYPE_USER_INPUT");
    assert_eq!(client.try_steps(ROOT, 0).await.unwrap(), Some(Vec::new()));
    assert_eq!(client.try_steps(ROOT, 4).await.unwrap(), None);
    assert_eq!(
        client.try_steps(ROOT, 0).await,
        Err(AgentSessionError::Failed)
    );

    let requests = server.await.unwrap();
    assert!(requests[0].0.contains("GetCascadeTrajectorySteps"));
    assert_eq!(requests[0].1["stepOffset"], 4);
    assert!(requests[1].1.get("stepOffset").is_none());
    assert!(requests[2].0.contains("GetCascadeTrajectorySteps"));
    assert!(requests[3].0.contains("GetCascadeTrajectorySteps"));
}
