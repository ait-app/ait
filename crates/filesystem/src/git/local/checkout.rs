//! Bounded local Git reads for checkout status, diff, and commit history.

mod base;
mod blobs;
mod branch_status;
mod branches;
mod highlight;
mod memo;
mod naming;
mod parse;
mod paths;
mod rebase;
mod renames;
mod run;
pub(crate) mod summary;
mod switch_status;
mod untracked;

use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use model::storage::daemon_config::DaemonConfigStore;

use crate::git::ports::checkout::{
    AheadBehind, CheckoutBranchResolution, CheckoutBranchSource, CheckoutBranchSuggestion,
    CheckoutCommit, CheckoutCommits, CheckoutDiff, CheckoutDiffCompare, CheckoutDiffMode,
    CheckoutFailureKind, CheckoutMergeStrategy, CheckoutRuntime, CheckoutRuntimeError,
    CheckoutStashEntry, CheckoutStatus, ParsedDiffFile,
};
use crate::support::process::CURRENT_BRANCH_ARGUMENTS;
use crate::support::{budget, directory};
use branches::{
    list_branch_suggestions, normalize_branch_name, ref_exists, resolve_branch,
    validate_branch_name, validate_branch_slug, validate_ref,
};
use parse::{commit_records, diff_sections, parse_diff, parse_diff_section};
use run::{
    GitInvocation, GitRunOptions, checkout_error, git_optional, git_required, git_write,
    git_write_noninteractive, io_error, run_git, run_git_raw, run_git_with_interaction,
};
use switch_status::SwitchObstacle;

const READ_TIMEOUT: Duration = Duration::from_secs(10);
const WRITE_TIMEOUT: Duration = Duration::from_secs(120);
const SMALL_OUTPUT_LIMIT: u64 = 256 * 1024;
const STDERR_LIMIT: u64 = 64 * 1024;
const DIFF_OUTPUT_LIMIT: u64 = 4 * 1024 * 1024;
const COMMIT_OUTPUT_LIMIT: u64 = 4 * 1024 * 1024;
const BASE_COMMIT_LIMIT: usize = 10;
const UNTRACKED_DIFF_LIMIT: usize = 256;
const COMMIT_FIELD_SEPARATOR: char = '\0';
const COMMIT_RECORD_SEPARATOR: char = '\x1e';
const OUTPUT_EXCEEDED: &str = "Git output exceeded the configured limit";

/// Bounded Git adapter with a syntax cache and server-owned managed worktree root.
#[derive(Debug, Clone)]
pub struct LocalCheckout {
    managed_worktrees_root: PathBuf,
    config: Option<Arc<dyn DaemonConfigStore>>,
    layerfs_program: Option<PathBuf>,
    highlighter: Arc<highlight::DiffHighlighter>,
    memo: Arc<memo::DiffMemo>,
    untracked: Arc<untracked::UntrackedPatches>,
    renames: Arc<renames::RenameCache>,
    clean_summary: Arc<summary::CleanSummaryCache>,
}

impl LocalCheckout {
    /// Configure the server-owned worktree root.
    #[must_use]
    pub fn new(managed_worktrees_root: PathBuf) -> Self {
        Self {
            managed_worktrees_root,
            config: None,
            layerfs_program: None,
            highlighter: Arc::new(highlight::DiffHighlighter::default()),
            memo: Arc::new(memo::DiffMemo::default()),
            untracked: Arc::new(untracked::UntrackedPatches::default()),
            renames: Arc::new(renames::RenameCache::default()),
            clean_summary: Arc::new(summary::CleanSummaryCache::default()),
        }
    }

    /// Return this adapter with live Host `config` for Git worktree lookups.
    #[must_use]
    pub fn with_daemon_config(mut self, config: Arc<dyn DaemonConfigStore>) -> Self {
        self.config = Some(config);
        self
    }

    #[cfg(test)]
    pub(crate) fn with_layerfs_program(mut self, program: PathBuf) -> Self {
        self.layerfs_program = Some(program);
        self
    }

    fn inspect(&self, cwd: &str) -> Result<CheckoutStatus, CheckoutRuntimeError> {
        let cwd = expanded_directory(cwd)?;
        let repo_root = match git_optional(&cwd, &["rev-parse", "--show-toplevel"])? {
            Some(root) => canonical_git_path(&root)?,
            None => {
                return Ok(CheckoutStatus {
                    can_isolate_directory: super::worktrees::can_isolate(
                        &self.managed_worktrees_root,
                        self.config.as_deref(),
                        &cwd,
                    ),
                    ..CheckoutStatus::default()
                });
            }
        };
        let git_dirs = git_required(
            &cwd,
            &[
                "rev-parse",
                "--path-format=absolute",
                "--git-common-dir",
                "--absolute-git-dir",
            ],
            SMALL_OUTPUT_LIMIT,
        )?;
        let (common_dir, git_dir) = git_dirs.split_once('\n').ok_or_else(|| {
            checkout_error(CheckoutFailureKind::Unknown, "Unexpected Git layout output")
        })?;
        let common_dir = canonical_git_path(common_dir)?;
        let main_repo_root = main_repo_root(&common_dir);
        let managed = self.is_managed_worktree(&repo_root, main_repo_root.as_ref());
        let current_branch = git_optional(&cwd, &CURRENT_BRANCH_ARGUMENTS)?;
        let (dirty, has_conflicts) = working_tree_state(&cwd)?;
        let remotes = lines(&git_required(&cwd, &["remote"], SMALL_OUTPUT_LIMIT)?);
        let preferred_remote = preferred_remote(&remotes);
        let remote_url = preferred_remote
            .map(|remote| checkout_remote_url(&cwd, remote))
            .transpose()?
            .flatten();
        let branch_status = branch_status::read(
            &cwd,
            current_branch.as_deref(),
            preferred_remote.map(String::as_str),
            has_conflicts,
        )?;
        let base_ref = match base::recorded_in(&cwd, Path::new(git_dir.trim()))? {
            Some(base) => Some(base),
            None => resolve_default_branch(&cwd, current_branch.as_deref())?,
        };
        let ahead_behind = match (&base_ref, &current_branch) {
            (Some(base), Some(_)) => compare_refs(&cwd, &comparison_base(&cwd, base)?, "HEAD")?,
            _ => None,
        };
        let upstream_ref = git_optional(
            &cwd,
            &[
                "rev-parse",
                "--verify",
                "--quiet",
                "--symbolic-full-name",
                "@{upstream}",
            ],
        )?;
        let upstream_counts = match &upstream_ref {
            Some(upstream) if branch_status.remote_ref.as_ref() == Some(upstream) => {
                branch_status.ahead_behind
            }
            Some(upstream) => compare_refs(&cwd, upstream, "HEAD")?,
            None => None,
        };
        let linked_main = main_repo_root
            .filter(|main| main != &repo_root)
            .map(|path| path_text(&path))
            .transpose()?;
        let repo_root = path_text(&repo_root)?;
        let main_repo_root = if managed {
            Some(linked_main.unwrap_or_else(|| repo_root.clone()))
        } else {
            linked_main
        };
        Ok(CheckoutStatus {
            is_git: true,
            repo_root: Some(repo_root),
            main_repo_root,
            current_branch,
            is_dirty: Some(dirty),
            branch_status: Some(branch_status),
            base_ref,
            ahead_behind,
            upstream_ref,
            ahead_of_origin: upstream_counts.map(|counts| counts.ahead),
            behind_of_origin: upstream_counts.map(|counts| counts.behind),
            has_remote: !remotes.is_empty(),
            remote_url,
            is_managed_worktree: managed,
            can_isolate_directory: false,
        })
    }
}

impl LocalCheckout {
    /// Whether `repo_root` is a linked worktree below the server-owned worktree root.
    fn is_managed_worktree(&self, repo_root: &Path, main_repo_root: Option<&PathBuf>) -> bool {
        is_below(&self.managed_worktrees_root, repo_root)
            && main_repo_root.is_some_and(|main| main != repo_root)
    }
}

/// Main checkout owning a canonical `common_dir`, when it is a non-bare `.git` directory.
fn main_repo_root(common_dir: &Path) -> Option<PathBuf> {
    common_dir
        .file_name()
        .is_some_and(|name| name == ".git")
        .then(|| common_dir.parent().map(Path::to_path_buf))
        .flatten()
}

impl LocalCheckout {
    /// Append the patch of every untracked file to `text`.
    ///
    /// # Returns
    /// `false` when the files or their patches exceed the diff limits.
    fn append_untracked(
        &self,
        cwd: &Path,
        compare: &CheckoutDiffCompare,
        text: &mut String,
    ) -> Result<bool, CheckoutRuntimeError> {
        let listed = match run_git(
            cwd,
            &["ls-files", "--others", "--exclude-standard", "-z"],
            &[0],
            SMALL_OUTPUT_LIMIT,
        ) {
            Ok(output) => output.stdout,
            Err(error) if error.message == OUTPUT_EXCEEDED => return Ok(false),
            Err(error) => return Err(error),
        };
        let paths = listed
            .split('\0')
            .filter(|path| !path.is_empty())
            .collect::<Vec<_>>();
        // Each untracked file not seen unchanged before costs one `git diff --no-index` process.
        if paths.len() > UNTRACKED_DIFF_LIMIT {
            return Ok(false);
        }
        let patches = match self.untracked.read(cwd, &paths, compare.ignore_whitespace) {
            Ok(patches) => patches,
            Err(error) if error.message == OUTPUT_EXCEEDED => return Ok(false),
            Err(error) => return Err(error),
        };
        let total = patches
            .iter()
            .fold(text.len(), |total, patch| total.saturating_add(patch.len()));
        if u64::try_from(total).unwrap_or(u64::MAX) > DIFF_OUTPUT_LIMIT {
            return Ok(false);
        }
        text.reserve(total - text.len());
        for patch in patches {
            text.push_str(&patch);
        }
        Ok(true)
    }

    /// Parse and highlight the patches in `text`, reusing every unchanged file from earlier
    /// diffs. Tokens are skipped when the response could not carry them anyway.
    fn files(
        &self,
        cwd: &Path,
        text: &str,
        old_ref: &str,
        new_ref: Option<&str>,
    ) -> Vec<ParsedDiffFile> {
        let cwd_text = cwd.to_string_lossy();
        let mut entries = diff_sections(text)
            .filter_map(|section| {
                let key = memo::key(&cwd_text, old_ref, new_ref, section);
                match self.memo.get(&key) {
                    Some(remembered) => Some((key, remembered.file, !remembered.highlighted)),
                    None => parse_diff_section(section).map(|file| (key, file, true)),
                }
            })
            .collect::<Vec<_>>();
        // Output is sorted by path below, so files needing work can move to the front.
        entries.sort_by_key(|(_, _, fresh)| !fresh);
        let pending = entries.iter().filter(|(_, _, fresh)| *fresh).count();
        let (keys, mut files): (Vec<_>, Vec<_>) = entries
            .into_iter()
            .map(|(key, file, _)| (key, file))
            .unzip();
        let content_bytes = files
            .iter()
            .flat_map(|file| &file.hunks)
            .flat_map(|hunk| &hunk.lines)
            .map(|line| line.content.len())
            .sum::<usize>();
        // Tokens repeat every line's text, so a response with them encodes the content twice.
        let highlighted = content_bytes.saturating_mul(2) <= budget::OUTPUT_BUDGET;
        if highlighted {
            self.highlighter
                .highlight(&mut files[..pending], cwd, old_ref, new_ref);
        }
        for (key, file) in keys.into_iter().zip(&files).take(pending) {
            self.memo.insert(
                key,
                memo::Remembered {
                    file: file.clone(),
                    highlighted,
                },
            );
        }
        files.sort_by(|left, right| left.path.cmp(&right.path));
        files
    }
}

impl CheckoutRuntime for LocalCheckout {
    fn status(&self, cwd: &str) -> Result<CheckoutStatus, CheckoutRuntimeError> {
        self.inspect(cwd)
    }

    fn refresh(&self, cwd: &str) -> Result<(), CheckoutRuntimeError> {
        self.inspect(cwd).map(|_| ())
    }

    fn diff(
        &self,
        cwd: &str,
        compare: &CheckoutDiffCompare,
    ) -> Result<CheckoutDiff, CheckoutRuntimeError> {
        let cwd = require_git_root(cwd)?;
        let mut arguments = vec![
            "diff".to_owned(),
            "--no-ext-diff".to_owned(),
            // A textconv driver is a configured command, and its output is not the file.
            "--no-textconv".to_owned(),
            "--no-color".to_owned(),
            "--find-renames".to_owned(),
        ];
        if compare.ignore_whitespace {
            arguments.push("--ignore-all-space".to_owned());
        }
        let (old_ref, new_ref) = match compare.mode {
            CheckoutDiffMode::Uncommitted => {
                let head = diff_head(&cwd)?;
                arguments.push(head.clone());
                (head, None)
            }
            CheckoutDiffMode::Base => {
                let base = diff_base(&cwd, compare.base_ref.as_deref())?.ok_or_else(|| {
                    checkout_error(
                        CheckoutFailureKind::Unknown,
                        "Unable to resolve comparison base",
                    )
                })?;
                verify_commit(&cwd, &base)?;
                let merge_base =
                    git_required(&cwd, &["merge-base", &base, "HEAD"], SMALL_OUTPUT_LIMIT)?;
                arguments.push(merge_base.clone());
                let head = diff_head(&cwd)?;
                arguments.push(head.clone());
                (merge_base, Some(head))
            }
            CheckoutDiffMode::All => {
                let start = all_changes_start(&cwd, compare.base_ref.as_deref())?;
                arguments.push(start.clone());
                (start, None)
            }
        };
        let argument_refs = arguments.iter().map(String::as_str).collect::<Vec<_>>();
        let tracked = match run_git(&cwd, &argument_refs, &[0], DIFF_OUTPUT_LIMIT) {
            Ok(output) => output.stdout,
            Err(error) if error.message == OUTPUT_EXCEEDED => {
                return Ok(too_large_diff());
            }
            Err(error) => return Err(error),
        };
        let mut text = tracked;
        // Untracked files belong to every comparison whose new side is the working tree.
        if new_ref.is_none() && !self.append_untracked(&cwd, compare, &mut text)? {
            return Ok(too_large_diff());
        }
        Ok(CheckoutDiff {
            files: self.files(&cwd, &text, &old_ref, new_ref.as_deref()),
            diff_too_large: false,
        })
    }

    fn commits(&self, cwd: &str) -> Result<CheckoutCommits, CheckoutRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        if git_optional(&cwd, &["rev-parse", "--verify", "HEAD^{commit}"])?.is_none() {
            return Ok(CheckoutCommits {
                base_ref: None,
                commits: Vec::new(),
            });
        }
        let Some(current_branch) = git_optional(&cwd, &CURRENT_BRANCH_ARGUMENTS)? else {
            return Ok(CheckoutCommits {
                base_ref: None,
                commits: Vec::new(),
            });
        };
        let workspace_base = base::resolve(&cwd, Some(&current_branch))?;
        let comparison_base = workspace_base
            .filter(|base| base != &current_branch)
            .map(|base| most_ahead_base_ref(&cwd, &base))
            .transpose()?;
        let (workspace_records, base_revision) = if let Some(base) = &comparison_base {
            verify_commit(&cwd, base)?;
            let merge_base = git_optional(&cwd, &["merge-base", base, "HEAD"])?;
            (
                commit_records(&cwd, &format!("{base}..HEAD"), None)?,
                merge_base,
            )
        } else {
            (Vec::new(), Some("HEAD".to_owned()))
        };
        let base_records = match base_revision {
            Some(revision) => commit_records(&cwd, &revision, Some(BASE_COMMIT_LIMIT))?,
            None => Vec::new(),
        };
        let workspace_shas = workspace_records
            .iter()
            .map(|record| record.sha.clone())
            .collect::<BTreeSet<_>>();
        let unpushed = git_required(
            &cwd,
            &["rev-list", "HEAD", "--not", "--remotes"],
            COMMIT_OUTPUT_LIMIT,
        )?
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect::<BTreeSet<_>>();
        let commits = workspace_records
            .into_iter()
            .chain(base_records)
            .map(|record| CheckoutCommit {
                is_on_remote: !unpushed.contains(&record.sha),
                is_on_base: !workspace_shas.contains(&record.sha),
                sha: record.sha,
                short_sha: record.short_sha,
                subject: record.subject,
                author_name: record.author_name,
                author_date: record.author_date,
                files: record.files,
            })
            .collect();
        Ok(CheckoutCommits {
            base_ref: comparison_base.map(|base| short_branch(&base).to_owned()),
            commits,
        })
    }

    fn commit_file_diff(
        &self,
        cwd: &str,
        sha: &str,
        path: &str,
    ) -> Result<Option<ParsedDiffFile>, CheckoutRuntimeError> {
        let cwd = require_git_root(cwd)?;
        validate_commit(sha)?;
        validate_relative_path(path)?;
        verify_commit(&cwd, sha)?;
        let renames = self.renames.read(&cwd, sha)?;
        let mut arguments = vec![
            "--literal-pathspecs",
            "show",
            sha,
            "--format=",
            "--diff-merges=first-parent",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "-M",
            "--",
        ];
        if let Some(old_path) = renames.get(path) {
            arguments.push(old_path);
        }
        arguments.push(path);
        let output = run_git(&cwd, &arguments, &[0], DIFF_OUTPUT_LIMIT)?.stdout;
        if output.trim().is_empty() {
            return Ok(None);
        }
        let mut file = parse_diff(&output)
            .into_iter()
            .find(|file| file.path == path);
        if let Some(file) = &mut file {
            self.highlighter.highlight(
                std::slice::from_mut(file),
                &cwd,
                &format!("{sha}^"),
                Some(sha),
            );
        }
        Ok(file)
    }

    fn validate_branch(
        &self,
        cwd: &str,
        branch: &str,
    ) -> Result<CheckoutBranchResolution, CheckoutRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        resolve_branch(&cwd, branch)
    }

    fn branch_suggestions(
        &self,
        cwd: &str,
        query: Option<&str>,
        limit: usize,
    ) -> Result<Vec<CheckoutBranchSuggestion>, CheckoutRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        list_branch_suggestions(&cwd, query, limit)
    }

    fn switch_branch(
        &self,
        cwd: &str,
        branch: &str,
    ) -> Result<CheckoutBranchSource, CheckoutRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        // Every refusal that a stash cannot fix comes before the working tree check, so a
        // dirty tree is reported only when it is the one obstacle.
        match resolve_branch(&cwd, branch)? {
            CheckoutBranchResolution::Local(name) => {
                require_branch_free(&cwd, &name, self.config.as_deref())?;
                require_switchable(&cwd)?;
                let current = git_optional(&cwd, &CURRENT_BRANCH_ARGUMENTS)?;
                if current.as_deref() != Some(name.as_str()) {
                    git_write(&cwd, &["checkout", &name])?;
                }
                Ok(CheckoutBranchSource::Local)
            }
            CheckoutBranchResolution::RemoteOnly { name, remote_ref } => {
                require_switchable(&cwd)?;
                git_write(&cwd, &["checkout", "-b", &name, "--track", &remote_ref])?;
                Ok(CheckoutBranchSource::Remote)
            }
            CheckoutBranchResolution::NotFound => Err(checkout_error(
                CheckoutFailureKind::Unknown,
                format!("Branch not found: {}", branch.trim()),
            )),
        }
    }

    fn rename_branch(&self, cwd: &str, branch: &str) -> Result<String, CheckoutRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        let branch = validate_branch_slug(branch)?;
        let current = git_optional(&cwd, &CURRENT_BRANCH_ARGUMENTS)?;
        if current.is_none() {
            return Err(checkout_error(
                CheckoutFailureKind::Unknown,
                "Cannot rename branch in detached HEAD state",
            ));
        }
        git_write(&cwd, &["branch", "-m", &branch])?;
        git_required(&cwd, &CURRENT_BRANCH_ARGUMENTS, SMALL_OUTPUT_LIMIT)
    }

    fn commit(&self, cwd: &str, message: &str, add_all: bool) -> Result<(), CheckoutRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        let message = message.trim();
        if message.is_empty() {
            return Err(checkout_error(
                CheckoutFailureKind::Unknown,
                "Commit message is required",
            ));
        }
        if add_all {
            // Staging an unmerged path marks it resolved, conflict markers included.
            if lists_unmerged_paths(&cwd)? {
                return Err(checkout_error(
                    CheckoutFailureKind::MergeConflict,
                    "Resolve the conflicted files and stage them with git add before committing",
                ));
            }
            git_write(&cwd, &["add", "-A"])?;
        }
        git_write(&cwd, &["commit", "-m", message]).map(|_| ())
    }

    fn merge_to_base(
        &self,
        cwd: &str,
        base_ref: Option<&str>,
        strategy: CheckoutMergeStrategy,
        require_clean_target: bool,
    ) -> Result<(), CheckoutRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        if require_clean_target {
            require_clean(&cwd)?;
        }
        let current = current_branch(&cwd, "merge")?;
        let base = operation_base(&cwd, base_ref, Some(&current))?;
        let base = local_base_name(&base)?;
        if base == current {
            return Ok(());
        }
        verify_local_branch(&cwd, &base)?;
        let operation_cwd = worktree_for_branch(&cwd, &base, self.config.as_deref())?
            .unwrap_or_else(|| cwd.clone());
        let same_checkout = operation_cwd == cwd;
        let original = git_optional(&operation_cwd, &CURRENT_BRANCH_ARGUMENTS)?;
        let mut cleanup = merge_cleanup(&operation_cwd);
        // The name alone would merge a tag that shares it.
        let source = format!("refs/heads/{current}");
        let outcome = (|| {
            git_write(&operation_cwd, &["checkout", &base])?;
            match strategy {
                CheckoutMergeStrategy::Merge => merge_branch(&operation_cwd, &source),
                CheckoutMergeStrategy::Squash => {
                    if cleanup == MergeCleanup::Abort {
                        // Only a squash this call started may be undone with `reset --merge`.
                        cleanup = MergeCleanup::SquashReset;
                    }
                    git_write(&operation_cwd, &["merge", "--squash", &source])?;
                    let message = format!("Squash merge {current} into {base}");
                    git_write(&operation_cwd, &["commit", "-m", &message]).map(|_| ())
                }
            }
        })();
        let outcome = abort_merge_on_conflict(&operation_cwd, outcome, cleanup);
        if same_checkout
            && original.as_deref().is_some_and(|name| name != base)
            && let Some(original) = original
        {
            let _ = git_write(&operation_cwd, &["checkout", &original]);
        }
        outcome
    }

    fn merge_from_base(
        &self,
        cwd: &str,
        base_ref: Option<&str>,
        require_clean_target: bool,
    ) -> Result<(), CheckoutRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        if require_clean_target {
            require_clean(&cwd)?;
        }
        let current = current_branch(&cwd, "merge")?;
        let base = operation_base(&cwd, base_ref, Some(&current))?;
        let base = most_ahead_base_ref(&cwd, &base)?;
        if base.strip_prefix("refs/heads/") == Some(current.as_str()) {
            return Ok(());
        }
        let cleanup = merge_cleanup(&cwd);
        let outcome = merge_branch(&cwd, &base);
        abort_merge_on_conflict(&cwd, outcome, cleanup)
    }

    fn reset_workspace(&self, cwd: &str, initial_branch: &str) -> Result<(), CheckoutRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        if !self
            .inspect(cwd.to_str().ok_or_else(|| {
                checkout_error(CheckoutFailureKind::NotAllowed, "Invalid checkout path")
            })?)?
            .is_managed_worktree
        {
            return Err(checkout_error(
                CheckoutFailureKind::NotAllowed,
                "Only managed workspaces can be reset",
            ));
        }
        let initial_branch = validate_branch_name(initial_branch)?;
        git_required(
            &cwd,
            &["check-ref-format", "--branch", &initial_branch],
            SMALL_OUTPUT_LIMIT,
        )?;
        let current = current_branch(&cwd, "reset")?;
        require_origin(&cwd)?;
        let workspace_ref = format!("refs/heads/{initial_branch}");
        let recorded_base = base::recorded(&cwd)?;
        let (base_branch, workspace_tip) =
            origin_reset_branches(&cwd, &workspace_ref, recorded_base.as_deref())?;
        let remote_ref = format!("refs/remotes/origin/{base_branch}");
        let fetch_refspec = format!("+refs/heads/{base_branch}:{remote_ref}");
        git_write_noninteractive(&cwd, &["fetch", "--no-tags", "origin", &fetch_refspec])?;
        verify_commit(&cwd, &remote_ref)?;
        if current != initial_branch {
            if ref_exists(&cwd, &format!("refs/heads/{initial_branch}"))? {
                git_write(&cwd, &["checkout", "--force", &initial_branch, "--"])?;
            } else {
                git_write(&cwd, &["branch", "-m", "--", &initial_branch])?;
            }
        }
        git_write(&cwd, &["reset", "--hard", &remote_ref])?;
        // The second force flag includes untracked nested repositories; ignored files stay.
        git_write(&cwd, &["clean", "-ffd", "--quiet"])?;
        if let Some(workspace_tip) = workspace_tip {
            let lease = format!("--force-with-lease={workspace_ref}:{workspace_tip}");
            let push_refspec = format!("HEAD:{workspace_ref}");
            git_write_noninteractive(
                &cwd,
                &["push", &lease, "--no-follow-tags", "origin", &push_refspec],
            )
            .map_err(|error| {
                checkout_error(
                    error.kind,
                    format!(
                        "Local workspace was reset, but resetting origin/{initial_branch} failed: {}",
                        error.message
                    ),
                )
            })?;
        }
        git_write(
            &cwd,
            &[
                "config",
                "--local",
                &format!("branch.{initial_branch}.ait-reset-at"),
                &chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            ],
        )?;
        // Renaming a branch preserves its old PR upstream and fork push target.
        // A reset workspace must resolve and publish its initial branch independently.
        for setting in ["remote", "merge", "pushRemote", "gh-merge-base"] {
            run_git(
                &cwd,
                &[
                    "config",
                    "--local",
                    "--unset-all",
                    &format!("branch.{initial_branch}.{setting}"),
                ],
                &[0, 5],
                SMALL_OUTPUT_LIMIT,
            )?;
        }
        Ok(())
    }

    fn set_base(&self, cwd: &str, base_ref: &str) -> Result<String, CheckoutRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        base::set(&cwd, base_ref)
    }

    fn pull(&self, cwd: &str) -> Result<(), CheckoutRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        current_branch(&cwd, "pull")?;
        require_origin(&cwd)?;
        // Git refuses to pull over an operation in progress, and undoing that failed pull would
        // abort the operation instead.
        rebase::require_no_operation_in_progress(&cwd, "pulling")?;
        let outcome = git_write(&cwd, &["pull"]).map(|_| ());
        if outcome.is_err() {
            abort_pull_state(&cwd);
        }
        outcome
    }

    fn rebase(&self, cwd: &str) -> Result<(), CheckoutRuntimeError> {
        rebase::rebase(cwd)
    }

    fn push(&self, cwd: &str) -> Result<(), CheckoutRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        let current = current_branch(&cwd, "push")?;
        if let Some((remote, head)) = configured_push_target(&cwd, &current)? {
            return git_write(&cwd, &["push", &remote, &format!("HEAD:refs/heads/{head}")])
                .map(|_| ());
        }
        if let Some((remote, head)) = remote_upstream(&cwd, &current)? {
            return git_write(
                &cwd,
                &["push", "-u", &remote, &format!("HEAD:refs/heads/{head}")],
            )
            .map(|_| ());
        }
        require_origin(&cwd)?;
        // The bare name is ambiguous as a source when a tag shares it.
        git_write(
            &cwd,
            &[
                "push",
                "-u",
                "origin",
                &format!("HEAD:refs/heads/{current}"),
            ],
        )
        .map(|_| ())
    }

    fn discard_changes(&self, cwd: &str, paths: &[String]) -> Result<(), CheckoutRuntimeError> {
        let cwd = require_git_root(cwd)?;
        if paths.is_empty() {
            return Err(checkout_error(
                CheckoutFailureKind::NotAllowed,
                "At least one checkout path is required",
            ));
        }
        for path in paths {
            validate_relative_path(path)?;
        }
        let refs = paths.iter().map(String::as_str).collect::<Vec<_>>();
        discard_paths(&cwd, &refs)
    }

    fn stash_save(&self, cwd: &str, branch: Option<&str>) -> Result<(), CheckoutRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        let branch = branch.map(str::trim).filter(|branch| !branch.is_empty());
        let message = format!("ait-auto-stash: {}", branch.unwrap_or("unnamed"));
        git_write(
            &cwd,
            &["stash", "push", "--include-untracked", "-m", &message],
        )
        .map(|_| ())
    }

    fn stash_pop(&self, cwd: &str, index: usize) -> Result<(), CheckoutRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        git_write(&cwd, &["stash", "pop", &format!("stash@{{{index}}}")]).map(|_| ())
    }

    fn stashes(
        &self,
        cwd: &str,
        paseo_only: bool,
    ) -> Result<Vec<CheckoutStashEntry>, CheckoutRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        let output = git_required(
            &cwd,
            &["stash", "list", "--format=%gd%x00%s"],
            COMMIT_OUTPUT_LIMIT,
        )?;
        Ok(parse_stashes(&output, paseo_only))
    }
}

const fn too_large_diff() -> CheckoutDiff {
    CheckoutDiff {
        files: Vec::new(),
        diff_too_large: true,
    }
}

fn expanded_directory(value: &str) -> Result<PathBuf, CheckoutRuntimeError> {
    directory::existing_directory(value)
        .map_err(|error| checkout_error(CheckoutFailureKind::NotAllowed, error.to_string()))
}

fn require_git_directory(value: &str) -> Result<PathBuf, CheckoutRuntimeError> {
    let cwd = expanded_directory(value)?;
    git_root_at(&cwd)?;
    Ok(cwd)
}

fn require_git_root(value: &str) -> Result<PathBuf, CheckoutRuntimeError> {
    let cwd = expanded_directory(value)?;
    canonical_git_path(&git_root_at(&cwd)?)
}

fn git_root_at(cwd: &Path) -> Result<String, CheckoutRuntimeError> {
    git_optional(cwd, &["rev-parse", "--show-toplevel"])?.ok_or_else(|| {
        checkout_error(
            CheckoutFailureKind::NotGitRepository,
            "Not a git repository",
        )
    })
}

fn canonical_git_path(value: &str) -> Result<PathBuf, CheckoutRuntimeError> {
    PathBuf::from(value.trim()).canonicalize().map_err(|error| {
        checkout_error(
            CheckoutFailureKind::Unknown,
            format!("Resolve Git path: {error}"),
        )
    })
}

fn is_below(root: &Path, candidate: &Path) -> bool {
    let Ok(root) = root.canonicalize() else {
        return false;
    };
    let Ok(candidate) = candidate.canonicalize() else {
        return false;
    };
    let Ok(relative) = candidate.strip_prefix(root) else {
        return false;
    };
    let mut components = relative.components();
    matches!(components.next(), Some(Component::Normal(_)))
        && matches!(components.next(), Some(Component::Normal(_)))
        && components.next().is_none()
}

fn path_text(path: &Path) -> Result<String, CheckoutRuntimeError> {
    path.to_str().map(str::to_owned).ok_or_else(|| {
        checkout_error(
            CheckoutFailureKind::NotAllowed,
            "Checkout path is not valid UTF-8",
        )
    })
}

// Keep the repository identity available to pasted GitHub links when
// insteadOf points Git at a local cache. A network rewrite still wins.
fn checkout_remote_url(cwd: &Path, remote: &str) -> Result<Option<String>, CheckoutRuntimeError> {
    let expanded = git_optional(cwd, &["remote", "get-url", remote])?;
    if expanded
        .as_deref()
        .is_some_and(|url| Path::new(url).is_absolute() || url.starts_with("file://"))
        && let Some(configured) =
            git_optional(cwd, &["config", "--get", &format!("remote.{remote}.url")])?
        && (configured.starts_with("https://github.com/")
            || configured.starts_with("git@github.com:")
            || configured.starts_with("ssh://git@github.com/"))
        && !configured.contains(['?', '#', '\n', '\r'])
    {
        return Ok(Some(configured));
    }
    Ok(expanded)
}

/// Remote whose same-named branch workspace actions compare with: `origin`, else the first.
fn preferred_remote(remotes: &[String]) -> Option<&String> {
    remotes
        .iter()
        .find(|remote| remote.as_str() == "origin")
        .or_else(|| remotes.first())
}

fn lines(value: &str) -> Vec<String> {
    value
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect()
}

fn resolve_default_branch(
    cwd: &Path,
    current_branch: Option<&str>,
) -> Result<Option<String>, CheckoutRuntimeError> {
    let origin_head = git_optional(
        cwd,
        &[
            "symbolic-ref",
            "--quiet",
            "--short",
            "refs/remotes/origin/HEAD",
        ],
    )?;
    Ok(default_branch_from(
        origin_head.as_deref(),
        current_branch,
        |reference| {
            run_git(
                cwd,
                &["show-ref", "--verify", "--quiet", reference],
                &[0],
                SMALL_OUTPUT_LIMIT,
            )
            .is_ok()
        },
    ))
}

/// Default branch: the short `origin/HEAD` target without its remote, else the first existing
/// local `main` or `master` reported by `local_exists`, else `current_branch`.
fn default_branch_from(
    origin_head: Option<&str>,
    current_branch: Option<&str>,
    mut local_exists: impl FnMut(&str) -> bool,
) -> Option<String> {
    if let Some(remote) = origin_head {
        return Some(remote.strip_prefix("origin/").unwrap_or(remote).to_owned());
    }
    ["main", "master"]
        .into_iter()
        .find(|branch| local_exists(&format!("refs/heads/{branch}")))
        .or(current_branch)
        .map(str::to_owned)
}

fn compare_refs(
    cwd: &Path,
    base: &str,
    target: &str,
) -> Result<Option<AheadBehind>, CheckoutRuntimeError> {
    let Some(output) = git_optional(
        cwd,
        &[
            "rev-list",
            "--left-right",
            "--count",
            &format!("{base}...{target}"),
        ],
    )?
    else {
        return Ok(None);
    };
    let mut fields = output.split_whitespace();
    let behind = fields.next().and_then(|value| value.parse::<u64>().ok());
    let ahead = fields.next().and_then(|value| value.parse::<u64>().ok());
    Ok(ahead
        .zip(behind)
        .map(|(ahead, behind)| AheadBehind { ahead, behind }))
}

fn working_tree_state(cwd: &Path) -> Result<(bool, bool), CheckoutRuntimeError> {
    match working_status(cwd)? {
        Some(status) => Ok((
            !status.is_empty(),
            branch_status::porcelain_has_conflicts(&status),
        )),
        // Too many changes to list: the tree is dirty, and unmerged paths are listed apart.
        None => Ok((true, lists_unmerged_paths(cwd)?)),
    }
}

// Whether any path is unmerged; a list of unmerged paths that exceeds the output limit has some.
fn lists_unmerged_paths(cwd: &Path) -> Result<bool, CheckoutRuntimeError> {
    match run_git(
        cwd,
        &["diff", "--name-only", "--diff-filter=U"],
        &[0],
        SMALL_OUTPUT_LIMIT,
    ) {
        Ok(output) => Ok(!output.stdout.trim().is_empty()),
        Err(error) if error.message == OUTPUT_EXCEEDED => Ok(true),
        Err(error) => Err(error),
    }
}

// Porcelain status, or `None` when it exceeds the output limit; it is then certainly dirty.
fn working_status(cwd: &Path) -> Result<Option<String>, CheckoutRuntimeError> {
    match git_required(
        cwd,
        &["status", "--porcelain=v1", "--untracked-files=normal"],
        SMALL_OUTPUT_LIMIT,
    ) {
        Ok(status) => Ok(Some(status)),
        Err(error) if error.message == OUTPUT_EXCEEDED => Ok(None),
        Err(error) => Err(error),
    }
}

fn require_clean(cwd: &Path) -> Result<(), CheckoutRuntimeError> {
    if working_status(cwd)?.is_some_and(|status| status.is_empty()) {
        Ok(())
    } else {
        Err(uncommitted_changes())
    }
}

/// Refuse a branch switch from a working tree with unmerged paths, a moved, added or removed
/// submodule, or other changes, in that order, naming the obstacle so that only changes a stash
/// can save read as uncommitted. Changes inside a submodule's own working tree do not count:
/// checking out another branch leaves them alone. One status run, with the repository's own
/// submodule ignore settings, decides.
fn require_switchable(cwd: &Path) -> Result<(), CheckoutRuntimeError> {
    let status = match git_required(
        cwd,
        &["status", "--porcelain=v2", "--untracked-files=normal"],
        SMALL_OUTPUT_LIMIT,
    ) {
        Ok(status) => status,
        // Too many changes to list: only unmerged paths are told apart.
        Err(error) if error.message == OUTPUT_EXCEEDED => {
            return Err(if lists_unmerged_paths(cwd)? {
                unmerged_paths()
            } else {
                uncommitted_changes()
            });
        }
        Err(error) => return Err(error),
    };
    match switch_status::obstacle(&status) {
        None => Ok(()),
        Some(SwitchObstacle::Unmerged) => Err(unmerged_paths()),
        Some(SwitchObstacle::Submodule) => Err(checkout_error(
            CheckoutFailureKind::NotAllowed,
            "A submodule was moved, added or removed. Commit or restore it before switching branches.",
        )),
        Some(SwitchObstacle::Changes) => Err(uncommitted_changes()),
    }
}

fn unmerged_paths() -> CheckoutRuntimeError {
    checkout_error(
        CheckoutFailureKind::MergeConflict,
        "Resolve the conflicted files or abort the operation in progress before switching branches.",
    )
}

// The client offers to stash and retry on this exact wording, so it names nothing else.
fn uncommitted_changes() -> CheckoutRuntimeError {
    checkout_error(
        CheckoutFailureKind::Unknown,
        "Working directory has uncommitted changes.",
    )
}

/// Refuse local `branch` when a worktree other than the checkout containing `cwd` has it
/// checked out: Git would refuse the checkout only after the user had stashed for it.
fn require_branch_free(
    cwd: &Path,
    branch: &str,
    config: Option<&dyn DaemonConfigStore>,
) -> Result<(), CheckoutRuntimeError> {
    let Some(holder) = worktree_for_branch(cwd, branch, config)? else {
        return Ok(());
    };
    let checkout = canonical_git_path(&git_root_at(cwd)?)?;
    // A worktree whose directory is gone cannot be this checkout; Git still holds its branch.
    if holder.canonicalize().is_ok_and(|holder| holder == checkout) {
        return Ok(());
    }
    Err(checkout_error(
        CheckoutFailureKind::NotAllowed,
        format!(
            "Branch {branch} is checked out in another worktree at {}",
            holder.display()
        ),
    ))
}

fn current_branch(cwd: &Path, operation: &str) -> Result<String, CheckoutRuntimeError> {
    git_optional(cwd, &CURRENT_BRANCH_ARGUMENTS)?.ok_or_else(|| {
        checkout_error(
            CheckoutFailureKind::Unknown,
            format!("Unable to determine current branch for {operation}"),
        )
    })
}

fn operation_base(
    cwd: &Path,
    requested: Option<&str>,
    current: Option<&str>,
) -> Result<String, CheckoutRuntimeError> {
    requested
        .map(str::trim)
        .filter(|base| !base.is_empty())
        .map(str::to_owned)
        .map_or_else(|| base::resolve(cwd, current), |base| Ok(Some(base)))?
        .ok_or_else(|| {
            checkout_error(
                CheckoutFailureKind::Unknown,
                "Unable to determine base branch for merge",
            )
        })
}

fn local_base_name(base: &str) -> Result<String, CheckoutRuntimeError> {
    if base.starts_with("refs/remotes/") && !base.starts_with("refs/remotes/origin/") {
        return Err(checkout_error(
            CheckoutFailureKind::Unknown,
            format!("No local merge target is recorded for base ref {base}"),
        ));
    }
    normalize_branch_name(base)?
        .ok_or_else(|| checkout_error(CheckoutFailureKind::NotAllowed, "Invalid base branch"))
}

fn verify_local_branch(cwd: &Path, branch: &str) -> Result<(), CheckoutRuntimeError> {
    if ref_exists(cwd, &format!("refs/heads/{branch}"))? {
        Ok(())
    } else {
        Err(checkout_error(
            CheckoutFailureKind::Unknown,
            format!("Base branch not found locally: {branch}"),
        ))
    }
}

fn worktree_for_branch(
    cwd: &Path,
    branch: &str,
    config: Option<&dyn DaemonConfigStore>,
) -> Result<Option<PathBuf>, CheckoutRuntimeError> {
    let subcommand = super::worktree_subcommand(config)
        .map_err(|error| checkout_error(CheckoutFailureKind::Unknown, error.to_string()))?;
    let list_subcommand = super::worktrees::list_subcommand(subcommand.as_str());
    let output = git_required(
        cwd,
        &[list_subcommand, "list", "--porcelain"],
        COMMIT_OUTPUT_LIMIT,
    )?;
    let wanted = format!("refs/heads/{branch}");
    let mut path = None;
    for line in output.lines() {
        if let Some(value) = line.strip_prefix("worktree ") {
            path = Some(PathBuf::from(value));
        } else if line.strip_prefix("branch ") == Some(wanted.as_str()) {
            return Ok(path);
        }
    }
    Ok(None)
}

/// Full ref of the branch `base` stands for. A full ref is kept and must exist; a branch name is
/// its local branch or its `origin` branch, whichever is ahead of the other, and the local one
/// when neither is.
fn most_ahead_base_ref(cwd: &Path, base: &str) -> Result<String, CheckoutRuntimeError> {
    if base.starts_with("refs/heads/") || base.starts_with("refs/remotes/") {
        if ref_exists(cwd, base)? {
            return Ok(base.to_owned());
        }
        return Err(checkout_error(
            CheckoutFailureKind::Unknown,
            format!("Base ref not found: {base}"),
        ));
    }
    let name = local_base_name(base)?;
    let local = format!("refs/heads/{name}");
    let origin = format!("refs/remotes/origin/{name}");
    match (ref_exists(cwd, &local)?, ref_exists(cwd, &origin)?) {
        (true, false) => Ok(local),
        (false, true) => Ok(origin),
        (false, false) => Err(checkout_error(
            CheckoutFailureKind::Unknown,
            format!("Base branch not found locally or on origin: {name}"),
        )),
        (true, true) => {
            let counts = compare_refs(cwd, &local, &origin)?;
            if counts.is_some_and(|counts| counts.ahead > counts.behind) {
                Ok(origin)
            } else {
                Ok(local)
            }
        }
    }
}

/// The branch a full `reference` names, as Git prints it: a local branch by its name, a
/// remote-tracking branch as `<remote>/<name>`.
fn short_branch(reference: &str) -> &str {
    reference
        .strip_prefix("refs/heads/")
        .or_else(|| reference.strip_prefix("refs/remotes/"))
        .unwrap_or(reference)
}

/// Merge the branch `reference`, a full ref, into the checked-out branch. The name alone would
/// merge a tag that shares it; the merge commit still reads as `git merge <name>` writes it.
fn merge_branch(cwd: &Path, reference: &str) -> Result<(), CheckoutRuntimeError> {
    let message = merge_message(cwd, reference)?;
    git_write(cwd, &["merge", "--no-log", "-m", &message, reference]).map(|_| ())
}

/// Message Git composes for merging the branch `reference`, a full ref, under its short name,
/// with the repository's own `merge.log` and `merge.suppressDest` settings.
fn merge_message(cwd: &Path, reference: &str) -> Result<String, CheckoutRuntimeError> {
    let tip = git_required(
        cwd,
        &["rev-parse", "--verify", &format!("{reference}^{{commit}}")],
        SMALL_OUTPUT_LIMIT,
    )?;
    let kind = if reference.starts_with("refs/remotes/") {
        "remote-tracking branch"
    } else {
        "branch"
    };
    // One line of `FETCH_HEAD`, the form `git merge` itself hands to this command.
    let merged = format!("{tip}\t\t{kind} '{}' of .\n", short_branch(reference));
    let output = run_git_raw(
        cwd,
        GitInvocation {
            arguments: &["fmt-merge-msg"],
            input: Some(merged.as_bytes()),
            accepted_exit_codes: &[0],
            output_limit: COMMIT_OUTPUT_LIMIT,
        },
        GitRunOptions {
            timeout: READ_TIMEOUT,
            noninteractive: false,
        },
    )?;
    Ok(String::from_utf8_lossy(&output.stdout)
        .trim_end()
        .to_owned())
}

fn comparison_base(cwd: &Path, base: &str) -> Result<String, CheckoutRuntimeError> {
    comparison_base_with(base, |reference| ref_exists(cwd, reference))
}

/// Full comparison ref for `base`: full refs are kept, and a branch name becomes its origin
/// tracking ref when `exists` reports it, else its local branch ref. A bare name would resolve
/// to a tag that shares it.
fn comparison_base_with(
    base: &str,
    exists: impl FnOnce(&str) -> Result<bool, CheckoutRuntimeError>,
) -> Result<String, CheckoutRuntimeError> {
    if base.starts_with("refs/heads/") || base.starts_with("refs/remotes/") {
        return Ok(base.to_owned());
    }
    let name = local_base_name(base)?;
    let origin = format!("refs/remotes/origin/{name}");
    if exists(&origin)? {
        Ok(origin)
    } else {
        Ok(format!("refs/heads/{name}"))
    }
}

/// How a failed merge may clean up the checkout it ran in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MergeCleanup {
    /// Unmerged paths predate the merge; another operation owns them and they are kept.
    Preserve,
    /// A regular merge records `MERGE_HEAD`; `merge --abort` restores the pre-merge state.
    Abort,
    /// `merge --squash` records no `MERGE_HEAD`; `reset --merge` drops only its conflicts.
    SquashReset,
}

/// Choose cleanup before a merge starts: an in-progress rebase, cherry-pick or stash pop with
/// unmerged paths makes git refuse the merge, and its staged resolutions must survive.
fn merge_cleanup(cwd: &Path) -> MergeCleanup {
    if has_unmerged_paths(cwd) {
        MergeCleanup::Preserve
    } else {
        MergeCleanup::Abort
    }
}

fn has_unmerged_paths(cwd: &Path) -> bool {
    git_optional(cwd, &["diff", "--name-only", "--diff-filter=U"])
        .ok()
        .flatten()
        .is_some_and(|paths| !paths.is_empty())
}

fn abort_merge_on_conflict(
    cwd: &Path,
    result: Result<(), CheckoutRuntimeError>,
    cleanup: MergeCleanup,
) -> Result<(), CheckoutRuntimeError> {
    let Err(mut error) = result else {
        return Ok(());
    };
    if error.kind != CheckoutFailureKind::MergeConflict && !has_unmerged_paths(cwd) {
        return Err(error);
    }
    error.kind = CheckoutFailureKind::MergeConflict;
    match cleanup {
        MergeCleanup::Preserve => {}
        // Without MERGE_HEAD this fails harmlessly and leaves the checkout untouched.
        MergeCleanup::Abort => {
            let _ = git_write(cwd, &["merge", "--abort"]);
        }
        MergeCleanup::SquashReset => {
            let _ = git_write(cwd, &["reset", "--merge"]);
        }
    }
    Err(error)
}

fn require_origin(cwd: &Path) -> Result<(), CheckoutRuntimeError> {
    let remotes = lines(&git_required(cwd, &["remote"], SMALL_OUTPUT_LIMIT)?);
    if remotes.iter().any(|remote| remote == "origin") {
        Ok(())
    } else {
        Err(checkout_error(
            CheckoutFailureKind::Unknown,
            "Remote 'origin' is not configured.",
        ))
    }
}

/// Ask origin for the branch a reset lands on and for the tip of `workspace_ref` there.
///
/// The branch is `recorded_base` when given, which origin must have, else origin's default
/// branch.
fn origin_reset_branches(
    cwd: &Path,
    workspace_ref: &str,
    recorded_base: Option<&str>,
) -> Result<(String, Option<String>), CheckoutRuntimeError> {
    let base_ref = recorded_base.map(|base| format!("refs/heads/{base}"));
    let mut arguments = vec!["ls-remote", "--symref", "origin", "HEAD", workspace_ref];
    arguments.extend(base_ref.as_deref());
    let output = git_write_noninteractive(cwd, &arguments)?;
    let tip = |wanted: &str| {
        output.lines().find_map(|line| {
            let (revision, reference) = line.split_once('\t')?;
            (reference == wanted && !revision.starts_with("ref: ")).then(|| revision.to_owned())
        })
    };
    let branch = match (recorded_base, &base_ref) {
        (Some(base), Some(base_ref)) if tip(base_ref).is_some() => base,
        (Some(base), _) => {
            return Err(checkout_error(
                CheckoutFailureKind::Unknown,
                format!("Base branch {base} was not found on origin; choose another base branch"),
            ));
        }
        (None, _) => output
            .lines()
            .find_map(|line| {
                line.strip_prefix("ref: refs/heads/")
                    .and_then(|name| name.strip_suffix("\tHEAD"))
            })
            .ok_or_else(|| {
                checkout_error(
                    CheckoutFailureKind::Unknown,
                    "Unable to resolve origin's default branch",
                )
            })?,
    };
    let branch = validate_branch_name(branch)?;
    git_required(
        cwd,
        &["check-ref-format", "--branch", &branch],
        SMALL_OUTPUT_LIMIT,
    )?;
    Ok((branch, tip(workspace_ref)))
}

/// Abort the merge or rebase a failed pull left behind. No operation was in progress before the
/// pull, so a remaining one is the one it started; without one both commands fail harmlessly.
fn abort_pull_state(cwd: &Path) {
    let _ = git_write(cwd, &["merge", "--abort"]);
    let _ = git_write(cwd, &["rebase", "--abort"]);
}

fn configured_push_target(
    cwd: &Path,
    branch: &str,
) -> Result<Option<(String, String)>, CheckoutRuntimeError> {
    let Some(remote) = git_optional(
        cwd,
        &["config", "--get", &format!("branch.{branch}.pushRemote")],
    )?
    else {
        return Ok(None);
    };
    let Some(refspec) = git_optional(cwd, &["config", "--get", &format!("remote.{remote}.push")])?
    else {
        return Ok(None);
    };
    if git_optional(cwd, &["config", "--get", &format!("remote.{remote}.url")])?.is_none() {
        return Ok(None);
    }
    let normalized = refspec.trim().strip_prefix('+').unwrap_or(refspec.trim());
    Ok(normalized
        .strip_prefix("HEAD:refs/heads/")
        .map(str::trim)
        .filter(|head| !head.is_empty())
        .map(|head| (remote, head.to_owned())))
}

// Remote name and branch of the current `branch`'s resolvable upstream, read from its
// configuration because remote names may contain '/'. A local-branch upstream (remote ".")
// has none.
fn remote_upstream(
    cwd: &Path,
    branch: &str,
) -> Result<Option<(String, String)>, CheckoutRuntimeError> {
    if git_optional(cwd, &["rev-parse", "--verify", "--quiet", "@{upstream}"])?.is_none() {
        return Ok(None);
    }
    let Some(remote) = git_optional(
        cwd,
        &["config", "--get", &format!("branch.{branch}.remote")],
    )?
    .filter(|remote| remote != ".") else {
        return Ok(None);
    };
    let merge = git_optional(cwd, &["config", "--get", &format!("branch.{branch}.merge")])?;
    let head = merge
        .as_deref()
        .and_then(|merge| merge.strip_prefix("refs/heads/"))
        .filter(|head| !head.is_empty())
        .ok_or_else(|| checkout_error(CheckoutFailureKind::Unknown, "Invalid upstream branch"))?;
    Ok(Some((remote, head.to_owned())))
}

fn discard_paths(cwd: &Path, paths: &[&str]) -> Result<(), CheckoutRuntimeError> {
    let mut reset = vec!["--literal-pathspecs", "reset", "-q", "HEAD", "--"];
    reset.extend_from_slice(paths);
    if git_write(cwd, &reset).is_err() {
        let mut remove = vec![
            "--literal-pathspecs",
            "rm",
            "--cached",
            "-r",
            "-q",
            "--ignore-unmatch",
            "--",
        ];
        remove.extend_from_slice(paths);
        git_write(cwd, &remove)?;
    }
    // Explicit, so `status.showUntrackedFiles=no` cannot hide the files to clean. `normal`
    // reports an untracked directory as one entry, which `git clean` then removes whole.
    let mut status = vec![
        "--literal-pathspecs",
        "status",
        "--porcelain=v1",
        "--untracked-files=normal",
        "-z",
        "--",
    ];
    status.extend_from_slice(paths);
    let output = git_write(cwd, &status)?;
    let mut tracked = Vec::new();
    let mut untracked = Vec::new();
    let mut tokens = output.split('\0');
    while let Some(token) = tokens.next() {
        if token.len() < 4 {
            continue;
        }
        let state = &token[..2];
        let path = &token[3..];
        if state.starts_with('R') || state.starts_with('C') {
            let _ = tokens.next();
        }
        if state == "??" {
            untracked.push(path);
        } else {
            tracked.push(path);
        }
    }
    if !tracked.is_empty() {
        let mut checkout = vec!["--literal-pathspecs", "checkout", "-q", "--"];
        checkout.extend(tracked);
        git_write(cwd, &checkout)?;
    }
    if !untracked.is_empty() {
        let mut clean = vec!["--literal-pathspecs", "clean", "-fd", "-q", "--"];
        clean.extend(untracked);
        git_write(cwd, &clean)?;
    }
    Ok(())
}

fn parse_stashes(output: &str, paseo_only: bool) -> Vec<CheckoutStashEntry> {
    output
        .lines()
        .filter_map(|line| {
            let (reference, message) = line.split_once('\0')?;
            let index = reference
                .split_once('{')?
                .1
                .strip_suffix('}')?
                .parse::<usize>()
                .ok()?;
            // Keep the existing wire field names; ownership is exclusively Ait's.
            let owned = message
                .split_once(": ")
                .and_then(|(_, subject)| subject.strip_prefix("ait-auto-stash: "));
            let branch = owned
                .map(str::trim)
                .filter(|branch| !branch.is_empty())
                .map(str::to_owned);
            let is_paseo = owned.is_some();
            (!paseo_only || is_paseo).then(|| CheckoutStashEntry {
                index,
                message: message.to_owned(),
                branch,
                is_paseo,
            })
        })
        .collect()
}

fn validate_commit(value: &str) -> Result<(), CheckoutRuntimeError> {
    if !(4..=64).contains(&value.len()) || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(checkout_error(
            CheckoutFailureKind::NotAllowed,
            "Invalid commit identity",
        ));
    }
    Ok(())
}

fn validate_relative_path(value: &str) -> Result<(), CheckoutRuntimeError> {
    let path = Path::new(value);
    if value.is_empty()
        || value.len() > 4096
        || path.is_absolute()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(checkout_error(
            CheckoutFailureKind::NotAllowed,
            "Invalid checkout-relative path",
        ));
    }
    Ok(())
}

fn verify_commit(cwd: &Path, revision: &str) -> Result<(), CheckoutRuntimeError> {
    validate_ref(revision)?;
    git_required(
        cwd,
        &["rev-parse", "--verify", &format!("{revision}^{{commit}}")],
        SMALL_OUTPUT_LIMIT,
    )
    .map(|_| ())
}

fn diff_head(cwd: &Path) -> Result<String, CheckoutRuntimeError> {
    match head_commit(cwd)? {
        Some(head) => Ok(head),
        None => empty_tree(cwd),
    }
}

fn head_commit(cwd: &Path) -> Result<Option<String>, CheckoutRuntimeError> {
    git_optional(cwd, &["rev-parse", "--verify", "HEAD^{commit}"])
}

fn empty_tree(cwd: &Path) -> Result<String, CheckoutRuntimeError> {
    // Git reads empty stdin here. Resolve its empty tree using the repository's object format,
    // so staged and unstaged files remain visible before the first SHA-1 or SHA-256 commit.
    git_required(
        cwd,
        &["hash-object", "-t", "tree", "--stdin"],
        SMALL_OUTPUT_LIMIT,
    )
}

/// Comparison ref for the `requested` base, else for the checkout's recorded or default base
/// branch; `None` when the checkout has neither. The ref is safe to pass to Git, but nothing
/// here checks that it names a commit.
fn diff_base(cwd: &Path, requested: Option<&str>) -> Result<Option<String>, CheckoutRuntimeError> {
    let requested = requested.map(str::trim).filter(|base| !base.is_empty());
    let Some(base) = requested.map_or_else(
        || base::resolve(cwd, None),
        |base| Ok(Some(base.to_owned())),
    )?
    else {
        return Ok(None);
    };
    validate_ref(&base)?;
    comparison_base(cwd, &base).map(Some)
}

/// Revision the working tree is compared against to show every change of the checkout: the merge
/// base of `HEAD` and the base branch. It is `HEAD` when the checkout has no base branch, when
/// that branch names no commit (a pruned default branch, for one) or shares no ancestor, and the
/// empty tree before the first commit, as the sidebar statistics count them.
fn all_changes_start(
    cwd: &Path,
    requested_base: Option<&str>,
) -> Result<String, CheckoutRuntimeError> {
    let base = diff_base(cwd, requested_base)?;
    let Some(head) = head_commit(cwd)? else {
        return empty_tree(cwd);
    };
    // No output covers both a base that shares no ancestor and one Git cannot resolve.
    let merge_base = match base {
        Some(base) => git_optional(cwd, &["merge-base", &base, "HEAD"])?,
        None => None,
    };
    Ok(merge_base.unwrap_or(head))
}

impl CheckoutDiff {
    /// Parse a bounded PR patch and highlight its committed sides, never the working tree.
    pub(crate) fn from_review_patch(cwd: &Path, patch: &str, base: &str, head: &str) -> Self {
        let mut files = parse_diff(patch);
        highlight::DiffHighlighter::default().highlight(&mut files, cwd, base, Some(head));
        Self {
            files,
            diff_too_large: false,
        }
    }
}

#[cfg(test)]
mod tests;
