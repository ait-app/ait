//! Exercise the pinned Pi encoders and their response decoders against isolated custom endpoints.
use std::fmt::Write;

use axum::http::Uri;

use super::*;

async fn serve(router: Router) -> Result<String> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/gateway", listener.local_addr()?);
    tokio::spawn(async move {
        axum::serve(listener, router).await.expect("test server");
    });
    Ok(url)
}

async fn discovery(uri: Uri, headers: HeaderMap) -> Json<Value> {
    assert!(!headers.contains_key(header::AUTHORIZATION));
    assert!(!uri.to_string().contains("fixture-key"));
    if uri.path() == "/gateway/v1/models" {
        assert_eq!(headers["x-api-key"], "fixture-key");
        assert_eq!(headers["anthropic-version"], "2023-06-01");
        return Json(match uri.query() {
            None => json!({"data":[{"id":"claude-a"}],"last_id":"one","has_more":true}),
            Some("after_id=one") => json!({"data":[{"id":"claude-b"}],"has_more":false}),
            _ => panic!("unexpected Anthropic pagination"),
        });
    }
    assert_eq!(uri.path(), "/gateway/v1beta/models");
    assert_eq!(headers["x-goog-api-key"], "fixture-key");
    Json(match uri.query() {
        None => json!({"models":[
            {"name":"models/embed","supportedGenerationMethods":["embedContent"]},
            {"name":"models/../malformed"},
            {"name":"models/gemini-a","supportedGenerationMethods":["generateContent"],"inputTokenLimit":65536}
        ],"nextPageToken":"a+b"}),
        Some("pageToken=a%2Bb") => {
            json!({"models":[{"name":"models/gemini-a"},{"name":"models/gemini-b"}]})
        }
        _ => panic!("unexpected Gemini pagination"),
    })
}

#[tokio::test]
async fn discovers_native_catalogs_with_scoped_headers_and_pagination() -> Result<()> {
    let root = tempfile::tempdir()?;
    let store = Connections::new(root.path().join("config"));
    let url = serve(Router::new().fallback(get(discovery))).await?;
    for (api, path) in [
        ("anthropic-messages", "v1"),
        ("google-generative-ai", "v1beta"),
    ] {
        store
            .configure(json!({"type":"save","connection":{
                "name":api, "api":api, "baseUrl":format!("{url}/{path}/"), "apiKey":"fixture-key"
            }}))
            .await?;
    }
    let entries = store.configure(json!({"type":"list"})).await?;
    assert_eq!(entries[0]["models"], json!(["claude-a", "claude-b"]));
    assert_eq!(entries[1]["models"], json!(["gemini-a", "gemini-b"]));
    let models = store.catalog().await?;
    assert_eq!(models[2]["contextWindowMaxTokens"], 65536);
    assert!(!json!(entries).to_string().contains("fixture-key"));
    Ok(())
}

fn bedrock_reply() -> Response {
    // AWS EventStream messageStart / messageStop frames, including both CRC32 checksums.
    let bytes = b"\x00\x00\x00U\x00\x00\x001\xc4\x0f\x9f\xe8\x0d:message-type\x07\x00\x05event\x0b:event-type\x07\x00\x0cmessageStart{\x22role\x22:\x22assistant\x22},\x02\x01\xf8\
        \x00\x00\x00Y\x00\x00\x000v\xf8B\x7f\x0d:message-type\x07\x00\x05event\x0b:event-type\x07\x00\x0bmessageStop{\x22stopReason\x22:\x22end_turn\x22}\xefO\x02\xc7";
    (
        [(header::CONTENT_TYPE, "application/vnd.amazon.eventstream")],
        bytes.as_slice(),
    )
        .into_response()
}

async fn infer(uri: Uri, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let path = uri.path().strip_prefix("/gateway/").expect("saved prefix");
    let events = match path {
        "bedrock-converse-stream/model/shared/converse-stream" => {
            assert_eq!(
                headers[header::AUTHORIZATION],
                "Bearer bedrock-converse-stream-key"
            );
            return bedrock_reply();
        }
        "anthropic-messages/v1/messages" => {
            assert_eq!(headers["x-api-key"], "anthropic-messages-key");
            assert_eq!(body["model"], "shared");
            vec![
                json!({"type":"message_start","message":{"id":"test","model":"shared","usage":{}}}),
                json!({"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{}}),
                json!({"type":"message_stop"}),
            ]
        }
        "google-vertex/v1/publishers/google/models/shared:streamGenerateContent"
        | "google-generative-ai/models/shared:streamGenerateContent" => {
            let api = path.split('/').next().unwrap();
            assert_eq!(headers["x-goog-api-key"], format!("{api}-key"));
            assert_eq!(uri.query(), Some("alt=sse"));
            vec![
                json!({"candidates":[{"content":{"role":"model","parts":[{"text":"OK"}]},"finishReason":"STOP"}]}),
            ]
        }
        "azure-openai-responses/responses" | "openai-responses/responses" => {
            assert_eq!(body["model"], "shared");
            if path.starts_with("azure-") {
                assert_eq!(headers["api-key"], "azure-openai-responses-key");
                assert_eq!(uri.query(), Some("api-version=v1"));
            } else {
                assert_eq!(
                    headers[header::AUTHORIZATION],
                    "Bearer openai-responses-key"
                );
            }
            vec![
                json!({"type":"response.completed","response":{"id":"resp_1","status":"completed","output":[]}}),
            ]
        }
        "openai-completions/chat/completions" | "deepseek/chat/completions" => {
            let api = path.split('/').next().unwrap();
            assert_eq!(body["model"], "shared");
            if api == "deepseek" {
                assert_eq!(body["max_tokens"], 16);
            }
            assert_eq!(headers[header::AUTHORIZATION], format!("Bearer {api}-key"));
            vec![json!({"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]})]
        }
        _ => panic!("unexpected inference path"),
    };
    let mut text = String::new();
    for event in events {
        if let Some(kind) = event["type"].as_str() {
            writeln!(text, "event: {kind}").unwrap();
        }
        writeln!(text, "data: {event}\n").unwrap();
    }
    ([(header::CONTENT_TYPE, "text/event-stream")], text).into_response()
}

#[tokio::test]
async fn tests_all_enabled_transports_on_a_custom_base_url() -> Result<()> {
    let root = tempfile::tempdir()?;
    let store = Connections::new(root.path().join("config"));
    let url = serve(Router::new().fallback(axum::routing::post(infer))).await?;
    for api in [
        "openai-completions",
        "openai-responses",
        "deepseek",
        "anthropic-messages",
        "azure-openai-responses",
        "google-generative-ai",
        "google-vertex",
        "bedrock-converse-stream",
    ] {
        let action = json!({"type":"test","connection":{
            "name":api,"api":api,"baseUrl":format!("{url}/{api}/"),"apiKey":format!("{api}-key"),"model":"shared"
        }});
        assert_eq!(store.configure(action).await, Ok(Vec::new()), "{api}");
    }
    assert!(!store.path.exists());
    Ok(())
}

#[tokio::test]
async fn rejects_unknown_transports_and_invalid_cloud_parameters() -> Result<()> {
    let root = tempfile::tempdir()?;
    let store = Connections::new(root.path().join("config"));
    for (api, key, id) in [
        ("other", "fixture", "test"),
        ("google-vertex", "gcp-vertex-credentials", "test"),
        ("google-vertex", "<placeholder>", "test"),
        ("google-generative-ai", "fixture", "../secret"),
    ] {
        let action = json!({"type":"save","connection":{
            "name":"test","api":api,"baseUrl":"https://example.org","apiKey":key,"model":id
        }});
        assert_eq!(store.configure(action).await, Err(Error::Rejected));
    }
    assert!(!store.path.exists());
    Ok(())
}
