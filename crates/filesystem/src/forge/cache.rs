//! Private, bounded cache of successful GitHub reads. The host derives the namespace.
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use std::{fs, io};

const MAX_BYTES: u64 = 128 * 1024 * 1024;
const MAX_ENTRIES: usize = 256;
const MAX_AGE: Duration = Duration::from_hours(168);

#[derive(Debug)]
pub(super) struct Cache {
    root: PathBuf,
    writer: std::sync::Mutex<()>,
}

pub(super) fn digest(key: &str) -> String {
    format!("{:x}", Sha256::digest(key.as_bytes()))
}

impl Cache {
    /// Open a directory reserved for the current host user. Disable persistence on
    /// platforms where private permissions cannot be enforced here.
    pub(super) fn open(data: &Path) -> Option<Self> {
        #[cfg(not(unix))]
        {
            let _ = data;
            None
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
            let root = data.join("github-review-v1");
            if !root.exists() {
                fs::DirBuilder::new().mode(0o700).create(&root).ok()?;
            }
            if !root.symlink_metadata().ok()?.is_dir() {
                return None;
            }
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).ok()?;
            let cache = Self {
                root,
                writer: std::sync::Mutex::new(()),
            };
            cache.trim(SystemTime::now(), MAX_BYTES, MAX_ENTRIES).ok()?;
            Some(cache)
        }
    }

    fn file(&self, key: &str) -> PathBuf {
        self.root.join(format!("{}.json", digest(key)))
    }

    /// Return the owner's default list and up to three cached reviews for this
    /// verified account and repository. Missing or large records load separately.
    pub(super) fn initial(&self, scope: &str, cwd: &str) -> Option<Value> {
        let mut budget = 512 * 1024_u64;
        let mut take = |method, params: Value| {
            let entry = key(scope, method, &params);
            let bytes = self.file(&entry).symlink_metadata().ok()?.len();
            budget = budget.checked_sub(bytes)?;
            self.read(&entry)
        };
        let list = take(
            "github.browse",
            json!({"action":"list","kind":"pr","filter":"all"}),
        )?;
        let mut reviews = Vec::new();
        for item in list["data"]["items"].as_array()?.iter().take(3) {
            let Some(number) = item["number"].as_u64() else {
                continue;
            };
            // gh can list upstream pulls when the local origin is a fork. Timeline
            // requests use the repository in the pull URL, not the checkout remote.
            let Some((owner, name)) = item["url"]
                .as_str()
                .and_then(|url| url.strip_prefix("https://"))
                .and_then(|rest| rest.split_once('/'))
                .and_then(|(_, path)| path.strip_suffix(&format!("/pull/{number}")))
                .and_then(|repo| repo.split_once('/'))
            else {
                continue;
            };
            let detail = take(
                "github.browse",
                json!({"action":"detail","kind":"pr","number":number}),
            );
            let mut timeline = take(
                "pr.timeline",
                json!({"repoOwner":owner,"repoName":name,"prNumber":number}),
            );
            if let Some(value) = timeline.as_mut().and_then(Value::as_object_mut) {
                value.insert("cwd".into(), Value::String(cwd.to_owned()));
            }
            reviews.push(json!({"number":number,"detail":detail,"timeline":timeline}));
        }
        Some(json!({"list":list,"reviews":reviews}))
    }

    pub(super) fn read(&self, key: &str) -> Option<Value> {
        let path = self.file(key);
        let meta = path.symlink_metadata().ok()?;
        let modified = meta.modified().ok()?;
        if !meta.is_file() || meta.len() > MAX_BYTES || modified.elapsed().ok()? > MAX_AGE {
            return None;
        }
        let mut response: Value = serde_json::from_reader(fs::File::open(path).ok()?).ok()?;
        response.as_object_mut()?.insert(
            "cachedAt".into(),
            json!(modified.duration_since(UNIX_EPOCH).ok()?.as_millis()),
        );
        Some(response)
    }

    pub(super) fn store(&self, key: &str, data: &Value) -> io::Result<()> {
        let _guard = self
            .writer
            .lock()
            .map_err(|_| io::Error::other("cache unavailable"))?;
        let mut temp = tempfile::NamedTempFile::new_in(&self.root)?;
        serde_json::to_writer(&mut temp, data)?;
        temp.persist(self.file(key))?;
        self.trim(SystemTime::now(), MAX_BYTES, MAX_ENTRIES)
    }

    fn trim(&self, now: SystemTime, limit: u64, count: usize) -> io::Result<()> {
        let mut total = 0;
        let mut files = Vec::new();
        for entry in fs::read_dir(&self.root)? {
            let path = entry?.path();
            if path.extension().is_none_or(|ext| ext != "json") {
                continue;
            }
            let meta = path.symlink_metadata()?;
            let stamp = meta.modified()?;
            if now.duration_since(stamp).unwrap_or_default() > MAX_AGE {
                fs::remove_file(path)?;
                continue;
            }
            total += meta.len();
            files.push((stamp, path, meta.len()));
        }
        files.sort_unstable();
        let excess = files.len().saturating_sub(count);
        for (i, (_, path, size)) in files.into_iter().enumerate() {
            if total <= limit && i >= excess {
                break;
            }
            fs::remove_file(path)?;
            total -= size;
        }
        Ok(())
    }
}

/// Request IDs and local paths must not prevent reuse across clients on this host.
pub(super) fn key(scope: &str, kind: &str, params: &Value) -> String {
    let mut fields = json!([scope, kind]);
    let names = &[
        "action",
        "filter",
        "label",
        "kind",
        "number",
        "repoOwner",
        "repoName",
        "prNumber",
        "url",
        "expectedUrl",
        "baseSha",
        "headSha",
        "path",
        "field",
        "query",
        "cursor",
    ];
    if let Some(values) = fields.as_array_mut() {
        values.extend(names.iter().map(|name| params[*name].clone()));
        // Do not restore reviewer choices collected from mentionableUsers by older hosts.
        if params["action"] == "choices" && params["field"] == "reviewers" {
            values.push(json!("collaborators"));
        }
    }
    fields.to_string()
}

#[cfg(all(test, unix))]
mod tests;
