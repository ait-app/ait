//! Daemon side of the terminal host: a [`Runtime`] whose processes live in the host.

use std::fs;
use std::io::{BufRead, BufReader};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;

use uuid::Uuid;

use super::{ARGUMENT, Held, PROTOCOL, READY, Reply, Request, read_message, write_message};
use crate::Error;
use crate::local::{LocalRuntime, SERVER_ENVIRONMENT};
use crate::ports::{Adopted, Launch, Observation, Process, Runtime};
use crate::protocol::{Input, Opcode, Restore};

/// Runtime whose PTYs are held by a terminal host, so they outlive this daemon.
#[derive(Debug)]
pub struct HostRuntime {
    connection: Arc<Connection>,
    adoptable: Mutex<Vec<Held>>,
}

impl HostRuntime {
    /// Connect to the host serving `socket`, starting one from `executable` when none answers.
    /// A host of another protocol is shut down, with its terminals, and replaced.
    ///
    /// # Errors
    /// Returns `Error::Io` when no compatible host can be reached or started.
    pub fn connect(socket: &Path, executable: &Path) -> Result<Self, Error> {
        let connection = Connection {
            socket: socket.to_owned(),
            executable: executable.to_owned(),
            stream: Mutex::new(None),
        };
        let (stream, held) = connection.establish()?;
        *lock(&connection.stream) = Some(stream);
        Ok(Self {
            connection: Arc::new(connection),
            adoptable: Mutex::new(held),
        })
    }
}

impl Runtime for HostRuntime {
    fn directory(&self, path: &str) -> Result<String, Error> {
        LocalRuntime.directory(path)
    }

    fn spawn(&self, launch: &Launch) -> Result<Box<dyn Process>, Error> {
        let id = Uuid::new_v4().to_string();
        // The host may be older than this daemon: hand it the environment terminals should get.
        let environment = std::env::vars_os()
            .filter_map(|(key, value)| Some((key.into_string().ok()?, value.into_string().ok()?)))
            .filter(|(key, _)| !key.starts_with(SERVER_ENVIRONMENT))
            .collect();
        self.connection.call(
            &Request::Spawn {
                id: id.clone(),
                launch: launch.clone(),
                environment,
            },
            true,
        )?;
        Ok(Box::new(HostProcess::new(id, &self.connection)))
    }

    fn adopt(&self) -> Vec<Adopted> {
        std::mem::take(&mut *lock(&self.adoptable))
            .into_iter()
            .map(|held| Adopted {
                record: held.record,
                process: Box::new(HostProcess::new(held.id, &self.connection)),
            })
            .collect()
    }

    fn outlives_daemon(&self) -> bool {
        true
    }
}

/// The daemon's one session with its host; requests are answered in order.
#[derive(Debug)]
struct Connection {
    socket: PathBuf,
    executable: PathBuf,
    stream: Mutex<Option<UnixStream>>,
}

impl Connection {
    /// Open a session with a compatible host, starting or replacing one as needed.
    fn establish(&self) -> Result<(UnixStream, Vec<Held>), Error> {
        if let Ok(mut stream) = UnixStream::connect(&self.socket) {
            match hello(&mut stream) {
                Ok(Some(held)) => return Ok((stream, held)),
                Ok(None) => shutdown(&mut stream),
                Err(_) => {}
            }
        }
        // Nothing answers: the path is stale, or the incompatible host has given it up.
        let _ = fs::remove_file(&self.socket);
        self.start()?;
        let mut stream = UnixStream::connect(&self.socket).map_err(|_| Error::Io)?;
        let held = hello(&mut stream)
            .map_err(|_| Error::Io)?
            .ok_or(Error::Io)?;
        Ok((stream, held))
    }

    /// Start a host in its own process group and wait until its socket accepts connections.
    fn start(&self) -> Result<(), Error> {
        let mut command = Command::new(&self.executable);
        command
            .arg(ARGUMENT)
            .arg(&self.socket)
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for (key, _) in std::env::vars_os() {
            if key.to_string_lossy().starts_with(SERVER_ENVIRONMENT) {
                command.env_remove(key);
            }
        }
        let mut child = command.spawn().map_err(|_| Error::Io)?;
        let stdout = child.stdout.take().ok_or(Error::Io)?;
        let mut line = String::new();
        let ready = BufReader::new(stdout).read_line(&mut line).is_ok() && line.trim() == READY;
        // Reap the host if it exits while this daemon runs; otherwise it outlives the daemon.
        let reaper = thread::Builder::new()
            .name("terminal-host-reaper".to_owned())
            .spawn(move || child.wait());
        if ready && reaper.is_ok() {
            Ok(())
        } else {
            Err(Error::Io)
        }
    }

    /// Send one request. Only `reconnect` requests start a session after the host was lost;
    /// the processes of a lost host are gone, so their requests fail with `Error::Io`.
    fn call(&self, request: &Request, reconnect: bool) -> Result<(Reply, Vec<u8>), Error> {
        let mut stream = lock(&self.stream);
        if stream.is_none() && reconnect {
            // Processes a replaced host still holds belong to no record this daemon keeps.
            *stream = Some(self.establish()?.0);
        }
        let session = stream.as_mut().ok_or(Error::Io)?;
        let exchanged =
            write_message(session, request, &[]).and_then(|()| read_message::<Reply>(session));
        match exchanged {
            Ok((Reply::Failed { error }, _)) => Err(error),
            Ok(reply) => Ok(reply),
            Err(_) => {
                *stream = None;
                Err(Error::Io)
            }
        }
    }

    /// Send a request whose only successful reply is `Done`.
    fn done(&self, request: &Request) -> Result<(), Error> {
        match self.call(request, false)?.0 {
            Reply::Done => Ok(()),
            _ => Err(Error::Io),
        }
    }
}

/// Open a session: `Some` with the processes to adopt, `None` for a host of another protocol.
fn hello(stream: &mut UnixStream) -> std::io::Result<Option<Vec<Held>>> {
    write_message(stream, &Request::Hello { protocol: PROTOCOL }, &[])?;
    match read_message::<Reply>(stream)?.0 {
        Reply::Hello {
            protocol,
            terminals,
        } => Ok((protocol == PROTOCOL).then_some(terminals)),
        _ => Err(std::io::Error::other("unexpected terminal host greeting")),
    }
}

/// Ask an incompatible host to end its terminals and exit. Its reply is read as untyped JSON:
/// only the framing and the `shutdown` request are shared across protocols.
fn shutdown(stream: &mut UnixStream) {
    if write_message(stream, &Request::Shutdown, &[]).is_ok() {
        let _ = read_message::<serde_json::Value>(stream);
    }
}

/// A process held by the host. Dropping it ends the process unless it was released.
#[derive(Debug)]
struct HostProcess {
    id: String,
    connection: Arc<Connection>,
    released: bool,
}

impl HostProcess {
    fn new(id: String, connection: &Arc<Connection>) -> Self {
        Self {
            id,
            connection: connection.clone(),
            released: false,
        }
    }
}

impl Process for HostProcess {
    fn title(&self) -> Option<String> {
        match self.connection.call(
            &Request::Title {
                id: self.id.clone(),
            },
            false,
        ) {
            Ok((Reply::Title { title }, _)) => title,
            _ => None,
        }
    }

    fn exited(&mut self) -> Result<bool, Error> {
        match self.connection.call(
            &Request::Exited {
                id: self.id.clone(),
            },
            false,
        ) {
            Ok((Reply::Exited { exited }, _)) => Ok(exited),
            // A lost host took its processes with it.
            Err(Error::Io) => Ok(true),
            Ok(_) => Err(Error::Io),
            Err(error) => Err(error),
        }
    }

    fn send(&mut self, input: &Input) -> Result<(), Error> {
        self.connection.done(&Request::Send {
            id: self.id.clone(),
            input: input.clone(),
        })
    }

    fn observe(
        &mut self,
        revision: Option<u64>,
        restore: Option<&Restore>,
    ) -> Result<Observation, Error> {
        let request = Request::Observe {
            id: self.id.clone(),
            revision,
            restore: restore.cloned(),
        };
        match self.connection.call(&request, false)? {
            (
                Reply::Observation {
                    revision,
                    size,
                    opcodes,
                    lengths,
                    exited,
                },
                tail,
            ) => Ok(Observation {
                revision,
                size,
                frames: frames(&opcodes, &lengths, &tail)?,
                exited,
            }),
            _ => Err(Error::Io),
        }
    }

    fn capture(&self) -> Result<Vec<String>, Error> {
        match self
            .connection
            .call(
                &Request::Capture {
                    id: self.id.clone(),
                },
                false,
            )?
            .0
        {
            Reply::Capture { lines } => Ok(lines),
            _ => Err(Error::Io),
        }
    }

    fn kill(&mut self) -> Result<(), Error> {
        self.connection.done(&Request::Kill {
            id: self.id.clone(),
        })
    }

    fn remember(&mut self, record: &str) -> Result<(), Error> {
        self.connection.done(&Request::Remember {
            id: self.id.clone(),
            record: record.to_owned(),
        })
    }

    fn release(&mut self) -> Result<(), Error> {
        self.released = true;
        Ok(())
    }
}

impl Drop for HostProcess {
    fn drop(&mut self) {
        if !self.released {
            let _ = self.connection.done(&Request::Forget {
                id: self.id.clone(),
            });
        }
    }
}

/// Split an observation tail back into its frames.
pub(super) fn frames(
    opcodes: &[u8],
    lengths: &[u32],
    tail: &[u8],
) -> Result<Vec<(Opcode, Vec<u8>)>, Error> {
    if opcodes.len() != lengths.len() {
        return Err(Error::Io);
    }
    let mut rest = tail;
    let mut frames = Vec::with_capacity(opcodes.len());
    for (&opcode, &size) in opcodes.iter().zip(lengths) {
        let size = usize::try_from(size).map_err(|_| Error::Io)?;
        if size > rest.len() {
            return Err(Error::Io);
        }
        let (payload, remaining) = rest.split_at(size);
        frames.push((
            Opcode::from_byte(opcode).ok_or(Error::Io)?,
            payload.to_vec(),
        ));
        rest = remaining;
    }
    if rest.is_empty() {
        Ok(frames)
    } else {
        Err(Error::Io)
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}
