//! Untracked-file patches: one `git diff --no-index` per file, run in parallel and reused while
//! the file's metadata stays the same.

use std::collections::HashMap;
use std::fs::Metadata;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use super::{DIFF_OUTPUT_LIMIT, run_git, validate_relative_path};
use crate::git::ports::checkout::CheckoutRuntimeError;
use crate::support::parallel;

/// Total patch bytes kept between polls.
const MAX_CACHE_BYTES: usize = 16 * 1024 * 1024;
/// A file is reused only once its modification time is this old when it is read, so a write
/// landing within the same timestamp tick as the read still changes the next fingerprint.
const STABLE_AGE: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Key {
    path: PathBuf,
    ignore_whitespace: bool,
}

/// Metadata that changes whenever the file's content or mode does.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Fingerprint {
    len: u64,
    modified: SystemTime,
    #[cfg(unix)]
    inode: (u64, u64),
    #[cfg(unix)]
    changed: (i64, i64),
}

impl Fingerprint {
    fn of(metadata: &Metadata) -> Option<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Some(Self {
            len: metadata.len(),
            modified: metadata.modified().ok()?,
            #[cfg(unix)]
            inode: (metadata.dev(), metadata.ino()),
            #[cfg(unix)]
            changed: (metadata.ctime(), metadata.ctime_nsec()),
        })
    }
}

#[derive(Debug)]
struct Cached {
    fingerprint: Fingerprint,
    patch: Arc<str>,
}

#[derive(Debug, Default)]
struct Cache {
    patches: HashMap<Key, Cached>,
    bytes: usize,
}

/// Patches of untracked files, shared by every diff of one checkout adapter.
#[derive(Debug, Default)]
pub(super) struct UntrackedPatches {
    cache: Mutex<Cache>,
}

impl UntrackedPatches {
    /// Patch text of each checkout-relative `paths` entry against `/dev/null`, in order.
    ///
    /// # Errors
    /// Returns an invalid path, or the first Git failure, including oversized output.
    pub(super) fn read(
        &self,
        cwd: &Path,
        paths: &[&str],
        ignore_whitespace: bool,
    ) -> Result<Vec<Arc<str>>, CheckoutRuntimeError> {
        for path in paths {
            validate_relative_path(path)?;
        }
        parallel::map(paths, |path| self.patch(cwd, path, ignore_whitespace))
            .into_iter()
            .collect()
    }

    fn patch(
        &self,
        cwd: &Path,
        path: &str,
        ignore_whitespace: bool,
    ) -> Result<Arc<str>, CheckoutRuntimeError> {
        let key = Key {
            path: cwd.join(path),
            ignore_whitespace,
        };
        let read_at = SystemTime::now();
        let fingerprint = std::fs::symlink_metadata(&key.path)
            .ok()
            .as_ref()
            .and_then(Fingerprint::of);
        if let Some(fingerprint) = &fingerprint
            && let Some(patch) = self.cached(&key, fingerprint)
        {
            return Ok(patch);
        }
        let mut arguments = vec![
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-index",
        ];
        if ignore_whitespace {
            arguments.push("--ignore-all-space");
        }
        arguments.extend(["--", "/dev/null", path]);
        let text: Arc<str> = run_git(cwd, &arguments, &[0, 1], DIFF_OUTPUT_LIMIT)?
            .stdout
            .into();
        if let Some(fingerprint) = fingerprint
            && read_at
                .duration_since(fingerprint.modified)
                .is_ok_and(|age| age >= STABLE_AGE)
        {
            self.store(key, fingerprint, text.clone());
        }
        Ok(text)
    }

    fn cached(&self, key: &Key, fingerprint: &Fingerprint) -> Option<Arc<str>> {
        let cache = self.cache.lock().ok()?;
        let cached = cache.patches.get(key)?;
        (cached.fingerprint == *fingerprint).then(|| cached.patch.clone())
    }

    fn store(&self, key: Key, fingerprint: Fingerprint, patch: Arc<str>) {
        let Ok(mut cache) = self.cache.lock() else {
            return;
        };
        if cache.bytes.saturating_add(patch.len()) > MAX_CACHE_BYTES {
            // Polls re-read every listed file, so the next ones repopulate what is still needed.
            *cache = Cache::default();
        }
        if patch.len() > MAX_CACHE_BYTES {
            return;
        }
        cache.bytes += patch.len();
        if let Some(previous) = cache.patches.insert(key, Cached { fingerprint, patch }) {
            cache.bytes -= previous.patch.len();
        }
    }
}

#[cfg(test)]
mod tests;
