//! Parsed and highlighted diff files reused across polls while their patch text is unchanged.
//!
//! A file's patch, together with the immutable old revision it is relative to, fixes both of its
//! snapshots: lines outside the hunks are the old snapshot's. Its tokens therefore stay valid,
//! and a subscription poll only re-parses and re-highlights the files whose patches changed.

use std::collections::HashMap;
use std::sync::Mutex;

use sha2::{Digest, Sha256};

use crate::git::ports::checkout::ParsedDiffFile;

/// Approximate bytes kept across every comparison of one checkout adapter.
const MAX_MEMO_BYTES: usize = 32 * 1024 * 1024;

/// Identity of one file patch within one comparison.
pub(super) type MemoKey = [u8; 32];

/// A remembered file and whether it carries syntax tokens.
#[derive(Debug, Clone)]
pub(super) struct Remembered {
    pub(super) file: ParsedDiffFile,
    pub(super) highlighted: bool,
}

#[derive(Debug)]
struct Entry {
    remembered: Remembered,
    bytes: usize,
    used: u64,
}

#[derive(Debug, Default)]
struct Entries {
    files: HashMap<MemoKey, Entry>,
    bytes: usize,
    clock: u64,
}

/// Bounded least-recently-used memo of diff files.
#[derive(Debug, Default)]
pub(super) struct DiffMemo {
    entries: Mutex<Entries>,
}

/// Key a `patch` section compared from `old_ref` to `new_ref` (`None`: the working tree).
pub(super) fn key(cwd: &str, old_ref: &str, new_ref: Option<&str>, patch: &str) -> MemoKey {
    let mut digest = Sha256::new();
    for part in [cwd, old_ref, new_ref.unwrap_or(""), patch] {
        digest.update(part.len().to_le_bytes());
        digest.update(part.as_bytes());
    }
    digest.update([u8::from(new_ref.is_some())]);
    digest.finalize().into()
}

impl DiffMemo {
    /// A copy of the remembered file for `key`, marking it recently used.
    pub(super) fn get(&self, key: &MemoKey) -> Option<Remembered> {
        let mut entries = self.entries.lock().ok()?;
        entries.clock += 1;
        let clock = entries.clock;
        let entry = entries.files.get_mut(key)?;
        entry.used = clock;
        Some(entry.remembered.clone())
    }

    /// Remember `remembered` for `key`, evicting the least recently used files over budget.
    pub(super) fn insert(&self, key: MemoKey, remembered: Remembered) {
        let bytes = file_bytes(&remembered.file);
        let Ok(mut entries) = self.entries.lock() else {
            return;
        };
        if bytes > MAX_MEMO_BYTES {
            return;
        }
        entries.clock += 1;
        let used = entries.clock;
        if let Some(previous) = entries.files.insert(
            key,
            Entry {
                remembered,
                bytes,
                used,
            },
        ) {
            entries.bytes -= previous.bytes;
        }
        entries.bytes += bytes;
        if entries.bytes > MAX_MEMO_BYTES {
            evict(&mut entries);
        }
    }
}

/// Drop the oldest entries until a quarter of the budget is free, so eviction stays amortized.
fn evict(entries: &mut Entries) {
    let mut ages = entries
        .files
        .iter()
        .map(|(key, entry)| (entry.used, *key))
        .collect::<Vec<_>>();
    ages.sort_unstable();
    let target = MAX_MEMO_BYTES / 4 * 3;
    for (_, key) in ages {
        if entries.bytes <= target {
            break;
        }
        if let Some(entry) = entries.files.remove(&key) {
            entries.bytes -= entry.bytes;
        }
    }
}

/// Heap bytes of `file`'s text and tokens, plus fixed per-line and per-token overhead.
fn file_bytes(file: &ParsedDiffFile) -> usize {
    const LINE_OVERHEAD: usize = 64;
    const TOKEN_OVERHEAD: usize = 64;
    file.path.len()
        + file.old_path.as_ref().map_or(0, String::len)
        + file
            .hunks
            .iter()
            .flat_map(|hunk| &hunk.lines)
            .map(|line| {
                LINE_OVERHEAD
                    + line.content.len()
                    + line.tokens.as_ref().map_or(0, |tokens| {
                        tokens
                            .iter()
                            .map(|token| {
                                TOKEN_OVERHEAD
                                    + token.text.len()
                                    + token.style.as_ref().map_or(0, String::len)
                            })
                            .sum()
                    })
            })
            .sum::<usize>()
}

#[cfg(test)]
mod tests;
