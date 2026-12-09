//! CNB merge request status and the merge facts the client derives its capability from.

use domain::workspace::protocol::workspace::Mergeable;
use serde_json::{Value, json};

use super::{
    ForgeContext, ForgeRuntimeError, branch, number, optional_string, pipeline, string, web_url,
};
use crate::forge::ports::PullRequestStatus;

/// Project CNB's merge request and its commit statuses without inferring readiness from CI.
///
/// # Errors
/// Rejects missing or incorrectly typed merge request fields.
pub(super) fn parse(
    pull: &Value,
    statuses: &Value,
    context: &ForgeContext,
) -> Result<PullRequestStatus, ForgeRuntimeError> {
    let state = string(pull, "state")?.to_ascii_lowercase();
    let number = number(pull, "number")?;
    let (owner, name) = context
        .project_path
        .rsplit_once('/')
        .unwrap_or(("", &context.project_path));
    let mergeable_state = optional_string(pull, "mergeable_state");
    let build = pipeline::build(statuses);
    Ok(PullRequestStatus {
        forge: "cnb".to_owned(),
        project_path: Some(context.project_path.clone()),
        number: Some(number),
        url: web_url(context, "pulls", number),
        title: string(pull, "title")?,
        state: state.clone(),
        base_ref_name: branch(pull, "base").unwrap_or_default(),
        head_ref_name: branch(pull, "head").unwrap_or_default(),
        head_sha: pull
            .pointer("/head/sha")
            .and_then(Value::as_str)
            .map(str::to_owned),
        is_merged: state == "merged"
            || pull.get("is_merged").and_then(Value::as_bool) == Some(true),
        is_draft: pull.get("is_wip").and_then(Value::as_bool).unwrap_or(false),
        mergeable: match mergeable_state.as_deref() {
            Some("mergeable") => Mergeable::Mergeable,
            Some("conflict" | "no-merge-base") => Mergeable::Conflicting,
            _ => Mergeable::Unknown,
        },
        checks: pipeline::checks(statuses),
        checks_status: pipeline::checks_status(statuses),
        review_decision: None,
        // Legacy repoOwner is a single segment; projectPath carries nested groups.
        repo_owner: (!owner.is_empty()).then(|| owner.to_owned()),
        repo_name: Some(name.to_owned()),
        github: None,
        forge_specific: Some(json!({
            "forge": "cnb",
            "state": state,
            "mergeableState": mergeable_state,
            "blockedOn": optional_string(pull, "blocked_on"),
            "isWip": pull.get("is_wip").and_then(Value::as_bool).unwrap_or(false),
            "isForceMerged": pull
                .get("is_force_merged")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            "ban": pull.get("ban").and_then(Value::as_bool).unwrap_or(false),
            "checksState": pipeline::aggregate(statuses),
            "buildSn": build.as_ref().map(|(serial, _)| serial.clone()),
            "buildUrl": build.map(|(_, url)| url),
        })),
    })
}
