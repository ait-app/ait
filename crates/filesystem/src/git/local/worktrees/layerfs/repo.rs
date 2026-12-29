//! Per-repository and per-worktree `LayerFS` state stored in Git's own metadata directories.

use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use domain::workspace::worktrees::WorktreeError;
use serde::{Deserialize, Serialize, de::DeserializeOwned};

use super::cli::{self, LayerFsCli, unique_id};

/// Git worktree lock reason written by Ait's built-in `LayerFS` backend.
pub(super) const LOCK_REASON: &str = "ait-layerfs";
/// Legacy lock reason accepted when managing worktrees created by standalone `git-layerfs`.
const LEGACY_LOCK_REASON: &str = "git-layerfs";

/// Settings for an index that is copied to other worktrees, so nothing in it may depend on one.
pub(super) const PLAIN_INDEX: [&str; 6] = [
    "-c",
    "core.splitIndex=false",
    "-c",
    "core.untrackedCache=false",
    "-c",
    "core.fsmonitor=false",
];

/// Report whether a Git worktree lock reason belongs to `LayerFS` management.
pub(super) fn is_managed_lock_reason(reason: &str) -> bool {
    let trimmed = reason.trim();
    trimmed == LOCK_REASON || trimmed == LEGACY_LOCK_REASON
}

/// Shared clean checkout base used as the fork source for new worktrees in one repository.
#[derive(Debug, Serialize, Deserialize)]
pub(super) struct Base {
    pub(super) branch: String,
    pub(super) tree: String,
    pub(super) conversion: String,
}

/// Lifecycle state of a `LayerFS`-backed worktree's working tree files.
///
/// The `.git` file tells whether a mount has the latest files: a `LayerFS` commit has none, or one
/// with another time than the file in use since; see [`Record::stamp`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Files {
    /// `add` has not finished yet.
    Adding,
    /// Mounted and owned by the user / Ait.
    Kept,
    /// Remounting; `.git` tells whether `LayerFS` kept the latest changes.
    Mounting,
    /// Replacing files with a checkout of `HEAD`. Names the folder in `git_dir` that has the index
    /// of before, and `files-index`, the one that matches the files.
    Restoring(String),
    /// Saving changes after an external unmount.
    Detaching,
    /// Saved after an external unmount.
    Detached,
}

/// Per-worktree metadata persisted at `<git_dir>/layerfs.json`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Record {
    pub(super) common: PathBuf,
    pub(super) home: String,
    pub(super) store: String,
    pub(super) branch: String,
    pub(super) path: PathBuf,
    pub(super) device: Option<String>,
    pub(super) files: Files,
    /// The time of the `.git` file in use, once a `LayerFS` commit was made that has a `.git`. It
    /// is set anew around each such commit, so no commit has a `.git` with this time. The time a
    /// commit does have names its [`Snapshot`].
    #[serde(default)]
    pub(super) stamp: Option<SystemTime>,
}

/// What Git had for the files of one `LayerFS` commit. It is written before the commit.
pub(super) struct Snapshot {
    folder: PathBuf,
}

impl Snapshot {
    /// The index that matches the files.
    pub(super) fn index(&self) -> PathBuf {
        self.folder.join("index")
    }

    /// Git's state at the commit, as `recovery` describes it.
    pub(super) fn state(&self) -> Option<String> {
        fs::read_to_string(self.folder.join("state")).ok()
    }

    /// Delete it, when there is no commit it belongs to.
    pub(super) fn drop_files(&self) -> Result<(), WorktreeError> {
        fs::remove_dir_all(&self.folder).map_err(|error| io_error(&self.folder, &error))
    }
}

/// Loaded `LayerFS` worktree registration paired with its linked Git directory.
#[derive(Debug)]
pub(super) struct Worktree {
    pub(super) git_dir: PathBuf,
    pub(super) record: Record,
}

impl Worktree {
    pub(super) fn save(&self) -> Result<(), WorktreeError> {
        save_json(&self.git_dir.join("layerfs.json"), &self.record)
    }

    pub(super) fn set(&mut self, files: Files) -> Result<(), WorktreeError> {
        self.record.files = files;
        self.save()
    }

    /// Copy of the index at the last commit of its `LayerFS` Branch that has no `.git`.
    pub(super) fn saved_index(&self) -> PathBuf {
        self.git_dir.join("layerfs-index")
    }

    pub(super) fn pointer(&self) -> PathBuf {
        self.record.path.join(".git")
    }

    pub(super) fn has_pointer(&self) -> bool {
        self.pointer().symlink_metadata().is_ok()
    }

    fn pointer_time(&self) -> Option<SystemTime> {
        self.pointer().symlink_metadata().ok()?.modified().ok()
    }

    /// Report whether the mounted files are the ones last in use, not those of an earlier commit.
    pub(super) fn is_current(&self) -> bool {
        let time = self.pointer_time();
        time.is_some() && (self.record.stamp.is_none() || self.record.stamp == time)
    }

    fn snapshots(&self) -> PathBuf {
        self.git_dir.join("layerfs-snapshots")
    }

    /// The snapshot of the commit whose files are mounted, if that commit has a `.git`.
    pub(super) fn snapshot(&self) -> Option<Snapshot> {
        let folder = self.snapshots().join(name_of(self.pointer_time()?));
        folder.is_dir().then_some(Snapshot { folder })
    }

    /// Prepare a commit that has `.git`, with the Git state `state`.
    ///
    /// Afterwards `.git` has a time of its own that names the snapshot, and the record has another
    /// one, for [`Self::stamp_pointer`] to set after the commit.
    pub(super) fn take_snapshot(&mut self, state: &str) -> Result<Snapshot, WorktreeError> {
        let time = SystemTime::now();
        // No commit has this time yet, so the files still count as the current ones.
        self.record.stamp = Some(time);
        self.save()?;
        self.stamp_pointer()?;
        let folder = self.snapshots().join(name_of(time));
        fs::create_dir_all(&folder).map_err(|error| io_error(&folder, &error))?;
        let snapshot = Snapshot { folder };
        let written = self
            .keep_index(&snapshot.index())
            .and_then(|()| cli::write_atomic(&snapshot.folder.join("state"), state.as_bytes()));
        if let Err(error) = written {
            // It can hold a part of the index, on a disk that is full.
            let _ = snapshot.drop_files();
            return Err(error);
        }
        self.record.stamp = Some(time.max(SystemTime::now()) + Duration::from_nanos(1));
        self.save()?;
        Ok(snapshot)
    }

    /// The state of the only snapshot. There are more when a commit has failed.
    pub(super) fn last_state(&self) -> Option<String> {
        let mut names = names(&self.snapshots()).ok()?.into_iter();
        let folder = self.snapshots().join(names.next()?);
        names
            .next()
            .is_none()
            .then_some(Snapshot { folder })?
            .state()
    }

    /// Delete all snapshots except `kept`.
    pub(super) fn drop_snapshots(&self, kept: Option<&Snapshot>) -> Result<(), WorktreeError> {
        for name in names(&self.snapshots())? {
            let folder = self.snapshots().join(name);
            if kept.is_none_or(|kept| kept.folder != folder) {
                fs::remove_dir_all(&folder).map_err(|error| io_error(&folder, &error))?;
            }
        }
        Ok(())
    }

    /// Give the `.git` file the time that marks it as the one in use.
    pub(super) fn stamp_pointer(&self) -> Result<(), WorktreeError> {
        let Some(stamp) = self.record.stamp else {
            return Ok(());
        };
        let path = self.pointer();
        File::options()
            .write(true)
            .open(&path)
            .and_then(|file| file.set_modified(stamp))
            .map_err(|error| io_error(&path, &error))
    }

    /// Copy the index to `to`, in one file: Git deletes the shared part of a split index when its
    /// own index no longer uses it. The folder must have the files.
    pub(super) fn keep_index(&self, to: &Path) -> Result<(), WorktreeError> {
        copy_index(&self.git_dir.join("index"), to)?;
        let is_shared = |name: &String| name.starts_with("sharedindex.");
        if !names(&self.git_dir)?.iter().any(is_shared) {
            return Ok(());
        }
        let mut git = super::git_at(&self.git_dir);
        git.env("GIT_WORK_TREE", &self.record.path)
            .env("GIT_INDEX_FILE", to)
            .current_dir(&self.record.path);
        let whole = [&PLAIN_INDEX[..], &["update-index", "--no-split-index"]].concat();
        super::git_text(&mut git, &self.record.path, &whole).map(drop)
    }
}

#[derive(Serialize, Deserialize)]
struct StoreRecord {
    common: PathBuf,
    home: String,
    store: String,
}

/// Exclusive per-repository `LayerFS` metadata handle anchored at `<common>/layerfs`.
pub(super) struct Repo {
    pub(super) common: PathBuf,
    folder: PathBuf,
    _lock: File,
}

impl Repo {
    pub(super) fn open(common: PathBuf) -> Result<Self, WorktreeError> {
        Self::with_lock(common, cli::lock_file)
    }

    pub(super) fn open_within(common: PathBuf, limit: Duration) -> Result<Self, WorktreeError> {
        Self::with_lock(common, |path| cli::lock_file_within(path, limit))
    }

    fn with_lock(
        common: PathBuf,
        acquire: impl FnOnce(&Path) -> Result<File, WorktreeError>,
    ) -> Result<Self, WorktreeError> {
        let folder = common.join("layerfs");
        fs::create_dir_all(folder.join("removed"))
            .map_err(|error| WorktreeError::Io(format!("{}: {error}", folder.display())))?;
        let lock = acquire(&folder.join("lock"))?;
        Ok(Self {
            common,
            folder,
            _lock: lock,
        })
    }

    /// Report whether Ait keeps `LayerFS` records in the repository.
    pub(super) fn is_managed(common: &Path) -> bool {
        common.join("layerfs").is_dir()
    }

    /// Where changed files go that a restored worktree would lose.
    pub(super) fn saved_folder(common: &Path, name: &str) -> PathBuf {
        common.join("layerfs/saved").join(name)
    }

    fn is_ours(&self, recorded_common: &Path) -> bool {
        recorded_common == self.common || !recorded_common.exists()
    }

    /// Return this repository's `LayerFS` `(home_id, store_name)`, creating the Store on first use.
    pub(super) fn store(&self, cli: &LayerFsCli) -> Result<(String, String), WorktreeError> {
        let home = cli.prepare(&self.common)?;
        let path = self.folder.join("store.json");
        let known = load_json::<StoreRecord>(&path)?
            .filter(|known| known.home == home && self.is_ours(&known.common));
        let created = known.is_none();
        let store = match known {
            Some(known) if known.common == self.common => return Ok((home, known.store)),
            Some(known) => known.store,
            None => unique_id("r"),
        };
        if created {
            cli.create_store(&store)?;
            let _ = fs::remove_file(self.folder.join("base.json"));
        }
        save_json(
            &path,
            &StoreRecord {
                common: self.common.clone(),
                home: home.clone(),
                store: store.clone(),
            },
        )?;
        Ok((home, store))
    }

    /// Return the existing Store recorded for this repository in the active home, if any.
    pub(super) fn existing_store(&self, cli: &LayerFsCli) -> Result<Option<String>, WorktreeError> {
        let Some(home) = cli.home() else {
            return Ok(None);
        };
        let known = load_json::<StoreRecord>(&self.folder.join("store.json"))?
            .filter(|known| known.home == home && self.is_ours(&known.common));
        Ok(known.map(|known| known.store))
    }

    /// Return the shared base when Git would write identical files for `tree`.
    pub(super) fn base_for(&self, tree: &str) -> Result<Option<Base>, WorktreeError> {
        let Some(base) = self.base()? else {
            return Ok(None);
        };
        if base.conversion != self.conversion()? {
            return Ok(None);
        }
        let changed = super::git_output(
            &self.common,
            &[
                "diff-tree",
                "-r",
                "--name-only",
                &base.tree,
                tree,
                "--",
                ":(glob)**/.gitattributes",
            ],
        );
        Ok(changed.is_ok_and(|names| names.is_empty()).then_some(base))
    }

    fn base(&self) -> Result<Option<Base>, WorktreeError> {
        load_json(&self.folder.join("base.json"))
    }

    pub(super) fn base_index(&self, base: &Base) -> PathBuf {
        self.folder.join(format!("{}.index", base.branch))
    }

    fn conversion(&self) -> Result<String, WorktreeError> {
        let names = r"^(core\.(autocrlf|eol|symlinks|filemode|attributesfile)|filter\..*)$";
        let settings =
            super::git_output(&self.common, &["config", "--get-regexp", names]).unwrap_or_default();
        let mut parts = vec![
            settings,
            std::env::var("GIT_LFS_SKIP_SMUDGE").unwrap_or_default(),
        ];
        let mut attr_files = vec![self.common.join("info/attributes")];
        if let Ok(path) =
            super::git_output(&self.common, &["config", "--path", "core.attributesfile"])
            && !path.is_empty()
        {
            attr_files.push(PathBuf::from(path));
        }
        if let Ok(system) = super::git_output(&self.common, &["var", "GIT_ATTR_SYSTEM"])
            && !system.is_empty()
        {
            attr_files.push(PathBuf::from(system));
        }
        for file in attr_files {
            match fs::read(&file) {
                Ok(bytes) => parts.push(String::from_utf8_lossy(&bytes).into_owned()),
                Err(error)
                    if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
                {
                    parts.push(String::new());
                }
                Err(error) => {
                    return Err(WorktreeError::Io(format!("{}: {error}", file.display())));
                }
            }
        }
        Ok(parts.join("\n"))
    }

    /// Fork the clean checkout of `worktree` into the repository's shared base Branch.
    pub(super) fn replace_base(
        &self,
        cli: &LayerFsCli,
        worktree: &Worktree,
        tree: &str,
    ) -> Result<(), WorktreeError> {
        let store = &worktree.record.store;
        let branch = unique_id("base");
        cli.fork(store, &branch, &worktree.record.branch)?;
        let old = self.base()?;
        let base = Base {
            branch,
            tree: tree.to_owned(),
            conversion: self.conversion()?,
        };
        copy_index(&worktree.saved_index(), &self.base_index(&base))?;
        save_json(&self.folder.join("base.json"), &base)?;
        if let Some(old) = old {
            let _ = fs::remove_file(self.base_index(&old));
            self.drop_branch(cli, store, &old.branch)?;
        }
        Ok(())
    }

    /// Remove `branch`, or record it under `removed/` to retry later if `LayerFS` holds it.
    pub(super) fn drop_branch(
        &self,
        cli: &LayerFsCli,
        store: &str,
        branch: &str,
    ) -> Result<(), WorktreeError> {
        let note = self.folder.join("removed").join(branch);
        cli::write_atomic(&note, store.as_bytes())?;
        if cli.remove_branch(store, branch).is_ok() {
            let _ = fs::remove_file(&note);
            self.mark_needs_compact();
        }
        Ok(())
    }

    /// Retry removing any `LayerFS` Branches previously deferred under `removed/`.
    pub(super) fn drop_held_branches(&self, cli: &LayerFsCli) -> Result<(), WorktreeError> {
        let entries = match fs::read_dir(self.folder.join("removed")) {
            Ok(entries) => entries,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(WorktreeError::Io(error.to_string())),
        };
        for entry in entries {
            let entry = entry.map_err(|error| WorktreeError::Io(error.to_string()))?;
            let path = entry.path();
            let Some(branch) = path.file_name().and_then(OsStr::to_str) else {
                continue;
            };
            if branch.starts_with('.') {
                continue;
            }
            let Ok(store) = fs::read_to_string(&path) else {
                continue;
            };
            if cli.remove_branch(store.trim(), branch).is_ok() {
                let _ = fs::remove_file(&path);
                self.mark_needs_compact();
            }
        }
        Ok(())
    }

    /// Report whether any deferred branch removals remain under `removed/`.
    pub(super) fn has_held_branches(&self) -> Result<bool, WorktreeError> {
        let entries = match fs::read_dir(self.folder.join("removed")) {
            Ok(entries) => entries,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(WorktreeError::Io(error.to_string())),
        };
        for entry in entries {
            let entry = entry.map_err(|error| WorktreeError::Io(error.to_string()))?;
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if !name.starts_with('.') {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Report whether branches were removed since the last successful Store compaction.
    pub(super) fn needs_compact(&self) -> bool {
        self.folder.join("needs-compact").is_file()
    }

    /// Record that the repository's Store has uncompacted removed branches.
    fn mark_needs_compact(&self) {
        let _ = cli::write_atomic(&self.folder.join("needs-compact"), b"1\n");
    }

    /// Clear the pending compaction marker after `store compact` succeeds.
    pub(super) fn clear_needs_compact(&self) {
        let _ = fs::remove_file(self.folder.join("needs-compact"));
    }

    /// Return all recorded `LayerFS` worktrees belonging to this repository.
    pub(super) fn worktrees(&self) -> Result<Vec<Worktree>, WorktreeError> {
        let mut out = Vec::new();
        for git_dir in self.linked_git_dirs()? {
            if let Some(record) = load_json::<Record>(&git_dir.join("layerfs.json"))?
                && self.is_ours(&record.common)
            {
                out.push(Worktree { git_dir, record });
            }
        }
        Ok(out)
    }

    /// Find the recorded `LayerFS` worktree matching `target`.
    pub(super) fn worktree(&self, target: &Path) -> Result<Option<Worktree>, WorktreeError> {
        let candidates = path_candidates(target);
        Ok(self.worktrees()?.into_iter().find(|worktree| {
            candidates
                .iter()
                .any(|candidate| candidate == &worktree.record.path)
        }))
    }

    /// Return worktrees locked with our reason that crashed before writing `layerfs.json`.
    pub(super) fn unrecorded(&self) -> Result<Vec<PathBuf>, WorktreeError> {
        let mut out = Vec::new();
        for git_dir in self.linked_git_dirs()? {
            if git_dir.join("layerfs.json").exists() {
                continue;
            }
            let locked = fs::read_to_string(git_dir.join("locked")).unwrap_or_default();
            if !is_managed_lock_reason(&locked) {
                continue;
            }
            let Ok(gitdir_back) = fs::read_to_string(git_dir.join("gitdir")) else {
                continue;
            };
            let pointer = PathBuf::from(gitdir_back.trim());
            if let Some(worktree_path) = pointer.parent() {
                out.push(worktree_path.to_path_buf());
            }
        }
        Ok(out)
    }

    /// Remove Git's worktree registration for `worktree_path` (unlocking first if locked).
    pub(super) fn unregister(&self, worktree_path: &Path) -> Result<(), WorktreeError> {
        let path_str = worktree_path
            .to_str()
            .ok_or_else(|| WorktreeError::Invalid("Worktree path is not valid UTF-8".to_owned()))?;
        let _ = super::git_run(&self.common, &["worktree", "unlock", path_str]);
        match super::git_run(&self.common, &["worktree", "remove", "--force", path_str]) {
            Ok(()) => Ok(()),
            Err(_) => {
                // If the folder is already removed, `git worktree prune` drops the registration.
                super::git_run(&self.common, &["worktree", "prune"])
            }
        }
    }

    fn linked_git_dirs(&self) -> Result<Vec<PathBuf>, WorktreeError> {
        let dir = self.common.join("worktrees");
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(WorktreeError::Io(format!("{}: {error}", dir.display()))),
        };
        let mut dirs = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|error| WorktreeError::Io(error.to_string()))?;
            let path = entry.path();
            if path.is_dir() {
                dirs.push(path);
            }
        }
        Ok(dirs)
    }
}

/// Candidate resolved representations of `target` for matching recorded worktree paths.
pub(super) fn path_candidates(target: &Path) -> Vec<PathBuf> {
    let mut out = vec![target.to_path_buf()];
    if let Ok(canonical) = target.canonicalize()
        && !out.contains(&canonical)
    {
        out.push(canonical);
    } else if let (Some(parent), Some(name)) = (target.parent(), target.file_name())
        && let Ok(parent_canonical) = parent.canonicalize()
    {
        let joined = parent_canonical.join(name);
        if !out.contains(&joined) {
            out.push(joined);
        }
    }
    out
}

/// Copy a Git index with its time, which tells Git which files it must read again.
pub(super) fn copy_index(source: &Path, destination: &Path) -> Result<(), WorktreeError> {
    let new = destination.with_extension("copy");
    let copy = || {
        fs::copy(source, &new)?;
        let time = fs::metadata(source)?.modified()?;
        File::options().write(true).open(&new)?.set_modified(time)?;
        fs::rename(&new, destination)
    };
    copy().map_err(|error| io_error(source, &error))
}

pub(super) fn io_error(path: &Path, error: &std::io::Error) -> WorktreeError {
    WorktreeError::Io(format!("{}: {error}", path.display()))
}

fn name_of(time: SystemTime) -> String {
    let since = time.duration_since(SystemTime::UNIX_EPOCH);
    format!("{:020}", since.unwrap_or_default().as_nanos())
}

fn names(folder: &Path) -> Result<Vec<String>, WorktreeError> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(io_error(folder, &error)),
    };
    let mut names = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| io_error(folder, &error))?;
        names.extend(entry.file_name().into_string().ok());
    }
    Ok(names)
}

fn load_json<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, WorktreeError> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|error| WorktreeError::Io(format!("{}: {error}", path.display()))),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(WorktreeError::Io(format!("{}: {error}", path.display()))),
    }
}

fn save_json<T: Serialize>(path: &Path, value: &T) -> Result<(), WorktreeError> {
    let bytes =
        serde_json::to_vec_pretty(value).map_err(|error| WorktreeError::Io(error.to_string()))?;
    cli::write_atomic(path, &bytes)
}
