//! Feature `deflate` on the serve link: negotiation, compression in both
//! directions, refusal of bad streams, and unchanged bytes without it.

use crate::hub::deflate::{Payload, inflate};
use crate::test_support::Accepted;

use super::*;

/// `hello.f` of a main link whose center declared `deflate`, and the `welcome.f` enabling it.
const OFFER: [&str; 4] = ["lease", "credit", "download", "deflate"];

/// The shared decompression vector (contract section 7): 83 bytes of raw DEFLATE.
const VECTOR: [u8; 83] = [
    0xed, 0xc8, 0xc1, 0x0d, 0x80, 0x20, 0x10, 0x44, 0xd1, 0x56, 0xc8, 0x9c, 0xad, 0x80, 0x66, 0x0c,
    0xca, 0x1a, 0x49, 0x88, 0x20, 0xbb, 0x18, 0x0d, 0xa1, 0x77, 0x89, 0x15, 0x58, 0xc0, 0x9e, 0x66,
    0xde, 0x6f, 0x90, 0x27, 0x13, 0x2c, 0x0a, 0x71, 0x4e, 0x07, 0x13, 0xa6, 0x71, 0xcf, 0x4a, 0x2c,
    0x73, 0xf0, 0xa3, 0x5f, 0xb4, 0x4a, 0x2a, 0x5f, 0xe5, 0x1a, 0x05, 0xb6, 0x41, 0xe8, 0x1e, 0x0b,
    0x17, 0xc4, 0xec, 0x75, 0x31, 0x9e, 0xb6, 0xe8, 0x84, 0x8c, 0x5a, 0xad, 0x56, 0xab, 0xd5, 0x7f,
    0x8c, 0xde, 0x5f,
];

/// The 1662-byte plain text of [`VECTOR`].
fn vector_text() -> Bytes {
    let mut text = br#"{"type":"response","request_id":"vector","result":{"text":""#.to_vec();
    for _ in 0..100 {
        text.extend_from_slice(b"ait hub deflate ");
    }
    text.extend_from_slice(br#""}}"#);
    text.into()
}

/// `length` bytes of JSON-like text that compresses well.
fn compressible(length: usize) -> Bytes {
    let pattern = br#"{"path":"src/lib.rs","status":"modified"},"#;
    pattern.iter().copied().cycle().take(length).collect()
}

/// `length` bytes that do not compress (xorshift).
fn noise(length: usize) -> Bytes {
    let mut state = 0x2545_f491_4f6c_dd1d_u64;
    (0..length)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state.to_le_bytes()[0]
        })
        .collect()
}

/// An online main link whose center declared `deflate`.
struct Linked {
    _relay: crate::Connector,
    hub: Connector,
    center: TcpListener,
    socket: Center,
    local: Connections,
    link: Uuid,
}

/// Bring a link online; its welcome enables `deflate` when `enabled`.
async fn linked(enabled: bool) -> Linked {
    let mut features = declared(&DECLARED);
    features.push("deflate".to_owned());
    let local = "127.0.0.1:9".parse().expect("local address");
    let (relay, hub, center, connections) = serving(local, features, None).await;
    let (mut socket, _) = accept(&center).await;
    assert_eq!(
        next(&mut socket).await.0,
        json!({"t":"hello","v":1,"resume":null,"f":OFFER})
    );
    let link = Uuid::new_v4();
    let mut header = welcome(link, false, 0);
    if enabled {
        header["f"] = json!(OFFER);
    }
    socket.send(frame(&header, b"")).await.expect("welcome");
    next_status(&hub, |status| status.online).await;
    Linked {
        _relay: relay,
        hub,
        center,
        socket,
        local: connections,
        link,
    }
}

/// An RPC `open` with the opener's window `w`, declaring `za` when `inflates`.
fn rpc_open(seq: u64, s: Uuid, w: u32, inflates: bool) -> Message {
    let mut header = json!({"t":"open","seq":seq,"s":s,"from":Uuid::new_v4(),"w":w});
    if inflates {
        header["za"] = json!(true);
    }
    frame(&header, HELLO.as_bytes())
}

fn deflated_msg(seq: u64, s: Uuid, payload: &[u8]) -> Message {
    frame(
        &json!({"t":"msg","seq":seq,"s":s,"pt":"text","z":true}),
        payload,
    )
}

impl Linked {
    /// Open a session, let the API answer the hello with `info`, and return
    /// the API's end with the accept frame.
    async fn start(&mut self, open: Message, info: Bytes) -> (Accepted, (Value, Vec<u8>)) {
        self.socket.send(open).await.expect("open");
        let mut api = self.local.recv().await.expect("session connects");
        api.next().await.expect("hello");
        api.replies.send(Frame::Text(info)).await.expect("accept");
        let accept = next(&mut self.socket).await;
        (api, accept)
    }
}

/// Next non-ack frame from the Host, as sent.
async fn next_raw(center: &mut Center) -> Bytes {
    loop {
        let message = timeout(Duration::from_secs(3), center.next())
            .await
            .expect("frame in time")
            .expect("open")
            .expect("healthy");
        let Message::Binary(bytes) = message else {
            continue;
        };
        let length = usize::from(u16::from_be_bytes([bytes[0], bytes[1]]));
        let header: Value = serde_json::from_slice(&bytes[2..2 + length]).expect("header");
        if header["t"] != "ack" {
            return bytes;
        }
    }
}

#[tokio::test]
async fn negotiated_sessions_answer_za_and_compress_large_payloads() {
    let mut linked = linked(true).await;
    let s = Uuid::new_v4();
    let info = compressible(4096);
    // The opener's 64 KiB window is charged compressed lengths.
    let (api, (header, payload)) = linked
        .start(rpc_open(1, s, 65_536, true), info.clone())
        .await;
    assert_eq!(
        header,
        json!({"t":"accept","seq":1,"s":s,"w":credit::WINDOW,"za":true,"z":true})
    );
    assert!(payload.len() < info.len());
    assert_eq!(inflate(&payload, wire::MAX_PAYLOAD), Some(info));

    let large = compressible(256 * 1024);
    for (seq, reply) in [
        (2, Frame::Text(Bytes::from_static(b"{}"))),
        (3, Frame::Text(compressible(1023))),
        (4, Frame::Binary(noise(4096))),
        (5, Frame::Text(large.clone())),
    ] {
        let (kind, body) = reply.clone().into_parts();
        api.replies.send(reply).await.expect("reply");
        let (header, payload) = next(&mut linked.socket).await;
        let pt = json!(kind);
        if seq == 5 {
            assert_eq!(header, json!({"t":"msg","seq":seq,"s":s,"pt":pt,"z":true}));
            assert!(payload.len() < 65_536, "{}", payload.len());
            assert_eq!(inflate(&payload, wire::MAX_PAYLOAD), Some(large.clone()));
        } else {
            assert_eq!(header, json!({"t":"msg","seq":seq,"s":s,"pt":pt}));
            assert_eq!(payload, body.to_vec());
        }
    }
    linked.hub.stop().await;
}

#[tokio::test]
async fn compressed_messages_are_inflated_and_credited_by_their_wire_length() {
    let mut linked = linked(true).await;
    let s = Uuid::new_v4();
    let (mut api, (accept, payload)) = linked
        .start(rpc_open(1, s, 1_048_576, true), "server info".into())
        .await;
    // A small accept is not compressed, but still declares `za`.
    assert_eq!(
        accept,
        json!({"t":"accept","seq":1,"s":s,"w":credit::WINDOW,"za":true})
    );
    assert_eq!(payload, b"server info");

    linked
        .socket
        .send(deflated_msg(2, s, &VECTOR))
        .await
        .expect("vector");
    let text = vector_text();
    assert_eq!(text.len(), 1662);
    assert_eq!(api.next().await, Some(Frame::Text(text)));
    assert_eq!(
        next(&mut linked.socket).await,
        (json!({"t":"credit","s":s,"c":VECTOR.len()}), Vec::new())
    );

    linked
        .socket
        .send(frame(
            &json!({"t":"msg","seq":3,"s":s,"pt":"binary"}),
            &[1, 2, 3],
        ))
        .await
        .expect("plain");
    assert_eq!(api.next().await, Some(Frame::Binary(vec![1, 2, 3].into())));
    assert_eq!(
        next(&mut linked.socket).await,
        (json!({"t":"credit","s":s,"c":VECTOR.len() + 3}), Vec::new())
    );
    linked.hub.stop().await;
}

#[tokio::test]
async fn bad_compressed_messages_close_only_their_session() {
    let mut linked = linked(true).await;
    let healthy = Uuid::new_v4();
    let (mut api, _) = linked
        .start(rpc_open(1, healthy, 1_048_576, true), "server info".into())
        .await;
    let oversized = Payload::pack(compressible(wire::MAX_PAYLOAD + 1), true);
    assert!(oversized.deflated);
    let mut trailing = VECTOR.to_vec();
    trailing.push(0);
    let cases: [(&str, bool, Vec<u8>); 5] = [
        ("truncated", true, VECTOR[..40].to_vec()),
        // BTYPE 11 is reserved.
        ("corrupt", true, vec![0x07, 0, 0, 0]),
        ("trailing", true, trailing),
        ("oversized", true, oversized.bytes.to_vec()),
        ("never negotiated", false, VECTOR.to_vec()),
    ];
    let mut held = Vec::new();
    let mut seq = 2;
    for (case, inflates, payload) in cases {
        let s = Uuid::new_v4();
        let (api, _) = linked
            .start(rpc_open(seq, s, 1_048_576, inflates), "server info".into())
            .await;
        held.push(api);
        linked
            .socket
            .send(deflated_msg(seq + 1, s, &payload))
            .await
            .expect("msg");
        seq += 2;
        let (header, _) = next(&mut linked.socket).await;
        assert_eq!(header["t"], "close", "{case}");
        assert_eq!(header["s"], json!(s), "{case}");
        assert_eq!(header["code"], "invalid_message", "{case}");
    }

    // Before its accept declared `za`, a session takes no compressed message.
    let pending = Uuid::new_v4();
    linked
        .socket
        .send(rpc_open(seq, pending, 1_048_576, true))
        .await
        .expect("open");
    let mut silent = linked.local.recv().await.expect("session connects");
    silent.next().await.expect("hello");
    linked
        .socket
        .send(deflated_msg(seq + 1, pending, &VECTOR))
        .await
        .expect("early msg");
    let (header, _) = next(&mut linked.socket).await;
    assert_eq!(header["s"], json!(pending));
    assert_eq!(header["code"], "invalid_message");

    // The link and its other sessions carry on.
    linked
        .socket
        .send(deflated_msg(seq + 2, healthy, &VECTOR))
        .await
        .expect("healthy msg");
    assert_eq!(api.next().await, Some(Frame::Text(vector_text())));
    assert!(linked.hub.status().await.online);
    linked.hub.stop().await;
}

#[tokio::test]
async fn without_negotiation_sessions_send_the_same_bytes_as_before() {
    let large = compressible(64 * 1024);
    // The center did not enable `deflate`, or the opener did not offer `za`.
    for (enabled, inflates) in [(false, true), (true, false)] {
        let mut linked = linked(enabled).await;
        let s = Uuid::new_v4();
        let (mut api, accept) = linked
            .start(rpc_open(1, s, 1_048_576, inflates), large.clone())
            .await;
        assert_eq!(
            accept,
            (
                json!({"t":"accept","seq":1,"s":s,"w":credit::WINDOW}),
                large.to_vec()
            )
        );
        api.replies
            .send(Frame::Text(large.clone()))
            .await
            .expect("reply");
        assert_eq!(
            next(&mut linked.socket).await,
            (json!({"t":"msg","seq":2,"s":s,"pt":"text"}), large.to_vec())
        );
        // Plain messages still arrive; a compressed one is refused.
        linked
            .socket
            .send(frame(
                &json!({"t":"msg","seq":2,"s":s,"pt":"text"}),
                b"plain",
            ))
            .await
            .expect("plain");
        assert_eq!(api.next().await, Some(Frame::Text("plain".into())));
        assert_eq!(next(&mut linked.socket).await.0["t"], "credit");
        linked
            .socket
            .send(deflated_msg(3, s, &VECTOR))
            .await
            .expect("deflated");
        assert_eq!(
            next(&mut linked.socket).await,
            (
                json!({"t":"close","seq":3,"s":s,"code":"invalid_message"}),
                Vec::new()
            )
        );
        linked.hub.stop().await;
    }
}

#[tokio::test]
async fn center_sessions_are_never_compressed() {
    let mut linked = linked(true).await;
    let s = Uuid::new_v4();
    let large = compressible(64 * 1024);
    let open = frame(
        &json!({"t":"open","seq":1,"s":s,"from":Uuid::new_v4(),"w":1_048_576,"za":true,
            "service":{"kind":"automation"}}),
        HELLO.as_bytes(),
    );
    let (api, accept) = linked.start(open, large.clone()).await;
    assert!(api.automation);
    assert_eq!(
        accept,
        (
            json!({"t":"accept","seq":1,"s":s,"w":credit::WINDOW}),
            large.to_vec()
        )
    );
    linked.hub.stop().await;
}

#[tokio::test]
async fn compressed_frames_replay_unchanged_and_sessions_keep_deflate_across_a_resume() {
    let mut linked = linked(true).await;
    let s = Uuid::new_v4();
    linked
        .socket
        .send(rpc_open(1, s, 1_048_576, true))
        .await
        .expect("open");
    let mut api = linked.local.recv().await.expect("session connects");
    api.next().await.expect("hello");
    for reply in [compressible(8192), compressible(16 * 1024)] {
        api.replies.send(Frame::Text(reply)).await.expect("reply");
    }
    let sent = [
        next_raw(&mut linked.socket).await,
        next_raw(&mut linked.socket).await,
    ];
    for (frame, kind) in sent.iter().zip(["accept", "msg"]) {
        let length = usize::from(u16::from_be_bytes([frame[0], frame[1]]));
        let header: Value = serde_json::from_slice(&frame[2..2 + length]).expect("header");
        assert_eq!((&header["t"], &header["z"]), (&json!(kind), &json!(true)));
    }

    drop(linked.socket);
    let (mut socket, _) = accept(&linked.center).await;
    next(&mut socket).await;
    let mut header = welcome(linked.link, true, 0);
    header["f"] = json!(OFFER);
    socket.send(frame(&header, b"")).await.expect("resume");
    // Replayed byte for byte, still marked `z`.
    for frame in sent {
        assert_eq!(next_raw(&mut socket).await, frame);
    }

    let large = compressible(32 * 1024);
    api.replies
        .send(Frame::Text(large.clone()))
        .await
        .expect("reply");
    let (header, payload) = next(&mut socket).await;
    assert_eq!(
        header,
        json!({"t":"msg","seq":3,"s":s,"pt":"text","z":true})
    );
    assert_eq!(inflate(&payload, wire::MAX_PAYLOAD), Some(large));
    socket
        .send(deflated_msg(2, s, &VECTOR))
        .await
        .expect("vector");
    assert_eq!(api.next().await, Some(Frame::Text(vector_text())));
    linked.hub.stop().await;
}
