//! Validation, resolution and suggestion of branch names.

use std::collections::BTreeMap;
use std::path::Path;

use crate::git::ports::checkout::{
    CheckoutBranchResolution, CheckoutBranchSuggestion, CheckoutFailureKind, CheckoutRuntimeError,
};

use super::{
    COMMIT_OUTPUT_LIMIT, SMALL_OUTPUT_LIMIT, checkout_error, compare_refs, git_required, run_git,
};

pub(super) fn validate_ref(value: &str) -> Result<(), CheckoutRuntimeError> {
    if value.is_empty()
        || value.len() > 256
        || value.starts_with('-')
        || value
            .bytes()
            .any(|byte| byte.is_ascii_control() || byte.is_ascii_whitespace())
    {
        return Err(checkout_error(
            CheckoutFailureKind::NotAllowed,
            "Invalid Git ref",
        ));
    }
    Ok(())
}

pub(super) fn validate_branch_name(value: &str) -> Result<String, CheckoutRuntimeError> {
    let value = value.trim();
    if value.is_empty()
        || value.len() > 256
        || value.contains("..")
        || value.contains("@{")
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'/' | b'-'))
    {
        return Err(checkout_error(
            CheckoutFailureKind::NotAllowed,
            format!("Invalid branch: {value}"),
        ));
    }
    Ok(value.to_owned())
}

pub(super) fn normalize_branch_name(value: &str) -> Result<Option<String>, CheckoutRuntimeError> {
    let validated = validate_branch_name(value)?;
    Ok(normalize_branch_suggestion_name(&validated))
}

pub(super) fn normalize_branch_suggestion_name(value: &str) -> Option<String> {
    let mut name = value.trim();
    if let Some(stripped) = name.strip_prefix("refs/heads/") {
        name = stripped;
    } else if let Some(stripped) = name.strip_prefix("refs/remotes/") {
        name = stripped;
    }
    if let Some(stripped) = name.strip_prefix("origin/") {
        name = stripped;
    }
    (!name.is_empty() && name != "HEAD" && name != "origin").then(|| name.to_owned())
}

pub(super) fn validate_branch_slug(value: &str) -> Result<String, CheckoutRuntimeError> {
    let error = if value.is_empty() {
        Some("Branch name cannot be empty")
    } else if value.len() > 100 {
        Some("Branch name too long (max 100 characters)")
    } else if !value.bytes().all(|byte| {
        byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'-' | b'/')
    }) {
        Some(
            "Branch name must contain only lowercase letters, numbers, hyphens, and forward slashes",
        )
    } else if value.starts_with('-') || value.ends_with('-') {
        Some("Branch name cannot start or end with a hyphen")
    } else if value.contains("--") {
        Some("Branch name cannot have consecutive hyphens")
    } else {
        None
    };
    match error {
        Some(error) => Err(checkout_error(CheckoutFailureKind::Unknown, error)),
        None => Ok(value.to_owned()),
    }
}

pub(super) fn ref_exists(cwd: &Path, reference: &str) -> Result<bool, CheckoutRuntimeError> {
    Ok(run_git(
        cwd,
        &["show-ref", "--verify", "--quiet", reference],
        &[0, 1],
        SMALL_OUTPUT_LIMIT,
    )?
    .exit_code
        == 0)
}

pub(super) fn resolve_branch(
    cwd: &Path,
    branch: &str,
) -> Result<CheckoutBranchResolution, CheckoutRuntimeError> {
    let Some(name) = normalize_branch_name(branch)? else {
        return Ok(CheckoutBranchResolution::NotFound);
    };
    if ref_exists(cwd, &format!("refs/heads/{name}"))? {
        return Ok(CheckoutBranchResolution::Local(name));
    }
    let remote_ref = format!("origin/{name}");
    if ref_exists(cwd, &format!("refs/remotes/{remote_ref}"))? {
        return Ok(CheckoutBranchResolution::RemoteOnly { name, remote_ref });
    }
    Ok(CheckoutBranchResolution::NotFound)
}

#[derive(Debug)]
pub(super) struct BranchMeta {
    pub(super) committer_date: i64,
    pub(super) local_oid: Option<String>,
    pub(super) remote_oid: Option<String>,
}

pub(super) fn list_branch_suggestions(
    cwd: &Path,
    query: Option<&str>,
    limit: usize,
) -> Result<Vec<CheckoutBranchSuggestion>, CheckoutRuntimeError> {
    let mut branches = BTreeMap::<String, BranchMeta>::new();
    for (prefix, remote) in [("refs/heads", false), ("refs/remotes/origin", true)] {
        let output = git_required(
            cwd,
            &[
                "for-each-ref",
                "--sort=-committerdate",
                "--format=%(refname)%09%(committerdate:unix)%09%(objectname)",
                prefix,
            ],
            COMMIT_OUTPUT_LIMIT,
        )?;
        for line in output.lines() {
            let mut fields = line.split('\t');
            let Some(raw_name) = fields.next() else {
                continue;
            };
            let Some(date) = fields.next().and_then(|value| value.parse::<i64>().ok()) else {
                continue;
            };
            let Some(oid) = fields.next().filter(|value| !value.is_empty()) else {
                continue;
            };
            let Some(name) = normalize_branch_suggestion_name(raw_name) else {
                continue;
            };
            let entry = branches.entry(name).or_insert_with(|| BranchMeta {
                committer_date: 0,
                local_oid: None,
                remote_oid: None,
            });
            entry.committer_date = entry.committer_date.max(date);
            if remote {
                entry.remote_oid = Some(oid.to_owned());
            } else {
                entry.local_oid = Some(oid.to_owned());
            }
        }
    }
    let raw_query = query.unwrap_or_default().trim().to_ascii_lowercase();
    let query = normalize_branch_suggestion_name(&raw_query).unwrap_or(raw_query);
    let mut names = branches
        .keys()
        .filter(|name| query.is_empty() || name.to_ascii_lowercase().contains(&query))
        .cloned()
        .collect::<Vec<_>>();
    names.sort_by(|left, right| {
        let left_prefix = left.to_ascii_lowercase().starts_with(&query);
        let right_prefix = right.to_ascii_lowercase().starts_with(&query);
        right_prefix
            .cmp(&left_prefix)
            .then_with(|| {
                branches[right]
                    .committer_date
                    .cmp(&branches[left].committer_date)
            })
            .then_with(|| left.cmp(right))
    });
    names
        .into_iter()
        .take(limit.clamp(1, 200))
        .map(|name| {
            let meta = &branches[&name];
            let divergence =
                if let (Some(local), Some(remote)) = (&meta.local_oid, &meta.remote_oid) {
                    if local == remote {
                        Some((0, 0))
                    } else {
                        let remote = format!("refs/remotes/origin/{name}");
                        compare_refs(cwd, &remote, &format!("refs/heads/{name}"))?
                            .map(|counts| (counts.ahead, counts.behind))
                    }
                } else {
                    None
                };
            Ok(CheckoutBranchSuggestion {
                name,
                committer_date: meta.committer_date,
                has_local: meta.local_oid.is_some(),
                has_remote: meta.remote_oid.is_some(),
                local_ahead: divergence.map(|counts| counts.0),
                local_behind: divergence.map(|counts| counts.1),
            })
        })
        .collect()
}

// Whether the working tree has changes and whether any path is unmerged.
