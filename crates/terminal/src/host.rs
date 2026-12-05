//! Terminal host: a process separate from the daemon that owns the PTYs, so terminals keep
//! running across daemon restarts, crashes and updates (ADR-344).
//!
//! The daemon starts the host from its own executable, talks to it over a private Unix socket,
//! and adopts the processes it holds whenever a daemon starts. Each message is a JSON header and
//! a binary tail, both length-prefixed, so screen output is never re-encoded as JSON.
//!
//! The `hello` and `shutdown` messages and the framing are the compatibility contract between a
//! daemon and a host started by another release: they never change. Everything else may change
//! with [`PROTOCOL`]; a daemon that meets a host of another protocol asks it to shut down.

use std::io::{self, Read, Write};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::Error;
use crate::ports::Launch;
use crate::protocol::{Input, Restore, Size};

mod client;
mod server;

pub use client::HostRuntime;
pub use server::run;

/// Command-line argument that starts the daemon executable as a terminal host for a socket.
pub const ARGUMENT: &str = "--terminal-host";

/// Line a host prints once its socket accepts connections.
const READY: &str = "ready";

/// Version of every message other than `hello` and `shutdown`.
const PROTOCOL: u32 = 1;

/// Upper bound for one JSON header; larger frames mean a broken peer.
const MAX_HEADER: usize = 16 * 1024 * 1024;

/// Upper bound for one binary tail.
const MAX_TAIL: usize = 64 * 1024 * 1024;

/// One daemon request; `id` is the host's process identity. No `Debug`: records hold secrets.
#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Request {
    /// Open a session and list the processes a daemon may adopt.
    Hello { protocol: u32 },
    /// Kill every process and exit.
    Shutdown,
    /// Start a process with the daemon's base environment.
    Spawn {
        id: String,
        launch: Launch,
        environment: Vec<(String, String)>,
    },
    /// Keep the daemon's record of a process.
    Remember { id: String, record: String },
    /// Read the current title.
    Title { id: String },
    /// Whether the process exited and its output drained.
    Exited { id: String },
    /// Queue input or resize.
    Send { id: String, input: Input },
    /// Restore or read output after `revision`.
    Observe {
        id: String,
        revision: Option<u64>,
        restore: Option<Restore>,
    },
    /// Read the rendered rows.
    Capture { id: String },
    /// Kill the process, keeping its drained output readable.
    Kill { id: String },
    /// Kill the process if needed and drop it.
    Forget { id: String },
}

/// One host reply. Observations carry their frame payloads in the binary tail.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "reply", rename_all = "snake_case")]
enum Reply {
    /// The host's protocol and, when it matches, the processes to adopt.
    Hello { protocol: u32, terminals: Vec<Held> },
    /// The request succeeded without a value.
    Done,
    /// Current title.
    Title { title: Option<String> },
    /// Exit state.
    Exited { exited: bool },
    /// Observation header; frame `i` is `lengths[i]` bytes of the tail with opcode `opcodes[i]`.
    Observation {
        revision: u64,
        size: Size,
        opcodes: Vec<u8>,
        lengths: Vec<u32>,
        exited: bool,
    },
    /// Rendered rows.
    Capture { lines: Vec<String> },
    /// The request failed.
    Failed { error: Error },
}

/// A process a host holds for adoption.
#[derive(Serialize, Deserialize)]
struct Held {
    id: String,
    record: String,
}

impl std::fmt::Debug for Held {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // The record carries the terminal's activity token.
        formatter
            .debug_struct("Held")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}

/// Write one message: header length, JSON header, tail length, tail.
fn write_message(writer: &mut impl Write, header: &impl Serialize, tail: &[u8]) -> io::Result<()> {
    let header = serde_json::to_vec(header).map_err(io::Error::other)?;
    let mut bytes = Vec::with_capacity(header.len() + tail.len() + 8);
    bytes.extend_from_slice(&length(header.len())?.to_be_bytes());
    bytes.extend_from_slice(&header);
    bytes.extend_from_slice(&length(tail.len())?.to_be_bytes());
    bytes.extend_from_slice(tail);
    writer.write_all(&bytes)?;
    writer.flush()
}

/// Read one message written by [`write_message`].
fn read_message<T: DeserializeOwned>(reader: &mut impl Read) -> io::Result<(T, Vec<u8>)> {
    let header = read_block(reader, MAX_HEADER)?;
    let tail = read_block(reader, MAX_TAIL)?;
    let header = serde_json::from_slice(&header).map_err(io::Error::other)?;
    Ok((header, tail))
}

fn read_block(reader: &mut impl Read, limit: usize) -> io::Result<Vec<u8>> {
    let mut prefix = [0; 4];
    reader.read_exact(&mut prefix)?;
    let size = usize::try_from(u32::from_be_bytes(prefix)).map_err(io::Error::other)?;
    if size > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "terminal host message too large",
        ));
    }
    let mut block = vec![0; size];
    reader.read_exact(&mut block)?;
    Ok(block)
}

fn length(size: usize) -> io::Result<u32> {
    u32::try_from(size).map_err(io::Error::other)
}

#[cfg(test)]
mod tests;
