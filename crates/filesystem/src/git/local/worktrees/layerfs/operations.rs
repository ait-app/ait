//! Lifecycle operations for Ait's built-in `LayerFS` worktree backend.
//!
//! Coordinates standard Git worktree registration with unmodified official `layerfs` (2.0.1+)
//! Stores, Branches, and host Workspaces, including crash/reboot remount recovery and periodic
//! checkpoint/compaction maintenance.

use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

use domain::workspace::worktrees::WorktreeError;

use super::cli::{LayerFsCli, TIMED_OUT, unique_id};
use super::mounts::{self, MountState};
use super::recovery::{
    check_out, checkpoint, is_sparse, lock, save_files, settle, unlock, write_pointer,
};
use super::repo::{
    Files, LOCK_REASON, Record, Repo, Worktree, copy_index, is_managed_lock_reason, path_candidates,
};
use super::{git_common_dir, git_output, git_output_in_dir, git_run, git_run_in_dir};

/// How long background/cleanup operations wait for the per-repository lock before giving up.
const PRUNE_WAIT: Duration = Duration::from_secs(5);

/// Create and mount a `LayerFS`-backed Git worktree at `target`.
///
/// `add_arguments` carries the branch/commit arguments produced by Ait's worktree creation plan
/// (for example `["-b", "feature", "--no-track", "refs/heads/main"]` or `["existing-branch"]`).
pub(super) fn add(
    worktrees_root: &Path,
    program_override: Option<&Path>,
    repo_root: &Path,
    target: &Path,
    add_arguments: &[String],
) -> Result<(), WorktreeError> {
    let cli = LayerFsCli::for_worktrees_root(worktrees_root, program_override)?;
    let common = git_common_dir(repo_root)?;
    let repo = Repo::open(common)?;
    let (home, store) = repo.store(&cli)?;
    let branches = local_branches(&repo)?;

    let target_str = target
        .to_str()
        .ok_or_else(|| WorktreeError::Invalid("Worktree path is not valid UTF-8".to_owned()))?;
    let mut git_args = Vec::with_capacity(7 + add_arguments.len());
    git_args.extend([
        "worktree",
        "add",
        "--no-checkout",
        "--lock",
        "--reason",
        LOCK_REASON,
        target_str,
    ]);
    git_args.extend(add_arguments.iter().map(String::as_str));
    git_run_in_dir(repo_root, &git_args)?;

    let path = target
        .canonicalize()
        .map_err(|error| WorktreeError::Io(format!("{}: {error}", target.display())))?;
    let git_dir = PathBuf::from(git_output_in_dir(
        &path,
        &["rev-parse", "--absolute-git-dir"],
    )?);
    let mut worktree = Worktree {
        git_dir,
        record: Record {
            common: repo.common.clone(),
            home,
            store,
            branch: unique_id("w"),
            path,
            device: None,
            files: Files::Adding,
            stamp: None,
        },
    };
    if let Err(cause) = fill(&cli, &repo, &mut worktree) {
        let head = git_output(&worktree.git_dir, &["symbolic-ref", "-q", "HEAD"]);
        if let Err(cleanup_error) = discard(&cli, &repo, &worktree, true) {
            return Err(WorktreeError::Io(format!(
                "{cause}; cleanup also failed: {cleanup_error}"
            )));
        }
        if let Some(created) = head.ok().filter(|head| !branches.contains(head)) {
            let _ = git_run(&repo.common, &["update-ref", "-d", &created]);
        }
        return Err(cause);
    }

    // Release the per-repository lock before running `post-checkout` in case the hook invokes Git.
    drop(repo);
    if let Ok(head) = git_output(&worktree.git_dir, &["rev-parse", "HEAD"]) {
        let zero = "0".repeat(head.len());
        let hook = [
            "hook",
            "run",
            "--ignore-missing",
            "post-checkout",
            "--",
            &zero,
            &head,
            "1",
        ];
        if let Err(error) = git_run_in_dir(&worktree.record.path, &hook) {
            tracing::warn!(
                path = %worktree.record.path.display(),
                %error,
                "post-checkout hook failed in LayerFS worktree"
            );
        }
    }
    Ok(())
}

/// Populate a newly registered worktree's `LayerFS` Branch with `HEAD`, mount it, and write `.git`.
fn fill(cli: &LayerFsCli, repo: &Repo, worktree: &mut Worktree) -> Result<(), WorktreeError> {
    worktree.save()?;
    let tree = git_output(&worktree.git_dir, &["rev-parse", "HEAD^{tree}"])?;
    let base = repo.base_for(&tree)?;
    let from = base.as_ref().map_or("main", |base| base.branch.as_str());
    cli.fork(&worktree.record.store, &worktree.record.branch, from)?;

    // LayerFS requires an empty mountpoint; remove the `.git` pointer created by `git worktree add`.
    let pointer = worktree.record.path.join(".git");
    fs::remove_file(&pointer)
        .map_err(|error| WorktreeError::Io(format!("{}: {error}", pointer.display())))?;
    mount_files(cli, worktree)?;
    if let Some(base) = &base {
        copy_index(&repo.base_index(base), &worktree.git_dir.join("index"))?;
    }
    check_out(worktree, "HEAD")?;
    save_files(cli, worktree)?;

    // A sparse checkout omits files, so other worktrees must not start from it.
    if !is_sparse(worktree) && base.as_ref().is_none_or(|base| base.tree != tree) {
        repo.replace_base(cli, worktree, &tree)?;
    }
    write_pointer(worktree)?;
    worktree.set(Files::Kept)
}

/// Remove a `LayerFS` worktree at `target`.
///
/// Returns `Ok(true)` when `target` was managed by `LayerFS` and removed, or `Ok(false)` when
/// `target` is not a `LayerFS` worktree (allowing the caller to handle plain Git worktrees).
pub(super) fn remove(
    worktrees_root: &Path,
    program_override: Option<&Path>,
    repo_root: Option<&Path>,
    target: &Path,
    force: bool,
) -> Result<bool, WorktreeError> {
    let cli = LayerFsCli::for_worktrees_root(worktrees_root, program_override)?;
    let Some(common) = resolve_common_for_target(&cli, repo_root, target)? else {
        return Ok(false);
    };
    let repo = Repo::open(common)?;
    let Some(worktree) = repo.worktree(target)? else {
        let candidates = path_candidates(target);
        if let Some(path) = repo
            .unrecorded()?
            .into_iter()
            .find(|path| candidates.contains(path))
        {
            unregister_unrecorded(&repo, &path)?;
            return Ok(true);
        }
        return Ok(false);
    };

    let path = &worktree.record.path;
    let locked = worktree.git_dir.join("locked");
    let reason = fs::read_to_string(&locked).unwrap_or_default();
    if locked.exists() && !is_managed_lock_reason(&reason) {
        return Err(WorktreeError::Io(format!(
            "{} is locked: {}",
            path.display(),
            reason.trim()
        )));
    }
    if !force {
        check_clean(&worktree)?;
    }
    discard(&cli, &repo, &worktree, force)?;
    Ok(true)
}

/// Report whether `target` is owned by Ait's `LayerFS` backend (even when currently unmounted or
/// after `gitWorktreeSubcommand` has been switched back to `"worktree"`).
///
/// # Errors
/// Returns an error when that cannot be told, so the caller does not delete it as a plain folder.
pub(super) fn owns_worktree(
    worktrees_root: &Path,
    program_override: Option<&Path>,
    repo_root: Option<&Path>,
    target: &Path,
) -> Result<bool, WorktreeError> {
    if super::super::linked_git_dir(target)
        .is_some_and(|git_dir| git_dir.join("layerfs.json").is_file())
    {
        return Ok(true);
    }
    if matches!(
        mounts::state(target),
        Ok(MountState::Live | MountState::Dead)
    ) {
        return Ok(true);
    }
    let cli = LayerFsCli::for_worktrees_root(worktrees_root, program_override)?;
    if !cli.has_registered_repositories() {
        return Ok(false);
    }
    let Some(common) = resolve_common_for_target(&cli, repo_root, target)? else {
        return Ok(false);
    };
    if !Repo::is_managed(&common) {
        return Ok(false);
    }
    // A lock that is held is no answer: a remount may be about to bring the worktree back.
    let repo = Repo::open_within(common, PRUNE_WAIT)?;
    if repo.worktree(target)?.is_some() {
        return Ok(true);
    }
    let candidates = path_candidates(target);
    let unrecorded = repo.unrecorded()?;
    Ok(unrecorded.iter().any(|path| candidates.contains(path)))
}

/// Resolve the Git common directory that owns `target`, checking `repo_root`, `target`'s `.git`,
/// and finally registered `LayerFS` repositories.
fn resolve_common_for_target(
    cli: &LayerFsCli,
    repo_root: Option<&Path>,
    target: &Path,
) -> Result<Option<PathBuf>, WorktreeError> {
    if let Some(root) = repo_root
        && let Ok(common) = git_common_dir(root)
    {
        return Ok(Some(common));
    }
    if let Ok(common) = git_common_dir(target) {
        return Ok(Some(common));
    }
    if !cli.has_registered_repositories() {
        return Ok(None);
    }
    let candidates = path_candidates(target);
    let mut unknown = None;
    for common in cli.repositories()? {
        if !Repo::is_managed(&common) {
            continue;
        }
        let repo = match Repo::open_within(common.clone(), PRUNE_WAIT) {
            Ok(repo) => repo,
            Err(error) => {
                unknown = Some(error);
                continue;
            }
        };
        let matched = repo.worktree(target)?.is_some()
            || repo
                .unrecorded()?
                .into_iter()
                .any(|path| candidates.contains(&path));
        if matched {
            return Ok(Some(common));
        }
    }
    // It can belong to a repository that could not be read.
    unknown.map_or(Ok(None), Err)
}

/// Refuse non-forced removal of a worktree that may hold unpushed or uncommitted changes.
fn check_clean(worktree: &Worktree) -> Result<(), WorktreeError> {
    let path = &worktree.record.path;
    let shown = path.display();
    if mounts::state(path)? != MountState::Live || worktree.record.files != Files::Kept {
        return Err(WorktreeError::Io(format!(
            "{shown} is not mounted, so its changes cannot be checked"
        )));
    }
    if worktree.git_dir.join("modules").exists() {
        return Err(WorktreeError::Io(format!("{shown} contains submodules")));
    }
    let status = git_output_in_dir(
        path,
        &[
            "status",
            "--porcelain",
            "--untracked-files=normal",
            "--ignore-submodules=none",
        ],
    )?;
    if status.is_empty() {
        return Ok(());
    }
    Err(WorktreeError::Io(format!(
        "{shown} has modified or untracked files"
    )))
}

/// Unmount `worktree` and delete its mountpoint, `LayerFS` Branch, and Git registration.
///
/// If unmounting fails, nothing on disk or in Git is deleted.
fn discard(
    cli: &LayerFsCli,
    repo: &Repo,
    worktree: &Worktree,
    force: bool,
) -> Result<(), WorktreeError> {
    let Record {
        store,
        branch,
        path,
        ..
    } = &worktree.record;
    let shown = path.display();
    let state = mounts::state(path)?;
    if cli.home().as_deref() == Some(&worktree.record.home) {
        match state {
            MountState::Foreign => {
                return Err(WorktreeError::Io(format!("{shown} is not a LayerFS mount")));
            }
            MountState::Live => unmount_or_verify_gone(cli, branch, path)?,
            MountState::Dead => mounts::detach_dead(path)?,
            MountState::Unmounted => {}
        }
        // Handle a Workspace left behind by a dead daemon, manual detach, or moved parent dir.
        if state != MountState::Live && cli.knows(store, branch)? {
            if let Some(moved) = moved(worktree)? {
                return Err(WorktreeError::Io(format!(
                    "{shown} is still mounted at {moved}"
                )));
            }
            match cli.unmount_discard(branch) {
                Err(refusal)
                    if state == MountState::Unmounted
                        && force
                        && refusal.kind != "Busy"
                        && refusal.kind != TIMED_OUT => {}
                Ok(()) => {}
                Err(refusal) => return Err(refusal.into()),
            }
        }
    } else if state != MountState::Unmounted || !force {
        return Err(wrong_home(worktree));
    }
    if mounts::any_within(path)? {
        return Err(WorktreeError::Io(format!(
            "something is still mounted in {shown}"
        )));
    }
    let deleted = if force {
        fs::remove_dir_all(path)
    } else {
        fs::remove_dir(path)
    };
    match deleted {
        Err(error) if error.kind() != ErrorKind::NotFound => {
            return Err(WorktreeError::Io(format!("{shown}: {error}")));
        }
        _ => {}
    }
    if cli.home().as_deref() == Some(&worktree.record.home) {
        repo.drop_branch(cli, store, branch)?;
    }
    repo.unregister(path)
}

fn unmount_or_verify_gone(
    cli: &LayerFsCli,
    branch: &str,
    path: &Path,
) -> Result<(), WorktreeError> {
    match cli.unmount_discard(branch) {
        Ok(()) => Ok(()),
        Err(refusal) if refusal.kind == "NotFound" => {
            if mounts::state(path)? == MountState::Unmounted {
                Ok(())
            } else {
                Err(refusal.into())
            }
        }
        Err(refusal) => Err(refusal.into()),
    }
}

/// Locate where `worktree`'s mount moved if an ancestor directory was renamed.
fn moved(worktree: &Worktree) -> Result<Option<String>, WorktreeError> {
    let Some(device) = &worktree.record.device else {
        return Ok(None);
    };
    let Some(path) = mounts::with_device(device)? else {
        return Ok(None);
    };
    let other = fs::read_to_string(path.join(".git"))
        .ok()
        .and_then(|text| {
            let git_dir = path.join(text.strip_prefix("gitdir:")?.trim());
            git_dir.canonicalize().ok()
        })
        .is_some_and(|git_dir| git_dir != worktree.git_dir);
    let other = other || path.file_name() != worktree.record.path.file_name();
    if path == worktree.record.path || other || mounts::state(&path)? != MountState::Live {
        return Ok(None);
    }
    Ok(Some(path.display().to_string()))
}

fn wrong_home(worktree: &Worktree) -> WorktreeError {
    WorktreeError::Io(format!(
        "LayerFS data for {} belongs to a different LayerFS home",
        worktree.record.path.display()
    ))
}

/// Delete an incomplete Git worktree registration that only contains the `.git` pointer.
fn unregister_unrecorded(repo: &Repo, path: &Path) -> Result<(), WorktreeError> {
    let shown = path.display();
    if mounts::any_within(path)? {
        return Err(WorktreeError::Io(format!(
            "something is mounted in {shown}"
        )));
    }
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            if entry.file_name() != ".git" {
                return Err(WorktreeError::Io(format!(
                    "{shown} has files from an unfinished add"
                )));
            }
        }
    }
    repo.unregister(path)
}

/// Prune missing or unfinished `LayerFS` worktrees, retry deferred branch deletions, and run
/// `git worktree prune`.
pub(super) fn prune(
    worktrees_root: &Path,
    program_override: Option<&Path>,
    repo_root: &Path,
) -> Result<(), WorktreeError> {
    let cli = LayerFsCli::for_worktrees_root(worktrees_root, program_override)?;
    let common = git_common_dir(repo_root)?;
    let repo = Repo::open_within(common, PRUNE_WAIT)?;

    for worktree in repo.worktrees()? {
        let path = &worktree.record.path;
        let gone =
            matches!(path.symlink_metadata(), Err(error) if error.kind() == ErrorKind::NotFound);
        let unfinished = worktree.record.files == Files::Adding && !is_ready(&worktree)?;
        if gone && moved(&worktree)?.is_none() && holds_changes(&cli, &worktree)? {
            tracing::warn!(
                path = %path.display(),
                "keeping LayerFS worktree registration whose mount folder is missing while LayerFS still holds data"
            );
        } else if gone {
            if let Err(error) = discard(&cli, &repo, &worktree, true) {
                tracing::warn!(path = %path.display(), %error, "could not prune missing LayerFS worktree");
            }
        } else if unfinished {
            let outcome = (|| -> Result<(), WorktreeError> {
                if mounts::state(path)? == MountState::Unmounted && worktree.has_pointer() {
                    fs::remove_file(path.join(".git"))
                        .map_err(|error| WorktreeError::Io(error.to_string()))?;
                }
                discard(&cli, &repo, &worktree, false)
            })();
            if let Err(error) = outcome {
                tracing::warn!(path = %path.display(), %error, "could not prune unfinished LayerFS worktree");
            }
        }
    }
    for path in repo.unrecorded()? {
        if let Err(error) = unregister_unrecorded(&repo, &path) {
            tracing::warn!(path = %path.display(), %error, "could not prune unrecorded LayerFS worktree");
        }
    }
    if cli.home().is_some()
        && let Err(error) = repo.drop_held_branches(&cli)
    {
        tracing::warn!(%error, "could not drop deferred LayerFS branches during prune");
    }
    git_run(&repo.common, &["worktree", "prune"])
}

fn holds_changes(cli: &LayerFsCli, worktree: &Worktree) -> Result<bool, WorktreeError> {
    let Record {
        home,
        store,
        branch,
        files,
        stamp,
        ..
    } = &worktree.record;
    if *files == Files::Adding || cli.home().as_deref() != Some(home) {
        return Ok(false);
    }
    // With a stamp, the Branch has a checkpoint of the user's files.
    Ok(matches!(files, Files::Detaching | Files::Detached)
        || stamp.is_some()
        || cli.knows(store, branch)?)
}

/// Remount every registered `LayerFS` worktree under `worktrees_root` (called at daemon startup).
pub(super) fn mount_all(
    worktrees_root: &Path,
    program_override: Option<&Path>,
) -> Result<(), WorktreeError> {
    let cli = LayerFsCli::for_worktrees_root(worktrees_root, program_override)?;
    if !cli.has_registered_repositories() {
        return Ok(());
    }
    let mut failed = 0_usize;
    for common in cli.repositories()? {
        if !common.is_dir() {
            tracing::warn!(
                common = %common.display(),
                "registered LayerFS repository directory no longer exists"
            );
            continue;
        }
        let worktrees = match Repo::open(common.clone()).and_then(|repo| repo.worktrees()) {
            Ok(worktrees) => worktrees,
            Err(error) => {
                tracing::warn!(common = %common.display(), %error, "could not list LayerFS worktrees");
                failed += 1;
                continue;
            }
        };
        // Release the repo lock between mounts so concurrent operations need not wait for all.
        for listed in worktrees {
            let path = listed.record.path;
            let done = Repo::open(common.clone()).and_then(|repo| {
                let current = repo.worktrees()?;
                current
                    .into_iter()
                    .find(|item| item.git_dir == listed.git_dir)
                    .map_or(Ok(()), |worktree| mount_one(&cli, worktree))
            });
            if let Err(error) = done {
                tracing::warn!(path = %path.display(), %error, "could not remount LayerFS worktree");
                failed += 1;
            }
        }
    }
    if failed > 0 {
        return Err(WorktreeError::Io(format!(
            "{failed} LayerFS worktree(s) could not be remounted"
        )));
    }
    Ok(())
}

/// Make the folders of unmounted worktrees read-only until they are mounted again.
///
/// Files written there meanwhile would keep the worktree from being mounted, or be hidden below
/// the mount. This reads only the mount table and Ait's records, so a hanging `LayerFS` cannot
/// delay it.
pub(super) fn protect_unmounted(worktrees_root: &Path) -> Result<(), WorktreeError> {
    let cli = LayerFsCli::for_worktrees_root(worktrees_root, None)?;
    if !cli.has_registered_repositories() {
        return Ok(());
    }
    for common in cli.repositories()? {
        if common.is_dir()
            && let Err(error) = protect_in(&cli, common.clone())
        {
            tracing::warn!(common = %common.display(), %error, "could not protect LayerFS worktrees");
        }
    }
    Ok(())
}

fn protect_in(cli: &LayerFsCli, common: PathBuf) -> Result<(), WorktreeError> {
    for worktree in Repo::open_within(common, PRUNE_WAIT)?.worktrees()? {
        let path = &worktree.record.path;
        if worktree.record.files == Files::Adding
            || cli.home().as_deref() != Some(&worktree.record.home)
            || mounts::any_within(path)?
        {
            continue;
        }
        // A folder with files is not mounted over, and its owner may still need them.
        if fs::read_dir(path).is_ok_and(|mut entries| entries.next().is_none()) {
            set_writable(path, false)?;
        }
    }
    Ok(())
}

#[cfg(unix)]
fn set_writable(folder: &Path, writable: bool) -> Result<(), WorktreeError> {
    use std::os::unix::fs::PermissionsExt;

    let set = || {
        let mode = fs::metadata(folder)?.permissions().mode() & 0o777;
        let mode = if writable {
            mode | 0o200
        } else {
            mode & !0o222
        };
        fs::set_permissions(folder, fs::Permissions::from_mode(mode))
    };
    set().map_err(|error| WorktreeError::Io(format!("{}: {error}", folder.display())))
}

#[cfg(not(unix))]
fn set_writable(_folder: &Path, _writable: bool) -> Result<(), WorktreeError> {
    Ok(())
}

/// Periodically checkpoint live `LayerFS` worktrees, mount those that lost their daemon, retry deferred branch removals, and compact
/// idle Stores that have accumulated removed branches.
pub(super) fn sync_all(
    worktrees_root: &Path,
    program_override: Option<&Path>,
) -> Result<(), WorktreeError> {
    let cli = LayerFsCli::for_worktrees_root(worktrees_root, program_override)?;
    if !cli.has_registered_repositories() {
        return Ok(());
    }
    let Some(active_home) = cli.home() else {
        return Ok(());
    };
    let mut failed = 0_usize;
    for common in cli.repositories()? {
        if !common.is_dir() {
            continue;
        }
        let Ok(repo) = Repo::open_within(common.clone(), PRUNE_WAIT) else {
            continue;
        };
        let worktrees = match repo.worktrees() {
            Ok(worktrees) => worktrees,
            Err(error) => {
                tracing::warn!(common = %common.display(), %error, "could not read LayerFS worktrees for sync");
                failed += 1;
                continue;
            }
        };
        let mut live_count = 0_usize;
        let mut busy_count = 0_usize;
        for mut worktree in worktrees {
            if worktree.record.files == Files::Adding || worktree.record.home != active_home {
                continue;
            }
            let path = worktree.record.path.clone();
            let done = match mounts::state(&path) {
                Ok(MountState::Live) if worktree.record.files == Files::Kept => {
                    live_count += 1;
                    checkpoint(&cli, &mut worktree)
                }
                // Its daemon has ended since, or an earlier mount did not finish.
                Ok(_) => {
                    let mounted = mount_one(&cli, worktree);
                    // One that cannot be mounted does not use the Store.
                    if !matches!(
                        mounts::state(&path),
                        Ok(MountState::Unmounted | MountState::Foreign)
                    ) {
                        busy_count += 1;
                    }
                    mounted
                }
                Err(error) => {
                    busy_count += 1;
                    Err(error)
                }
            };
            if let Err(error) = done {
                tracing::warn!(path = %path.display(), %error, "could not sync LayerFS worktree");
                failed += 1;
            }
        }
        if let Err(error) = repo.drop_held_branches(&cli) {
            tracing::warn!(common = %common.display(), %error, "could not drop held LayerFS branches");
            failed += 1;
        }
        // Official LayerFS 2.0.1 compacts cleanly once no workspaces are mounted and the Store's
        // idle daemon has exited; ignore busy refusals and retry on a later tick.
        if live_count == 0
            && busy_count == 0
            && repo.needs_compact()
            && !repo.has_held_branches().unwrap_or(true)
            && let Ok(Some(store)) = repo.existing_store(&cli)
            && let Ok(freed_bytes) = cli.compact(&store)
        {
            repo.clear_needs_compact();
            tracing::debug!(store, freed_bytes, "compacted idle LayerFS store");
        }
    }
    if failed > 0 {
        return Err(WorktreeError::Io(format!(
            "{failed} LayerFS sync operation(s) failed"
        )));
    }
    Ok(())
}

/// Mount `worktree` unless already mounted, and settle any interrupted recovery state.
fn mount_one(cli: &LayerFsCli, mut worktree: Worktree) -> Result<(), WorktreeError> {
    let path = worktree.record.path.clone();
    let shown = path.display();
    if cli.home().as_deref() != Some(&worktree.record.home) {
        return Err(wrong_home(&worktree));
    }
    if is_ready(&worktree)? {
        worktree.set(Files::Kept)?;
    }
    if worktree.record.files == Files::Adding {
        return Err(WorktreeError::Io(format!(
            "{shown}: interrupted add did not finish"
        )));
    }
    match mounts::state(&path)? {
        MountState::Live => return settle(cli, &mut worktree),
        MountState::Foreign => {
            return Err(WorktreeError::Io(format!(
                "something else is mounted at {shown}"
            )));
        }
        MountState::Dead => mounts::detach_dead(&path)?,
        MountState::Unmounted => {
            if cli.knows(&worktree.record.store, &worktree.record.branch)? {
                if let Some(moved) = moved(&worktree)? {
                    return Err(WorktreeError::Io(format!(
                        "{shown} is still mounted at {moved}"
                    )));
                }
                save_detached(cli, &mut worktree)?;
            }
        }
    }
    match fs::create_dir(&path) {
        Err(error) if error.kind() != ErrorKind::AlreadyExists => {
            return Err(WorktreeError::Io(format!("{shown}: {error}")));
        }
        _ => {}
    }
    let mut entries =
        fs::read_dir(&path).map_err(|error| WorktreeError::Io(format!("{shown}: {error}")))?;
    if entries.next().is_some() {
        return Err(WorktreeError::Io(format!(
            "{shown} contains files written while unmounted"
        )));
    }
    if worktree.record.files == Files::Kept {
        worktree.set(Files::Mounting)?;
    }
    lock(&worktree)?;
    set_writable(&path, true)?;
    if let Err(error) = mount_files(cli, &mut worktree) {
        unlock(&worktree);
        return Err(error);
    }
    settle(cli, &mut worktree)
}

fn save_detached(cli: &LayerFsCli, worktree: &mut Worktree) -> Result<(), WorktreeError> {
    let before = worktree.record.files.clone();
    match before {
        Files::Kept | Files::Mounting => worktree.set(Files::Detaching)?,
        Files::Detaching | Files::Detached => {}
        Files::Adding | Files::Restoring(_) => return Ok(()),
    }
    let branch = &worktree.record.branch;
    match cli.commit(branch, "saved after detach") {
        Ok(()) => worktree.set(Files::Detached),
        Err(_) => worktree.set(before),
    }
}

fn mount_files(cli: &LayerFsCli, worktree: &mut Worktree) -> Result<(), WorktreeError> {
    let Record {
        store,
        branch,
        path,
        ..
    } = &worktree.record;
    cli.mount(store, branch, branch, path)?;
    worktree.record.device = mounts::device(path)?;
    worktree.save()
}

fn is_ready(worktree: &Worktree) -> Result<bool, WorktreeError> {
    let path = &worktree.record.path;
    Ok(worktree.record.files == Files::Adding
        && mounts::state(path)? == MountState::Live
        && worktree.has_pointer())
}

fn local_branches(repo: &Repo) -> Result<HashSet<String>, WorktreeError> {
    let text = git_output(
        &repo.common,
        &["for-each-ref", "--format=%(refname)", "refs/heads"],
    )?;
    Ok(text.lines().map(str::to_owned).collect())
}
