//! Base branch a checkout records for itself, kept in its private Git directory.
//!
//! The record belongs to the worktree, not to a branch: renaming or switching branches keeps
//! it, and removing the worktree removes it.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::Path;

const FILE_NAME: &str = "ait-base";
const MAX_NAME_LENGTH: usize = 256;

/// Branch named by a full local or `origin` reference; other references name no base branch.
pub(crate) fn branch_of_ref(reference: &str) -> Option<&str> {
    reference
        .strip_prefix("refs/heads/")
        .or_else(|| reference.strip_prefix("refs/remotes/origin/"))
        .filter(|name| is_branch_name(name))
}

/// Branch named by a base the workspace registry saved: a full local or `origin` reference, or
/// a short branch name. A commit id or another kind of reference names none.
pub(crate) fn saved_branch(saved: &str) -> Option<&str> {
    if saved.starts_with("refs/") {
        return branch_of_ref(saved);
    }
    let name = saved.strip_prefix("origin/").unwrap_or(saved);
    let is_commit_id = matches!(name.len(), 40 | 64) && name.bytes().all(|b| b.is_ascii_hexdigit());
    (is_branch_name(name) && !is_commit_id).then_some(name)
}

/// Read the base branch recorded in the checkout's private `git_dir`.
///
/// # Errors
/// Returns the I/O failure of reading an existing record; a missing or malformed record is
/// `None`.
pub(crate) fn read(git_dir: &Path) -> io::Result<Option<String>> {
    // One byte past the longest name plus its newline tells an oversized record apart.
    let limit = u64::try_from(MAX_NAME_LENGTH + 2).unwrap_or(u64::MAX);
    Ok(regular_file_text(&git_dir.join(FILE_NAME), limit)?
        .map(|text| text.trim().to_owned())
        .filter(|name| is_branch_name(name)))
}

/// First `limit` bytes of the regular file at `path` as text. A missing path, one that is not
/// a regular file, and content that is not UTF-8 are `None`: opening a FIFO left there would
/// block, and Git itself reads only regular files in these places.
///
/// # Errors
/// Returns other failures of inspecting or reading the file.
pub(crate) fn regular_file_text(path: &Path, limit: u64) -> io::Result<Option<String>> {
    let absent = |error: io::Error| match error.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::InvalidData => Ok(None),
        _ => Err(error),
    };
    match fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => return Ok(None),
        Err(error) => return absent(error),
    }
    let mut text = String::new();
    match File::open(path).and_then(|file| file.take(limit).read_to_string(&mut text)) {
        Ok(_) => Ok(Some(text)),
        Err(error) => absent(error),
    }
}

/// Record `branch` as the base of the checkout whose private Git directory is `git_dir`,
/// replacing an earlier record atomically. Concurrent writers each rename their own temporary
/// file, so the last one wins and none fails.
///
/// # Errors
/// Rejects a malformed branch name as invalid input and returns write or rename failures.
pub(crate) fn write(git_dir: &Path, branch: &str) -> io::Result<()> {
    if !is_branch_name(branch) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("Invalid base branch: {branch}"),
        ));
    }
    let mut temporary = tempfile::NamedTempFile::new_in(git_dir)?;
    writeln!(temporary, "{branch}")?;
    temporary
        .persist(git_dir.join(FILE_NAME))
        .map(|_| ())
        .map_err(|error| error.error)
}

/// Remove the base branch recorded in the checkout's private `git_dir`, if any.
///
/// # Errors
/// Returns the failure of removing an existing record.
pub(crate) fn clear(git_dir: &Path) -> io::Result<()> {
    match fs::remove_file(git_dir.join(FILE_NAME)) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// Whether `name` is a short branch name this record may hold: the conservative character set
/// the checkout adapter accepts for a base, not everything Git allows.
pub(crate) fn is_branch_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_NAME_LENGTH
        && name != "HEAD"
        && !name.starts_with(['-', '/'])
        && !name.contains("..")
        && !name.contains("@{")
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'/' | b'-'))
}

#[cfg(test)]
mod tests;
