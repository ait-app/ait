//! Net worktree changes without modifying the checkout's index, refs or object store.
//!
//! In a `LayerFS` worktree the two ends of a turn are checkpoints of the files, which also keeps
//! them over a crash and lets the user go back to them. Elsewhere they are private Git trees.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use model::workspace::git::{
    TurnBaseline, TurnChangeObserver, TurnChanges, TurnCheckpoint, TurnFileChange,
};
use tempfile::TempDir;

use super::worktrees::{LocalManagedWorktrees, turns::TurnWorktree};
use crate::support::process::{self, Bounds};

const DEADLINE: Duration = Duration::from_secs(2);
const MAX_OUTPUT: u64 = 2 * 1024 * 1024;
const MAX_DIRTY_BYTES: u64 = 64 * 1024 * 1024;
const PATCH_BUDGET: usize = 256 * 1024;

/// One observer shared by the daemon's execution lanes. Overlapping writers invalidate
/// the whole group, even if one of them finishes before the others.
#[derive(Debug, Default)]
pub struct GitTurnChanges {
    active: Mutex<HashMap<PathBuf, Weak<AtomicBool>>>,
    managed: Option<LocalManagedWorktrees>,
}

#[derive(Debug)]
struct Observation {
    exclusive: Arc<AtomicBool>,
    baseline: Option<Baseline>,
}

/// The files at the start of a turn.
#[derive(Debug)]
enum Baseline {
    /// A tree in a private object directory.
    Git(Checkout, String),
    /// A checkpoint, or `None` when an overlapping turn rules out a comparison and only the end
    /// of this one is saved.
    LayerFs(TurnWorktree, Option<TurnCheckpoint>),
}

impl GitTurnChanges {
    /// Take checkpoints in the `LayerFS` worktrees of `managed`.
    #[must_use]
    pub fn with_worktrees(mut self, managed: LocalManagedWorktrees) -> Self {
        self.managed = Some(managed);
        self
    }

    fn worktree(&self, cwd: &Path) -> Option<TurnWorktree> {
        self.managed.as_ref()?.turn_worktree(cwd)
    }

    /// Join the turns running at `root`; the flag is false once two of them overlapped.
    fn join(&self, root: &Path) -> Option<Arc<AtomicBool>> {
        let mut active = self.active.lock().ok()?;
        active.retain(|_, group| group.strong_count() > 0);
        if let Some(group) = active.get(root).and_then(Weak::upgrade) {
            group.store(false, Ordering::Release);
            return Some(group);
        }
        let group = Arc::new(AtomicBool::new(true));
        active.insert(root.to_owned(), Arc::downgrade(&group));
        Some(group)
    }
}

impl TurnChangeObserver for GitTurnChanges {
    fn begin(&self, cwd: &str) -> Option<Box<dyn TurnBaseline>> {
        let cwd = Path::new(cwd).canonicalize().ok()?;
        let worktree = self.worktree(&cwd);
        let root = worktree.as_ref().map_or(&*cwd, TurnWorktree::root);
        if !root.join(".git").exists() {
            return None;
        }
        let exclusive = self.join(root)?;
        let checkpoint = worktree.and_then(|worktree| {
            let saved = save(&worktree)?;
            Some((worktree, saved))
        });
        let alone = exclusive.load(Ordering::Acquire);
        let baseline = match checkpoint {
            Some((worktree, before)) => Some(Baseline::LayerFs(worktree, alone.then_some(before))),
            None if alone && cwd.join(".git").exists() => {
                Checkout::open(cwd).and_then(|mut checkout| {
                    let tree = checkout.tree()?;
                    Some(Baseline::Git(checkout, tree))
                })
            }
            None => None,
        };
        Some(Box::new(Observation {
            exclusive,
            baseline,
        }))
    }

    fn checkpoint(&self, cwd: &str) {
        if let Ok(cwd) = Path::new(cwd).canonicalize()
            && let Some(worktree) = self.worktree(&cwd)
        {
            save(&worktree);
        }
    }
}

/// Checkpoint `worktree`; `None` when `LayerFS` does not hold it or could not save it.
fn save(worktree: &TurnWorktree) -> Option<TurnCheckpoint> {
    worktree.checkpoint().unwrap_or_else(|error| {
        tracing::warn!(root = %worktree.root().display(), %error, "could not checkpoint a turn");
        None
    })
}

impl TurnBaseline for Observation {
    fn finish(self: Box<Self>) -> Option<TurnChanges> {
        let exclusive = || self.exclusive.load(Ordering::Acquire);
        match self.baseline? {
            Baseline::Git(mut checkout, before) => {
                if !exclusive() {
                    return None;
                }
                checkout.deadline = Instant::now() + DEADLINE;
                let after = checkout.tree()?;
                if !exclusive() {
                    return None;
                }
                let files = if before == after {
                    Vec::new()
                } else {
                    checkout.compare(&before, &after)?
                };
                Some(TurnChanges {
                    files,
                    checkpoint: None,
                })
            }
            Baseline::LayerFs(worktree, before) => {
                // The end of an overlapping turn is saved as well, although nothing is told
                // about it.
                let after = save(&worktree)?;
                let before = before.filter(|_| exclusive())?;
                let files = compare_checkpoints(&worktree, &before, &after)?;
                Some(TurnChanges {
                    files,
                    checkpoint: Some(after),
                })
            }
        }
    }
}

fn compare_checkpoints(
    worktree: &TurnWorktree,
    before: &TurnCheckpoint,
    after: &TurnCheckpoint,
) -> Option<Vec<TurnFileChange>> {
    let mut files = worktree
        .diff((before, after), PATCH_BUDGET)
        .inspect_err(|error| {
            tracing::warn!(root = %worktree.root().display(), %error, "could not compare a turn");
        })
        .ok()?;
    if files.iter().any(|file| file.patch.is_some()) {
        hide_filtered(worktree.root(), &mut files);
    }
    worktree.relative_to_agent(&mut files);
    Some(files)
}

/// Drop the patches of files that a Git filter converts, because checkpoints hold the converted
/// content, such as decrypted text. Drops every patch when Git cannot tell which they are.
fn hide_filtered(root: &Path, files: &mut [TurnFileChange]) {
    let checkout = Checkout::open(root.to_owned()).and_then(|mut checkout| {
        checkout.load_filters()?;
        Some(checkout)
    });
    for files in files.chunks_mut(96) {
        let paths = files.iter().map(|file| &*file.path).collect::<Vec<_>>();
        let plain = checkout
            .as_ref()
            .and_then(|checkout| checkout.are_plain(&paths))
            .unwrap_or_default();
        for (index, file) in files.iter_mut().enumerate() {
            if plain.get(index) != Some(&true) {
                file.patch = None;
            }
        }
    }
}

#[derive(Debug)]
struct Checkout {
    root: PathBuf,
    scratch: TempDir,
    objects: PathBuf,
    filters: BTreeSet<String>,
    deadline: Instant,
}

impl Checkout {
    fn open(root: PathBuf) -> Option<Self> {
        let mut temp = tempfile::Builder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            temp.permissions(std::fs::Permissions::from_mode(0o700));
        }
        let mut checkout = Self {
            root,
            scratch: temp.prefix("ait-turn-").tempdir().ok()?,
            objects: PathBuf::new(),
            filters: BTreeSet::new(),
            deadline: Instant::now() + DEADLINE,
        };
        let objects = checkout.git(
            &[
                "rev-parse",
                "--path-format=absolute",
                "--git-path",
                "objects",
            ],
            false,
        )?;
        checkout.objects = PathBuf::from(objects.trim_end());
        checkout.objects.is_absolute().then_some(checkout)
    }

    fn git(&self, args: &[&str], private: bool) -> Option<String> {
        let mut command = process::git_command(&self.root);
        process::disable_git_prompts(&mut command, &self.root, args);
        for driver in &self.filters {
            for option in ["process=", "clean=", "smudge=", "required=false"] {
                command.arg("-c").arg(format!("filter.{driver}.{option}"));
            }
        }
        command
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_NO_LAZY_FETCH", "1")
            .args([
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.splitIndex=false",
                "-c",
            ])
            .arg(format!(
                "core.hooksPath={}/no-hooks",
                self.scratch.path().display()
            ))
            .args(args);
        if private {
            let scratch = self.scratch.path();
            command
                .env("GIT_INDEX_FILE", scratch.join("index"))
                .env("GIT_OBJECT_DIRECTORY", scratch)
                .env(
                    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
                    std::env::join_paths([&self.objects]).ok()?,
                );
        }
        let bounds = Bounds {
            timeout: self.deadline.checked_duration_since(Instant::now())?,
            stdout_limit: MAX_OUTPUT,
            stderr_limit: 8192,
        };
        let output = process::run_bounded(&mut command, bounds, None).ok()?;
        if !output.status.success() {
            return None;
        }
        String::from_utf8(output.stdout).ok()
    }

    fn load_filters(&mut self) -> Option<()> {
        self.filters.clear();
        let names = self.git(&["config", "--name-only", "--null", "--list"], false)?;
        for key in names.split_terminator('\0') {
            if let Some((driver, _)) = key
                .strip_prefix("filter.")
                .and_then(|key| key.rsplit_once('.'))
            {
                if driver.contains(['=', '\n']) {
                    return None;
                }
                self.filters.insert(driver.to_owned());
            }
        }
        Some(())
    }

    /// Whether each of `paths` has the same content on disk and in Git, without a filter.
    fn are_plain(&self, paths: &[&str]) -> Option<Vec<bool>> {
        if self.filters.is_empty() {
            return Some(vec![true; paths.len()]);
        }
        let mut args = vec!["check-attr", "-z", "filter", "--"];
        args.extend_from_slice(paths);
        let attrs = self.git(&args, false)?;
        let mut fields = attrs.split_terminator('\0');
        let mut plain = Vec::with_capacity(paths.len());
        for path in paths {
            if fields.next()? != *path || fields.next()? != "filter" {
                return None;
            }
            plain.push(matches!(fields.next()?, "unspecified" | "unset"));
        }
        Some(plain)
    }

    // Start with the current commit, then replace only dirty paths with their on-disk
    // versions. Staging or committing an existing edit therefore has no effect.
    fn tree(&mut self) -> Option<String> {
        // Even status can invoke a clean filter. Recheck names at both ends since a
        // command may change repository configuration or switch conditional includes.
        self.load_filters()?;
        let status = self.git(
            &[
                "status",
                "--porcelain=v2",
                "--branch",
                "--no-ahead-behind",
                "-z",
                "--no-renames",
                "--untracked-files=all",
                "--ignore-submodules=all",
            ],
            false,
        )?;
        let mut entries = status.split_terminator('\0');
        let head = entries.next()?.strip_prefix("# branch.oid ")?;
        let mut dirty = entries.filter(|entry| !entry.starts_with("# ")).peekable();
        if head == "(initial)" {
            self.git(&["read-tree", "--empty"], true)?;
        } else if dirty.peek().is_none() {
            return Some(format!("{head}^{{tree}}"));
        } else {
            self.git(&["read-tree", "--reset", head], true)?;
        }
        let mut remaining = MAX_DIRTY_BYTES;
        let mut paths = Vec::with_capacity(96);
        for entry in dirty {
            let path = if let Some(path) = entry.strip_prefix("? ") {
                // With --untracked-files=all Git collapses nested checkouts to a directory.
                if path.ends_with('/') {
                    continue;
                }
                path
            } else if entry.starts_with("1 ") {
                entry.splitn(9, ' ').nth(8)?
            } else {
                // Unmerged index or a status record unknown to this adapter.
                return None;
            };
            if let Ok(metadata) = self.root.join(path).symlink_metadata() {
                if !metadata.is_file() && !metadata.is_symlink() {
                    return None;
                }
                remaining = remaining.checked_sub(metadata.len())?;
            }
            paths.push(path);
            if paths.len() == 96 {
                self.index_paths(&paths)?;
                paths.clear();
            }
        }
        if !paths.is_empty() {
            self.index_paths(&paths)?;
        }
        Some(self.git(&["write-tree"], true)?.trim().to_owned())
    }

    fn index_paths(&self, paths: &[&str]) -> Option<()> {
        // A smudged file may contain private data absent from its Git representation.
        // Do not substitute the raw content when conversion has been disabled.
        if self.are_plain(paths)?.contains(&false) {
            return None;
        }
        let mut args = vec!["update-index", "--add", "--remove", "--"];
        args.extend_from_slice(paths);
        self.git(&args, true)?;
        Some(())
    }

    fn compare(&self, before: &str, after: &str) -> Option<Vec<TurnFileChange>> {
        let mut args = vec![
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--ignore-submodules=all",
            before,
            after,
        ];
        let common = args.len();
        args.extend(["--raw", "--numstat", "-z"]);
        let mut changes = parse_stats(&self.git(&args, true)?)?;
        args.truncate(common);
        args.push("--patch");
        if let Some(diff) = self.git(&args, true) {
            attach_patches(&mut changes, &diff);
        }
        Some(changes)
    }
}

fn parse_stats(output: &str) -> Option<Vec<TurnFileChange>> {
    let mut fields = output.split_terminator('\0').peekable();
    let mut changes = Vec::new();
    while fields.peek().is_some_and(|field| field.starts_with(':')) {
        let status = fields.next()?.split_ascii_whitespace().next_back()?;
        changes.push(TurnFileChange {
            path: fields.next()?.to_owned(),
            added: status == "A",
            deleted: status == "D",
            additions: 0,
            deletions: 0,
            patch: None,
        });
    }
    for change in &mut changes {
        let mut stats = fields.next()?.splitn(3, '\t');
        let parse = |value: &str| {
            if value == "-" {
                Some(0)
            } else {
                value.parse().ok()
            }
        };
        change.additions = parse(stats.next()?)?;
        change.deletions = parse(stats.next()?)?;
        if change.path != stats.next()? {
            return None;
        }
    }
    fields.next().is_none().then_some(changes)
}

fn attach_patches(changes: &mut [TurnFileChange], diff: &str) {
    let sections: Vec<_> = diff.split("\ndiff --git ").collect();
    if sections.len() != changes.len() {
        return;
    }
    let mut remaining = PATCH_BUDGET;
    for (change, section) in changes.iter_mut().zip(sections) {
        let name = change
            .path
            .rsplit('/')
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        if matches!(
            name.as_str(),
            ".npmrc" | ".netrc" | ".pypirc" | ".git-credentials" | "auth.json"
        ) || name.starts_with(".env")
            || name.contains("credential")
            || name.contains("secret")
            || name.contains("token")
            || change
                .path
                .split('/')
                .any(|part| matches!(part, ".ssh" | ".aws" | ".docker" | ".kube"))
            || matches!(
                Path::new(&name).extension().and_then(|ext| ext.to_str()),
                Some("pem" | "key" | "p12" | "pfx")
            )
            || name.starts_with("id_")
        {
            continue;
        }
        if let Some(start) = section.find("\n@@ ") {
            let patch = &section[start + 1..];
            if patch.len() <= remaining {
                change.patch = Some(patch.to_owned());
                remaining -= patch.len();
            }
        }
    }
}

#[cfg(test)]
mod tests;
