//! A permessage-deflate client speaking raw frames: tungstenite's client cannot.

use flate2::{Compress, Compression, Decompress, FlushCompress, FlushDecompress};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

pub(crate) const FIN: u8 = 0x80;
pub(crate) const RSV1: u8 = 0x40;
pub(crate) const CONTINUATION: u8 = 0x0;
pub(crate) const TEXT: u8 = 0x1;
pub(crate) const BINARY: u8 = 0x2;
pub(crate) const CLOSE: u8 = 0x8;
pub(crate) const PING: u8 = 0x9;
pub(crate) const PONG: u8 = 0xa;
const TAIL: [u8; 4] = [0x00, 0x00, 0xff, 0xff];
const MASK: [u8; 4] = [0x1b, 0xa7, 0x3c, 0xe2];
const MASKED: u8 = 0x80;
/// Payload length markers announcing a 16-bit and a 64-bit length.
const MEDIUM: u8 = 0x7e;
const LONG: u8 = 0x7f;

/// One masked client frame with the given first byte, declaring `length` payload bytes.
pub(crate) fn client_header(first: u8, length: usize) -> Vec<u8> {
    let mut frame = vec![first];
    if let Some(short) = u8::try_from(length).ok().filter(|short| *short < MEDIUM) {
        frame.push(MASKED | short);
    } else if let Ok(medium) = u16::try_from(length) {
        frame.push(MASKED | MEDIUM);
        frame.extend_from_slice(&medium.to_be_bytes());
    } else {
        frame.push(MASKED | LONG);
        frame.extend_from_slice(&u64::try_from(length).unwrap().to_be_bytes());
    }
    frame.extend_from_slice(&MASK);
    frame
}

/// One masked client frame.
pub(crate) fn client_frame(first: u8, payload: &[u8]) -> Vec<u8> {
    let mut frame = client_header(first, payload.len());
    frame.extend(
        payload
            .iter()
            .zip(MASK.iter().cycle())
            .map(|(byte, mask)| byte ^ mask),
    );
    frame
}

pub(crate) async fn write_frame(stream: &mut (impl AsyncWrite + Unpin), first: u8, payload: &[u8]) {
    stream
        .write_all(&client_frame(first, payload))
        .await
        .unwrap();
}

/// Reads one unmasked server frame: its first byte and payload.
pub(crate) async fn read_frame(stream: &mut (impl AsyncRead + Unpin)) -> (u8, Vec<u8>) {
    next_frame(stream)
        .await
        .expect("the server sent another frame")
}

/// Reads one unmasked server frame, or `None` once the server has closed the wire.
pub(crate) async fn next_frame(stream: &mut (impl AsyncRead + Unpin)) -> Option<(u8, Vec<u8>)> {
    let mut head = [0; 2];
    stream.read_exact(&mut head).await.ok()?;
    assert_eq!(head[1] & MASKED, 0, "server frames are not masked");
    let length = match head[1] {
        MEDIUM => usize::from(stream.read_u16().await.ok()?),
        LONG => usize::try_from(stream.read_u64().await.ok()?).unwrap(),
        short => usize::from(short),
    };
    let mut payload = vec![0; length];
    stream.read_exact(&mut payload).await.ok()?;
    Some((head[0], payload))
}

/// The payload of one compressed message: a sync-flushed raw deflate stream without its tail.
pub(crate) fn deflate(payload: &[u8]) -> Vec<u8> {
    let mut output = Vec::with_capacity(payload.len() + 64);
    Compress::new(Compression::default(), false)
        .compress_vec(payload, &mut output, FlushCompress::Sync)
        .unwrap();
    assert!(output.ends_with(&TAIL));
    output.truncate(output.len() - TAIL.len());
    output
}

/// The message a compressed payload carries, of at most `limit` bytes.
pub(crate) fn inflate(payload: &[u8], limit: usize) -> Vec<u8> {
    let mut output = Vec::with_capacity(limit);
    Decompress::new(false)
        .decompress_vec(
            &[payload, &TAIL[..]].concat(),
            &mut output,
            FlushDecompress::Sync,
        )
        .unwrap();
    output
}
