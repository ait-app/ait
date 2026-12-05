use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use super::client::HostRuntime;
use super::server::serve;
use super::*;
use crate::local::tests::{launch, until};
use crate::ports::{Process, Runtime};

/// A host served by a thread of this test, so it needs no executable.
struct Host {
    socket: PathBuf,
    thread: JoinHandle<io::Result<()>>,
    _directory: tempfile::TempDir,
}

impl Host {
    fn start(grace: Duration) -> Self {
        let directory = tempfile::tempdir().unwrap();
        let socket = directory.path().join("terminal-host.sock");
        let (ready, started) = mpsc::channel();
        let path = socket.clone();
        let thread = thread::spawn(move || serve(&path, grace, move || ready.send(()).unwrap()));
        started.recv().unwrap();
        Self {
            socket,
            thread,
            _directory: directory,
        }
    }

    fn connect(&self) -> HostRuntime {
        // A running host answers, so the executable is never started.
        HostRuntime::connect(&self.socket, Path::new("/nonexistent/aitd")).unwrap()
    }

    /// Wait for the host to exit, as it does once no daemon needs it.
    fn join(self) -> PathBuf {
        self.thread.join().unwrap().unwrap();
        self.socket
    }
}

fn spawn(runtime: &HostRuntime, script: &str) -> Box<dyn Process> {
    let directory = std::env::temp_dir();
    runtime.spawn(&launch(&directory, script)).unwrap()
}

#[test]
fn released_processes_keep_running_and_their_screen_for_the_next_daemon() {
    let host = Host::start(Duration::from_secs(60));
    let earlier = host.connect();
    let mut process = spawn(
        &earlier,
        "printf STARTED; read line; printf \"GOT:$line\"; sleep 30",
    );
    process.remember("record").unwrap();
    until(process.as_ref(), |output| output.contains("STARTED"));
    process.release().unwrap();
    drop(process);
    drop(earlier);

    let later = host.connect();
    let mut adopted = later.adopt();

    assert_eq!(adopted.len(), 1);
    assert_eq!(adopted[0].record, "record");
    let process = &mut adopted[0].process;
    assert!(!process.exited().unwrap());
    assert!(process.capture().unwrap().join("\n").contains("STARTED"));
    process
        .send(&Input::Input {
            data: "again\n".to_owned(),
        })
        .unwrap();
    until(process.as_ref(), |output| output.contains("GOT:again"));
    assert!(later.adopt().is_empty());
    // Dropping an unreleased process ends it; the host then has nothing left and exits.
    adopted.clear();
    drop(later);
    assert!(!host.join().exists());
}

#[test]
fn observations_cross_the_socket_with_their_frames() {
    let host = Host::start(Duration::from_secs(60));
    let runtime = host.connect();
    let mut process = spawn(&runtime, "printf OUTPUT; sleep 30");
    until(process.as_ref(), |output| output.contains("OUTPUT"));

    let observation = process.observe(None, None).unwrap();

    assert!(!observation.exited);
    assert!(!observation.frames.is_empty());
    let delta = process.observe(Some(observation.revision), None).unwrap();
    assert!(delta.frames.is_empty());
    process.kill().unwrap();
    assert!(process.exited().unwrap());
    process.observe(Some(delta.revision), None).unwrap();
    drop(process);
    drop(runtime);
    host.join();
}

#[test]
fn killed_and_unrecorded_processes_are_not_offered_for_adoption() {
    let host = Host::start(Duration::from_secs(60));
    let earlier = host.connect();
    let mut killed = spawn(&earlier, "sleep 30");
    killed.remember("killed").unwrap();
    killed.kill().unwrap();
    let mut unrecorded = spawn(&earlier, "sleep 30");
    for process in [&mut killed, &mut unrecorded] {
        process.release().unwrap();
    }
    drop((killed, unrecorded));
    drop(earlier);

    let later = host.connect();

    assert!(later.adopt().is_empty());
    drop(later);
    host.join();
}

#[test]
fn an_orphaned_host_ends_its_terminals_once_the_grace_period_passes() {
    let host = Host::start(Duration::ZERO);
    let runtime = host.connect();
    let mut process = spawn(&runtime, "sleep 30");
    process.remember("record").unwrap();
    process.release().unwrap();
    drop(process);
    drop(runtime);

    assert!(!host.join().exists());
}

#[test]
fn shutdown_ends_every_terminal_and_leaves_the_processes_of_a_lost_host_exited() {
    let host = Host::start(Duration::from_secs(60));
    let runtime = host.connect();
    let mut process = spawn(&runtime, "sleep 30");
    let mut stream = UnixStream::connect(&host.socket).unwrap();

    write_message(&mut stream, &Request::Shutdown, &[]).unwrap();
    let (reply, _) = read_message::<Reply>(&mut stream).unwrap();

    assert!(matches!(reply, Reply::Done));
    assert!(!host.join().exists());
    assert!(process.exited().unwrap());
    assert!(process.capture().is_err());
    assert_eq!(process.title(), None);
}

#[test]
fn a_host_of_another_protocol_offers_nothing() {
    let host = Host::start(Duration::ZERO);
    let mut stream = UnixStream::connect(&host.socket).unwrap();

    write_message(&mut stream, &Request::Hello { protocol: 0 }, &[]).unwrap();
    let (reply, _) = read_message::<Reply>(&mut stream).unwrap();

    assert!(matches!(
        reply,
        Reply::Hello { protocol: PROTOCOL, terminals } if terminals.is_empty()
    ));
    drop(stream);
    host.join();
}

#[test]
fn requests_for_unknown_processes_fail_or_read_as_exited() {
    let mut processes = std::collections::BTreeMap::new();
    let id = || "missing".to_owned();

    let (exited, _) = server::answer(Request::Exited { id: id() }, &mut processes);
    let (killed, _) = server::answer(Request::Kill { id: id() }, &mut processes);
    let (title, _) = server::answer(Request::Title { id: id() }, &mut processes);

    assert!(matches!(exited, Reply::Exited { exited: true }));
    assert!(matches!(
        killed,
        Reply::Failed {
            error: Error::NotFound
        }
    ));
    assert!(matches!(title, Reply::Title { title: None }));
}

#[test]
fn framing_round_trips_and_rejects_oversized_or_truncated_messages() {
    let mut bytes = Vec::new();
    write_message(
        &mut bytes,
        &Request::Capture { id: "a".to_owned() },
        b"tail",
    )
    .unwrap();
    let (request, tail) = read_message::<Request>(&mut bytes.as_slice()).unwrap();
    assert!(matches!(request, Request::Capture { id } if id == "a"));
    assert_eq!(tail, b"tail");

    let oversized = u32::try_from(MAX_HEADER + 1).unwrap().to_be_bytes();
    assert!(matches!(
        read_message::<Request>(&mut oversized.as_slice()),
        Err(error) if error.kind() == io::ErrorKind::InvalidData
    ));
    assert!(read_message::<Request>(&mut &bytes[..bytes.len() - 1]).is_err());
}

#[test]
fn observation_tails_split_back_into_their_frames() {
    let frames = client::frames(&[1, 5], &[2, 1], b"abc").unwrap();
    assert_eq!(
        frames,
        vec![
            (crate::protocol::Opcode::Output, b"ab".to_vec()),
            (crate::protocol::Opcode::Restore, b"c".to_vec())
        ]
    );
    for (opcodes, lengths, tail) in [
        (&[1][..], &[1, 1][..], &b"ab"[..]),
        (&[1], &[3], b"ab"),
        (&[1], &[1], b"ab"),
        (&[9], &[2], b"ab"),
    ] {
        assert_eq!(client::frames(opcodes, lengths, tail), Err(Error::Io));
    }
}

#[test]
fn a_host_of_another_protocol_is_shut_down_before_a_new_one_is_started() {
    let directory = tempfile::tempdir().unwrap();
    let socket = directory.path().join("terminal-host.sock");
    let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    let path = socket.clone();
    let older = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let (hello, _) = read_message::<serde_json::Value>(&mut stream).unwrap();
        let reply = serde_json::json!({"reply": "hello", "protocol": 0, "terminals": []});
        write_message(&mut stream, &reply, &[]).unwrap();
        let (shutdown, _) = read_message::<serde_json::Value>(&mut stream).unwrap();
        std::fs::remove_file(&path).unwrap();
        write_message(&mut stream, &serde_json::json!({"reply": "done"}), &[]).unwrap();
        (hello, shutdown)
    });

    let connected = HostRuntime::connect(&socket, Path::new("/nonexistent/aitd"));

    assert!(matches!(connected, Err(Error::Io)));
    let (hello, shutdown) = older.join().unwrap();
    assert_eq!(hello["op"], "hello");
    assert_eq!(shutdown, serde_json::json!({"op": "shutdown"}));
}

#[test]
fn a_host_that_cannot_be_started_is_reported() {
    let directory = tempfile::tempdir().unwrap();

    let connected = HostRuntime::connect(
        &directory.path().join("terminal-host.sock"),
        Path::new("/bin/false"),
    );

    assert!(matches!(connected, Err(Error::Io)));
}

#[test]
fn held_records_stay_out_of_debug_output() {
    let held = Held {
        id: "process".to_owned(),
        record: "secret-token".to_owned(),
    };

    let shown = format!("{held:?}");

    assert!(shown.contains("process"));
    assert!(!shown.contains("secret-token"));
}
