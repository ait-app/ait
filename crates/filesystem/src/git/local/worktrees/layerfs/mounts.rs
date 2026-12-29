//! Cross-platform kernel mount inspection for `LayerFS` worktrees.
//!
//! Linux inspects `/proc/self/mountinfo` (`fuse*` / `layerfs`) and detaches dead mounts with
//! `fusermount3 -u -z`. macOS inspects `/sbin/mount` loopback `NFSv3` mounts (`127.0.0.1:...`
//! with `nfs`) and detaches dead mounts with `/sbin/umount -f`. Neither path uses `unsafe`.

#[cfg(target_os = "macos")]
mod macos;

use std::path::{Path, PathBuf};
#[cfg(any(target_os = "linux", target_os = "macos"))]
use std::process::Command;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use std::time::Duration;

use domain::workspace::worktrees::WorktreeError;

#[cfg(any(target_os = "linux", target_os = "macos"))]
use crate::support::process::{self, Bounds, Output, RunError};

/// Limit for the small system tools that read or detach mounts.
#[cfg(any(target_os = "linux", target_os = "macos"))]
const TOOL_TIMEOUT: Duration = Duration::from_secs(30);
#[cfg(any(target_os = "linux", target_os = "macos"))]
const TOOL_OUTPUT_LIMIT: u64 = 4 * 1024 * 1024;

/// `ENOTCONN` on Linux: the FUSE daemon behind a mount has exited.
#[cfg(target_os = "linux")]
const ENOTCONN: i32 = 107;

/// Observed kernel mount state of a worktree path.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum MountState {
    Unmounted,
    /// Served by a responsive `LayerFS` daemon.
    Live,
    /// Mounted by `LayerFS`, but the backing daemon has exited.
    Dead,
    /// Another filesystem is mounted at this path.
    Foreign,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct MountEntry {
    pub(super) device: String,
    pub(super) path: PathBuf,
    pub(super) layerfs: bool,
}

/// Inspect the mount state of `path` (whose parent directories are already resolved).
pub(super) fn state(path: &Path) -> Result<MountState, WorktreeError> {
    let Some(entry) = entry_at(table()?, path) else {
        return Ok(MountState::Unmounted);
    };
    if !entry.layerfs {
        return Ok(MountState::Foreign);
    }
    Ok(if answers(&entry.path)? {
        MountState::Live
    } else {
        MountState::Dead
    })
}

/// Report whether the daemon behind the `LayerFS` mount at `path` runs.
#[cfg(target_os = "macos")]
fn answers(path: &Path) -> Result<bool, WorktreeError> {
    macos::answers(path)
}

/// Report whether the daemon behind the `LayerFS` mount at `path` runs.
#[cfg(not(target_os = "macos"))]
fn answers(path: &Path) -> Result<bool, WorktreeError> {
    // `read_dir` contacts the daemon; a cached `stat` alone can miss a freshly exited daemon.
    match std::fs::read_dir(path) {
        Ok(_) => Ok(true),
        #[cfg(target_os = "linux")]
        Err(error) if error.raw_os_error() == Some(ENOTCONN) => Ok(false),
        Err(error) => Err(WorktreeError::Io(format!("{}: {error}", path.display()))),
    }
}

/// Report whether any mount (`LayerFS` or otherwise) sits at `path` or beneath it.
pub(super) fn any_within(path: &Path) -> Result<bool, WorktreeError> {
    let entries = table()?;
    Ok(path_has_mount(path, &entries))
}

/// Mount presence check for deletion guards: an unreadable mount table counts as a mount, so
/// nothing is deleted while it is unknown whether a mounted filesystem would lose its files.
pub(super) fn contains_mount(path: &Path) -> bool {
    may_hold_mount(path, table())
}

pub(super) fn may_hold_mount(path: &Path, table: Result<Vec<MountEntry>, WorktreeError>) -> bool {
    match table {
        Ok(entries) => path_has_mount(path, &entries),
        Err(error) => {
            tracing::warn!(path = %path.display(), %error, "could not read mounts; assuming one");
            true
        }
    }
}

/// Return a boot-scoped mount identifier for a `LayerFS` mount at `path`, if present.
pub(super) fn device(path: &Path) -> Result<Option<String>, WorktreeError> {
    Ok(entry_at(table()?, path)
        .filter(|entry| entry.layerfs)
        .and_then(|entry| identity(&entry)))
}

/// Locate a `LayerFS` mount carrying the boot-scoped `device` identifier, if still mounted.
pub(super) fn with_device(device: &str) -> Result<Option<PathBuf>, WorktreeError> {
    Ok(table()?
        .into_iter()
        .find(|entry| entry.layerfs && identity(entry).as_deref() == Some(device))
        .map(|entry| entry.path))
}

/// Detach a dead `LayerFS` mount whose daemon has already ended.
pub(super) fn detach_dead(path: &Path) -> Result<(), WorktreeError> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        #[cfg(target_os = "linux")]
        let (program, options) = ("fusermount3", &["-u", "-z", "--"][..]);
        #[cfg(target_os = "macos")]
        let (program, options) = ("/sbin/umount", &["-f"][..]);
        let mut command = Command::new(program);
        command.args(options).arg(path);
        run_tool(&mut command)
            .map(|_| ())
            .map_err(|error| WorktreeError::Io(format!("detaching {}: {error}", path.display())))
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = path;
        Err(WorktreeError::Invalid(
            "LayerFS worktrees are supported only on Linux and macOS".to_owned(),
        ))
    }
}

/// Run a system tool with a time limit; a failure exit is an error.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn run_tool(command: &mut Command) -> Result<Output, WorktreeError> {
    let program = command.get_program().to_string_lossy().into_owned();
    let bounds = Bounds {
        timeout: TOOL_TIMEOUT,
        stdout_limit: TOOL_OUTPUT_LIMIT,
        stderr_limit: TOOL_OUTPUT_LIMIT,
    };
    let output = process::run_bounded(command.env("LC_ALL", "C"), bounds, None).map_err(
        |error| match error {
            RunError::Spawn(error) | RunError::Io(error) => {
                WorktreeError::Io(format!("cannot run {program}: {error}"))
            }
            RunError::TimedOut | RunError::Cancelled => {
                WorktreeError::Io(format!("{program} timed out"))
            }
            RunError::StdoutExceeded | RunError::StderrExceeded => {
                WorktreeError::Io(format!("{program} printed too much"))
            }
        },
    )?;
    if output.status.success() {
        return Ok(output);
    }
    let cause = String::from_utf8_lossy(&output.stderr);
    Err(WorktreeError::Io(format!(
        "{program} failed: {}",
        cause.trim()
    )))
}

/// Identify the mount `entry` within this boot, where the system can tell mounts apart.
#[cfg_attr(
    not(target_os = "macos"),
    expect(
        clippy::unnecessary_wraps,
        reason = "only macOS can fail to identify a mount"
    )
)]
fn identity(entry: &MountEntry) -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        let boot = std::fs::read_to_string("/proc/sys/kernel/random/boot_id").unwrap_or_default();
        Some(format!("{} {}", boot.trim(), entry.device))
    }
    #[cfg(target_os = "macos")]
    {
        // Every export has the same source, so only the mounted folder's number tells them apart.
        macos::device(&entry.path).map(|device| format!("{} {device}", macos::boot()))
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        Some(entry.device.clone())
    }
}

/// The mount at `path`; the last one hides those before it.
///
/// Links are resolved only when the table does not have `path` itself, because that touches the
/// folder, which blocks when the daemon behind it has ended.
fn entry_at(entries: Vec<MountEntry>, path: &Path) -> Option<MountEntry> {
    let last = |path: &Path| entries.iter().rposition(|entry| entry.path == path);
    let index = last(path).or_else(|| last(&path.canonicalize().ok()?))?;
    entries.into_iter().nth(index)
}

pub(super) fn path_has_mount(path: &Path, entries: &[MountEntry]) -> bool {
    let within = |path: &Path| entries.iter().any(|entry| entry.path.starts_with(path));
    within(path) || path.canonicalize().is_ok_and(|path| within(&path))
}

fn table() -> Result<Vec<MountEntry>, WorktreeError> {
    #[cfg(target_os = "linux")]
    {
        let text = std::fs::read("/proc/self/mountinfo")
            .map_err(|error| WorktreeError::Io(format!("reading /proc/self/mountinfo: {error}")))?;
        Ok(parse_linux_mountinfo(&text))
    }
    #[cfg(target_os = "macos")]
    {
        let output = run_tool(&mut Command::new("/sbin/mount"))?;
        Ok(parse_macos_mount(&String::from_utf8_lossy(&output.stdout)))
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        Ok(Vec::new())
    }
}

/// Parse Linux `/proc/self/mountinfo` entries:
/// `id parent dev root path options [tags] - fstype source super-options`.
#[cfg(any(target_os = "linux", test))]
pub(super) fn parse_linux_mountinfo(content: &[u8]) -> Vec<MountEntry> {
    content
        .split(|byte| *byte == b'\n')
        .filter_map(parse_linux_mountinfo_line)
        .collect()
}

#[cfg(any(target_os = "linux", test))]
fn parse_linux_mountinfo_line(line: &[u8]) -> Option<MountEntry> {
    let words: Vec<&[u8]> = line.split(|byte| *byte == b' ').collect();
    let mount_word = *words.get(4)?;
    if mount_word.is_empty() {
        return None;
    }
    let decoded = unescape_mount_path(mount_word);
    let dash = words.iter().position(|word| *word == b"-")?;
    let kind = *words.get(dash + 1)?;
    let source = *words.get(dash + 2)?;
    let device = String::from_utf8(words.get(2)?.to_vec()).ok()?;
    let path = bytes_to_path(decoded);
    Some(MountEntry {
        device,
        path,
        layerfs: kind.starts_with(b"fuse") && source == b"layerfs",
    })
}

/// Parse macOS `/sbin/mount` output lines:
/// `<source> on <mountpoint> (<fstype>, opt1, opt2, ...)`.
///
/// Official `LayerFS` on macOS mounts loopback `NFSv3` exports via `/sbin/mount_nfs` using
/// `127.0.0.1:/` as source and `nfs` as fstype.
#[cfg(any(target_os = "macos", test))]
pub(super) fn parse_macos_mount(output: &str) -> Vec<MountEntry> {
    output.lines().filter_map(parse_macos_mount_line).collect()
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_mount_line(line: &str) -> Option<MountEntry> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let open_paren = trimmed.rfind(" (")?;
    let close_paren = trimmed.ends_with(')').then_some(trimmed.len() - 1)?;
    let options = &trimmed[open_paren + 2..close_paren];
    let fstype = options.split(',').next()?.trim();
    let prefix = &trimmed[..open_paren];
    let (source, mount_path) = prefix.split_once(" on ")?;
    if mount_path.is_empty() {
        return None;
    }
    let layerfs = fstype == "nfs" && source == "127.0.0.1:/";
    Some(MountEntry {
        device: source.to_owned(),
        path: PathBuf::from(mount_path),
        layerfs,
    })
}

/// Find the TCP port of the `LayerFS` export mounted at `path` in macOS `nfsstat -m` output.
///
/// Each mount has a first line `path from source` followed by indented lines; the last mount at a
/// path hides the ones before it.
#[cfg(any(target_os = "macos", test))]
pub(super) fn export_port(path: &[u8], text: &[u8]) -> Option<u16> {
    let first = [path, b" from 127.0.0.1:"].concat();
    let lines: Vec<&[u8]> = text.split(|byte| *byte == b'\n').collect();
    let start = lines.iter().rposition(|line| line.starts_with(&first))?;
    lines[start + 1..]
        .iter()
        .take_while(|line| line.first() == Some(&b' '))
        .flat_map(|line| line.split(|byte| matches!(*byte, b',' | b' ')))
        .find_map(|word| word.strip_prefix(b"port="))
        .and_then(|port| std::str::from_utf8(port).ok()?.parse().ok())
}

/// A path the kernel or Git wrote, which need not be UTF-8 on Unix.
pub(super) fn bytes_to_path(bytes: Vec<u8>) -> PathBuf {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStringExt;
        PathBuf::from(std::ffi::OsString::from_vec(bytes))
    }
    #[cfg(not(unix))]
    {
        PathBuf::from(String::from_utf8_lossy(&bytes).into_owned())
    }
}

/// Decode three-digit octal escapes from Linux `/proc/self/mountinfo` (e.g. `\040` -> space).
#[cfg(any(target_os = "linux", test))]
fn unescape_mount_path(word: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(word.len());
    let mut rest = word;
    while let Some((first, tail)) = rest.split_first() {
        let octal = (*first == b'\\')
            .then(|| tail.get(..3))
            .flatten()
            .and_then(|digits| std::str::from_utf8(digits).ok())
            .and_then(|digits| u8::from_str_radix(digits, 8).ok());
        if let Some(byte) = octal {
            out.push(byte);
            rest = &tail[3..];
        } else {
            out.push(*first);
            rest = tail;
        }
    }
    out
}
