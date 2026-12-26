//! Fast removal of a managed checkout: move it aside, then delete it off the request path.
//!
//! Deleting a large checkout (dependency folders, build output) can take minutes. Renaming it
//! into a trash directory on the same volume takes constant time, so an archive returns at once
//! and its path is free for a new or restored worktree; the files go on a background thread.

use std::path::{Path, PathBuf};

use super::create_private_directory;

/// Directory below the managed root that holds checkouts waiting for deletion.
/// Repository directories are base36 hashes, so a dot name never collides with one.
const TRASH_DIRECTORY: &str = ".trash";

/// Move `checkout` into the trash directory of `root`.
///
/// # Returns
/// The checkout's location in the trash, or none when it cannot be renamed there (it is
/// absent, holds an active mount, is on another volume, or is held open on Windows) and must
/// be removed in place.
pub(super) fn move_aside(root: &Path, checkout: &Path) -> Option<PathBuf> {
    if contains_mount(checkout) {
        return None;
    }
    let trash = root.join(TRASH_DIRECTORY);
    create_private_directory(&trash).ok()?;
    let name = checkout.file_name()?.to_string_lossy();
    let target = trash.join(format!("{name}-{}", uuid::Uuid::new_v4().simple()));
    std::fs::rename(checkout, &target).ok()?;
    Some(target)
}

/// Delete a checkout that [`move_aside`] trashed, on its own thread.
/// A failure leaves it in the trash for [`purge`] at the next start.
pub(super) fn delete_in_background(trashed: PathBuf) {
    let spawned = std::thread::Builder::new()
        .name("worktree-trash".to_owned())
        .spawn(move || delete(&trashed));
    if let Err(error) = spawned {
        tracing::warn!(%error, "could not start trashed worktree deletion");
    }
}

/// Delete every checkout left in the trash of `root`, such as one whose deletion a stopped
/// daemon interrupted.
pub(super) fn purge(root: &Path) {
    let Ok(entries) = std::fs::read_dir(root.join(TRASH_DIRECTORY)) else {
        return;
    };
    for entry in entries.flatten() {
        delete(&entry.path());
    }
}

/// Report whether `path` is a mountpoint or contains an active mount beneath it.
///
/// On Linux this reads `/proc/self/mountinfo` so a managed worktree or super workspace backed
/// by a mounted filesystem (such as `LayerFS` FUSE) is never renamed into `.trash/` or wiped
/// with `remove_dir_all`.
pub(super) fn contains_mount(path: &Path) -> bool {
    #[cfg(target_os = "linux")]
    {
        let Ok(content) = std::fs::read("/proc/self/mountinfo") else {
            return false;
        };
        let mounts = parse_mountinfo_paths(&content);
        path_has_mount(path, &mounts)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = path;
        false
    }
}

#[cfg(any(target_os = "linux", test))]
fn path_has_mount(path: &Path, mounts: &[PathBuf]) -> bool {
    let mut targets = Vec::with_capacity(2);
    targets.push(path.to_path_buf());
    if let Ok(canonical) = path.canonicalize()
        && canonical != path
    {
        targets.push(canonical);
    }
    mounts.iter().any(|mount| {
        targets
            .iter()
            .any(|target| mount == target || mount.starts_with(target))
    })
}

/// Parse mountpoint paths (field 5, 1-indexed) from Linux `/proc/self/mountinfo` bytes.
#[cfg(any(target_os = "linux", test))]
fn parse_mountinfo_paths(content: &[u8]) -> Vec<PathBuf> {
    content
        .split(|byte| *byte == b'\n')
        .filter_map(parse_mountinfo_line)
        .collect()
}

#[cfg(any(target_os = "linux", test))]
fn parse_mountinfo_line(line: &[u8]) -> Option<PathBuf> {
    let mut words = line.split(|byte| *byte == b' ');
    let mount_word = words.nth(4)?;
    if mount_word.is_empty() {
        return None;
    }
    let decoded = unescape_mount_path(mount_word);
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStringExt;
        Some(PathBuf::from(std::ffi::OsString::from_vec(decoded)))
    }
    #[cfg(not(unix))]
    {
        String::from_utf8(decoded).ok().map(PathBuf::from)
    }
}

/// Decode the three-digit octal escapes (`/proc/self/mountinfo` encodes space as `\040`, etc.).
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

fn delete(trashed: &Path) {
    if contains_mount(trashed) {
        tracing::warn!(
            path = %trashed.display(),
            "refused to delete trashed worktree containing an active mount"
        );
        return;
    }
    match std::fs::remove_dir_all(trashed) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => tracing::warn!(
            path = %trashed.display(),
            %error,
            "could not delete trashed worktree"
        ),
    }
}

#[cfg(test)]
mod tests;
