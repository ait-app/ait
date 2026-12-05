//! Discovered catalog entries kept on disk, so a restarted daemon answers with known models.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// On-disk format version; a file with another version is ignored and later replaced.
const VERSION: u32 = 1;
/// Scopes kept on disk, matching the in-memory scope bound.
pub(super) const SCOPES: usize = 16;
/// Largest file read at startup; a larger one is ignored.
const LIMIT: u64 = 16 * 1024 * 1024;

/// The last ready entry each Provider discovered in one directory scope.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SavedScope {
    cwd: Option<String>,
    saved_at: i64,
    entries: BTreeMap<String, Value>,
}

#[derive(Serialize)]
struct Output<'a> {
    version: u32,
    scopes: Vec<&'a SavedScope>,
}

#[derive(Deserialize)]
struct Input {
    version: u32,
    scopes: Vec<SavedScope>,
}

/// Saved entries by scope key, in the shape [`super::Cache`] keeps them.
pub(super) type Scopes = BTreeMap<Option<String>, SavedScope>;

/// The saved entry `provider` last discovered in the scope `saved` belongs to.
pub(super) fn entry<'a>(saved: Option<&'a SavedScope>, provider: &str) -> Option<&'a Value> {
    saved?.entries.get(provider)
}

/// Record `value` as the latest ready entry for `provider` in scope `key`, evicting the scope
/// saved longest ago when the bound is exceeded.
pub(super) fn remember(scopes: &mut Scopes, key: Option<String>, provider: &str, value: Value) {
    let saved = scopes.entry(key).or_insert_with_key(|key| SavedScope {
        cwd: key.clone(),
        ..SavedScope::default()
    });
    saved.saved_at = chrono::Utc::now().timestamp_millis();
    saved.entries.insert(provider.to_owned(), value);
    if scopes.len() > SCOPES {
        let oldest = scopes
            .iter()
            .min_by_key(|(_, saved)| saved.saved_at)
            .map(|(key, _)| key.clone());
        if let Some(oldest) = oldest {
            scopes.remove(&oldest);
        }
    }
}

/// Encode `scopes` for [`Store::write`].
/// # Errors
/// Returns the serializer error; `Value` trees always encode, so this is not expected.
pub(super) fn encode(scopes: &Scopes) -> serde_json::Result<Vec<u8>> {
    serde_json::to_vec(&Output {
        version: VERSION,
        scopes: scopes.values().collect(),
    })
}

/// The catalog file and the newest write that reached it.
#[derive(Debug)]
pub(super) struct Store {
    path: PathBuf,
    written: Mutex<u64>,
}

impl Store {
    /// Select the catalog file at `path` without performing I/O.
    pub(super) fn new(path: PathBuf) -> Self {
        Self {
            path,
            written: Mutex::new(0),
        }
    }

    /// Read the saved scopes. A missing, oversized, unreadable or other-version file yields none:
    /// the cache is only a head start, and the next discovery rewrites it.
    pub(super) fn load(&self) -> Scopes {
        match read(&self.path) {
            Ok(Some(input)) if input.version == VERSION => input
                .scopes
                .into_iter()
                .take(SCOPES)
                .map(|saved| (saved.cwd.clone(), saved))
                .collect(),
            Ok(_) => Scopes::new(),
            Err(error) => {
                tracing::warn!(%error, "provider.catalog.cache_unreadable");
                Scopes::new()
            }
        }
    }

    /// Atomically replace the file with `bytes` unless a later write (higher `sequence`)
    /// already reached it.
    /// # Errors
    /// Returns staging, sync or replacement errors.
    pub(super) fn write(&self, sequence: u64, bytes: &[u8]) -> std::io::Result<()> {
        let mut written = self
            .written
            .lock()
            .map_err(|_| std::io::Error::other("catalog cache writer poisoned"))?;
        if *written >= sequence {
            return Ok(());
        }
        let parent = self
            .path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        std::fs::create_dir_all(parent)?;
        let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
        temporary.write_all(bytes)?;
        temporary.as_file().sync_all()?;
        temporary.persist(&self.path).map_err(|error| error.error)?;
        *written = sequence;
        Ok(())
    }
}

fn read(path: &Path) -> std::io::Result<Option<Input>> {
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes)?;
    if u64::try_from(bytes.len()).map_or(true, |length| length > LIMIT) {
        return Err(std::io::Error::other(
            "catalog cache exceeds the read limit",
        ));
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(std::io::Error::other)
}

#[cfg(test)]
mod tests;
