//! Decide which files a worktree has after a mount, and make them match what Git has.
//!
//! Released versions of `LayerFS` drop what was not committed when their daemon dies. The mount
//! then shows the last checkpoint, or the checkout `add` made. Under a HEAD or an index that has
//! moved since, those files would look like someone had reverted the user's commits.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::Command;

use domain::workspace::worktrees::WorktreeError;

use super::cli::{BAD_ANSWER, LayerFsCli, TIMED_OUT, unique_id};
use super::mounts::bytes_to_path;
use super::repo::{Files, LOCK_REASON, PLAIN_INDEX, Repo, Worktree, copy_index, io_error};
use super::{git_at, git_bytes, git_feed, git_output, git_run_in_worktree, git_text};

/// Files in a worktree's Git directory belonging to an interrupted merge/rebase/cherry-pick.
const STOPPED: [&str; 11] = [
    "MERGE_HEAD",
    "MERGE_MSG",
    "MERGE_MODE",
    "MERGE_AUTOSTASH",
    "AUTO_MERGE",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "REBASE_HEAD",
    "sequencer",
    "rebase-merge",
    "rebase-apply",
];

/// Commit the files of a worktree in use, unless they and Git's state are as in its last commit.
pub(super) fn checkpoint(cli: &LayerFsCli, worktree: &mut Worktree) -> Result<(), WorktreeError> {
    let state = git_state(worktree)?;
    if worktree.last_state().as_ref() == Some(&state)
        && !cli.has_changes(&worktree.record.branch)?
    {
        return worktree.stamp_pointer();
    }
    // When Git runs meanwhile, its state is another one afterwards, and the files do not pass for
    // those of that state.
    let committed = worktree.take_snapshot(&state).and_then(|snapshot| {
        match cli.commit(&worktree.record.branch, "ait checkpoint") {
            Ok(()) => worktree.drop_snapshots(Some(&snapshot)),
            Err(refusal) => {
                // Each one has a copy of the index. Without a clear refusal the commit
                // can exist, or still be made.
                if ![TIMED_OUT, BAD_ANSWER].contains(&refusal.kind.as_str()) {
                    snapshot.drop_files()?;
                }
                Err(refusal.into())
            }
        }
    });
    // Until `.git` has its new time it is not the current one, so a process killed before this
    // never makes old files pass for the latest.
    committed.and(worktree.stamp_pointer())
}

/// Bring the files of a mounted worktree to [`Files::Kept`].
pub(super) fn settle(cli: &LayerFsCli, worktree: &mut Worktree) -> Result<(), WorktreeError> {
    let current = worktree.is_current();
    match worktree.record.files.clone() {
        Files::Adding => return Ok(()),
        // `git worktree repair` writes `.git` again, which changes its time.
        Files::Kept if worktree.has_pointer() => worktree.stamp_pointer()?,
        Files::Kept => {}
        Files::Detached => take_back(cli, worktree)?,
        Files::Detaching if current => take_back(cli, worktree)?,
        // Writing `.git` was the last step.
        Files::Mounting | Files::Restoring(_) if current => worktree.set(Files::Kept)?,
        Files::Restoring(folder) => restore(worktree, &folder)?,
        Files::Mounting | Files::Detaching => {
            let state = worktree.snapshot().and_then(|snapshot| snapshot.state());
            if state.is_some() && state == Some(git_state(worktree)?) {
                write_pointer(worktree)?;
                worktree.set(Files::Kept)?;
                tracing::warn!(
                    path = %worktree.record.path.display(),
                    "LayerFS had not kept the changes since the last checkpoint; the files are \
                     as they were then"
                );
            } else {
                let folder = set_aside(worktree)?;
                worktree.set(Files::Restoring(folder.clone()))?;
                restore(worktree, &folder)?;
            }
        }
    }
    unlock(worktree);
    Ok(())
}

/// Keep Git from changing anything until [`settle`] knows which files these are.
///
/// A checkpoint can have a `.git`, and then Git would take old files for the user's latest. If
/// Ait is killed, the lock stays, and the next mount goes on.
pub(super) fn lock(worktree: &Worktree) -> Result<(), WorktreeError> {
    if is_locked(worktree) {
        return Ok(());
    }
    let path = worktree.git_dir.join("index.lock");
    // A Git process that was cut off when the files went away leaves one too.
    let aside = worktree.git_dir.join(unique_id("before-mount.lock"));
    match fs::rename(&path, &aside) {
        Err(error) if error.kind() != ErrorKind::NotFound => return Err(io_error(&path, &error)),
        _ => {}
    }
    fs::write(&path, LOCK_REASON).map_err(|error| io_error(&path, &error))
}

pub(super) fn unlock(worktree: &Worktree) {
    if is_locked(worktree) {
        let _ = fs::remove_file(worktree.git_dir.join("index.lock"));
    }
}

/// Report whether the lock on the index is that of [`lock`].
fn is_locked(worktree: &Worktree) -> bool {
    fs::read(worktree.git_dir.join("index.lock")).is_ok_and(|text| text == LOCK_REASON.as_bytes())
}

/// Commit the files to the worktree's `LayerFS` Branch, with the index that matches them. The
/// folder must have no `.git`; see [`Files`].
pub(super) fn save_files(cli: &LayerFsCli, worktree: &Worktree) -> Result<(), WorktreeError> {
    cli.commit(&worktree.record.branch, "ait-layerfs")?;
    worktree.keep_index(&worktree.saved_index())
}

/// Make the files and the index those of `tree`, writing only files that differ from the index.
pub(super) fn check_out(worktree: &Worktree, tree: &str) -> Result<(), WorktreeError> {
    git_run_in_worktree(
        &worktree.git_dir,
        &worktree.record.path,
        &[&PLAIN_INDEX[..], &["read-tree", "-u", "--reset", tree]].concat(),
    )
}

/// Write the `.git` file that makes the folder a worktree.
pub(super) fn write_pointer(worktree: &Worktree) -> Result<(), WorktreeError> {
    let path = worktree.pointer();
    let text = format!("gitdir: {}\n", worktree.git_dir.display());
    fs::write(&path, text).map_err(|error| io_error(&path, &error))?;
    worktree.stamp_pointer()
}

fn remove_pointer(worktree: &Worktree) -> Result<(), WorktreeError> {
    let path = worktree.pointer();
    match fs::remove_file(&path) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(io_error(&path, &error)),
        _ => Ok(()),
    }
}

/// Report whether Git leaves files of HEAD out of the folder.
pub(super) fn is_sparse(worktree: &Worktree) -> bool {
    let setting = ["config", "--type=bool", "--get", "core.sparseCheckout"];
    git_output(&worktree.git_dir, &setting).is_ok_and(|value| value == "true")
}

/// What Git has checked out and staged: HEAD, a hash of the index, and what stopped halfway.
fn git_state(worktree: &Worktree) -> Result<String, WorktreeError> {
    // It fails on a branch without commits.
    let head = ["rev-parse", "--verify", "--quiet", "HEAD"];
    let head = git_output(&worktree.git_dir, &head).unwrap_or_default();
    // `-v` tells which files Git does not look at.
    let staged = git_bytes(
        &mut git_on_files(worktree, None),
        &worktree.record.path,
        &["ls-files", "-v", "--stage", "-z"],
    )?;
    // FNV-1a: the standard library's hash can differ in the next build.
    let hash = staged.iter().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3)
    });
    let stopped: Vec<&str> = STOPPED
        .into_iter()
        .filter(|name| worktree.git_dir.join(name).symlink_metadata().is_ok())
        .collect();
    Ok(format!("{head} {hash:x} {}", stopped.join(",")))
}

/// Make the Branch as after `add` again: without `.git`, which it got when it was detached.
fn take_back(cli: &LayerFsCli, worktree: &mut Worktree) -> Result<(), WorktreeError> {
    if worktree.record.files != Files::Detached {
        worktree.set(Files::Detached)?;
    }
    remove_pointer(worktree)?;
    save_files(cli, worktree)?;
    // They are of earlier commits, and this one has no `.git`.
    worktree.drop_snapshots(None)?;
    write_pointer(worktree)?;
    worktree.set(Files::Kept)
}

/// Make the files those of HEAD. `folder` is what [`set_aside`] answered.
fn restore(worktree: &mut Worktree, folder: &str) -> Result<(), WorktreeError> {
    let lost = worktree.git_dir.join(folder);
    // From here on the folder is no worktree for Git, until all is done.
    remove_pointer(worktree)?;
    // So a lock that is not ours is from a Git process that was killed, maybe in the last try.
    lock(worktree)?;
    for name in STOPPED {
        match fs::rename(worktree.git_dir.join(name), lost.join(name)) {
            Err(error) if error.kind() != ErrorKind::NotFound => {
                return Err(io_error(Path::new(name), &error));
            }
            _ => {}
        }
    }
    // On a branch without commits, what is staged takes the place of HEAD.
    let tree = git_output(&worktree.git_dir, &["rev-parse", "HEAD^{tree}"]).or_else(|_| {
        let mut command = git_at(&worktree.git_dir);
        command.env("GIT_INDEX_FILE", lost.join("index"));
        git_text(&mut command, &worktree.git_dir, &["write-tree"])
    })?;
    copy_index(&lost.join("files-index"), &worktree.git_dir.join("index"))?;
    unlock(worktree);
    check_out(worktree, &tree)?;
    write_pointer(worktree)?;
    worktree.set(Files::Kept)?;
    let _ = fs::remove_file(lost.join("files-index"));
    tracing::warn!(
        path = %worktree.record.path.display(),
        backup = %lost.display(),
        "LayerFS had not kept the changes since the last commit; the files are a checkout of HEAD"
    );
    Ok(())
}

/// Save what [`restore`] replaces: the index, in a new folder of the Git directory that this
/// answers, and changes in the files, which can be nowhere else.
fn set_aside(worktree: &Worktree) -> Result<String, WorktreeError> {
    let folder = unique_id("before-mount");
    let lost = worktree.git_dir.join(&folder);
    let saved = Repo::saved_folder(&worktree.record.common, &folder);
    fs::create_dir(&lost).map_err(|error| io_error(&lost, &error))?;
    let copy = || -> Result<(), WorktreeError> {
        let index = worktree.git_dir.join("index");
        if index.exists() {
            copy_index(&index, &lost.join("index"))?;
        }
        let matching = worktree
            .snapshot()
            .map_or_else(|| worktree.saved_index(), |snapshot| snapshot.index());
        copy_index(&matching, &lost.join("files-index"))?;
        show_all(worktree, &lost.join("files-index"))?;
        for path in replaced(worktree, &lost.join("files-index"))? {
            save_path(&worktree.record.path, &path, &saved)?;
        }
        Ok(())
    };
    if let Err(error) = copy() {
        let _ = fs::remove_dir_all(&lost);
        let _ = fs::remove_dir_all(&saved);
        return Err(WorktreeError::Io(format!(
            "{}: the files are those of the last checkpoint, and saving the changes in them \
             failed: {error}",
            worktree.record.path.display()
        )));
    }
    if saved.exists() {
        tracing::warn!(
            path = %worktree.record.path.display(),
            saved = %saved.display(),
            "saved uncommitted changes of the last LayerFS checkpoint"
        );
    }
    Ok(folder)
}

/// Take the marks off the entries of `index` that keep Git from looking at a file: the user's
/// `assume-unchanged` and `skip-worktree`. Their files have changes too, and a checkout fails or
/// leaves files out because of them. Files that a sparse checkout leaves out keep theirs.
fn show_all(worktree: &Worktree, index: &Path) -> Result<(), WorktreeError> {
    let root = &worktree.record.path;
    let sparse = is_sparse(worktree);
    let (mut assumed, mut skipped) = (Vec::new(), Vec::new());
    // Lines such as `H path`; a small letter is `assume-unchanged`.
    let listed = git_bytes(
        &mut git_on_files(worktree, Some(index)),
        root,
        &["ls-files", "-v", "-z"],
    )?;
    for line in listed.split_inclusive(|byte| *byte == 0) {
        let [tag, b' ', path @ .., 0] = line else {
            continue;
        };
        let name = || path.iter().copied().chain([0]);
        if tag.is_ascii_lowercase() {
            assumed.extend(name());
        }
        let file = root.join(bytes_to_path(path.to_vec()));
        if tag.eq_ignore_ascii_case(&b'S') && (!sparse || file.symlink_metadata().is_ok()) {
            skipped.extend(name());
        }
    }
    for (mark, paths) in [
        ("--no-assume-unchanged", assumed),
        ("--no-skip-worktree", skipped),
    ] {
        if !paths.is_empty() {
            git_feed(
                &mut git_on_files(worktree, Some(index)),
                root,
                &["update-index", mark, "-z", "--stdin"],
                &paths,
            )?;
        }
    }
    Ok(())
}

/// Paths whose files a checkout of HEAD replaces although Git may not have them, when `index`
/// matches the files.
fn replaced(worktree: &Worktree, index: &Path) -> Result<Vec<PathBuf>, WorktreeError> {
    let list = |arguments: &[&str]| -> Result<Vec<PathBuf>, WorktreeError> {
        let mut command = git_on_files(worktree, Some(index));
        let names = git_bytes(&mut command, &worktree.record.path, arguments)?;
        Ok(names
            .split(|byte| *byte == 0)
            .filter(|name| !name.is_empty())
            .map(|name| bytes_to_path(name.to_vec()))
            .collect())
    };
    // It fails when a file has changed.
    let _ = list(&[&PLAIN_INDEX[..], &["update-index", "-q", "--refresh"]].concat());
    let mut paths = list(&["diff-files", "--name-only", "--ignore-submodules=all", "-z"])?;
    // Files that Git did not track then, and does now. There is no HEAD on a branch without
    // commits.
    let since = [
        "diff-index",
        "--cached",
        "--name-only",
        "--diff-filter=D",
        "--ignore-submodules=all",
        "-z",
        "HEAD",
    ];
    paths.extend(list(&since).unwrap_or_default());
    Ok(paths)
}

/// Copy the file at `path` below `from`, or the file that is in the place of one of its folders,
/// to the same place below `to`.
fn save_path(from: &Path, path: &Path, to: &Path) -> Result<(), WorktreeError> {
    let mut found = PathBuf::new();
    for part in path {
        found.push(part);
        let source = from.join(&found);
        let kind = match source.symlink_metadata() {
            Ok(file) => file.file_type(),
            Err(error)
                if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
            {
                return Ok(());
            }
            Err(error) => return Err(io_error(&source, &error)),
        };
        if kind.is_dir() {
            continue;
        }
        let target = to.join(&found);
        // It is in the place of a folder of several paths.
        if target.symlink_metadata().is_ok() {
            return Ok(());
        }
        let copy = || {
            fs::create_dir_all(target.parent().unwrap_or(to))?;
            if kind.is_symlink() {
                copy_link(&source, &target)
            } else if kind.is_file() {
                fs::copy(&source, &target).map(drop)
            } else {
                Ok(())
            }
        };
        return copy().map_err(|error| io_error(&source, &error));
    }
    // A folder where HEAD has a file.
    let folder = from.join(&found);
    for entry in fs::read_dir(&folder).map_err(|error| io_error(&folder, &error))? {
        let entry = entry.map_err(|error| io_error(&folder, &error))?;
        save_path(from, &found.join(entry.file_name()), to)?;
    }
    Ok(())
}

#[cfg(unix)]
fn copy_link(source: &Path, target: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(fs::read_link(source)?, target)
}

#[cfg(not(unix))]
fn copy_link(source: &Path, target: &Path) -> std::io::Result<()> {
    fs::copy(source, target).map(drop)
}

/// Git on the files of `worktree`, which need no `.git`, optionally with another index.
fn git_on_files(worktree: &Worktree, index: Option<&Path>) -> Command {
    let mut command = git_at(&worktree.git_dir);
    command
        .env("GIT_WORK_TREE", &worktree.record.path)
        .current_dir(&worktree.record.path);
    if let Some(index) = index {
        command.env("GIT_INDEX_FILE", index);
    }
    command
}
