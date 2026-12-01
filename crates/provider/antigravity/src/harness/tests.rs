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
    assert_eq!(stream.next().await.unwrap()["update"]["status"], "running");
    assert_eq!(stream.next().await.unwrap()["update"]["fullyIdle"], true);
    assert!(stream.next().await.is_err());
}

#[tokio::test]
async fn stream_rejects_truncation_end_frames_and_oversized_envelopes() {
    for bytes in [
        vec![0, 0, 0, 0, 3, b'{'],
        vec![2, 0, 0, 0, 2, b'{', b'}'],
        vec![0, 1, 0, 0, 1],
    ] {
        let mut stream = stream::Events::new(response(bytes).await).unwrap();
        assert!(stream.next().await.is_err());
    }
}

#[tokio::test]
async fn unsupported_versions_never_bind_a_private_endpoint() {
    let directory = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(directory.path().join(".gemini/antigravity-cli/log")).unwrap();
    let prepared = Prepared::new(directory.path()).unwrap();
    let path = prepared.log.path().to_owned();
    assert_eq!(
        prepared
            .bind(
                "55b9978a-459f-49b9-ae94-eb51bf4464d4",
                "99.0.0",
                std::path::Path::new("unused")
            )
            .await
            .unwrap_err(),
        AgentSessionError::Unavailable
    );
    assert!(!path.exists());
}
