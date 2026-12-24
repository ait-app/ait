//! Bounded reads and atomic, compare-before-rename replacement of configuration files.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

/// Largest configuration file read or written.
pub(super) const MAX_BYTES: usize = 8 * 1024 * 1024;
/// Symbolic links followed before a chain counts as a cycle.
const MAX_LINKS: usize = 40;

/// The file a configuration path finally names, which may not exist yet.
fn follow(path: &Path) -> io::Result<PathBuf> {
    let mut path = path.to_path_buf();
    for _ in 0..MAX_LINKS {
        match fs::read_link(&path) {
            Ok(target) => {
                path = path
                    .parent()
                    .map_or_else(|| target.clone(), |dir| dir.join(&target));
            }
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::InvalidInput | io::ErrorKind::NotFound
                ) =>
            {
                return Ok(path);
            }
            Err(error) => return Err(error),
        }
    }
    Err(io::Error::other("too many symbolic links"))
}

/// The one path `path` stands for, so that two names of a file are recognised as the same.
///
/// # Errors
/// Returns link cycles and unreadable links.
pub(super) fn resolve(path: &Path) -> io::Result<PathBuf> {
    let target = follow(path)?;
    // Also resolve links among the directories; a file that does not exist yet keeps its name.
    let canonical = target.canonicalize().or_else(|_| {
        let parent = target.parent().ok_or(io::ErrorKind::NotFound)?;
        let name = target.file_name().ok_or(io::ErrorKind::NotFound)?;
        io::Result::Ok(parent.canonicalize()?.join(name))
    });
    Ok(canonical.unwrap_or(target))
}

/// Make a rename or removal in `directory` durable, where the platform can.
fn sync_directory(directory: &Path) -> io::Result<()> {
    #[cfg(unix)]
    match File::open(directory).and_then(|directory| directory.sync_all()) {
        Err(error)
            if !matches!(
                error.kind(),
                io::ErrorKind::Unsupported | io::ErrorKind::InvalidInput
            ) =>
        {
            return Err(error);
        }
        Ok(()) | Err(_) => {}
    }
    #[cfg(not(unix))]
    let _ = directory;
    Ok(())
}

fn read_resolved(path: &Path) -> io::Result<Option<String>> {
    let metadata = match fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    // Opening a FIFO or device could block the worker.
    if !metadata.is_file() {
        return Err(io::Error::other("not a regular file"));
    }
    let mut text = String::new();
    File::open(path)?
        .take(MAX_BYTES as u64 + 1)
        .read_to_string(&mut text)?;
    if text.len() > MAX_BYTES {
        return Err(io::Error::other("file is too large"));
    }
    Ok(Some(text))
}

/// The contents of `path`, following symbolic links; `None` when it does not exist.
///
/// # Errors
/// Returns unreadable, oversized, non-UTF-8 and non-regular files.
pub(super) fn read(path: &Path) -> io::Result<Option<String>> {
    read_resolved(&follow(path)?)
}

/// Replace `path` with `new`, or remove it for `None`, only while it still holds `expected`.
///
/// Symbolic links are followed, an existing file keeps its mode and a new one is private.
/// Returns `false`, changing nothing, when the file no longer holds `expected`.
///
/// # Errors
/// Returns filesystem failures and oversized contents; the file is then unchanged.
pub(super) fn replace(path: &Path, expected: Option<&str>, new: Option<&str>) -> io::Result<bool> {
    let target = follow(path)?;
    let parent = target
        .parent()
        .ok_or_else(|| io::Error::other("path has no parent"))?;
    let Some(new) = new else {
        if read_resolved(&target)?.as_deref() != expected {
            return Ok(false);
        }
        fs::remove_file(&target)?;
        sync_directory(parent)?;
        return Ok(true);
    };
    if new.len() > MAX_BYTES {
        return Err(io::Error::other("file is too large"));
    }
    fs::create_dir_all(parent)?;
    // Temporary files are created readable by their owner only.
    let mut staged = tempfile::Builder::new()
        .prefix(".ait-mcp-")
        .tempfile_in(parent)?;
    staged.write_all(new.as_bytes())?;
    if expected.is_some() {
        match fs::metadata(&target) {
            Ok(metadata) => staged.as_file().set_permissions(metadata.permissions())?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(error),
        }
    }
    staged.as_file().sync_all()?;
    // Compare as late as possible: running CLIs rewrite their own files.
    if read_resolved(&target)?.as_deref() != expected {
        return Ok(false);
    }
    let persisted = if expected.is_some() {
        staged.persist(&target)
    } else {
        staged.persist_noclobber(&target)
    };
    match persisted {
        Ok(_) => sync_directory(parent).map(|()| true),
        Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
        Err(error) => Err(error.error),
    }
}

#[cfg(test)]
mod tests;
