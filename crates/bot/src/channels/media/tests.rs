use std::path::Path;

use domain::bot::{DeliveryStatus, Turn, TurnMessage, TurnMessageStatus, TurnStatus};
use domain::{BotTurnId, ConversationId};

use super::*;

mod input;

fn turn(text: &str) -> Turn {
    Turn {
        id: BotTurnId::generate(),
        conversation_id: ConversationId::generate(),
        message_id: "message".into(),
        sequence: 0,
        generation: 0,
        text: "input".into(),
        images: Vec::new(),
        reply_to: None,
        reply: Some(text.into()),
        messages: Vec::new(),
        pending_permissions: Vec::new(),
        status: TurnStatus::Completed,
        delivery: DeliveryStatus::Pending,
        error: None,
        created_at: "2026-11-20T00:00:00Z".into(),
        wake: None,
        silent: false,
        notification_cursor: None,
        bot_sequence: None,
        sender_type: None,
        passive: false,
        context: None,
    }
}

#[test]
fn splits_provider_images_without_losing_surrounding_markdown() {
    let parts = reply_parts(&turn("before ![chart](/images/chart.png) after"));
    assert_eq!(
        parts,
        vec![
            ReplyPart::Text("before ".into()),
            ReplyPart::Image {
                alt: "chart".into(),
                source: "/images/chart.png".into(),
            },
            ReplyPart::Text(" after".into()),
        ]
    );
}

#[test]
fn image_urls_may_use_markdown_angle_brackets() {
    assert_eq!(
        reply_parts(&turn("![chart](<https://example.com/chart.png>)")),
        vec![ReplyPart::Image {
            alt: "chart".into(),
            source: "https://example.com/chart.png".into(),
        }]
    );
}

#[test]
fn malformed_image_syntax_remains_text() {
    assert_eq!(
        reply_parts(&turn("![missing(/image.png")),
        vec![ReplyPart::Text("![missing(/image.png".into())]
    );
}

#[test]
fn local_sources_stay_inside_the_provider_image_directory() {
    assert!(local_path("/tmp/image.png").unwrap().is_absolute());
    assert!(mime_from_path(Path::new("image.jpg")).is_some());
    assert!(mime_from_path(Path::new("image.txt")).is_none());
}

#[test]
fn data_urls_are_decoded_with_a_supported_mime_type() {
    let image = decode_data_url("image/png;base64,aGVsbG8=").unwrap();
    assert_eq!(image.bytes, b"hello");
    assert_eq!(image.mime_type, "image/png");
    assert_eq!(image.file_name, "image.png");
    assert!(decode_data_url("text/plain;base64,aGVsbG8=").is_err());
}

#[test]
fn image_reply_prefers_distinct_streamed_messages() {
    let mut turn = turn("legacy");
    turn.messages = vec![TurnMessage {
        id: "answer".into(),
        text: "![Image](https://example.com/image.png)".into(),
        status: TurnMessageStatus::Completed,
    }];
    assert_eq!(
        reply_parts(&turn),
        vec![ReplyPart::Image {
            alt: "Image".into(),
            source: "https://example.com/image.png".into(),
        }]
    );
}

#[test]
fn image_data_rejects_empty_and_unsupported_content() {
    assert!(image_data(Vec::new(), Some("image/png"), "image".into()).is_err());
    assert!(image_data(b"x".to_vec(), None, "image".into()).is_err());
}

/// Serve one HTTP response whose body arrives in `chunks` without a declared length.
async fn chunked_server(chunks: Vec<Vec<u8>>) -> SocketAddr {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut request = Vec::new();
        let mut buffer = [0; 1024];
        while !request.windows(4).any(|window| window == b"\r\n\r\n") {
            let read = stream.read(&mut buffer).await.unwrap();
            if read == 0 {
                return;
            }
            request.extend_from_slice(&buffer[..read]);
        }
        let head =
            "HTTP/1.1 200 OK\r\ncontent-type: image/png\r\ntransfer-encoding: chunked\r\n\r\n";
        if stream.write_all(head.as_bytes()).await.is_err() {
            return;
        }
        for chunk in chunks {
            let frame = [
                format!("{:x}\r\n", chunk.len()).into_bytes(),
                chunk,
                b"\r\n".to_vec(),
            ]
            .concat();
            // The client stops reading once the body exceeds the limit.
            if stream.write_all(&frame).await.is_err() {
                return;
            }
        }
        let _ = stream.write_all(b"0\r\n\r\n").await;
    });
    address
}

async fn chunked_response(chunks: Vec<Vec<u8>>) -> Response {
    let address = chunked_server(chunks).await;
    Client::new()
        .get(format!("http://{address}/image.png"))
        .send()
        .await
        .unwrap()
}

#[test]
fn only_globally_routable_addresses_are_public() {
    for address in [
        "127.0.0.1",
        "10.1.2.3",
        "172.16.0.1",
        "192.168.1.1",
        "169.254.169.254",
        "100.64.0.1",
        "0.0.0.0",
        "255.255.255.255",
        "::1",
        "::",
        "fd00::1",
        "fe80::1",
        "::ffff:127.0.0.1",
        "::ffff:169.254.169.254",
        "64:ff9b::a9fe:a9fe",
        "2001:db8::1",
    ] {
        assert!(!is_public(address.parse().unwrap()), "{address}");
    }
    for address in ["93.184.216.34", "2606:4700::1111", "64:ff9b::5db8:d822"] {
        assert!(is_public(address.parse().unwrap()), "{address}");
    }
}

#[tokio::test]
async fn remote_images_from_local_addresses_are_refused() {
    let address = chunked_server(vec![b"png".to_vec()]).await;
    for host in ["127.0.0.1", "localhost"] {
        let source = format!("http://{host}:{}/image.png", address.port());
        assert_eq!(
            load_image(None, &source).await.unwrap_err(),
            ErrorCode::BotIo,
            "{source}"
        );
    }
}

#[tokio::test]
async fn chunked_bodies_stop_at_the_image_limit() {
    let small = chunked_response(vec![b"im".to_vec(), b"age".to_vec()]).await;
    assert_eq!(
        bounded_bytes(small, MAX_IMAGE_BYTES).await.unwrap(),
        b"image"
    );
    let chunk = vec![0; 1024 * 1024];
    let oversized = chunked_response(vec![chunk; 11]).await;
    assert_eq!(
        bounded_bytes(oversized, MAX_IMAGE_BYTES).await.unwrap_err(),
        ErrorCode::ResourceExhausted
    );
}

#[test]
fn oversized_data_urls_are_refused_before_decoding() {
    let data = "A".repeat(MAX_DATA_URL_BYTES + 4);
    assert!(decode_data_url(&format!("image/png;base64,{data}")).is_err());
}

#[tokio::test]
async fn oversized_local_images_are_refused() {
    let directory = tempfile::tempdir().unwrap();
    let small = directory.path().join("small.png");
    let large = directory.path().join("large.png");
    std::fs::write(&small, b"png").unwrap();
    std::fs::write(&large, vec![0; MAX_IMAGE_BYTES + 1]).unwrap();
    let image = load_image(Some(directory.path()), small.to_str().unwrap())
        .await
        .unwrap();
    assert_eq!(image.bytes, b"png");
    assert!(
        load_image(Some(directory.path()), large.to_str().unwrap())
            .await
            .is_err()
    );
}
