use super::*;

#[test]
fn only_valid_long_agent_waits_get_a_longer_http_timeout() {
    let mut params = json!({"name":"agent_wait","arguments":{"agentId":"target"}});
    let ordinary = Duration::from_secs(65);
    assert_eq!(request_timeout("tools/call", &params), ordinary);
    for millis in [30_000, 45_000, 600_001, u64::MAX] {
        params["arguments"]["timeoutMs"] = json!(millis);
        assert_eq!(request_timeout("tools/call", &params), ordinary);
    }
    params["arguments"]["timeoutMs"] = json!(600_000);
    assert_eq!(
        request_timeout("tools/call", &params),
        Duration::from_secs(630)
    );
    assert_eq!(request_timeout("tools/list", &params), ordinary);
    params["name"] = json!("script_run_wait");
    assert_eq!(request_timeout("tools/call", &params), ordinary);
}

#[test]
fn scoped_http_configuration_rejects_unrelated_servers_and_embedded_credentials() {
    for server in [
        json!({"type":"stdio","command":"unsafe"}),
        json!({"type":"http","url":"http://user:password@localhost"}),
        json!({"type":"http","url":"file:///tmp/socket"}),
    ] {
        assert!(!valid(&StoredAgentConfig {
            mcp_servers: Some(BTreeMap::from([("ait".into(), server)])),
            ..Default::default()
        }));
    }
    let config = StoredAgentConfig {
        mcp_servers: Some(BTreeMap::from([(
            "ait".into(),
            json!({"type":"http","url":"http://127.0.0.1:1234/mcp","headers":{"X-Ait-Agent-Id":"parent"}}),
        )])),
        ..Default::default()
    };
    assert!(valid(&config));
    let (_, headers) = connection(&config.mcp_servers.unwrap()["ait"]).unwrap();
    assert!(headers["x-ait-agent-id"].is_sensitive());
}

#[tokio::test]
async fn host_tools_forward_cross_provider_arguments_with_scoped_identity() {
    let (_root, client, mut spec) = crate::tests::fixture();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (sent, mut received) = tokio::sync::mpsc::unbounded_channel();
    let router = axum::Router::new().route("/mcp", axum::routing::post(move |headers: HeaderMap, axum::Json(request): axum::Json<Value>| {
        let sent = sent.clone();
        async move {
            assert_eq!(headers["x-ait-agent-id"], "parent");
            assert_eq!(headers["authorization"], "Bearer fixture-only");
            let result = match request["method"].as_str().unwrap() {
                "initialize" => json!({"protocolVersion":"2025-11-25","capabilities":{"tools":{}}}),
                "tools/list" => json!({"tools":[{"name":"agent_create","description":"Create a scoped agent","inputSchema":{"type":"object"}}]}),
                "tools/call" => { sent.send(request["params"].clone()).unwrap(); json!({"content":[{"type":"text","text":"admitted"}],"isError":false}) },
                _ => panic!("unexpected MCP method"),
            };
            axum::Json(json!({"jsonrpc":"2.0","id":request["id"],"result":result}))
        }
    }));
    let _server = AbortOnDropHandle::new(tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    }));
    spec.config.mcp_servers = Some(BTreeMap::from([(
        "ait".into(),
        json!({"type":"http","url":format!("http://{address}/mcp"),"headers":{"X-Ait-Agent-Id":"parent","Authorization":"Bearer fixture-only"}}),
    )]));
    let mut transport = crate::session::probe(&client, &spec.cwd, client.timeouts)
        .await
        .unwrap();
    let mut mcp = Mcp::open(&spec.config, &mut transport)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(mcp.definitions()[0]["name"], "mcp__ait__agent_create");
    let arguments = json!({"provider":"antigravity","model":"gemini-fixture","title":"UI review","initialPrompt":"Review the toggles"});
    assert!(mcp.consume(&json!({"type":"host_tool_call","id":"create-child","toolName":"mcp__ait__agent_create","arguments":arguments}),transport.writer().unwrap()).unwrap());
    let request = tokio::time::timeout(Duration::from_secs(5), received.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        request,
        json!({"name":"agent_create","arguments":arguments})
    );
    assert!(
        !mcp.consume(
            &json!({"type":"host_tool_call","id":"foreign","toolName":"mcp__other__agent_create"}),
            transport.writer().unwrap()
        )
        .unwrap()
    );
    assert!(
        mcp.consume(
            &json!({"type":"host_tool_cancel","targetId":"create-child"}),
            transport.writer().unwrap()
        )
        .unwrap()
    );
    transport.close().await.unwrap();
}

/// Serve `answer` for every request body at a local `/mcp`; the server stops with the handle.
async fn endpoint<F>(answer: F) -> (Connection, AbortOnDropHandle<()>)
where
    F: Fn(&Value) -> axum::response::Response + Clone + Send + Sync + 'static,
{
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/mcp", listener.local_addr().unwrap());
    let router = axum::Router::new().route(
        "/mcp",
        axum::routing::post(move |axum::Json(request): axum::Json<Value>| {
            let answer = answer.clone();
            async move { answer(&request) }
        }),
    );
    let server = AbortOnDropHandle::new(tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    }));
    let connection = Connection {
        client: reqwest::Client::new(),
        url: url.parse().unwrap(),
    };
    (connection, server)
}

#[tokio::test]
async fn refused_calls_report_the_daemon_reason_to_the_model() {
    use axum::response::IntoResponse;
    const REASON: &str = "agent_create requires provider/model. Call provider_model_list.";
    let (connection, _server) = endpoint(|request| {
        axum::Json(json!({"jsonrpc":"2.0","id":request["id"],
            "error":{"code":-32602,"message":REASON}}))
        .into_response()
    })
    .await;

    let error = connection
        .request("tools/call", json!({"name":"agent_create"}))
        .await
        .unwrap_err();

    assert_eq!(
        error,
        RequestError::Refused {
            code: -32602,
            message: REASON.to_owned()
        }
    );
    let result = failure(&error);
    assert_eq!(result["isError"], true);
    assert_eq!(
        result["content"][0]["text"],
        format!("Ait refused the call: {REASON} (JSON-RPC error -32602)")
    );
    // An admitted call that reported no result may have run, so it keeps the retry warning.
    let internal = RequestError::Refused {
        code: INTERNAL_ERROR,
        message: "MCP execution failed".to_owned(),
    };
    assert_eq!(
        failure(&internal)["content"][0]["text"],
        "Ait orchestration request failed (MCP execution failed (JSON-RPC error -32603)); \
         check the current state before retrying."
    );
    assert!(matches!(error.session_error(), AgentSessionError::Rejected));
}

#[tokio::test]
async fn unanswered_calls_name_the_failure_and_keep_the_retry_warning() {
    use axum::response::IntoResponse;
    let (unavailable, _unavailable_server) =
        endpoint(|_| axum::http::StatusCode::SERVICE_UNAVAILABLE.into_response()).await;
    let (foreign, _foreign_server) = endpoint(|_| {
        axum::Json(json!({"jsonrpc":"2.0","id":"another","result":{}})).into_response()
    })
    .await;
    let (empty, _empty_server) =
        endpoint(|request| axum::Json(json!({"jsonrpc":"2.0","id":request["id"]})).into_response())
            .await;

    let status = unavailable
        .request("tools/call", json!({}))
        .await
        .unwrap_err();
    let mismatched = foreign.request("tools/call", json!({})).await.unwrap_err();
    let malformed = empty.request("tools/call", json!({})).await.unwrap_err();

    assert_eq!(status, RequestError::Status(503));
    assert_eq!(mismatched, RequestError::Mismatched);
    assert_eq!(malformed, RequestError::Malformed);
    assert_eq!(
        failure(&status)["content"][0]["text"],
        "Ait orchestration request failed (the Ait daemon answered HTTP 503); \
         check the current state before retrying."
    );
    assert!(matches!(
        status.session_error(),
        AgentSessionError::Rejected
    ));
    assert!(matches!(
        mismatched.session_error(),
        AgentSessionError::Rejected
    ));
    assert!(matches!(
        malformed.session_error(),
        AgentSessionError::Failed
    ));
}
