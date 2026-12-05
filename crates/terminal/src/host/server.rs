//! The terminal host process: holds PTYs for whichever daemon is connected.

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use super::{Held, PROTOCOL, READY, Reply, Request, read_message, write_message};
use crate::Error;
use crate::ports::Process;

/// A process held for the daemon, with the daemon's record of it. No `Debug`: the record holds
/// the terminal's activity token.
pub(super) struct Hosted {
    process: Box<dyn Process>,
    record: String,
    killed: bool,
}

type Processes = Arc<Mutex<BTreeMap<String, Hosted>>>;

/// What the accept loop and the connections tell the host's main loop.
enum Event {
    Connected(UnixStream),
    Disconnected,
    Shutdown,
}

/// How long a host keeps its terminals without a daemon before it ends them.
const ORPHAN_GRACE: Duration = Duration::from_secs(60);

/// How long a new host waits for its first daemon.
const STARTUP: Duration = Duration::from_secs(10);

/// Run as the terminal host process: leave the daemon's session, serve `socket`, and print
/// `ready` on standard output once the socket accepts connections.
///
/// # Errors
/// Returns a failure to bind or secure the socket.
pub fn run(socket: &Path) -> io::Result<()> {
    // A new session keeps the host out of signals sent to the daemon's process group or terminal.
    let _ = nix::unistd::setsid();
    serve(socket, ORPHAN_GRACE, || {
        let mut stdout = io::stdout();
        let _ = writeln!(stdout, "{READY}").and_then(|()| stdout.flush());
    })
}

/// Serve terminals on `socket` until no daemon has been connected for `grace`, or a daemon asks
/// the host to shut down. Every process is killed and the socket removed on return. `ready` runs
/// once the socket accepts connections.
///
/// # Errors
/// Returns a failure to bind or secure the socket.
pub(super) fn serve(socket: &Path, grace: Duration, ready: impl FnOnce()) -> io::Result<()> {
    let listener = UnixListener::bind(socket)?;
    fs::set_permissions(socket, fs::Permissions::from_mode(0o600))?;
    let (events, received) = mpsc::channel();
    let accepted = events.clone();
    thread::Builder::new()
        .name("terminal-host-accept".to_owned())
        .spawn(move || {
            for stream in listener.incoming().flatten() {
                if accepted.send(Event::Connected(stream)).is_err() {
                    return;
                }
            }
        })?;
    ready();
    let processes = Processes::default();
    let mut connections = 0_usize;
    let mut served = false;
    let mut orphaned = Some(Instant::now());
    loop {
        // The daemon that started the host connects right away, however short the grace.
        let wait = if served { grace } else { grace.max(STARTUP) };
        let event = match orphaned {
            // Once a daemon has left, a host with nothing to keep has no reason to wait.
            Some(_) if served && lock(&processes).is_empty() => break,
            Some(since) => match received.recv_timeout(wait.saturating_sub(since.elapsed())) {
                Ok(event) => event,
                Err(_) => break,
            },
            None => match received.recv() {
                Ok(event) => event,
                Err(_) => break,
            },
        };
        match event {
            Event::Connected(stream) => {
                connections += 1;
                served = true;
                orphaned = None;
                let processes = processes.clone();
                let events = events.clone();
                let socket = socket.to_owned();
                thread::Builder::new()
                    .name("terminal-host-connection".to_owned())
                    .spawn(move || {
                        let event = connection(stream, &processes, &socket);
                        let _ = events.send(event);
                    })?;
            }
            Event::Disconnected => {
                connections = connections.saturating_sub(1);
                if connections == 0 {
                    orphaned = Some(Instant::now());
                }
            }
            // The connection already stopped every process and gave up the socket.
            Event::Shutdown => return Ok(()),
        }
    }
    stop(&processes, socket);
    Ok(())
}

/// Kill every process (dropping a local process kills and reaps it) and remove the socket.
fn stop(processes: &Mutex<BTreeMap<String, Hosted>>, socket: &Path) {
    lock(processes).clear();
    let _ = fs::remove_file(socket);
}

/// Answer one daemon's requests until it disconnects or asks the host to shut down.
/// A shutdown removes the socket before it is acknowledged, so the daemon can start a new host at
/// the same path as soon as the reply arrives.
fn connection(
    mut stream: UnixStream,
    processes: &Mutex<BTreeMap<String, Hosted>>,
    socket: &Path,
) -> Event {
    loop {
        let Ok((request, _)) = read_message::<Request>(&mut stream) else {
            return Event::Disconnected;
        };
        let shutdown = matches!(request, Request::Shutdown);
        if shutdown {
            stop(processes, socket);
        }
        let (reply, tail) = answer(request, &mut lock(processes));
        if write_message(&mut stream, &reply, &tail).is_err() {
            return Event::Disconnected;
        }
        if shutdown {
            return Event::Shutdown;
        }
    }
}

pub(super) fn answer(
    request: Request,
    processes: &mut BTreeMap<String, Hosted>,
) -> (Reply, Vec<u8>) {
    match request {
        Request::Hello { protocol } => (hello(protocol, processes), Vec::new()),
        Request::Shutdown => (Reply::Done, Vec::new()),
        Request::Spawn {
            id,
            launch,
            environment,
        } => {
            if processes.contains_key(&id) {
                return failed(Error::Invalid);
            }
            match crate::local::spawn(&launch, Some(&environment)) {
                Ok(process) => {
                    processes.insert(
                        id,
                        Hosted {
                            process,
                            record: String::new(),
                            killed: false,
                        },
                    );
                    (Reply::Done, Vec::new())
                }
                Err(error) => failed(error),
            }
        }
        Request::Title { id } => {
            let title = processes.get(&id).and_then(|hosted| hosted.process.title());
            (Reply::Title { title }, Vec::new())
        }
        // A process this host does not hold has ended as far as any daemon can tell.
        Request::Exited { id } => match processes.get_mut(&id) {
            None => (Reply::Exited { exited: true }, Vec::new()),
            Some(hosted) => outcome(
                hosted
                    .process
                    .exited()
                    .map(|exited| Reply::Exited { exited }),
            ),
        },
        Request::Forget { id } => {
            processes.remove(&id);
            (Reply::Done, Vec::new())
        }
        request => held(request, processes),
    }
}

/// Requests that need a held process.
fn held(request: Request, processes: &mut BTreeMap<String, Hosted>) -> (Reply, Vec<u8>) {
    let (Request::Remember { id, .. }
    | Request::Send { id, .. }
    | Request::Observe { id, .. }
    | Request::Capture { id }
    | Request::Kill { id }) = &request
    else {
        return failed(Error::MethodNotFound);
    };
    let Some(hosted) = processes.get_mut(id) else {
        return failed(Error::NotFound);
    };
    match request {
        Request::Remember { record, .. } => {
            hosted.record = record;
            (Reply::Done, Vec::new())
        }
        Request::Send { input, .. } => outcome(hosted.process.send(&input).map(|()| Reply::Done)),
        Request::Observe {
            revision, restore, ..
        } => match hosted.process.observe(revision, restore.as_ref()) {
            Ok(observation) => observed(observation),
            Err(error) => failed(error),
        },
        Request::Capture { .. } => outcome(
            hosted
                .process
                .capture()
                .map(|lines| Reply::Capture { lines }),
        ),
        Request::Kill { .. } => {
            let result = hosted.process.kill();
            hosted.killed |= result.is_ok();
            outcome(result.map(|()| Reply::Done))
        }
        _ => failed(Error::MethodNotFound),
    }
}

/// Open a session. A matching daemon adopts every live, recorded process; processes that were
/// killed or never recorded (their daemon stopped between spawn and record) are dropped.
fn hello(protocol: u32, processes: &mut BTreeMap<String, Hosted>) -> Reply {
    if protocol != PROTOCOL {
        return Reply::Hello {
            protocol: PROTOCOL,
            terminals: Vec::new(),
        };
    }
    processes.retain(|_, hosted| !hosted.killed && !hosted.record.is_empty());
    Reply::Hello {
        protocol: PROTOCOL,
        terminals: processes
            .iter()
            .map(|(id, hosted)| Held {
                id: id.clone(),
                record: hosted.record.clone(),
            })
            .collect(),
    }
}

fn observed(observation: crate::ports::Observation) -> (Reply, Vec<u8>) {
    let mut opcodes = Vec::with_capacity(observation.frames.len());
    let mut lengths = Vec::with_capacity(observation.frames.len());
    let mut tail = Vec::with_capacity(
        observation
            .frames
            .iter()
            .map(|(_, bytes)| bytes.len())
            .sum(),
    );
    for (opcode, bytes) in observation.frames {
        let Ok(size) = u32::try_from(bytes.len()) else {
            return failed(Error::Exhausted);
        };
        opcodes.push(opcode as u8);
        lengths.push(size);
        tail.extend_from_slice(&bytes);
    }
    let reply = Reply::Observation {
        revision: observation.revision,
        size: observation.size,
        opcodes,
        lengths,
        exited: observation.exited,
    };
    (reply, tail)
}

fn outcome(result: Result<Reply, Error>) -> (Reply, Vec<u8>) {
    result.map_or_else(failed, |reply| (reply, Vec::new()))
}

fn failed(error: Error) -> (Reply, Vec<u8>) {
    (Reply::Failed { error }, Vec::new())
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}
