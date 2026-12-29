//! Probes for the loopback `NFSv3` mounts `LayerFS` serves on macOS.
//!
//! Any use of the folder of a daemon that has ended blocks for about eight seconds, and a daemon
//! that is only slow reports the same errors. These probes ask the export's TCP port first, so a
//! mount counts as dead only when nothing (or another program) listens there.

use std::io::ErrorKind;
use std::net::{Ipv4Addr, TcpStream};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::process::Command;

use domain::workspace::worktrees::WorktreeError;

use super::{export_port, run_tool};
use crate::git::local::worktrees::layerfs::cli::unique_id;

/// Report whether the daemon behind the mount at `path` runs.
///
/// # Errors
/// Returns an error when that is uncertain: force-unmounting a daemon that is only slow would
/// lose writes the system still holds.
pub(super) fn answers(path: &Path) -> Result<bool, WorktreeError> {
    let port = port(path);
    if port.is_some_and(is_refused) {
        return Ok(false);
    }
    // The system answers known names from its cache for a minute, even for an ended daemon, so
    // ask for a name nobody has used.
    match path
        .join(unique_id(".ait-layerfs-probe"))
        .symlink_metadata()
    {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(true),
        // The daemon can have ended meanwhile, and another program can have taken its port.
        Err(_) if port.is_some_and(|port| is_refused(port) || is_of_others(port)) => Ok(false),
        Err(error) => Err(WorktreeError::Io(format!(
            "{}: its LayerFS daemon runs but does not answer: {error}",
            path.display()
        ))),
    }
}

/// Identify the mount at `path`; the identity survives a rename of a parent folder.
pub(super) fn device(path: &Path) -> Option<String> {
    if port(path).is_some_and(is_refused) {
        return None;
    }
    let folder = path.symlink_metadata().ok()?;
    Some(folder.dev().to_string())
}

/// Identify the current boot, because device numbers are reused after a restart.
pub(super) fn boot() -> String {
    let mut command = Command::new("/usr/sbin/sysctl");
    command.args(["-n", "kern.bootsessionuuid"]);
    run_tool(&mut command)
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned())
        .unwrap_or_default()
}

fn is_refused(port: u16) -> bool {
    TcpStream::connect((Ipv4Addr::LOCALHOST, port))
        .is_err_and(|error| error.kind() == ErrorKind::ConnectionRefused)
}

/// Report whether the program listening at `port` is known and is not a `LayerFS` daemon.
fn is_of_others(port: u16) -> bool {
    let mut command = Command::new("/usr/sbin/lsof");
    command
        .args(["-nP", "+c0"])
        .arg(format!("-iTCP@127.0.0.1:{port}"))
        .args(["-sTCP:LISTEN", "-Fc"]);
    let Ok(output) = run_tool(&mut command) else {
        return false;
    };
    let text = String::from_utf8_lossy(&output.stdout);
    let mut programs = text
        .lines()
        .filter_map(|line| line.strip_prefix('c'))
        .peekable();
    programs.peek().is_some() && programs.all(|program| !program.starts_with("layerfs"))
}

fn port(path: &Path) -> Option<u16> {
    // Given a path, `nfsstat` would use the folder; without one it only reads the mount table.
    let mut command = Command::new("/usr/bin/nfsstat");
    command.arg("-m");
    let output = run_tool(&mut command).ok()?;
    export_port(path.as_os_str().as_bytes(), &output.stdout)
}
