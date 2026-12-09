//! Session payload compression (`ait-hub-v1` feature `deflate`).
//!
//! On an `rpc` session whose opener can inflate (`open.za`), each `accept` and
//! `msg` payload of at least [`MIN_DEFLATE`] bytes is sent as one raw DEFLATE
//! stream (RFC 1951) marked `z`, when that is strictly smaller. Every frame is
//! compressed on its own, so replay, deduplication and loss never affect
//! another frame. The center forwards these payloads untouched.

use flate2::{Compress, Compression, Decompress, FlushCompress, FlushDecompress, Status};
use tokio_tungstenite::tungstenite::Bytes;

/// Smallest payload worth compressing; the same as the direct path (ADR-1002).
const MIN_DEFLATE: usize = 1024;
/// Within about a point of the default level's ratio on JSON, at under half its CPU time.
const LEVEL: u32 = 3;
/// First inflate buffer when the stream is small; it doubles up to the limit.
const INFLATE_START: usize = 16 * 1024;

/// A session payload as it goes on the wire.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Payload {
    /// The bytes the frame carries; they count against the peer's window.
    pub(super) bytes: Bytes,
    /// `bytes` is a raw DEFLATE stream of the original payload (`z`).
    pub(super) deflated: bool,
}

impl From<Bytes> for Payload {
    /// The payload sent as it is.
    fn from(bytes: Bytes) -> Self {
        Self {
            bytes,
            deflated: false,
        }
    }
}

impl Payload {
    /// Frame `body`, compressed when `deflate` is negotiated for the session,
    /// the body is at least [`MIN_DEFLATE`] bytes long and compression makes it
    /// strictly smaller; otherwise it is sent as it is.
    pub(super) fn pack(body: Bytes, deflate: bool) -> Self {
        if !deflate || body.len() < MIN_DEFLATE {
            return body.into();
        }
        // Room for one byte less than the body: a stream that does not end
        // within it would not be smaller, so the body goes as it is.
        let mut compressed = Vec::with_capacity(body.len() - 1);
        let mut deflater = Compress::new(Compression::new(LEVEL), false);
        match deflater.compress_vec(&body, &mut compressed, FlushCompress::Finish) {
            Ok(Status::StreamEnd) if compressed.len() < body.len() => Self {
                bytes: compressed.into(),
                deflated: true,
            },
            Ok(Status::StreamEnd | Status::Ok | Status::BufError) | Err(_) => body.into(),
        }
    }
}

/// Inflate one `z` payload: a single raw DEFLATE stream with nothing after it.
///
/// Inflation stops as soon as the output would exceed `limit` bytes, so a small
/// stream can never expand beyond it.
///
/// # Arguments
/// * `stream` - The payload of a frame marked `z`.
/// * `limit` - The largest payload the protocol allows (`max_payload`).
///
/// # Returns
/// The original payload, or `None` for a corrupt or truncated stream, bytes
/// after its end, or a payload larger than `limit`.
pub(super) fn inflate(stream: &[u8], limit: usize) -> Option<Bytes> {
    let bound = limit.saturating_add(1);
    let mut inflater = Decompress::new(false);
    let mut output = vec![0; stream.len().saturating_mul(4).clamp(INFLATE_START, bound)];
    loop {
        let (read, written) = (count(inflater.total_in())?, count(inflater.total_out())?);
        let status = inflater
            .decompress(
                &stream[read..],
                &mut output[written..],
                FlushDecompress::None,
            )
            .ok()?;
        let (consumed, produced) = (count(inflater.total_in())?, count(inflater.total_out())?);
        match status {
            Status::StreamEnd => {
                if consumed != stream.len() || produced > limit {
                    return None;
                }
                output.truncate(produced);
                return Some(output.into());
            }
            Status::Ok | Status::BufError if produced == output.len() => {
                if produced > limit {
                    return None;
                }
                output.resize(output.len().saturating_mul(2).min(bound), 0);
            }
            // Output room is left, so no progress means the stream ended early.
            Status::Ok | Status::BufError if (consumed, produced) == (read, written) => {
                return None;
            }
            Status::Ok | Status::BufError => {}
        }
    }
}

/// A byte count of the inflater as an index.
fn count(total: u64) -> Option<usize> {
    usize::try_from(total).ok()
}

#[cfg(test)]
mod tests;
