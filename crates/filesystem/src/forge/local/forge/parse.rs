//! Parsing of forge CLI search, status, check and timeline output.

use std::collections::BTreeMap;
use std::path::Path;

use chrono::DateTime;
use domain::workspace::protocol::workspace::{
    CheckStatus, ChecksStatus, Mergeable, ReviewDecision,
};
use serde_json::{Value, json};

use super::command::git_optional;
use super::review;
use super::{
    CHECK_JOB_LIMIT, FAILED_JOB_LIMIT, ForgeContext, READ_TIMEOUT, current_time_millis, integer,
    malformed, optional_string, parse_json, parse_repo_from_pull_url, parse_time, string,
};
use crate::forge::ports::{
    ChangeRequestDiffStat, CheckAnnotation, CheckFailedJob, ForgeAuthState, ForgeRuntimeError,
    ForgeSearchItem, ForgeSearchKind, PullRequestCheck, PullRequestStatus, PullRequestTimeline,
    PullRequestTimelineItem, TimelineCommentLocation, TimelineError, TimelineErrorKind,
    TimelineReviewState,
};

pub(super) fn parse_search_items(
    output: &str,
    kind: ForgeSearchKind,
    context: &ForgeContext,
) -> Result<Vec<ForgeSearchItem>, ForgeRuntimeError> {
    let value = parse_json(output)?;
    let items = value
        .as_array()
        .ok_or_else(|| malformed("Forge search response is not an array"))?;
    items
        .iter()
        .map(|item| {
            Ok(ForgeSearchItem {
                kind,
                forge: Some("github".to_owned()),
                number: integer(item, "number")?,
                title: string(item, "title")?,
                url: string(item, "url")?,
                state: string(item, "state")?.to_ascii_lowercase(),
                body: optional_string(item, "body"),
                labels: item
                    .get("labels")
                    .and_then(Value::as_array)
                    .map(|labels| {
                        labels
                            .iter()
                            .filter_map(|label| {
                                label
                                    .as_str()
                                    .map(str::to_owned)
                                    .or_else(|| optional_string(label, "name"))
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
                project_path: Some(context.project_path.clone()),
                base_ref_name: optional_string(item, "baseRefName"),
                head_ref_name: optional_string(item, "headRefName"),
                updated_at: optional_string(item, "updatedAt"),
                author: author_field(item, "login"),
                author_avatar_url: search_author_avatar_url(item, context),
                diff_stat: search_diff_stat(item),
                is_draft: item.get("isDraft").and_then(Value::as_bool),
            })
        })
        .collect()
}

/// GitHub serves a user's avatar at `<host>/<login>.png`; apps have no such page.
pub(super) fn search_author_avatar_url(item: &Value, context: &ForgeContext) -> Option<String> {
    let author = item.get("author")?;
    if author.get("is_bot").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let login = author.get("login").and_then(Value::as_str)?;
    Some(format!("https://{}/{login}.png?size=64", context.host))
}

pub(super) fn search_diff_stat(item: &Value) -> Option<ChangeRequestDiffStat> {
    let count = |field: &str| item.get(field).and_then(Value::as_u64);
    Some(ChangeRequestDiffStat {
        additions: count("additions")?,
        deletions: count("deletions")?,
        changed_files: count("changedFiles")?,
    })
}

pub(super) fn workspace_reset_at(
    cwd: &Path,
    branch: &str,
) -> Result<Option<DateTime<chrono::FixedOffset>>, ForgeRuntimeError> {
    git_optional(
        cwd,
        &[
            "config",
            "--local",
            "--get",
            &format!("branch.{branch}.ait-reset-at"),
        ],
        READ_TIMEOUT,
    )?
    .map(|value| {
        DateTime::parse_from_rfc3339(&value)
            .map_err(|_| malformed("Invalid workspace reset timestamp"))
    })
    .transpose()
}

pub(super) fn predates_reset(
    created_at: Option<&str>,
    reset_at: Option<DateTime<chrono::FixedOffset>>,
) -> bool {
    reset_at.is_some_and(|reset_at| {
        created_at
            .and_then(|value| DateTime::parse_from_rfc3339(value).ok())
            .is_none_or(|created_at| created_at <= reset_at)
    })
}

pub(super) fn github_merge_facts(value: &Value) -> Option<Value> {
    let merge_state = value["mergeStateStatus"].as_str()?;
    // gh includes the proposed commit message and a full actor in the auto-merge request.
    let auto_merge = value["autoMergeRequest"].as_object().map(|request| {
        json!({
            "enabledAt": request.get("enabledAt").and_then(Value::as_str),
            "enabledBy": request.get("enabledBy").and_then(|actor| actor["login"].as_str()),
            "mergeMethod": request.get("mergeMethod").and_then(Value::as_str),
        })
    });
    Some(json!({"mergeStateStatus": merge_state, "autoMergeRequest": auto_merge}))
}

pub(super) fn parse_status(
    value: &Value,
    fallback_head: &str,
    context: &ForgeContext,
) -> Option<PullRequestStatus> {
    let url = optional_string(value, "url")?;
    let title = optional_string(value, "title")?;
    let merged = optional_string(value, "mergedAt").is_some();
    let state = if merged {
        "merged".to_owned()
    } else {
        optional_string(value, "state")
            .unwrap_or_default()
            .to_ascii_lowercase()
    };
    let checks = parse_checks(value.get("statusCheckRollup"));
    let checks_status = if checks.is_empty() {
        ChecksStatus::None
    } else if checks
        .iter()
        .any(|check| check.status == CheckStatus::Failure)
    {
        ChecksStatus::Failure
    } else if checks
        .iter()
        .any(|check| check.status == CheckStatus::Pending)
    {
        ChecksStatus::Pending
    } else {
        ChecksStatus::Success
    };
    let (repo_owner, repo_name) = parse_repo_from_pull_url(&url)
        .map_or((None, None), |(owner, name)| (Some(owner), Some(name)));
    let github = if state == "open" {
        github_merge_facts(value)
    } else {
        None
    };
    Some(PullRequestStatus {
        forge: "github".to_owned(),
        project_path: Some(context.project_path.clone()),
        number: value.get("number").and_then(Value::as_u64),
        url,
        title,
        state,
        base_ref_name: optional_string(value, "baseRefName").unwrap_or_default(),
        head_ref_name: optional_string(value, "headRefName")
            .unwrap_or_else(|| fallback_head.to_owned()),
        head_sha: optional_string(value, "headRefOid"),
        is_merged: merged,
        is_draft: value
            .get("isDraft")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        mergeable: match value.get("mergeable").and_then(Value::as_str) {
            Some("MERGEABLE") => Mergeable::Mergeable,
            Some("CONFLICTING") => Mergeable::Conflicting,
            _ => Mergeable::Unknown,
        },
        checks,
        checks_status,
        review_decision: value
            .get("reviewDecision")
            .and_then(Value::as_str)
            .and_then(|decision| match decision {
                "APPROVED" => Some(ReviewDecision::Approved),
                "CHANGES_REQUESTED" => Some(ReviewDecision::ChangesRequested),
                "REVIEW_REQUIRED" => Some(ReviewDecision::Pending),
                _ => None,
            }),
        repo_owner,
        repo_name,
        github,
        forge_specific: None,
    })
}

pub(super) fn parse_checks(value: Option<&Value>) -> Vec<PullRequestCheck> {
    let values = value
        .and_then(|value| {
            value
                .as_array()
                .or_else(|| value.pointer("/contexts/nodes").and_then(Value::as_array))
        })
        .cloned()
        .unwrap_or_default();
    let mut checks = BTreeMap::new();
    for value in values {
        let check = match value.get("__typename").and_then(Value::as_str) {
            Some("CheckRun") => {
                let Some(name) = optional_string(&value, "name") else {
                    continue;
                };
                PullRequestCheck {
                    name,
                    status: check_run_status(
                        value.get("status").and_then(Value::as_str),
                        value.get("conclusion").and_then(Value::as_str),
                    ),
                    url: optional_string(&value, "detailsUrl"),
                    workflow: optional_string(&value, "workflowName"),
                    duration: check_duration(&value),
                    check_run_id: value
                        .get("databaseId")
                        .and_then(Value::as_u64)
                        .or_else(|| review::action_ids(&value).map(|(_, job)| job)),
                    workflow_run_id: value
                        .pointer("/checkSuite/workflowRun/databaseId")
                        .and_then(Value::as_u64)
                        .or_else(|| review::action_ids(&value).map(|(run, _)| run)),
                    traits: None,
                }
            }
            Some("StatusContext") => {
                let Some(name) = optional_string(&value, "context") else {
                    continue;
                };
                PullRequestCheck {
                    name,
                    status: status_context_state(value.get("state").and_then(Value::as_str)),
                    url: optional_string(&value, "targetUrl"),
                    workflow: None,
                    duration: None,
                    check_run_id: None,
                    workflow_run_id: None,
                    traits: None,
                }
            }
            _ => continue,
        };
        checks.insert((check.name.clone(), check.workflow.clone()), check);
    }
    checks.into_values().collect()
}

pub(super) fn check_run_status(status: Option<&str>, conclusion: Option<&str>) -> CheckStatus {
    if status != Some("COMPLETED") {
        return CheckStatus::Pending;
    }
    match conclusion {
        Some("SUCCESS") => CheckStatus::Success,
        Some("FAILURE" | "TIMED_OUT" | "ACTION_REQUIRED") => CheckStatus::Failure,
        Some("CANCELLED") => CheckStatus::Cancelled,
        Some("SKIPPED" | "NEUTRAL") => CheckStatus::Skipped,
        _ => CheckStatus::Pending,
    }
}

pub(super) fn status_context_state(state: Option<&str>) -> CheckStatus {
    match state {
        Some("SUCCESS") => CheckStatus::Success,
        Some("FAILURE" | "ERROR") => CheckStatus::Failure,
        _ => CheckStatus::Pending,
    }
}

pub(super) fn check_duration(value: &Value) -> Option<String> {
    let started = value
        .get("startedAt")
        .and_then(Value::as_str)
        .and_then(parse_time)?;
    let ended = value
        .get("completedAt")
        .and_then(Value::as_str)
        .and_then(parse_time)
        .unwrap_or_else(current_time_millis);
    let seconds = ended.checked_sub(started)?.checked_div(1000)?;
    if seconds < 0 {
        return None;
    }
    let hours = seconds / 3600;
    let minutes = seconds % 3600 / 60;
    let seconds = seconds % 60;
    let mut parts = Vec::new();
    if hours > 0 {
        parts.push(format!("{hours}h"));
    }
    if minutes > 0 {
        parts.push(format!("{minutes}m"));
    }
    if seconds > 0 || parts.is_empty() {
        parts.push(format!("{seconds}s"));
    }
    Some(parts.join(" "))
}

pub(super) fn parse_timeline(
    output: &str,
    requested_number: u64,
) -> Result<PullRequestTimeline, ForgeRuntimeError> {
    let value = parse_json(output)?;
    let Some(pr) = value.pointer("/data/repository/pullRequest") else {
        return Ok(PullRequestTimeline {
            summary: None,
            pr_number: requested_number,
            items: Vec::new(),
            truncated: false,
            error: Some(TimelineError {
                kind: TimelineErrorKind::NotFound,
                message: "Pull request not found".to_owned(),
            }),
            auth_state: ForgeAuthState::Authenticated,
        });
    };
    if pr.is_null() {
        return Ok(PullRequestTimeline {
            summary: None,
            pr_number: requested_number,
            items: Vec::new(),
            truncated: false,
            error: Some(TimelineError {
                kind: TimelineErrorKind::NotFound,
                message: "Pull request not found".to_owned(),
            }),
            auth_state: ForgeAuthState::Authenticated,
        });
    }
    let mut items = Vec::new();
    for review in nodes(pr, "reviews") {
        if let Some(review_state) = review_state(review) {
            items.push(PullRequestTimelineItem::Review {
                id: optional_string(review, "id").unwrap_or_default(),
                author: author_field(review, "login").unwrap_or_else(|| "unknown".to_owned()),
                author_url: author_field(review, "url"),
                avatar_url: author_field(review, "avatarUrl"),
                body: optional_string(review, "body").unwrap_or_default(),
                created_at: optional_string(review, "submittedAt")
                    .as_deref()
                    .and_then(parse_time)
                    .unwrap_or(0),
                url: optional_string(review, "url").unwrap_or_default(),
                review_state,
            });
        }
    }
    let mut threaded_ids = Vec::new();
    for thread in nodes(pr, "reviewThreads") {
        for comment in nodes(thread, "comments") {
            let id = optional_string(comment, "id").unwrap_or_default();
            threaded_ids.push(id.clone());
            items.push(timeline_comment(
                comment,
                Some(TimelineCommentLocation {
                    path: optional_string(thread, "path").unwrap_or_default(),
                    line: thread.get("line").and_then(Value::as_u64),
                    start_line: thread.get("startLine").and_then(Value::as_u64),
                    thread_id: optional_string(thread, "id"),
                    is_resolved: thread.get("isResolved").and_then(Value::as_bool),
                    is_outdated: thread.get("isOutdated").and_then(Value::as_bool),
                }),
            ));
        }
    }
    for comment in nodes(pr, "comments") {
        let id = optional_string(comment, "id").unwrap_or_default();
        if !threaded_ids.contains(&id) {
            items.push(timeline_comment(comment, None));
        }
    }
    items.sort_by(|left, right| timeline_key(left).cmp(&timeline_key(right)));
    let truncated = page_has_next(pr, "reviews")
        || page_has_next(pr, "comments")
        || page_has_next(pr, "reviewThreads")
        || nodes(pr, "reviewThreads")
            .iter()
            .any(|thread| page_has_next(thread, "comments"));
    Ok(PullRequestTimeline {
        summary: review::summary(pr).map(|mut summary| {
            if let Some(rate) = value.pointer("/data/rateLimit") {
                summary["quota"] = rate.clone();
            }
            summary
        }),
        pr_number: pr
            .get("number")
            .and_then(Value::as_u64)
            .unwrap_or(requested_number),
        items,
        truncated,
        error: None,
        auth_state: ForgeAuthState::Authenticated,
    })
}

pub(super) fn nodes<'a>(value: &'a Value, field: &str) -> Vec<&'a Value> {
    value
        .get(field)
        .and_then(|value| value.get("nodes"))
        .and_then(Value::as_array)
        .map(|values| values.iter().collect())
        .unwrap_or_default()
}

pub(super) fn page_has_next(value: &Value, field: &str) -> bool {
    value
        .get(field)
        .and_then(|value| value.pointer("/pageInfo/hasNextPage"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

pub(super) fn review_state(value: &Value) -> Option<TimelineReviewState> {
    match value.get("state").and_then(Value::as_str) {
        Some("APPROVED") => Some(TimelineReviewState::Approved),
        Some("CHANGES_REQUESTED") => Some(TimelineReviewState::ChangesRequested),
        Some("COMMENTED") => Some(TimelineReviewState::Commented),
        _ if optional_string(value, "body").is_some_and(|body| !body.trim().is_empty()) => {
            Some(TimelineReviewState::Commented)
        }
        _ => None,
    }
}

pub(super) fn timeline_comment(
    value: &Value,
    location: Option<TimelineCommentLocation>,
) -> PullRequestTimelineItem {
    PullRequestTimelineItem::Comment {
        id: optional_string(value, "id").unwrap_or_default(),
        author: author_field(value, "login").unwrap_or_else(|| "unknown".to_owned()),
        author_url: author_field(value, "url"),
        avatar_url: author_field(value, "avatarUrl"),
        body: optional_string(value, "body").unwrap_or_default(),
        created_at: optional_string(value, "createdAt")
            .as_deref()
            .and_then(parse_time)
            .unwrap_or(0),
        url: optional_string(value, "url").unwrap_or_default(),
        review_id: value
            .pointer("/pullRequestReview/id")
            .and_then(Value::as_str)
            .map(str::to_owned),
        thread_id: None,
        thread_is_resolved: None,
        location,
    }
}

pub(super) fn timeline_key(item: &PullRequestTimelineItem) -> (i64, &str) {
    match item {
        PullRequestTimelineItem::Review { created_at, id, .. }
        | PullRequestTimelineItem::Comment { created_at, id, .. } => (*created_at, id),
    }
}

pub(super) fn author_field(value: &Value, field: &str) -> Option<String> {
    value
        .get("author")
        .and_then(|author| optional_string(author, field))
}

pub(super) fn parse_annotations(value: &Value) -> Result<Vec<CheckAnnotation>, ForgeRuntimeError> {
    let values = value
        .as_array()
        .ok_or_else(|| malformed("Check annotations response is not an array"))?;
    Ok(values
        .iter()
        .map(|annotation| CheckAnnotation {
            path: optional_string(annotation, "path"),
            start_line: annotation.get("start_line").and_then(Value::as_u64),
            end_line: annotation.get("end_line").and_then(Value::as_u64),
            annotation_level: optional_string(annotation, "annotation_level"),
            message: optional_string(annotation, "message"),
            title: optional_string(annotation, "title"),
            raw_details: optional_string(annotation, "raw_details"),
        })
        .collect())
}

pub(super) fn parse_failed_jobs(
    value: &Value,
    selected: u64,
) -> Result<(Vec<CheckFailedJob>, bool), ForgeRuntimeError> {
    let values = value
        .get("jobs")
        .and_then(Value::as_array)
        .ok_or_else(|| malformed("Workflow jobs response is missing jobs"))?;
    let mut failed = values
        .iter()
        .filter(|job| {
            matches!(
                job.get("conclusion").and_then(Value::as_str),
                Some("failure" | "timed_out" | "action_required" | "cancelled")
            )
        })
        .collect::<Vec<_>>();
    let truncated = values.len() >= CHECK_JOB_LIMIT || failed.len() > FAILED_JOB_LIMIT;
    // Keep the chosen job in the bounded response even for a large failing matrix.
    if let Some(index) = failed.iter().position(|job| job["id"] == selected)
        && index >= FAILED_JOB_LIMIT
    {
        failed.swap(index, FAILED_JOB_LIMIT - 1);
    }
    let jobs = failed
        .into_iter()
        .take(FAILED_JOB_LIMIT)
        .map(|job| {
            Ok(CheckFailedJob {
                job_id: integer(job, "id")?,
                name: string(job, "name")?,
                status: optional_string(job, "status"),
                conclusion: optional_string(job, "conclusion"),
                url: optional_string(job, "html_url"),
                log_tail: None,
                log_truncated: None,
            })
        })
        .collect::<Result<Vec<_>, ForgeRuntimeError>>()?;
    Ok((jobs, truncated))
}
