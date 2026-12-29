//! Built-in `LayerFS` managed worktree backend (Linux + macOS).
//!
//! Invokes the unmodified official `layerfs` CLI (2.0.1+) directly without requiring any external
//! `git-layerfs` helper binary. All `LayerFS` data is isolated under `<worktrees_root>/.layerfs`.

mod cli;
mod mounts;
mod operations;
mod recovery;
mod repo;

use std::path::{Path, PathBuf};
use std::process::Command;

use domain::workspace::worktrees::WorktreeError;

use super::WRITE_TIMEOUT;
use crate::support::process::{self, Bounds, RunError};

/// Configured `gitWorktreeSubcommand` value that selects Ait's built-in `LayerFS` backend.
pub(crate) const SUBCOMMAND: &str = "layerfs";

/// Whether `LayerFS` runs on this system. Elsewhere every worktree is a plain Git one.
const SUPPORTED: bool = cfg!(any(target_os = "linux", target_os = "macos"));

/// Limit for captured Git output, which lists every file of the repository; at about 100 bytes a
/// file this allows ten million.
const GIT_OUTPUT_LIMIT: u64 = 1024 * 1024 * 1024;
const GIT_ERROR_LIMIT: u64 = 16 * 1024 * 1024;

/// Git environment variables cleared when targeting an explicit `GIT_DIR` or repository path.
const GIT_LOCATION_ENV: [&str; 5] = [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_PREFIX",
];

/// Report whether `subcommand` selects Ait's built-in `LayerFS` worktree backend.
pub(crate) fn is_layerfs_subcommand(subcommand: &str) -> bool {
    subcommand == SUBCOMMAND
}

/// Report whether `path` is a mountpoint or contains an active mount beneath it.
pub(super) fn contains_mount(path: &Path) -> bool {
    mounts::contains_mount(path)
}

/// Report whether any `LayerFS` repositories have been registered under `worktrees_root`.
pub(super) fn has_registered_repositories(worktrees_root: &Path) -> bool {
    cli::LayerFsCli::for_worktrees_root(worktrees_root, None)
        .is_ok_and(|runner| runner.has_registered_repositories())
}

/// Report whether `target` is owned by Ait's `LayerFS` backend.
pub(super) fn owns_worktree(
    worktrees_root: &Path,
    program_override: Option<&Path>,
    repo_root: Option<&Path>,
    target: &Path,
) -> Result<bool, WorktreeError> {
    if !SUPPORTED {
        return Ok(false);
    }
    operations::owns_worktree(worktrees_root, program_override, repo_root, target)
}

/// Create and mount a `LayerFS`-backed worktree at `target`.
pub(super) fn add(
    worktrees_root: &Path,
    program_override: Option<&Path>,
    repo_root: &Path,
    target: &Path,
    add_arguments: &[String],
) -> Result<(), WorktreeError> {
    operations::add(
        worktrees_root,
        program_override,
        repo_root,
        target,
        add_arguments,
    )
}

/// Remove a `LayerFS`-backed worktree at `target`.
///
/// Returns `Ok(true)` if `target` was owned by `LayerFS` and removed, or `Ok(false)` if it is
/// a plain Git worktree.
pub(super) fn remove(
    worktrees_root: &Path,
    program_override: Option<&Path>,
    repo_root: Option<&Path>,
    target: &Path,
    force: bool,
) -> Result<bool, WorktreeError> {
    if !SUPPORTED {
        return Ok(false);
    }
    operations::remove(worktrees_root, program_override, repo_root, target, force)
}

/// Prune stale/unfinished `LayerFS` worktrees and run `git worktree prune`.
pub(super) fn prune(
    worktrees_root: &Path,
    program_override: Option<&Path>,
    repo_root: &Path,
) -> Result<(), WorktreeError> {
    if !SUPPORTED {
        return git_run_in_dir(repo_root, &["worktree", "prune"]);
    }
    operations::prune(worktrees_root, program_override, repo_root)
}

/// Remount all registered `LayerFS` worktrees under `worktrees_root`.
pub(super) fn mount_all(
    worktrees_root: &Path,
    program_override: Option<&Path>,
) -> Result<(), WorktreeError> {
    if !SUPPORTED {
        return Ok(());
    }
    operations::mount_all(worktrees_root, program_override)
}

/// Make the folders of unmounted `LayerFS` worktrees read-only until they are mounted again.
pub(super) fn protect_unmounted(worktrees_root: &Path) -> Result<(), WorktreeError> {
    if !SUPPORTED {
        return Ok(());
    }
    operations::protect_unmounted(worktrees_root)
}

/// Checkpoint live `LayerFS` worktrees, drop deferred branches, and compact idle Stores.
pub(super) fn sync_all(
    worktrees_root: &Path,
    program_override: Option<&Path>,
) -> Result<(), WorktreeError> {
    if !SUPPORTED {
        return Ok(());
    }
    operations::sync_all(worktrees_root, program_override)
}

/// Resolve the canonical Git common directory for `cwd`.
fn git_common_dir(cwd: &Path) -> Result<PathBuf, WorktreeError> {
    let text = git_output_in_dir(
        cwd,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?;
    PathBuf::from(&text)
        .canonicalize()
        .map_err(|error| WorktreeError::Io(format!("{text}: {error}")))
}

/// Run a Git command targeting `git_dir` and return trimmed UTF-8 stdout.
fn git_output(git_dir: &Path, arguments: &[&str]) -> Result<String, WorktreeError> {
    let mut command = git_at(git_dir);
    git_text(&mut command, git_dir, arguments)
}

/// Run a Git command targeting `git_dir`, discarding stdout.
fn git_run(git_dir: &Path, arguments: &[&str]) -> Result<(), WorktreeError> {
    let mut command = git_at(git_dir);
    git_text(&mut command, git_dir, arguments).map(|_| ())
}

/// Run a Git command inside `work_tree` with an explicit `git_dir` (no `.git` file required).
fn git_run_in_worktree(
    git_dir: &Path,
    work_tree: &Path,
    arguments: &[&str],
) -> Result<(), WorktreeError> {
    let mut command = git_at(git_dir);
    command
        .env("GIT_WORK_TREE", work_tree)
        .current_dir(work_tree);
    git_text(&mut command, work_tree, arguments).map(|_| ())
}

/// Run a Git command in `cwd` (clearing inherited `GIT_*` location overrides).
fn git_run_in_dir(cwd: &Path, arguments: &[&str]) -> Result<(), WorktreeError> {
    let mut command = git_in_dir(cwd);
    git_text(&mut command, cwd, arguments).map(|_| ())
}

/// Run a Git command in `cwd` and return trimmed UTF-8 stdout.
fn git_output_in_dir(cwd: &Path, arguments: &[&str]) -> Result<String, WorktreeError> {
    let mut command = git_in_dir(cwd);
    git_text(&mut command, cwd, arguments)
}

fn git_at(git_dir: &Path) -> Command {
    let mut command = Command::new("git");
    for name in GIT_LOCATION_ENV {
        command.env_remove(name);
    }
    command.env("GIT_DIR", git_dir);
    command
}

fn git_in_dir(cwd: &Path) -> Command {
    let mut command = Command::new("git");
    for name in GIT_LOCATION_ENV {
        command.env_remove(name);
    }
    command.current_dir(cwd);
    command
}

/// Run `command` with `arguments` and return trimmed UTF-8 stdout.
fn git_text(
    command: &mut Command,
    cwd: &Path,
    arguments: &[&str],
) -> Result<String, WorktreeError> {
    String::from_utf8(git_bytes(command, cwd, arguments)?)
        .map(|text| text.trim_end_matches(['\r', '\n']).to_owned())
        .map_err(|error| WorktreeError::Io(error.to_string()))
}

/// Run `command` with `arguments` and return its stdout, such as paths that need not be UTF-8.
fn git_bytes(
    command: &mut Command,
    cwd: &Path,
    arguments: &[&str],
) -> Result<Vec<u8>, WorktreeError> {
    git_feed(command, cwd, arguments, &[])
}

/// [`git_bytes`] with `input` as the complete standard input.
fn git_feed(
    command: &mut Command,
    cwd: &Path,
    arguments: &[&str],
    input: &[u8],
) -> Result<Vec<u8>, WorktreeError> {
    command
        .arg("--no-optional-locks")
        .args(["-c", "core.fsmonitor=false"])
        .args(arguments);
    process::disable_git_prompts(command, cwd, arguments);
    let bounds = Bounds {
        timeout: WRITE_TIMEOUT,
        stdout_limit: GIT_OUTPUT_LIMIT,
        stderr_limit: GIT_ERROR_LIMIT,
    };
    let output = process::run_bounded_with_input(command, input, bounds).map_err(|error| {
        let shown = arguments.join(" ");
        WorktreeError::Io(match error {
            RunError::Spawn(error) | RunError::Io(error) => format!("cannot run git: {error}"),
            RunError::TimedOut | RunError::Cancelled => format!("`git {shown}` timed out"),
            RunError::StdoutExceeded | RunError::StderrExceeded => {
                format!("`git {shown}` printed too much")
            }
        })
    })?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = stderr.trim();
        return Err(WorktreeError::Io(if detail.is_empty() {
            format!("`git {}` failed", arguments.join(" "))
        } else {
            format!("`git {}` failed: {detail}", arguments.join(" "))
        }));
    }
    Ok(output.stdout)
}

#[cfg(test)]
mod tests;
