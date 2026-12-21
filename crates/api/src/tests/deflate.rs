use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::*;
use crate::deflate::test_support::{
    BINARY, CLOSE, FIN, PING, PONG, RSV1, TEXT, deflate, inflate, next_frame, read_frame,
    write_frame,
};
use crate::listener::LocalAddress;

const ORIGIN: &str = "http://localhost:8081";
/// A LAN client, as the daemon's listener reports it.
const REMOTE: &str = "192.0.2.7:50000";
const LOOPBACK: &str = "127.0.0.1:50000";
const OFFER: &str = "Sec-WebSocket-Extensions: permessage-deflate; client_max_window_bits\r\n";
const AGREED: &str = "sec-websocket-extensions: permessage-deflate; server_no_context_takeover; client_no_context_takeover\r\n";

/// A fixture whose connections all appear to come from `peer`.
async fn fixture(peer: &str) -> Fixture {
    let offline = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let api = Api::new(
        address,
        "stable".to_owned(),
        "instance".to_owned(),
        TOKEN.into(),
        testing::services(offline.path()),
    )
    .unwrap()
    .with_browser_origins(vec![ORIGIN.to_owned()])
    .unwrap();
    let shutdown = api.clone();
    let peer = ConnectInfo(LocalAddress(address, peer.parse().unwrap()));
    let router = api.router().layer(axum::Extension(peer));
    let task = tokio::spawn(async move {
        axum::serve(listener, router)
            .with_graceful_shutdown(async move { shutdown.wait_draining().await })
            .await
            .unwrap();
    });
    Fixture {
        api,
        address,
        task,
        root: Some(offline),
    }
}

/// Requests the upgrade by hand; returns the socket and the lower-cased response head.
async fn handshake(fixture: &Fixture, headers: &str) -> (TcpStream, String) {
    let mut socket = TcpStream::connect(fixture.address).await.unwrap();
    let request = format!(
        "GET /v1/ws HTTP/1.1\r\nHost: {}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\
         Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n{headers}\r\n",
        fixture.address
    );
    socket.write_all(request.as_bytes()).await.unwrap();
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        head.push(socket.read_u8().await.unwrap());
    }
    (
        socket,
        String::from_utf8(head).unwrap().to_ascii_lowercase(),
    )
}

fn bearer() -> String {
    format!("Sec-WebSocket-Version: 13\r\nAuthorization: Bearer {TOKEN}\r\n")
}

async fn frame(socket: &mut TcpStream) -> (u8, Vec<u8>) {
    tokio::time::timeout(Duration::from_secs(3), read_frame(socket))
        .await
        .unwrap()
}

#[tokio::test]
async fn a_remote_client_offering_deflate_exchanges_compressed_frames() {
    let fixture = fixture(REMOTE).await;
    let (mut socket, head) = handshake(&fixture, &format!("{}{OFFER}", bearer())).await;
    assert!(head.starts_with("http/1.1 101 "), "{head}");
    assert!(head.contains(AGREED), "{head}");
    // RFC 6455 section 1.3: the accept value of the sample key.
    assert!(
        head.contains("sec-websocket-accept: s3pplmbitxaq9kygzzhzrbk+xoo=\r\n"),
        "{head}"
    );
    assert!(!head.contains("sec-websocket-protocol"), "{head}");

    write_frame(
        &mut socket,
        FIN | RSV1 | TEXT,
        &deflate(hello().to_string().as_bytes()),
    )
    .await;
    let (first, payload) = frame(&mut socket).await;
    assert_eq!(first, FIN | RSV1 | TEXT);
    let inflated = inflate(&payload, model::server::MAX_MESSAGE_BYTES);
    assert!(
        payload.len() * 2 < inflated.len(),
        "{} of {}",
        payload.len(),
        inflated.len()
    );
    let info: Value = serde_json::from_slice(&inflated).unwrap();
    assert_eq!(info["type"], "server_info");

    // A small exchange stays uncompressed in both directions on the same connection.
    let ping = json!({"type":"request", "request_id":"r1", "method":"connection.ping", "params":{"nonce":"n"}});
    write_frame(&mut socket, FIN | TEXT, ping.to_string().as_bytes()).await;
    let (first, payload) = frame(&mut socket).await;
    assert_eq!(first, FIN | TEXT);
    let response: Value = serde_json::from_slice(&payload).unwrap();
    assert_eq!(response["request_id"], "r1");
    assert_eq!(response["result"]["nonce"], "n");
    fixture.stop().await;
}

#[tokio::test]
async fn a_browser_ticket_upgrade_negotiates_deflate_and_keeps_its_subprotocol() {
    let fixture = fixture(REMOTE).await;
    let ticket: Value = reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .post(fixture.url(crate::browser_auth::TICKET_PATH))
        .header("origin", ORIGIN)
        .bearer_auth(TOKEN)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let protocol = format!("ait.ticket.{}", ticket["ticket"].as_str().unwrap());
    let headers = format!(
        "Sec-WebSocket-Version: 13\r\nOrigin: {ORIGIN}\r\nSec-WebSocket-Protocol: {protocol}\r\n{OFFER}"
    );
    let (mut socket, head) = handshake(&fixture, &headers).await;
    assert!(head.starts_with("http/1.1 101 "), "{head}");
    assert!(head.contains(AGREED), "{head}");
    assert!(
        head.contains(&format!("sec-websocket-protocol: {protocol}\r\n")),
        "{head}"
    );

    write_frame(&mut socket, FIN | TEXT, hello().to_string().as_bytes()).await;
    let (first, payload) = frame(&mut socket).await;
    assert_eq!(first, FIN | RSV1 | TEXT);
    let info: Value =
        serde_json::from_slice(&inflate(&payload, model::server::MAX_MESSAGE_BYTES)).unwrap();
    assert_eq!(info["type"], "server_info");
    // The ticket was spent by the compressed upgrade exactly as by a plain one.
    let (_, head) = handshake(&fixture, &headers).await;
    assert!(head.starts_with("http/1.1 401 "), "{head}");
    fixture.stop().await;
}

#[tokio::test]
async fn deflate_is_not_negotiated_without_an_acceptable_offer_or_for_local_peers() {
    let remote = fixture(REMOTE).await;
    let loopback = fixture(LOOPBACK).await;
    // No peer address at all: the router is served without connection information.
    let unknown = Fixture::start().await;
    let declined = "Sec-WebSocket-Extensions: permessage-deflate; server_max_window_bits=9\r\n";
    for (fixture, extensions) in [
        (&remote, ""),
        (&remote, declined),
        (&loopback, OFFER),
        (&unknown, OFFER),
    ] {
        let (mut socket, head) = handshake(fixture, &format!("{}{extensions}", bearer())).await;
        assert!(head.starts_with("http/1.1 101 "), "{head}");
        assert!(!head.contains("sec-websocket-extensions"), "{head}");
        write_frame(&mut socket, FIN | TEXT, hello().to_string().as_bytes()).await;
        let (first, payload) = frame(&mut socket).await;
        assert_eq!(first, FIN | TEXT);
        let info: Value = serde_json::from_slice(&payload).unwrap();
        assert_eq!(info["type"], "server_info");
    }
    for fixture in [remote, loopback, unknown] {
        fixture.stop().await;
    }
}

#[tokio::test]
async fn an_offer_changes_no_rejection_of_the_upgrade() {
    let fixture = fixture(REMOTE).await;
    let version = "Sec-WebSocket-Version: 13\r\n";
    let authorization = format!("Authorization: Bearer {TOKEN}\r\n");
    for headers in [
        // No bearer, an unsupported version, and a guest header on a non-guest daemon.
        version.to_owned(),
        format!("Sec-WebSocket-Version: 8\r\n{authorization}"),
        authorization.clone(),
        format!("{version}{authorization}x-ait-guest: not-a-guest\r\n"),
    ] {
        let (_, plain) = handshake(&fixture, &headers).await;
        let (_, offered) = handshake(&fixture, &format!("{headers}{OFFER}")).await;
        let status = |head: &str| head.lines().next().unwrap().to_owned();
        assert_eq!(status(&offered), status(&plain), "{headers}");
        assert!(!status(&plain).contains(" 101 "), "{headers}");
        assert!(!offered.contains("sec-websocket-extensions"), "{headers}");
    }
    fixture.stop().await;
}

#[tokio::test]
async fn an_oversized_inflated_message_ends_a_compressed_connection() {
    let fixture = fixture(REMOTE).await;
    let (mut socket, _) = handshake(&fixture, &format!("{}{OFFER}", bearer())).await;
    write_frame(&mut socket, FIN | TEXT, hello().to_string().as_bytes()).await;
    assert_eq!(frame(&mut socket).await.0, FIN | RSV1 | TEXT);

    // Under 2 KiB on the wire, one byte over the message limit once inflated.
    let oversized = json!({"type":"event", "method":"x", "params":"a".repeat(model::server::MAX_MESSAGE_BYTES)});
    let compressed = deflate(oversized.to_string().as_bytes());
    assert!(compressed.len() < 2048);
    write_frame(&mut socket, FIN | RSV1 | TEXT, &compressed).await;

    // The server says goodbye and closes without answering the message.
    let ending = async {
        let mut frames = Vec::new();
        while let Some((first, _)) = next_frame(&mut socket).await {
            frames.push(first);
        }
        frames
    };
    let frames = tokio::time::timeout(Duration::from_secs(3), ending)
        .await
        .unwrap();
    assert_eq!(frames, [FIN | CLOSE]);
    fixture.stop().await;
}

#[tokio::test]
async fn compressed_chunks_pings_and_the_closing_handshake_work_on_a_compressed_connection() {
    let fixture = fixture(REMOTE).await;
    let (mut socket, _) = handshake(&fixture, &format!("{}{OFFER}", bearer())).await;
    write_frame(&mut socket, FIN | TEXT, hello().to_string().as_bytes()).await;
    assert_eq!(frame(&mut socket).await.0, FIN | RSV1 | TEXT);

    write_frame(&mut socket, FIN | PING, b"alive").await;
    assert_eq!(frame(&mut socket).await, (FIN | PONG, b"alive".to_vec()));

    // One chunk of the chunked-message protocol, as a compressed binary frame.
    let wire = json!({"type":"request", "request_id":"chunked", "method":"connection.ping", "params":{"nonce":"n"}, "padding":"x".repeat(200_000)}).to_string();
    let mut chunk = vec![0x30];
    chunk.extend_from_slice(&7_u32.to_be_bytes());
    chunk.extend_from_slice(&u32::try_from(wire.len()).unwrap().to_be_bytes());
    chunk.extend_from_slice(&0_u32.to_be_bytes());
    chunk.extend_from_slice(wire.as_bytes());
    write_frame(&mut socket, FIN | RSV1 | BINARY, &deflate(&chunk)).await;
    let (first, payload) = frame(&mut socket).await;
    assert_eq!(first, FIN | TEXT);
    let ack: Value = serde_json::from_slice(&payload).unwrap();
    assert_eq!(ack["method"], "connection.chunk.ack");
    assert_eq!(ack["params"]["offset"], wire.len());
    let reply: Value = serde_json::from_slice(&frame(&mut socket).await.1).unwrap();
    assert_eq!(reply["request_id"], "chunked");
    assert_eq!(reply["result"]["nonce"], "n");

    // The closing handshake ends the connection the way it does without compression.
    let (mut plain, _) = handshake(&fixture, &bearer()).await;
    write_frame(&mut plain, FIN | TEXT, hello().to_string().as_bytes()).await;
    assert_eq!(frame(&mut plain).await.0, FIN | TEXT);
    let mut endings = Vec::new();
    for socket in [&mut socket, &mut plain] {
        write_frame(socket, FIN | CLOSE, &1000_u16.to_be_bytes()).await;
        let ending = async {
            let mut frames = Vec::new();
            while let Some((first, _)) = next_frame(socket).await {
                frames.push(first);
            }
            frames
        };
        endings.push(
            tokio::time::timeout(Duration::from_secs(3), ending)
                .await
                .unwrap(),
        );
    }
    assert_eq!(endings[0], endings[1]);
    fixture.stop().await;
}
