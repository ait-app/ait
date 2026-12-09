//! CNB's pull ref and source-branch fallback for managed checkouts.

use std::path::Path;

use serde_json::Value;

use super::{ForgeContext, LocalForge, branch, number, optional_string, view};
use domain::workspace::worktrees::{
    ChangeRequestCheckout, ChangeRequestCheckoutRef, WorktreeError,
};

/// Resolve number in cwd/context, optionally overriding the local head name.
///
/// Returns ordered pull/source refs and preserves the fork setup trust boundary.
///
/// # Errors
/// Returns unavailable CLI or malformed checkout metadata errors.
pub(in super::super) fn checkout(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    requested: u64,
    head_ref: Option<&str>,
) -> Result<ChangeRequestCheckout, WorktreeError> {
    let failed = || WorktreeError::Io("Unable to resolve merge request through CNB CLI".into());
    let pull = view(forge, cwd, context, requested).map_err(|_| failed())?;
    if number(&pull, "number").map_err(|_| failed())? != requested {
        return Err(failed());
    }
    let source = branch(&pull, "head").ok_or_else(failed)?;
    let head = head_ref
        .map(str::trim)
        .filter(|head| !head.is_empty())
        .unwrap_or(&source)
        .to_owned();
    let base = branch(&pull, "base").ok_or_else(failed)?;
    let fork = fork(&pull);
    Ok(ChangeRequestCheckout {
        forge: "cnb".to_owned(),
        number: requested,
        head_ref: head.clone(),
        base_ref: base,
        // CNB reports no verified revisions for a managed checkout, like GitLab.
        head_sha: None,
        base_sha: None,
        local_branch: head.clone(),
        untrusted_repository: fork
            .as_ref()
            .map(|fork| format!("CNB repository {}", fork.path)),
        push_remote_url: fork.as_ref().and_then(|fork| fork.push_url.clone()),
        track_origin: fork.is_none(),
        checkout_refs: [
            format!("refs/pull/{requested}/head"),
            format!("refs/heads/{source}"),
        ]
        .into_iter()
        .map(|reference| ChangeRequestCheckoutRef {
            remote: "origin".to_owned(),
            reference,
        })
        .collect(),
    })
}

struct Fork {
    path: String,
    push_url: Option<String>,
}

/// Whether the head repository of pull is not its base repository.
pub(super) fn is_fork(pull: &Value) -> bool {
    let repository = |side: &str, field: &str| {
        pull.pointer(&format!("/{side}/repo/{field}"))
            .and_then(Value::as_str)
    };
    match (
        repository("head", "id"),
        repository("base", "id"),
        repository("head", "path"),
        repository("base", "path"),
    ) {
        (Some(head_id), Some(base_id), ..) => head_id != base_id,
        (_, _, Some(head_path), Some(base_path)) => head_path != base_path,
        _ => false,
    }
}

/// The head repository when it is not the base repository.
fn fork(pull: &Value) -> Option<Fork> {
    if !is_fork(pull) {
        return None;
    }
    let head = pull.get("head")?.get("repo")?;
    let path = optional_string(head, "path")?;
    let push_url = optional_string(head, "web_url")
        .map(|url| format!("{}.git", url.trim_end_matches(".git")))
        .filter(|url| url.starts_with("https://") && !url.chars().any(char::is_control));
    Some(Fork { path, push_url })
}
