//! Resolution of the base branch a pull request targets.

use std::path::Path;

use super::command::{git_optional, git_required};
use super::{READ_TIMEOUT, forge_error};
use crate::forge::ports::{ForgeFailureKind, ForgeRuntimeError};
use crate::support::checkout_base;

pub(super) fn resolve_base(
    cwd: &Path,
    requested: Option<&str>,
    head: &str,
) -> Result<String, ForgeRuntimeError> {
    if let Some(requested) = requested.map(str::trim).filter(|value| !value.is_empty()) {
        return Ok(normalize_branch(requested));
    }
    if let Some(recorded) = recorded_base(cwd, head)? {
        return Ok(recorded);
    }
    if let Some(reference) = origin_default_branch(cwd)? {
        return Ok(reference);
    }
    for candidate in ["main", "master"] {
        if candidate != head
            && git_optional(
                cwd,
                &["rev-parse", "--verify", &format!("{candidate}^{{commit}}")],
                READ_TIMEOUT,
            )?
            .is_some()
        {
            return Ok(candidate.to_owned());
        }
    }
    Err(forge_error(
        ForgeFailureKind::Unknown,
        "Unable to determine base branch for PR",
    ))
}

/// Base branch recorded for the worktree containing `cwd` that a pull request from `head`
/// targets. A record naming `head` itself, or a branch that no longer exists, is ignored.
///
/// # Errors
/// Refuses a recorded branch that exists only locally: the forge does not have it, and the
/// default branch is not the target the user chose.
pub(super) fn recorded_base(cwd: &Path, head: &str) -> Result<Option<String>, ForgeRuntimeError> {
    let git_dir = git_required(cwd, &["rev-parse", "--absolute-git-dir"], READ_TIMEOUT)?;
    let Some(base) = checkout_base::read(Path::new(&git_dir))
        .map_err(|error| forge_error(ForgeFailureKind::Unknown, error.to_string()))?
        .filter(|base| base != head)
    else {
        return Ok(None);
    };
    let exists = |reference: String| {
        git_optional(
            cwd,
            &["rev-parse", "--verify", "--quiet", &reference],
            READ_TIMEOUT,
        )
        .map(|revision| revision.is_some())
    };
    if exists(format!("refs/remotes/origin/{base}"))? {
        return Ok(Some(base));
    }
    if exists(format!("refs/heads/{base}"))? {
        return Err(forge_error(
            ForgeFailureKind::Unknown,
            format!("Base branch {base} is not on origin; push it or choose another base branch"),
        ));
    }
    Ok(None)
}

pub(super) fn origin_default_branch(cwd: &Path) -> Result<Option<String>, ForgeRuntimeError> {
    git_optional(
        cwd,
        &[
            "symbolic-ref",
            "--quiet",
            "--short",
            "refs/remotes/origin/HEAD",
        ],
        READ_TIMEOUT,
    )
    .map(|reference| reference.as_deref().map(normalize_branch))
}

/// Returns the upstream branch `branch` is configured to track when it is named differently.
///
/// After `git push -u origin HEAD:<other-name>`, or a checkout of a change request under a local
/// name that was already taken, the change request is opened from `<other-name>` and the local
/// branch name does not find it. An upstream equal to the remote default branch only records the
/// starting point and is ignored, because it would match unrelated change requests.
///
/// # Errors
///
/// Returns a Git failure when the local branch configuration cannot be read.
pub(super) fn tracked_branch(
    cwd: &Path,
    branch: &str,
) -> Result<Option<String>, ForgeRuntimeError> {
    let Some(merge) = git_optional(
        cwd,
        &[
            "config",
            "--local",
            "--get",
            &format!("branch.{branch}.merge"),
        ],
        READ_TIMEOUT,
    )?
    else {
        return Ok(None);
    };
    let Some(upstream) = merge.strip_prefix("refs/heads/") else {
        return Ok(None);
    };
    if upstream == branch || origin_default_branch(cwd)?.as_deref() == Some(upstream) {
        return Ok(None);
    }
    Ok(Some(upstream.to_owned()))
}

/// Returns the tracked branch name `gh pr view` must be given explicitly for `branch`.
///
/// `gh` finds the current branch's pull request through `@{push}`. Under `push.default=simple`
/// that does not resolve when the tracked branch is named differently, so `gh` falls back to the
/// local branch name and misses the pull request opened from the tracked one. Where `@{push}`
/// resolves, `gh` is left to find the pull request itself.
///
/// # Errors
///
/// Returns a Git failure when the local branch configuration cannot be read.
pub(super) fn renamed_upstream(
    cwd: &Path,
    branch: &str,
) -> Result<Option<String>, ForgeRuntimeError> {
    let Some(upstream) = tracked_branch(cwd, branch)? else {
        return Ok(None);
    };
    let push = git_optional(
        cwd,
        &[
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            &format!("{branch}@{{push}}"),
        ],
        READ_TIMEOUT,
    )?;
    Ok(push.is_none().then_some(upstream))
}

pub(super) fn normalize_branch(value: &str) -> String {
    value
        .strip_prefix("refs/heads/")
        .or_else(|| value.strip_prefix("refs/remotes/origin/"))
        .or_else(|| value.strip_prefix("origin/"))
        .unwrap_or(value)
        .to_owned()
}
