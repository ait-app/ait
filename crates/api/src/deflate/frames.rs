//! permessage-deflate (RFC 7692) as a byte-stream adapter beneath tungstenite.
//!
//! tungstenite fails every frame that has RSV1 set, so [`Deflated`] sits between it and the
//! socket and rewrites frames in both directions: a compressed client message reaches
//! tungstenite as ordinary fragments, and a large server message leaves compressed. Every
//! other frame, including each one this adapter declines to transform, passes through byte
//! for byte, so tungstenite keeps enforcing the protocol and both size limits exactly as it
//! does on an uncompressed socket.

use std::io;
use std::mem::MaybeUninit;
use std::pin::Pin;
use std::task::{Context, Poll, ready};

use flate2::{Compress, Compression, Decompress, FlushCompress, FlushDecompress, Status};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

/// Smallest server payload worth compressing.
const MIN_DEFLATE: usize = 1024;
/// Within about a point of the default level's ratio on JSON, at under half its CPU time.
const LEVEL: u32 = 3;
/// What a sync flush ends with; removed from each compressed message and restored on receipt.
const TAIL: [u8; 4] = [0x00, 0x00, 0xff, 0xff];
/// Bytes read from the socket, and inflated, per step.
const CHUNK: usize = 16 * 1024;
/// A drained buffer above this capacity is released instead of kept for the next frame.
const RETAINED: usize = 64 * 1024;
/// Largest header of an unmasked frame.
const SERVER_HEADER: usize = 10;

const FIN: u8 = 0x80;
const RSV1: u8 = 0x40;
const OPCODE: u8 = 0x0f;
const CONTINUATION: u8 = 0x0;
const TEXT: u8 = 0x1;
const BINARY: u8 = 0x2;
const MASKED: u8 = 0x80;
/// Payload length markers announcing a 16-bit and a 64-bit length.
const MEDIUM: u8 = 0x7e;
const LONG: u8 = 0x7f;

/// A WebSocket frame header (RFC 6455 section 5.2) with the bytes it arrived as.
#[derive(Clone, Copy)]
struct Header {
    bytes: [u8; 14],
    size: usize,
    mask: Option<[u8; 4]>,
    length: u64,
}

impl Header {
    fn first(&self) -> u8 {
        self.bytes[0]
    }

    fn opcode(&self) -> u8 {
        self.bytes[0] & OPCODE
    }

    fn raw(&self) -> &[u8] {
        &self.bytes[..self.size]
    }
}

/// Collects one frame header from reads or writes of any size.
#[derive(Default)]
struct HeaderBuffer {
    bytes: [u8; 14],
    length: usize,
}

impl HeaderBuffer {
    /// Header size implied by the bytes seen so far.
    fn size(&self) -> usize {
        if self.length < 2 {
            return 2;
        }
        let extended = match self.bytes[1] & !MASKED {
            MEDIUM => 2,
            LONG => 8,
            _ => 0,
        };
        2 + extended + if self.bytes[1] & MASKED == 0 { 0 } else { 4 }
    }

    /// Takes header bytes from the front of `input`: how many, and the header once complete.
    fn fill(&mut self, input: &[u8]) -> (usize, Option<Header>) {
        let mut used = 0;
        loop {
            let missing = self.size() - self.length;
            if missing == 0 {
                let header = self.parse();
                self.length = 0;
                return (used, Some(header));
            }
            let take = missing.min(input.len() - used);
            if take == 0 {
                return (used, None);
            }
            self.bytes[self.length..self.length + take].copy_from_slice(&input[used..used + take]);
            self.length += take;
            used += take;
        }
    }

    fn parse(&self) -> Header {
        let short = self.bytes[1] & !MASKED;
        let (length, mask_at) = match short {
            MEDIUM => (
                u64::from(u16::from_be_bytes([self.bytes[2], self.bytes[3]])),
                4,
            ),
            LONG => {
                let mut wide = [0; 8];
                wide.copy_from_slice(&self.bytes[2..10]);
                (u64::from_be_bytes(wide), 10)
            }
            _ => (u64::from(short), 2),
        };
        let mask = (self.bytes[1] & MASKED != 0).then(|| {
            let mut mask = [0; 4];
            mask.copy_from_slice(&self.bytes[mask_at..mask_at + 4]);
            mask
        });
        Header {
            bytes: self.bytes,
            size: self.length,
            mask,
            length,
        }
    }
}

/// Appends a frame header; `masked` adds an all-zero key, which leaves the payload as it is.
fn push_header(output: &mut Vec<u8>, first: u8, masked: bool, length: usize) {
    let flag = if masked { MASKED } else { 0 };
    output.push(first);
    match (u8::try_from(length), u16::try_from(length)) {
        (Ok(short), _) if short < MEDIUM => output.push(flag | short),
        (_, Ok(medium)) => {
            output.push(flag | MEDIUM);
            output.extend_from_slice(&medium.to_be_bytes());
        }
        _ => {
            output.push(flag | LONG);
            output.extend_from_slice(&(length as u64).to_be_bytes());
        }
    }
    if masked {
        output.extend_from_slice(&[0; 4]);
    }
}

fn unmask(bytes: &mut [u8], mask: [u8; 4], phase: usize) {
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte ^= mask[(phase + index) % 4];
    }
}

/// How far a deflate counter moved in one call.
fn moved(before: u64, after: u64) -> usize {
    usize::try_from(after - before).expect("one deflate call moves at most a slice length")
}

fn corrupt(reason: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, reason)
}

/// Bytes consumed from the front.
#[derive(Default)]
struct Queue {
    bytes: Vec<u8>,
    start: usize,
}

impl Queue {
    fn pending(&self) -> &[u8] {
        &self.bytes[self.start..]
    }

    fn consume(&mut self, count: usize) {
        self.start += count;
        if self.start == self.bytes.len() {
            self.start = 0;
            if self.bytes.capacity() > RETAINED {
                self.bytes = Vec::new();
            } else {
                self.bytes.clear();
            }
        }
    }
}

struct Inflater {
    engine: Decompress,
    output: Box<[u8]>,
}

impl Inflater {
    fn new() -> Self {
        Self {
            engine: Decompress::new(false),
            output: vec![0; CHUNK].into_boxed_slice(),
        }
    }

    /// Inflates `input` into the output from `filled` on: bytes consumed, produced, and status.
    fn run(&mut self, input: &[u8], filled: usize) -> io::Result<(usize, usize, Status)> {
        let (before_in, before_out) = (self.engine.total_in(), self.engine.total_out());
        let status = self
            .engine
            .decompress(input, &mut self.output[filled..], FlushDecompress::Sync)
            .map_err(|_| corrupt("invalid deflate stream in a compressed WebSocket message"))?;
        let consumed = moved(before_in, self.engine.total_in());
        let produced = moved(before_out, self.engine.total_out());
        Ok((consumed, produced, status))
    }
}

/// One compressed client frame being inflated.
#[derive(Clone, Copy)]
struct Inflating {
    /// Payload bytes of this frame not yet taken from the wire.
    remaining: u64,
    mask: [u8; 4],
    /// Position in the mask of the next payload byte.
    phase: usize,
    /// Leading wire bytes already unmasked.
    clear: usize,
    fin: bool,
    /// Bytes of [`TAIL`] fed after the final frame.
    tail: usize,
}

enum Reading {
    Header,
    Forward { remaining: u64 },
    Inflate(Inflating),
}

/// Client-to-server half: turns wire frames into frames tungstenite accepts.
struct Reader {
    state: Reading,
    header: HeaderBuffer,
    /// Wire bytes not yet turned into `ready`.
    wire: Queue,
    /// Frames for tungstenite.
    ready: Queue,
    /// Opcode of the next frame to emit while a compressed message is in progress.
    message: Option<u8>,
    inflater: Option<Inflater>,
    max_frame: u64,
}

impl Reader {
    /// Moves buffered wire bytes one bounded step towards `ready`; `false` when more are needed.
    fn advance(&mut self) -> io::Result<bool> {
        match self.state {
            Reading::Header => {
                let (used, header) = self.header.fill(self.wire.pending());
                self.wire.consume(used);
                if let Some(header) = header {
                    self.begin(&header);
                }
                Ok(used > 0)
            }
            Reading::Forward { remaining } => {
                let wire = self.wire.pending();
                let take = usize::try_from(remaining).map_or(wire.len(), |all| all.min(wire.len()));
                self.ready.bytes.extend_from_slice(&wire[..take]);
                self.wire.consume(take);
                self.state = match remaining - take as u64 {
                    0 => Reading::Header,
                    remaining => Reading::Forward { remaining },
                };
                Ok(take > 0)
            }
            Reading::Inflate(frame) => self.inflate(frame),
        }
    }

    /// Chooses between inflating a frame and leaving it, header included, to tungstenite.
    fn begin(&mut self, header: &Header) {
        let rsv1 = header.first() & RSV1 != 0;
        let expected = match self.message {
            None => rsv1 && matches!(header.opcode(), TEXT | BINARY),
            Some(_) => !rsv1 && header.opcode() == CONTINUATION,
        };
        // An oversized, unmasked or otherwise invalid frame is tungstenite's to refuse.
        let mask = header.mask.filter(|_| {
            expected
                && header.first() & !(FIN | RSV1 | OPCODE) == 0
                && header.length <= self.max_frame
        });
        let Some(mask) = mask else {
            self.ready.bytes.extend_from_slice(header.raw());
            if header.length > 0 {
                self.state = Reading::Forward {
                    remaining: header.length,
                };
            }
            return;
        };
        self.message.get_or_insert(header.opcode());
        self.state = Reading::Inflate(Inflating {
            remaining: header.length,
            mask,
            phase: 0,
            clear: 0,
            fin: header.first() & FIN != 0,
            tail: 0,
        });
    }

    /// Inflates at most one output chunk of the current compressed frame into `ready`.
    fn inflate(&mut self, mut frame: Inflating) -> io::Result<bool> {
        let inflater = self.inflater.get_or_insert_with(Inflater::new);
        let mut filled = 0;
        let mut progressed = false;
        let mut restarted = false;
        // `idle`: nothing more can happen until more wire bytes or the next frame arrive.
        let idle = loop {
            let wire = &mut self.wire.bytes[self.wire.start..];
            let available =
                usize::try_from(frame.remaining).map_or(wire.len(), |all| all.min(wire.len()));
            unmask(
                &mut wire[frame.clear..available],
                frame.mask,
                frame.phase + frame.clear,
            );
            frame.clear = available;
            let ended = frame.remaining == 0;
            let input = match (ended, frame.fin) {
                (false, _) => &wire[..available],
                (true, true) => &TAIL[frame.tail..],
                (true, false) => &[],
            };
            let starved = input.is_empty();
            let (consumed, produced, status) = inflater.run(input, filled)?;
            filled += produced;
            if ended {
                frame.tail += consumed;
            } else {
                self.wire.consume(consumed);
                frame.clear -= consumed;
                frame.phase = (frame.phase + consumed) % 4;
                frame.remaining -= consumed as u64;
            }
            progressed |= consumed + produced > 0;
            if filled == inflater.output.len() {
                break false;
            }
            if consumed + produced > 0 {
                continue;
            }
            if starved {
                break true;
            }
            // A block with BFINAL set ends the deflate stream inside a message
            // (RFC 7692 section 7.2.3.4); what follows starts a new one.
            if status != Status::StreamEnd || restarted {
                return Err(corrupt(
                    "stalled deflate stream in a compressed WebSocket message",
                ));
            }
            restarted = true;
            inflater.engine.reset(false);
        };
        let ended = frame.remaining == 0;
        let complete = idle && ended && frame.fin;
        if filled > 0 || complete {
            let opcode = self.message.replace(CONTINUATION).unwrap_or(CONTINUATION);
            let first = if complete { FIN | opcode } else { opcode };
            // tungstenite requires client frames to be masked; a zero key changes nothing.
            push_header(&mut self.ready.bytes, first, true, filled);
            self.ready
                .bytes
                .extend_from_slice(&inflater.output[..filled]);
        }
        if complete {
            // Each message is its own deflate stream: the response demands no context takeover.
            inflater.engine.reset(false);
            self.message = None;
        }
        self.state = if idle && ended {
            Reading::Header
        } else {
            Reading::Inflate(frame)
        };
        Ok(progressed || (idle && ended))
    }
}

enum Writing {
    Header,
    Forward { remaining: u64 },
    Collect { first: u8, length: usize },
}

/// Server-to-client half: compresses the data frames tungstenite writes.
struct Writer {
    state: Writing,
    header: HeaderBuffer,
    /// Payload of the frame being collected for compression.
    payload: Vec<u8>,
    /// Encoded bytes the socket has not taken yet.
    pending: Queue,
    deflater: Option<Compress>,
    max_frame: usize,
}

impl Writer {
    /// Takes bytes tungstenite wrote, at least one of a non-empty `input`; returns how many.
    fn accept(&mut self, input: &[u8]) -> usize {
        match self.state {
            Writing::Header => {
                let (used, header) = self.header.fill(input);
                if let Some(header) = header {
                    self.begin(&header);
                }
                used
            }
            Writing::Forward { remaining } => {
                let take =
                    usize::try_from(remaining).map_or(input.len(), |all| all.min(input.len()));
                self.pending.bytes.extend_from_slice(&input[..take]);
                self.state = match remaining - take as u64 {
                    0 => Writing::Header,
                    remaining => Writing::Forward { remaining },
                };
                take
            }
            Writing::Collect { first, length } => {
                let take = (length - self.payload.len()).min(input.len());
                self.payload.extend_from_slice(&input[..take]);
                if self.payload.len() == length {
                    self.encode(first);
                    self.state = Writing::Header;
                }
                take
            }
        }
    }

    /// Collects a whole unfragmented data frame of a worthwhile size; forwards anything else.
    fn begin(&mut self, header: &Header) {
        let length = usize::try_from(header.length)
            .ok()
            .filter(|length| (MIN_DEFLATE..=self.max_frame).contains(length))
            .filter(|_| {
                header.first() & !OPCODE == FIN
                    && matches!(header.opcode(), TEXT | BINARY)
                    && header.mask.is_none()
            });
        if let Some(length) = length {
            self.payload.reserve_exact(length);
            self.state = Writing::Collect {
                first: header.first(),
                length,
            };
            return;
        }
        self.pending.bytes.extend_from_slice(header.raw());
        if header.length > 0 {
            self.state = Writing::Forward {
                remaining: header.length,
            };
        }
    }

    /// Queues the collected payload as one frame: compressed, or as it was if that is no smaller.
    fn encode(&mut self, first: u8) {
        debug_assert!(
            self.pending.bytes.is_empty(),
            "the previous frame was drained first"
        );
        let frame = &mut self.pending.bytes;
        // Room for the largest header, then for a result strictly smaller than the payload
        // once its tail is dropped.
        frame.resize(SERVER_HEADER + self.payload.len() + TAIL.len() - 1, 0);
        let deflater = self
            .deflater
            .get_or_insert_with(|| Compress::new(Compression::new(LEVEL), false));
        let compressed = deflate(deflater, &self.payload, &mut frame[SERVER_HEADER..]);
        // Compressing each message on its own is what lets an incompressible one go out as it
        // was: the peer never needs a message it did not receive compressed.
        deflater.reset();
        let (first, length) = if let Some(length) = compressed {
            (first | RSV1, length)
        } else {
            frame[SERVER_HEADER..SERVER_HEADER + self.payload.len()].copy_from_slice(&self.payload);
            (first, self.payload.len())
        };
        frame.truncate(SERVER_HEADER + length);
        let mut header = Vec::with_capacity(SERVER_HEADER);
        push_header(&mut header, first, false, length);
        self.pending.start = SERVER_HEADER - header.len();
        frame[self.pending.start..SERVER_HEADER].copy_from_slice(&header);
        if self.payload.capacity() > RETAINED {
            self.payload = Vec::new();
        } else {
            self.payload.clear();
        }
    }
}

/// Deflates `payload` into `output` as one sync-flushed message; its length without the
/// tail, or `None` when it does not fit, that is when compression does not shrink it.
fn deflate(deflater: &mut Compress, payload: &[u8], output: &mut [u8]) -> Option<usize> {
    let (mut consumed, mut produced) = (0, 0);
    loop {
        let (before_in, before_out) = (deflater.total_in(), deflater.total_out());
        deflater
            .compress(
                &payload[consumed..],
                &mut output[produced..],
                FlushCompress::Sync,
            )
            .ok()?;
        let taken = moved(before_in, deflater.total_in());
        let written = moved(before_out, deflater.total_out());
        consumed += taken;
        produced += written;
        if produced == output.len() || taken + written == 0 {
            return None;
        }
        // Spare output after all input is taken means the flush is complete.
        if consumed == payload.len() {
            return output[..produced]
                .ends_with(&TAIL)
                .then(|| produced - TAIL.len());
        }
    }
}

/// A socket whose frames are compressed per the negotiated permessage-deflate extension, with
/// `server_no_context_takeover` and `client_no_context_takeover` in force.
pub(super) struct Deflated<S> {
    inner: S,
    reader: Reader,
    writer: Writer,
    end_of_stream: bool,
}

impl<S> Deflated<S> {
    /// Wraps the server side of an upgraded connection.
    ///
    /// # Arguments
    ///
    /// * `inner` - The upgraded byte stream.
    /// * `max_frame` - The frame limit tungstenite enforces on this socket. Larger frames are
    ///   left untouched, so that limit decides about them; a compressed message is bounded by
    ///   tungstenite's message limit after inflation.
    pub(super) fn new(inner: S, max_frame: usize) -> Self {
        Self {
            inner,
            reader: Reader {
                state: Reading::Header,
                header: HeaderBuffer::default(),
                wire: Queue::default(),
                ready: Queue::default(),
                message: None,
                inflater: None,
                max_frame: max_frame as u64,
            },
            writer: Writer {
                state: Writing::Header,
                header: HeaderBuffer::default(),
                payload: Vec::new(),
                pending: Queue::default(),
                deflater: None,
                max_frame,
            },
            end_of_stream: false,
        }
    }
}

impl<S: AsyncWrite + Unpin> Deflated<S> {
    /// Hands every encoded byte to the socket before more are accepted.
    fn poll_drain(&mut self, context: &mut Context<'_>) -> Poll<io::Result<()>> {
        while !self.writer.pending.pending().is_empty() {
            let pending = self.writer.pending.pending();
            let written = ready!(Pin::new(&mut self.inner).poll_write(context, pending))?;
            if written == 0 {
                return Poll::Ready(Err(io::ErrorKind::WriteZero.into()));
            }
            self.writer.pending.consume(written);
        }
        Poll::Ready(Ok(()))
    }
}

impl<S: AsyncRead + Unpin> AsyncRead for Deflated<S> {
    fn poll_read(
        self: Pin<&mut Self>,
        context: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        loop {
            let ready = this.reader.ready.pending();
            if !ready.is_empty() {
                let count = ready.len().min(buffer.remaining());
                buffer.put_slice(&ready[..count]);
                this.reader.ready.consume(count);
                return Poll::Ready(Ok(()));
            }
            if this.reader.advance()? {
                continue;
            }
            if this.end_of_stream {
                return Poll::Ready(Ok(()));
            }
            let mut storage = [MaybeUninit::<u8>::uninit(); CHUNK];
            let mut chunk = ReadBuf::uninit(&mut storage);
            ready!(Pin::new(&mut this.inner).poll_read(context, &mut chunk))?;
            if chunk.filled().is_empty() {
                this.end_of_stream = true;
            } else {
                this.reader.wire.bytes.extend_from_slice(chunk.filled());
            }
        }
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Deflated<S> {
    fn poll_write(
        self: Pin<&mut Self>,
        context: &mut Context<'_>,
        buffer: &[u8],
    ) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        ready!(this.poll_drain(context))?;
        Poll::Ready(Ok(this.writer.accept(buffer)))
    }

    fn poll_flush(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        ready!(this.poll_drain(context))?;
        Pin::new(&mut this.inner).poll_flush(context)
    }

    fn poll_shutdown(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        ready!(this.poll_drain(context))?;
        Pin::new(&mut this.inner).poll_shutdown(context)
    }
}

#[cfg(test)]
mod tests;
