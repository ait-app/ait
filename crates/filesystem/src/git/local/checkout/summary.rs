//! Lightweight sidebar statistics without allocating structured diff hunks.
//!
//! One refresh runs about seven Git commands: `rev-parse` for the checkout layout, a porcelain v2
//! `status` for HEAD, branch, upstream counts, dirtiness and untracked paths, `remote -v`,
//! `for-each-ref` for default-branch facts, then the base comparison and `diff --numstat`. The
//! recorded base branch is a file read in the layout's Git directory, not a command.

use std::collections::BTreeMap;
#[cfg(target_os = "linux")]
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
#[cfg(target_os = "linux")]
use std::os::unix::fs::MetadataExt as _;
use std::path::Path;
#[cfg(target_os = "linux")]
use std::path::PathBuf;
#[cfg(target_os = "linux")]
use std::sync::Mutex;

use domain::workspace::runtime::{WorkspaceDiffStat, WorkspaceGitSnapshot};

use super::{
    CheckoutFailureKind, CheckoutRuntime, CheckoutRuntimeError, DIFF_OUTPUT_LIMIT, LocalCheckout,
    OUTPUT_EXCEEDED, SMALL_OUTPUT_LIMIT, base, canonical_git_path, checkout_error, compare_refs,
    comparison_base_with, default_branch_from, diff_head, expanded_directory, git_optional,
    git_required, main_repo_root, path_text, ref_exists, run_git, validate_relative_path,
};
#[cfg(target_os = "linux")]
use crate::git::local::worktrees::layerfs::LayerFs;
use crate::git::ports::checkout::{AheadBehind, CheckoutStatus};
use crate::git::ports::summary::{CheckoutIdentity, GitDirs, GitSummary, SummaryRuntime};
use crate::support::process::CURRENT_BRANCH_ARGUMENTS;

const ORIGIN_HEAD: &str = "refs/remotes/origin/HEAD";
#[cfg(target_os = "linux")]
const CLEAN_SUMMARY_CACHE_CAPACITY: usize = 256;

/// Bounded cache of clean `LayerFS` worktree summaries for Linux polling.
///
/// Linux lacks macOS `FSEvents`, so the runtime cache polls Git status every 2 to 30 seconds.
/// When a `LayerFS` worktree was clean on its previous read, none of its Git metadata or
/// `layerfs.json` stamps changed, and `LayerFS` reports no uncommitted overlay edits, the
/// cached summary is reused without spawning Git subprocesses on the mount.
#[derive(Debug, Default)]
pub(super) struct CleanSummaryCache {
    #[cfg(target_os = "linux")]
    entries: Mutex<HashMap<PathBuf, CachedCleanSummary>>,
}

#[cfg(target_os = "linux")]
#[derive(Debug, Clone)]
struct CachedCleanSummary {
    work_tree: PathBuf,
    fingerprint: GitFingerprint,
    summary: GitSummary,
}

#[cfg(target_os = "linux")]
#[derive(Debug, Clone, PartialEq, Eq)]
struct FileStamp {
    dev: u64,
    ino: u64,
    len: u64,
    mtime: i64,
    mtime_nsec: i64,
    ctime: i64,
    ctime_nsec: i64,
}

#[cfg(target_os = "linux")]
impl FileStamp {
    fn of(path: &Path) -> Option<Self> {
        let meta = fs::symlink_metadata(path).ok()?;
        Some(Self {
            dev: meta.dev(),
            ino: meta.ino(),
            len: meta.len(),
            mtime: meta.mtime(),
            mtime_nsec: meta.mtime_nsec(),
            ctime: meta.ctime(),
            ctime_nsec: meta.ctime_nsec(),
        })
    }
}

#[cfg(target_os = "linux")]
#[derive(Debug, Clone, PartialEq, Eq)]
struct GitFingerprint {
    stamps: Vec<(PathBuf, Option<FileStamp>)>,
}

#[cfg(target_os = "linux")]
impl GitFingerprint {
    fn capture(paths: impl IntoIterator<Item = PathBuf>) -> Self {
        let stamps = paths
            .into_iter()
            .map(|path| {
                let stamp = FileStamp::of(&path);
                (path, stamp)
            })
            .collect();
        Self { stamps }
    }

    fn matches(&self) -> bool {
        self.stamps
            .iter()
            .all(|(path, expected)| FileStamp::of(path) == *expected)
    }
}

#[cfg(target_os = "linux")]
fn core_paths(cwd: &Path, git_dirs: &GitDirs) -> Vec<PathBuf> {
    vec![
        cwd.to_path_buf(),
        git_dirs.work_tree.clone(),
        git_dirs.work_tree.join(".git"),
        git_dirs.git_dir.join("HEAD"),
        git_dirs.git_dir.join("index"),
        git_dirs.git_dir.join("ait-base"),
        git_dirs.git_dir.join("layerfs.json"),
    ]
}

#[cfg(target_os = "linux")]
fn full_fingerprint(cwd: &Path, git_dirs: &GitDirs, summary: &GitSummary) -> GitFingerprint {
    let mut paths = core_paths(cwd, git_dirs);
    paths.extend([
        git_dirs.common_dir.join("config"),
        git_dirs.common_dir.join("packed-refs"),
        git_dirs.common_dir.join("info/exclude"),
        git_dirs.common_dir.join("reftable/tables.list"),
        git_dirs.common_dir.join(ORIGIN_HEAD),
        git_dirs.common_dir.join("refs/heads/main"),
        git_dirs.common_dir.join("refs/heads/master"),
        git_dirs.common_dir.join("refs/remotes/origin/main"),
        git_dirs.common_dir.join("refs/remotes/origin/master"),
    ]);
    if let Some(branch) = summary
        .git
        .as_ref()
        .and_then(|git| git.current_branch.as_deref())
    {
        paths.push(git_dirs.common_dir.join(format!("refs/heads/{branch}")));
        paths.push(git_dirs.common_dir.join(tracking_ref(branch)));
    }
    if let Some(base_ref) = summary.base_ref.as_deref() {
        paths.push(git_dirs.common_dir.join(format!("refs/heads/{base_ref}")));
        paths.push(
            git_dirs
                .common_dir
                .join(format!("refs/remotes/origin/{base_ref}")),
        );
    }
    GitFingerprint::capture(paths)
}

impl CleanSummaryCache {
    #[cfg(target_os = "linux")]
    fn lookup(
        &self,
        cwd: &Path,
        worktrees_root: &Path,
        program: Option<&Path>,
    ) -> Option<GitSummary> {
        self.lookup_with(cwd, |work_tree| {
            LayerFs::new(worktrees_root, program).is_dirty(work_tree)
        })
    }

    #[cfg(target_os = "linux")]
    fn lookup_with<E>(
        &self,
        cwd: &Path,
        check_dirty: impl FnOnce(&Path) -> Result<Option<bool>, E>,
    ) -> Option<GitSummary> {
        let candidate = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(cwd)
            .cloned()?;
        if candidate.fingerprint.matches()
            && matches!(check_dirty(&candidate.work_tree), Ok(Some(false)))
        {
            return Some(candidate.summary);
        }
        self.remove(cwd);
        None
    }

    #[cfg(not(target_os = "linux"))]
    #[allow(clippy::unused_self, reason = "Linux polling fast-path only")]
    fn lookup(
        &self,
        _cwd: &Path,
        _worktrees_root: &Path,
        _program: Option<&Path>,
    ) -> Option<GitSummary> {
        None
    }

    #[cfg(target_os = "linux")]
    fn begin_probe(cwd: &Path, git_dirs: &GitDirs) -> Option<GitFingerprint> {
        git_dirs
            .git_dir
            .join("layerfs.json")
            .is_file()
            .then(|| GitFingerprint::capture(core_paths(cwd, git_dirs)))
    }

    #[cfg(not(target_os = "linux"))]
    fn begin_probe(_cwd: &Path, _git_dirs: &GitDirs) -> Option<()> {
        None
    }

    #[cfg(target_os = "linux")]
    fn record(
        &self,
        cwd: &Path,
        pre_probe: Option<GitFingerprint>,
        git_dirs: &GitDirs,
        summary: &GitSummary,
    ) {
        let clean = summary
            .git
            .as_ref()
            .is_some_and(|git| git.is_dirty == Some(false))
            && summary.head.is_some();
        if !clean {
            self.remove(cwd);
            return;
        }
        let Some(pre) = pre_probe else {
            self.remove(cwd);
            return;
        };
        if !pre.matches() {
            self.remove(cwd);
            return;
        }
        let fingerprint = full_fingerprint(cwd, git_dirs, summary);
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !entries.contains_key(cwd) && entries.len() >= CLEAN_SUMMARY_CACHE_CAPACITY {
            entries.clear();
        }
        entries.insert(
            cwd.to_path_buf(),
            CachedCleanSummary {
                work_tree: git_dirs.work_tree.clone(),
                fingerprint,
                summary: summary.clone(),
            },
        );
    }

    #[cfg(not(target_os = "linux"))]
    #[allow(clippy::unused_self, reason = "Linux polling fast-path only")]
    fn record(
        &self,
        _cwd: &Path,
        _pre_probe: Option<()>,
        _git_dirs: &GitDirs,
        _summary: &GitSummary,
    ) {
    }

    #[cfg(target_os = "linux")]
    fn remove(&self, cwd: &Path) {
        self.entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(cwd);
    }

    #[cfg(not(target_os = "linux"))]
    #[allow(clippy::unused_self, reason = "Linux polling fast-path only")]
    fn remove(&self, _cwd: &Path) {}
}

impl SummaryRuntime for LocalCheckout {
    fn identity(&self, cwd: &Path) -> Result<CheckoutIdentity, CheckoutRuntimeError> {
        Ok(CheckoutIdentity {
            head: super::head_commit(cwd)?,
            branch: git_optional(cwd, &CURRENT_BRANCH_ARGUMENTS)?,
            remote: preferred_remote_url(cwd)?,
        })
    }

    fn sidebar_summary(&self, cwd: &str) -> Result<GitSummary, CheckoutRuntimeError> {
        let cwd = expanded_directory(cwd)?;
        if let Some(cached) = self.clean_summary.lookup(
            &cwd,
            &self.managed_worktrees_root,
            self.layerfs_program.as_deref(),
        ) {
            return Ok(cached);
        }
        let Some((git_dirs, prefix)) = layout(&cwd)? else {
            self.clean_summary.remove(&cwd);
            return Ok(GitSummary::default());
        };
        let pre_probe = CleanSummaryCache::begin_probe(&cwd, &git_dirs);
        let main_repo_root = main_repo_root(&git_dirs.common_dir);
        let is_managed_worktree =
            self.is_managed_worktree(&git_dirs.work_tree, main_repo_root.as_ref());
        let Some(status) = WorkingStatus::read(&cwd)? else {
            self.clean_summary.remove(&cwd);
            return self.oversized_summary(&cwd, git_dirs);
        };
        let remote_url = preferred_remote_url(&cwd)?;
        let recorded_base = base::unverified_in(&git_dirs.git_dir)?;
        let refs = RefFacts::read(&cwd, status.branch.as_deref(), recorded_base.as_deref())?;
        // As in the full status read, a record whose branch is gone is ignored.
        let recorded_base = recorded_base.filter(|base| {
            refs.contains(&format!("refs/remotes/origin/{base}"))
                || refs.contains(&format!("refs/heads/{base}"))
        });
        let base_ref = match recorded_base {
            Some(base) => Some(base),
            None => default_branch_from(
                refs.origin_head(&cwd, &git_dirs.common_dir)?.as_deref(),
                status.branch.as_deref(),
                |reference| refs.contains(reference),
            ),
        };
        let (ahead_behind, comparison) = match &status.head {
            Some(head) => {
                let compared = compare_base(&cwd, &refs, base_ref.as_deref(), &status)?;
                (
                    compared.ahead_behind,
                    compared.merge_base.unwrap_or_else(|| head.clone()),
                )
            }
            // Unborn checkouts have nothing to compare; their changes diff against the empty tree.
            None => (None, diff_head(&cwd)?),
        };
        // Status names every untracked path from the top level; only those below `cwd` count,
        // as `ls-files --others` run in `cwd` reported them.
        let untracked = status
            .untracked
            .iter()
            .filter(|path| path.starts_with(prefix.as_str()));
        let diff_stat = statistics(&cwd, &git_dirs.work_tree, &comparison, untracked).ok();
        let tracking_head = status
            .branch
            .as_deref()
            .and_then(|branch| refs.commit(&tracking_ref(branch)))
            .map(str::to_owned);
        let summary = GitSummary {
            git: Some(WorkspaceGitSnapshot {
                current_branch: status.branch,
                remote_url,
                is_managed_worktree,
                is_dirty: Some(status.dirty),
                ahead_behind: ahead_behind.map(|counts| (counts.ahead, counts.behind)),
                ahead_of_origin: status.upstream.map(|counts| counts.ahead),
                behind_of_origin: status.upstream.map(|counts| counts.behind),
                diff_stat: diff_stat.filter(|stat| stat.additions != 0 || stat.deletions != 0),
            }),
            head: status.head,
            base_ref,
            tracking_head,
            git_dirs: Some(git_dirs.clone()),
        };
        self.clean_summary
            .record(&cwd, pre_probe, &git_dirs, &summary);
        Ok(summary)
    }
}

impl LocalCheckout {
    /// Facts for a checkout whose status listing exceeds its budget: it is certainly dirty, and
    /// the full status read supplies the remaining fields without line statistics.
    fn oversized_summary(
        &self,
        cwd: &Path,
        git_dirs: GitDirs,
    ) -> Result<GitSummary, CheckoutRuntimeError> {
        let status: CheckoutStatus = self.status(&path_text(cwd)?)?;
        let head = git_optional(cwd, &["rev-parse", "--verify", "HEAD^{commit}"])?;
        // The object the reference names, as the listing of the ordinary read reports it.
        let tracking_head = match &status.current_branch {
            Some(branch) => git_optional(
                cwd,
                &["rev-parse", "--verify", "--quiet", &tracking_ref(branch)],
            )?,
            None => None,
        };
        Ok(GitSummary {
            git: Some(WorkspaceGitSnapshot {
                current_branch: status.current_branch,
                remote_url: status.remote_url,
                is_managed_worktree: status.is_managed_worktree,
                is_dirty: status.is_dirty,
                ahead_behind: status
                    .ahead_behind
                    .map(|counts| (counts.ahead, counts.behind)),
                ahead_of_origin: status.ahead_of_origin,
                behind_of_origin: status.behind_of_origin,
                diff_stat: None,
            }),
            head,
            base_ref: status.base_ref,
            tracking_head,
            git_dirs: Some(git_dirs),
        })
    }
}

/// Canonical top level and Git directories plus the `cwd` prefix within the work tree (empty or
/// ending in `/`), or `None` outside a work tree.
fn layout(cwd: &Path) -> Result<Option<(GitDirs, String)>, CheckoutRuntimeError> {
    let Some(output) = git_optional(
        cwd,
        &[
            "rev-parse",
            "--show-toplevel",
            "--path-format=absolute",
            "--git-common-dir",
            "--absolute-git-dir",
            "--show-prefix",
        ],
    )?
    else {
        return Ok(None);
    };
    let mut lines = output.lines();
    let mut paths = lines.by_ref().take(3).map(canonical_git_path);
    let (Some(repo_root), Some(common_dir), Some(git_dir)) =
        (paths.next(), paths.next(), paths.next())
    else {
        return Err(checkout_error(
            CheckoutFailureKind::Unknown,
            "Unexpected Git layout output",
        ));
    };
    // The prefix is the last line, which output trimming removes at the top level.
    let prefix = lines.next().unwrap_or_default().to_owned();
    Ok(Some((
        GitDirs {
            work_tree: repo_root?,
            git_dir: git_dir?,
            common_dir: common_dir?,
        },
        prefix,
    )))
}

/// Facts parsed from `git status --porcelain=v2 --branch -z --untracked-files=all`.
#[derive(Debug, Default, PartialEq, Eq)]
struct WorkingStatus {
    head: Option<String>,
    branch: Option<String>,
    /// Counts against the configured upstream, absent without a valid upstream.
    upstream: Option<AheadBehind>,
    dirty: bool,
    untracked: Vec<String>,
}

impl WorkingStatus {
    /// Read the porcelain status, or `None` when it exceeds the output budget.
    fn read(cwd: &Path) -> Result<Option<Self>, CheckoutRuntimeError> {
        match run_git(
            cwd,
            &[
                "status",
                "--porcelain=v2",
                "--branch",
                "-z",
                "--untracked-files=all",
            ],
            &[0],
            DIFF_OUTPUT_LIMIT,
        ) {
            Ok(output) => Ok(Some(Self::parse(&output.stdout))),
            Err(error) if error.message == OUTPUT_EXCEEDED => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn parse(output: &str) -> Self {
        let mut status = Self::default();
        let mut records = output.split('\0');
        while let Some(record) = records.next() {
            if let Some(header) = record.strip_prefix("# ") {
                status.header(header);
                continue;
            }
            match record.as_bytes().first() {
                Some(b'1' | b'u') => status.dirty = true,
                // Renames and copies carry their original path in the next record.
                Some(b'2') => {
                    status.dirty = true;
                    records.next();
                }
                Some(b'?') => {
                    status.dirty = true;
                    status.untracked.extend(record.get(2..).map(str::to_owned));
                }
                _ => {}
            }
        }
        status
    }

    fn header(&mut self, header: &str) {
        if let Some(oid) = header.strip_prefix("branch.oid ") {
            self.head = (oid != "(initial)").then(|| oid.to_owned());
        } else if let Some(name) = header.strip_prefix("branch.head ") {
            self.branch = (name != "(detached)").then(|| name.to_owned());
        } else if let Some(counts) = header.strip_prefix("branch.ab ") {
            let mut fields = counts.split_whitespace();
            let ahead = fields.next().and_then(|value| value.strip_prefix('+'));
            let behind = fields.next().and_then(|value| value.strip_prefix('-'));
            self.upstream = ahead
                .and_then(|value| value.parse().ok())
                .zip(behind.and_then(|value| value.parse().ok()))
                .map(|(ahead, behind)| AheadBehind { ahead, behind });
        }
    }
}

/// URL of `origin`, else of the first remote, with `insteadOf` rewrites applied.
fn preferred_remote_url(cwd: &Path) -> Result<Option<String>, CheckoutRuntimeError> {
    let listing = git_required(cwd, &["remote", "-v"], SMALL_OUTPUT_LIMIT)?;
    let remotes: Vec<(&str, &str)> = listing
        .lines()
        .filter_map(|line| line.strip_suffix(" (fetch)")?.split_once('\t'))
        .collect();
    Ok(remotes
        .iter()
        .find(|(name, _)| *name == "origin")
        .or_else(|| remotes.first())
        .map(|(_, url)| url.trim())
        .filter(|url| !url.is_empty())
        .map(str::to_owned))
}

/// Default-branch and base references read with one `for-each-ref`; other names fall back to Git.
#[derive(Debug)]
struct RefFacts {
    queried: Vec<String>,
    /// Existing queried references, each with its short symbolic target (empty when direct) and
    /// the object it names.
    found: BTreeMap<String, (String, String)>,
}

/// The reference `origin` tracks `branch` under.
fn tracking_ref(branch: &str) -> String {
    format!("refs/remotes/origin/{branch}")
}

impl RefFacts {
    /// Query the default-branch references, the `origin` tracking ref of `branch`, and both
    /// refs a recorded `base` can exist as.
    fn read(
        cwd: &Path,
        branch: Option<&str>,
        base: Option<&str>,
    ) -> Result<Self, CheckoutRuntimeError> {
        let mut queried: Vec<String> = [
            ORIGIN_HEAD,
            "refs/heads/main",
            "refs/heads/master",
            "refs/remotes/origin/main",
            "refs/remotes/origin/master",
        ]
        .map(str::to_owned)
        .into();
        queried.extend(branch.map(tracking_ref));
        queried.extend(base.into_iter().flat_map(|base| {
            [
                format!("refs/remotes/origin/{base}"),
                format!("refs/heads/{base}"),
            ]
        }));
        let mut arguments = vec![
            "for-each-ref",
            "--format=%(refname)%09%(symref:short)%09%(objectname)",
        ];
        arguments.extend(queried.iter().map(String::as_str));
        let listing = git_required(cwd, &arguments, SMALL_OUTPUT_LIMIT)?;
        let found = listing
            .lines()
            .filter_map(|line| {
                let mut fields = line.splitn(3, '\t');
                let name = fields.next()?;
                queried.iter().any(|reference| reference == name).then(|| {
                    let target = fields.next().unwrap_or_default().to_owned();
                    let commit = fields.next().unwrap_or_default().to_owned();
                    (name.to_owned(), (target, commit))
                })
            })
            .collect();
        Ok(Self { queried, found })
    }

    /// Whether a queried reference exists.
    fn contains(&self, reference: &str) -> bool {
        self.found.contains_key(reference)
    }

    /// The object a queried reference names, or None when it does not exist.
    fn commit(&self, reference: &str) -> Option<&str> {
        self.found.get(reference).map(|(_, commit)| commit.as_str())
    }

    /// Whether `reference` exists, asking Git only for names outside the query.
    fn exists(&self, cwd: &Path, reference: &str) -> Result<bool, CheckoutRuntimeError> {
        if self.queried.iter().any(|queried| queried == reference) {
            Ok(self.contains(reference))
        } else {
            ref_exists(cwd, reference)
        }
    }

    /// Short `origin/HEAD` target, as `git symbolic-ref --short` reports it.
    fn origin_head(
        &self,
        cwd: &Path,
        common_dir: &Path,
    ) -> Result<Option<String>, CheckoutRuntimeError> {
        match self.found.get(ORIGIN_HEAD) {
            Some((target, _)) => Ok((!target.is_empty()).then(|| target.clone())),
            // for-each-ref skips a symbolic ref whose target is missing; only Git resolves it.
            None if common_dir.join(ORIGIN_HEAD).is_file() => {
                git_optional(cwd, &["symbolic-ref", "--quiet", "--short", ORIGIN_HEAD])
            }
            None => Ok(None),
        }
    }
}

/// Default-branch counts and the merge base the sidebar statistics start from.
struct Comparison {
    ahead_behind: Option<AheadBehind>,
    merge_base: Option<String>,
}

fn compare_base(
    cwd: &Path,
    refs: &RefFacts,
    base_ref: Option<&str>,
    status: &WorkingStatus,
) -> Result<Comparison, CheckoutRuntimeError> {
    let Some(branch) = status.branch.as_deref() else {
        return Ok(Comparison {
            ahead_behind: None,
            merge_base: None,
        });
    };
    let compared = base_ref
        .map(|base| comparison_base_with(base, |reference| refs.exists(cwd, reference)))
        .transpose()?;
    let ahead_behind = compared
        .as_deref()
        .map(|compared| compare_refs(cwd, compared, "HEAD"))
        .transpose()?
        .flatten();
    let merge_base = match (base_ref, compared.as_deref()) {
        (Some(base), Some(compared)) if base != branch => {
            git_optional(cwd, &["merge-base", compared, "HEAD"])?
        }
        _ => {
            let tracking = format!("refs/remotes/origin/{branch}");
            if refs.exists(cwd, &tracking)? {
                git_optional(cwd, &["merge-base", &tracking, "HEAD"])?
            } else {
                None
            }
        }
    };
    Ok(Comparison {
        ahead_behind,
        merge_base,
    })
}

/// Tracked line counts against `comparison` plus text lines of `untracked` paths, which are
/// relative to `work_tree`.
fn statistics<'a>(
    cwd: &Path,
    work_tree: &Path,
    comparison: &str,
    untracked: impl Iterator<Item = &'a String>,
) -> Result<WorkspaceDiffStat, CheckoutRuntimeError> {
    let tracked = git_required(
        cwd,
        &[
            "diff",
            "--no-ext-diff",
            "--no-color",
            "--numstat",
            "-z",
            comparison,
            "--",
        ],
        DIFF_OUTPUT_LIMIT,
    )?;
    let mut result = parse_numstat(&tracked);
    let mut remaining = DIFF_OUTPUT_LIMIT;
    for path in untracked {
        validate_relative_path(path)?;
        result.additions = result
            .additions
            .saturating_add(count_lines(&work_tree.join(path), &mut remaining)?);
    }
    Ok(result)
}

fn parse_numstat(output: &str) -> WorkspaceDiffStat {
    let mut result = WorkspaceDiffStat::default();
    let mut records = output.split('\0');
    while let Some(record) = records.next() {
        let mut fields = record.splitn(3, '\t');
        let added = fields.next().and_then(|value| value.parse::<u64>().ok());
        let removed = fields.next().and_then(|value| value.parse::<u64>().ok());
        if let (Some(added), Some(removed)) = (added, removed) {
            result.additions = result.additions.saturating_add(added);
            result.deletions = result.deletions.saturating_add(removed);
        }
        if fields.next() == Some("") {
            records.next();
            records.next();
        }
    }
    result
}

fn count_lines(path: &Path, remaining: &mut u64) -> Result<u64, CheckoutRuntimeError> {
    let metadata = fs::symlink_metadata(path).map_err(|error| super::io_error(&error))?;
    if metadata.file_type().is_symlink() {
        return Ok(1);
    }
    if !metadata.is_file() {
        return Ok(0);
    }
    let mut file = File::open(path).map_err(|error| super::io_error(&error))?;
    let mut buffer = [0; 8192];
    let mut lines = 0_u64;
    let mut last = None;
    loop {
        let length = file
            .read(&mut buffer)
            .map_err(|error| super::io_error(&error))?;
        if length == 0 {
            return Ok(lines + u64::from(last.is_some_and(|byte| byte != b'\n')));
        }
        *remaining = remaining.checked_sub(length as u64).ok_or_else(|| {
            checkout_error(
                CheckoutFailureKind::Unknown,
                "Untracked statistics exceeded the read budget",
            )
        })?;
        let bytes = &buffer[..length];
        if bytes.contains(&0) {
            return Ok(0);
        }
        lines += memchr::memchr_iter(b'\n', bytes).count() as u64;
        last = bytes.last().copied();
    }
}

#[cfg(test)]
mod tests;
