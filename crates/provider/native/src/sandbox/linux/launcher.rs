//! Keep bubblewrap's parent-death signal tied to the daemon. Linux delivers it when the
//! particular thread that spawned the monitor exits, including an idle Tokio blocking worker.

use std::io;
use std::sync::{Mutex, mpsc};
use std::thread;

use tokio::process::{Child, Command};
use tokio::runtime::Handle;

struct Request {
    command: Command,
    runtime: Handle,
    reply: mpsc::SyncSender<(Command, io::Result<Child>)>,
}

/// One lazy spawning thread shared by sandboxed launches. Session I/O stays on the caller's runtime.
pub(in crate::sandbox) struct Launcher {
    sender: Mutex<Option<mpsc::SyncSender<Request>>>,
}

impl Launcher {
    /// Construct a launcher without starting its thread.
    pub(in crate::sandbox) const fn new() -> Self {
        Self {
            sender: Mutex::new(None),
        }
    }

    /// Start `command` on the persistent thread, returning its child or the launch error.
    pub(in crate::sandbox) fn spawn(&self, command: &mut Command) -> io::Result<Child> {
        let runtime = Handle::try_current().map_err(io::Error::other)?;
        let sender = self.sender()?;
        let (reply, result) = mpsc::sync_channel(1);
        // Hand ownership back even on exec failure to preserve Command::spawn's borrowing API.
        let request = Request {
            command: std::mem::replace(command, Command::new(super::BWRAP)),
            runtime,
            reply,
        };
        if let Err(error) = sender.send(request) {
            *command = error.0.command;
            return Err(io::Error::other("sandbox launcher stopped"));
        }
        let (original, child) = result.recv().map_err(io::Error::other)?;
        *command = original;
        child
    }

    fn sender(&self) -> io::Result<mpsc::SyncSender<Request>> {
        let mut slot = self
            .sender
            .lock()
            .map_err(|_| io::Error::other("sandbox launcher poisoned"))?;
        if let Some(sender) = slot.as_ref() {
            return Ok(sender.clone());
        }
        let (sender, requests) = mpsc::sync_channel::<Request>(0);
        thread::Builder::new()
            .name("ait-bwrap".into())
            .spawn(move || {
                for mut request in requests {
                    let _guard = request.runtime.enter();
                    let child = request.command.spawn();
                    let _ = request.reply.send((request.command, child));
                }
            })?;
        *slot = Some(sender.clone());
        Ok(sender)
    }
}
