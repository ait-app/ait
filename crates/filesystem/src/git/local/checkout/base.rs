//! Base branch of a checkout: the one recorded for its worktree, else the default branch.

use std::path::{Path, PathBuf};

use super::{
    CheckoutFailureKind, CheckoutRuntimeError, SMALL_OUTPUT_LIMIT, checkout_error, git_required,
    io_error, local_base_name, ref_exists, resolve_default_branch,
};
use crate::support::checkout_base;

/// Record in the checkout's private `git_dir`, whether or not its branch still exists.
pub(super) fn unverified_in(git_dir: &Path) -> Result<Option<String>, CheckoutRuntimeError> {
    checkout_base::read(git_dir).map_err(|error| io_error(&error))
}

/// Base branch recorded in the private `git_dir` of the checkout containing `cwd`. A record
/// whose branch exists neither locally nor on `origin` is ignored, so the checkout goes back
/// to the default branch instead of failing every comparison.
pub(super) fn recorded_in(
    cwd: &Path,
    git_dir: &Path,
) -> Result<Option<String>, CheckoutRuntimeError> {
    let Some(base) = unverified_in(git_dir)? else {
        return Ok(None);
    };
    Ok(exists(cwd, &base)?.then_some(base))
}

/// Base branch recorded for the checkout containing `cwd`, as [`recorded_in`] reads it.
pub(super) fn recorded(cwd: &Path) -> Result<Option<String>, CheckoutRuntimeError> {
    recorded_in(cwd, &git_dir(cwd)?)
}

/// Whether branch `name` exists on `origin` or locally.
fn exists(cwd: &Path, name: &str) -> Result<bool, CheckoutRuntimeError> {
    Ok(ref_exists(cwd, &format!("refs/remotes/origin/{name}"))?
        || ref_exists(cwd, &format!("refs/heads/{name}"))?)
}

/// Base branch of the checkout containing `cwd`: the recorded one, else the default branch
/// resolved for `current_branch`.
pub(super) fn resolve(
    cwd: &Path,
    current_branch: Option<&str>,
) -> Result<Option<String>, CheckoutRuntimeError> {
    match recorded(cwd)? {
        Some(base) => Ok(Some(base)),
        None => resolve_default_branch(cwd, current_branch),
    }
}

/// Record `base` for the checkout containing `cwd` and return the recorded branch name. A
/// local or `origin` branch is accepted by name or by reference, and must exist.
pub(super) fn set(cwd: &Path, base: &str) -> Result<String, CheckoutRuntimeError> {
    let name = local_base_name(base)?;
    if !checkout_base::is_branch_name(&name) {
        return Err(checkout_error(
            CheckoutFailureKind::NotAllowed,
            format!("Invalid base branch: {name}"),
        ));
    }
    if !exists(cwd, &name)? {
        return Err(checkout_error(
            CheckoutFailureKind::Unknown,
            format!("Base branch not found locally or on origin: {name}"),
        ));
    }
    checkout_base::write(&git_dir(cwd)?, &name).map_err(|error| io_error(&error))?;
    Ok(name)
}

fn git_dir(cwd: &Path) -> Result<PathBuf, CheckoutRuntimeError> {
    git_required(
        cwd,
        &["rev-parse", "--absolute-git-dir"],
        SMALL_OUTPUT_LIMIT,
    )
    .map(PathBuf::from)
}
