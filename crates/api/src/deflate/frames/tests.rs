use std::time::Duration;

use flate2::{Compress, Compression, FlushCompress};
use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncWriteExt, DuplexStream, duplex};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::error::{CapacityError, ProtocolError};
use tokio_tungstenite::tungstenite::protocol::{Role, WebSocketConfig};
use tokio_tungstenite::tungstenite::{Error, Message};

use super::super::test_support::{
    BINARY, CONTINUATION, FIN, PING, PONG, RSV1, TEXT, client_frame, client_header, deflate,
    inflate, read_frame, write_frame,
};
use super::Deflated;

const LIMIT: usize = 64 * 1024;

type Server = WebSocketStream<Deflated<DuplexStream>>;

/// tungstenite in the server role over a compressing socket, and the client's end of the wire.
async fn pair(pipe: usize) -> (Server, DuplexStream) {
    let (client, server) = duplex(pipe);
    let limits = WebSocketConfig::default()
        .max_message_size(Some(LIMIT))
        .max_frame_size(Some(LIMIT))
        .write_buffer_size(0);
    let server =
        WebSocketStream::from_raw_socket(Deflated::new(server, LIMIT), Role::Server, Some(limits))
            .await;
    (server, client)
}

async fn next(server: &mut Server) -> Result<Message, Error> {
    tokio::time::timeout(Duration::from_secs(3), server.next())
        .await
        .unwrap()
        .unwrap()
}

/// Text that deflate shrinks well but not to nothing.
fn prose(length: usize) -> String {
    (0..)
        .map(|line| {
            format!(
                "{{\"line\":{line},\"text\":\"the quick brown fox {}\"}}\n",
                line * 7919
            )
        })
        .flat_map(String::into_bytes)
        .take(length)
        .map(char::from)
        .collect()
}

/// Bytes deflate cannot shrink.
fn noise(length: usize) -> Vec<u8> {
    let mut state = 0x9e37_79b9_7f4a_7c15_u64;
    (0..length)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state.to_le_bytes()[0]
        })
        .collect()
}

#[tokio::test]
async fn compressed_client_messages_arrive_inflated() {
    let (mut server, mut client) = pair(LIMIT).await;
    let text = prose(20_000);
    let binary = noise(300);
    // Both frames in one write: each message is inflated as its own stream.
    let mut wire = client_frame(FIN | RSV1 | TEXT, &deflate(text.as_bytes()));
    wire.extend(client_frame(FIN | RSV1 | BINARY, &deflate(&binary)));
    client.write_all(&wire).await.unwrap();

    assert_eq!(next(&mut server).await.unwrap(), Message::Text(text.into()));
    assert_eq!(
        next(&mut server).await.unwrap(),
        Message::Binary(binary.into())
    );
}

#[tokio::test]
async fn compressed_fragments_survive_any_split_and_interleaved_control_frames() {
    let (mut server, mut client) = pair(LIMIT).await;
    let text = prose(40_000);
    let compressed = deflate(text.as_bytes());
    let (first, rest) = compressed.split_at(compressed.len() / 3);
    let (second, third) = rest.split_at(rest.len() / 2);
    let mut wire = client_frame(RSV1 | TEXT, first);
    wire.extend(client_frame(FIN | PING, b"mid"));
    wire.extend(client_frame(CONTINUATION, second));
    wire.extend(client_frame(CONTINUATION, &[]));
    wire.extend(client_frame(FIN | CONTINUATION, third));
    let writer = tokio::spawn(async move {
        // One byte at a time: headers, masks and deflate blocks all straddle reads.
        for byte in wire {
            client.write_all(&[byte]).await.unwrap();
        }
        client
    });

    assert_eq!(
        next(&mut server).await.unwrap(),
        Message::Ping(b"mid"[..].into())
    );
    assert_eq!(next(&mut server).await.unwrap(), Message::Text(text.into()));
    let mut client = writer.await.unwrap();
    server.flush().await.unwrap();
    assert_eq!(read_frame(&mut client).await, (FIN | PONG, b"mid".to_vec()));
}

#[tokio::test]
async fn uncompressed_and_empty_client_messages_are_accepted() {
    let (mut server, mut client) = pair(LIMIT).await;
    write_frame(&mut client, FIN | TEXT, b"plain").await;
    write_frame(&mut client, TEXT, b"in two ").await;
    write_frame(&mut client, FIN | CONTINUATION, b"frames").await;
    write_frame(&mut client, FIN | RSV1 | TEXT, &deflate(b"")).await;
    // RFC 7692 section 7.2.3.6: an empty message may also be the single octet 0x00.
    write_frame(&mut client, FIN | RSV1 | BINARY, &[0x00]).await;

    assert_eq!(
        next(&mut server).await.unwrap(),
        Message::Text("plain".into())
    );
    assert_eq!(
        next(&mut server).await.unwrap(),
        Message::Text("in two frames".into())
    );
    assert_eq!(next(&mut server).await.unwrap(), Message::Text("".into()));
    assert_eq!(
        next(&mut server).await.unwrap(),
        Message::Binary(Vec::new().into())
    );
}

#[tokio::test]
async fn a_final_deflate_block_inside_a_message_is_accepted() {
    let (mut server, mut client) = pair(LIMIT).await;
    let mut finished = Vec::with_capacity(64);
    Compress::new(Compression::default(), false)
        .compress_vec(b"Hello", &mut finished, FlushCompress::Finish)
        .unwrap();
    // RFC 7692 section 7.2.3.4: a BFINAL block is followed by an empty stored block's header.
    finished.push(0x00);
    write_frame(&mut client, FIN | RSV1 | TEXT, &finished).await;
    write_frame(&mut client, FIN | RSV1 | TEXT, &deflate(b"again")).await;

    assert_eq!(
        next(&mut server).await.unwrap(),
        Message::Text("Hello".into())
    );
    assert_eq!(
        next(&mut server).await.unwrap(),
        Message::Text("again".into())
    );
}

#[tokio::test]
async fn large_server_messages_leave_compressed_and_small_ones_as_they_are() {
    let (mut server, mut client) = pair(LIMIT).await;
    let first = prose(50_000);
    let second = prose(1024);
    let small = prose(1023);
    server
        .send(Message::Text(first.clone().into()))
        .await
        .unwrap();
    server
        .send(Message::Binary(second.clone().into_bytes().into()))
        .await
        .unwrap();
    server
        .send(Message::Text(small.clone().into()))
        .await
        .unwrap();
    server
        .send(Message::Ping(b"ping"[..].into()))
        .await
        .unwrap();

    let (opcode, payload) = read_frame(&mut client).await;
    assert_eq!(opcode, FIN | RSV1 | TEXT);
    assert!(
        payload.len() * 4 < first.len(),
        "{} of {}",
        payload.len(),
        first.len()
    );
    assert_eq!(inflate(&payload, LIMIT), first.as_bytes());
    // The second message does not depend on the first: no context takeover.
    let (opcode, payload) = read_frame(&mut client).await;
    assert_eq!(opcode, FIN | RSV1 | BINARY);
    assert!(payload.len() < second.len());
    assert_eq!(inflate(&payload, LIMIT), second.as_bytes());
    assert_eq!(
        read_frame(&mut client).await,
        (FIN | TEXT, small.into_bytes())
    );
    assert_eq!(
        read_frame(&mut client).await,
        (FIN | PING, b"ping".to_vec())
    );
}

#[tokio::test]
async fn server_messages_that_do_not_shrink_or_exceed_the_frame_limit_are_not_compressed() {
    let (mut server, mut client) = pair(LIMIT).await;
    // Long enough for the 64-bit length form of the header.
    let incompressible = noise(LIMIT);
    let oversized = prose(LIMIT + 1);
    let reader = tokio::spawn(async move {
        let frames = [read_frame(&mut client).await, read_frame(&mut client).await];
        (frames, read_frame(&mut client).await)
    });
    server
        .send(Message::Binary(incompressible.clone().into()))
        .await
        .unwrap();
    server
        .send(Message::Text(oversized.clone().into()))
        .await
        .unwrap();
    // A later message still compresses: the skipped ones left no state behind.
    server
        .send(Message::Text(prose(4096).into()))
        .await
        .unwrap();

    let ([first, second], third) = reader.await.unwrap();
    assert_eq!(first, (FIN | BINARY, incompressible));
    assert_eq!(second, (FIN | TEXT, oversized.into_bytes()));
    assert_eq!(third.0, FIN | RSV1 | TEXT);
    assert_eq!(inflate(&third.1, LIMIT), prose(4096).as_bytes());
}

#[tokio::test]
async fn a_slow_client_delays_a_compressed_write_without_losing_bytes() {
    // A pipe far smaller than the frame: the write parks until the client reads.
    let (mut server, mut client) = pair(256).await;
    let text = prose(LIMIT);
    let sender = {
        let message = Message::Text(text.clone().into());
        tokio::spawn(async move {
            server.send(message).await.unwrap();
            server
        })
    };

    let (opcode, payload) = read_frame(&mut client).await;
    assert_eq!(opcode, FIN | RSV1 | TEXT);
    assert_eq!(inflate(&payload, LIMIT), text.as_bytes());
    sender.await.unwrap();
}

#[tokio::test]
async fn an_inflated_message_over_the_limit_fails_like_an_uncompressed_one() {
    let (mut compressed, mut client) = pair(LIMIT).await;
    // About 100 bytes on the wire.
    write_frame(
        &mut client,
        FIN | RSV1 | TEXT,
        &deflate(&vec![b'a'; LIMIT + 1]),
    )
    .await;
    let (mut plain, mut client) = pair(2 * LIMIT).await;
    write_frame(&mut client, TEXT, &vec![b'a'; LIMIT]).await;
    write_frame(&mut client, FIN | CONTINUATION, b"a").await;

    for server in [&mut compressed, &mut plain] {
        let error = next(server).await.unwrap_err();
        assert!(
            matches!(
                error,
                Error::Capacity(CapacityError::MessageTooLong {
                    max_size: LIMIT,
                    ..
                })
            ),
            "{error:?}"
        );
    }
}

#[tokio::test]
async fn a_compressed_frame_over_the_frame_limit_fails_like_an_uncompressed_one() {
    for first in [FIN | RSV1 | TEXT, FIN | TEXT] {
        let (mut server, mut client) = pair(LIMIT).await;
        client
            .write_all(&client_header(first, LIMIT + 1))
            .await
            .unwrap();

        let error = next(&mut server).await.unwrap_err();
        assert!(
            matches!(
                error,
                Error::Capacity(CapacityError::MessageTooLong { size, max_size: LIMIT }) if size == LIMIT + 1
            ),
            "{error:?}"
        );
    }
}

#[tokio::test]
async fn invalid_compressed_frames_end_the_connection() {
    // Not a deflate stream: a stored block whose length check fails.
    let (mut server, mut client) = pair(LIMIT).await;
    write_frame(
        &mut client,
        FIN | RSV1 | TEXT,
        &[0x00, 0x05, 0x00, 0x00, 0x00, b'x'],
    )
    .await;
    assert!(matches!(next(&mut server).await, Err(Error::Io(error))
        if error.kind() == std::io::ErrorKind::InvalidData));

    // Only the first frame of a message carries RSV1.
    let (mut server, mut client) = pair(LIMIT).await;
    write_frame(&mut client, RSV1 | TEXT, &deflate(b"first")).await;
    write_frame(&mut client, FIN | RSV1 | CONTINUATION, b"second").await;
    assert!(matches!(
        next(&mut server).await,
        Err(Error::Protocol(ProtocolError::NonZeroReservedBits))
    ));

    // The other reserved bits mean nothing to this extension.
    let (mut server, mut client) = pair(LIMIT).await;
    write_frame(&mut client, FIN | RSV1 | 0x20 | TEXT, &deflate(b"reserved")).await;
    assert!(matches!(
        next(&mut server).await,
        Err(Error::Protocol(ProtocolError::NonZeroReservedBits))
    ));

    // Clients mask every frame, compressed or not.
    let (mut server, mut client) = pair(LIMIT).await;
    let mut unmasked = vec![FIN | RSV1 | TEXT, 5];
    unmasked.extend_from_slice(b"plain");
    client.write_all(&unmasked).await.unwrap();
    assert!(matches!(
        next(&mut server).await,
        Err(Error::Protocol(
            ProtocolError::UnmaskedFrameFromClient | ProtocolError::NonZeroReservedBits
        ))
    ));
}

#[tokio::test]
async fn the_wire_closing_mid_message_ends_the_stream() {
    let (mut server, mut client) = pair(LIMIT).await;
    let frame = client_frame(FIN | RSV1 | TEXT, &deflate(prose(4096).as_bytes()));
    client.write_all(&frame[..frame.len() / 2]).await.unwrap();
    drop(client);

    assert!(matches!(
        next(&mut server).await,
        Err(Error::Protocol(ProtocolError::ResetWithoutClosingHandshake))
    ));
}
