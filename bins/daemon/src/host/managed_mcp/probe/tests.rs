use std::convert::Infallible;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use axum::body::Body;
use axum::response::{IntoResponse, Redirect};
use axum::routing::post;
use axum::{Json, Router};
use futures_util::{StreamExt, stream};
use tokio::net::TcpListener;

use super::*;

#[cfg(unix)]
#[tokio::test]
async fn stdio_runs_like_a_session_counts_tools_and_ignores_notifications() {
    let home = std::env::var("HOME").expect("tests run with a home directory");
    let script = r#"
        set -eu
        test "$HOME" = "$EXPECTED_HOME"
        test ! . -ef "$HOME"
        test "$MODE" = "test"
        read -r line
        case "$line" in *'"initialize"'*) ;; *) exit 1;; esac
        echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-11-25"}}'
        read -r line
        case "$line" in *'"notifications/initialized"'*) ;; *) exit 2;; esac
        read -r line
        case "$line" in *'"tools/list"'*) ;; *) exit 3;; esac
        echo '{"jsonrpc":"2.0","method":"notifications/message"}'
        echo '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"one"},{"name":"two"}]}}'
    "#;
    assert_eq!(
        test(&json!({
            "type":"stdio","command":"/bin/sh","args":["-c",script],
            "env":{"MODE":"test","EXPECTED_HOME":home}
        }))
        .await,
        Ok(2)
    );
}

#[cfg(unix)]
#[tokio::test]
async fn stdio_errors_and_output_are_never_forwarded() {
    let script = r#"read -r line
        echo 'private log' >&2
        echo '{"jsonrpc":"2.0","id":1,"error":{"message":"private message"}}'
    "#;
    let result = test(&json!({"type":"stdio","command":"/bin/sh","args":["-c",script]})).await;
    assert_eq!(result, Err("MCP server rejected the request"));
}

async fn local_server(router: Router) -> (String, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    (url, server)
}

async fn endpoint(headers: HeaderMap, Json(request): Json<Value>) -> axum::response::Response {
    assert_eq!(headers["x-mode"], "test");
    assert_eq!(headers[ACCEPT], "application/json, text/event-stream");
    if request["method"] == "initialize" {
        return (
            [(SESSION, "example")],
            Json(json!({
                "jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18"}
            })),
        )
            .into_response();
    }
    assert_eq!(headers[SESSION], "example");
    assert_eq!(headers[VERSION], "2025-06-18");
    if request["method"] == "notifications/initialized" {
        return StatusCode::ACCEPTED.into_response();
    }
    assert_eq!(request["method"], "tools/list");
    if request["params"]["cursor"] == "next" {
        return Json(json!({
            "jsonrpc":"2.0","id":3,"result":{"tools":[{"name":"next"}]}
        }))
        .into_response();
    }
    let parts = [
        ": keep-alive\r\n\r\nevent: message\r\ndata: {\"jsonrpc\":\"2.0\",",
        "\"method\":\"notifications/message\"}\r\n\r\n",
        "data: {\"jsonrpc\":\"2.0\",\"id\":2,\ndata: \"result\":{",
        "\"tools\":[{\"name\":\"first\"}],\"nextCursor\":\"next\"}}\n\n",
    ];
    // A server can keep the event stream open after delivering a matching response.
    let stream = stream::iter(parts)
        .map(Ok::<_, Infallible>)
        .chain(stream::pending());
    (
        [(CONTENT_TYPE, "text/event-stream; charset=utf-8")],
        Body::from_stream(stream),
    )
        .into_response()
}

#[tokio::test]
async fn http_negotiates_session_version_reads_live_events_and_follows_pages() {
    let closed = Arc::new(AtomicBool::new(false));
    let flag = closed.clone();
    let router = Router::new().route(
        "/",
        post(endpoint).delete(async move |headers: HeaderMap| {
            assert_eq!(headers[SESSION], "example");
            flag.store(true, Ordering::Release);
            StatusCode::NO_CONTENT
        }),
    );
    let (url, server) = local_server(router).await;
    let result = test(&json!({"type":"http","url":url,"headers":{"X-Mode":"test"}})).await;
    server.abort();
    assert_eq!(result, Ok(2));
    assert!(closed.load(Ordering::Acquire));
}

#[tokio::test]
async fn http_bounds_size_and_rejects_redirects_without_leaking_errors() {
    let router = Router::new()
        .route("/", post(|| async { Redirect::temporary("/other") }))
        .route(
            "/other",
            post(|| async { (StatusCode::UNAUTHORIZED, "private") }),
        )
        .route("/large", post(|| async { vec![b'a'; MAX_BYTES + 1] }));
    let (url, server) = local_server(router).await;
    let probe = async |path: &str| {
        test(&json!({
            "type":"http","url":format!("{url}{path}")
        }))
        .await
    };
    assert_eq!(probe("/").await, Err("MCP endpoint returned an HTTP error"));
    assert_eq!(probe("/other").await, Err("MCP authorization failed"));
    assert_eq!(probe("/large").await, Err(LIMIT));
    server.abort();
}

#[test]
fn rejects_protocol_spoofing_and_invalid_transport_headers() {
    assert_eq!(
        decode(br#"{"jsonrpc":"2.0","id":3,"result":{}}"#, &json!(2)),
        Err(INVALID)
    );
    assert!(decode(br#"{"jsonrpc":"2.0","id":1,"result":{}}"#, &json!(1)).is_err());
    assert!(headers(&json!({"headers":{"MCP-Session-ID":"foreign"}})).is_err());
}
