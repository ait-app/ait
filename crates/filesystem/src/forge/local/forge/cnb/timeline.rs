//! CNB comments, reviews and inline review comments as one timeline.

use std::path::Path;

use serde_json::Value;

use super::{
    ForgeAuthState, ForgeContext, ForgeFailureKind, ForgeRuntimeError, LocalForge, array, number,
    optional_number, optional_string, page, repository_arguments, web_url,
};
use crate::forge::local::forge::{parse_time, timeline_key};
use crate::forge::ports::{
    PullRequestTimeline, PullRequestTimelineItem, TimelineCommentLocation, TimelineError,
    TimelineErrorKind, TimelineReviewState,
};

/// Items read per list request.
const PAGE_SIZE: usize = 100;
/// Reviews whose inline comments are read; each review costs one more request.
const REVIEW_LIMIT: usize = 30;

/// Read one bounded page of comments, reviews and inline review comments.
///
/// # Errors
/// Returns malformed-response or CLI failures; forbidden and not-found become inline errors.
pub(in super::super) fn timeline(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    number: u64,
) -> Result<PullRequestTimeline, ForgeRuntimeError> {
    match load(forge, cwd, context, number) {
        Ok(timeline) => Ok(timeline),
        Err(error)
            if matches!(
                error.kind,
                ForgeFailureKind::Forbidden | ForgeFailureKind::NotFound
            ) =>
        {
            Ok(PullRequestTimeline {
                summary: None,
                pr_number: number,
                items: Vec::new(),
                truncated: false,
                error: Some(TimelineError {
                    kind: if error.kind == ForgeFailureKind::Forbidden {
                        TimelineErrorKind::Forbidden
                    } else {
                        TimelineErrorKind::NotFound
                    },
                    message: error.message,
                }),
                auth_state: ForgeAuthState::Authenticated,
            })
        }
        Err(error) => Err(error),
    }
}

fn load(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    number: u64,
) -> Result<PullRequestTimeline, ForgeRuntimeError> {
    let url = web_url(context, "pulls", number);
    let comments = list(forge, cwd, context, "list-pull-comments", number, None)?;
    let reviews = list(forge, cwd, context, "list-pull-reviews", number, None)?;
    let mut items = Vec::new();
    for comment in &comments.items {
        items.push(entry(comment, &url, None, None));
    }
    let mut truncated =
        comments.truncated || reviews.truncated || reviews.items.len() > REVIEW_LIMIT;
    for review in reviews.items.iter().take(REVIEW_LIMIT) {
        let id = optional_string(review, "id").unwrap_or_default();
        if let Some(state) = review_state(review) {
            items.push(PullRequestTimelineItem::Review {
                id: id.clone(),
                author: author(review),
                author_url: None,
                avatar_url: None,
                body: optional_string(review, "body").unwrap_or_default(),
                created_at: created_at(review),
                url: url.clone(),
                review_state: state,
            });
        }
        // A pending review's drafts are not part of the conversation.
        if optional_string(review, "state").as_deref() == Some("pending") {
            continue;
        }
        let inline = list(
            forge,
            cwd,
            context,
            "list-pull-review-comments",
            number,
            Some(id.clone()),
        )?;
        truncated |= inline.truncated;
        for comment in &inline.items {
            items.push(entry(comment, &url, Some(id.clone()), Some(review)));
        }
    }
    items.sort_by(|left, right| timeline_key(left).cmp(&timeline_key(right)));
    Ok(PullRequestTimeline {
        summary: None,
        pr_number: number,
        items,
        truncated,
        error: None,
        auth_state: ForgeAuthState::Authenticated,
    })
}

struct Listed {
    items: Vec<Value>,
    truncated: bool,
}

fn list(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    tool: &str,
    number: u64,
    review: Option<String>,
) -> Result<Listed, ForgeRuntimeError> {
    let mut arguments = repository_arguments(context, "pulls", tool);
    arguments.extend([
        "--number".to_owned(),
        number.to_string(),
        "--page-size".to_owned(),
        PAGE_SIZE.to_string(),
    ]);
    if let Some(review) = review {
        arguments.extend(["--review-id".to_owned(), review]);
    }
    let envelope = page(forge, cwd, context, &arguments, super::READ_TIMEOUT)?;
    Ok(Listed {
        truncated: envelope.total.is_some_and(|total| total > PAGE_SIZE as u64),
        items: array(&envelope.data)?.to_vec(),
    })
}

pub(super) fn entry(
    value: &Value,
    url: &str,
    review_id: Option<String>,
    review: Option<&Value>,
) -> PullRequestTimelineItem {
    PullRequestTimelineItem::Comment {
        id: optional_string(value, "id")
            .unwrap_or_else(|| number(value, "id").unwrap_or_default().to_string()),
        author: author(value),
        author_url: None,
        avatar_url: None,
        body: optional_string(value, "body").unwrap_or_default(),
        created_at: created_at(value),
        // CNB has no per-comment anchor; the merge request page is the closest stable link.
        url: url.to_owned(),
        review_id,
        thread_id: None,
        thread_is_resolved: None,
        location: location(value, review),
    }
}

fn location(value: &Value, review: Option<&Value>) -> Option<TimelineCommentLocation> {
    let path = optional_string(value, "path")?;
    let start = optional_number(value, "start_line");
    let end = optional_number(value, "end_line");
    let line = end.or(start);
    Some(TimelineCommentLocation {
        path,
        line,
        start_line: start.filter(|start| Some(*start) != line),
        thread_id: review.and_then(|review| optional_string(review, "id")),
        is_resolved: None,
        is_outdated: None,
    })
}

fn author(value: &Value) -> String {
    value
        .pointer("/author/username")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_owned()
}

fn created_at(value: &Value) -> i64 {
    optional_string(value, "created_at")
        .as_deref()
        .and_then(parse_time)
        .unwrap_or(0)
}

pub(super) fn review_state(value: &Value) -> Option<TimelineReviewState> {
    match optional_string(value, "state").as_deref() {
        Some("approved") => Some(TimelineReviewState::Approved),
        Some("changes_requested") => Some(TimelineReviewState::ChangesRequested),
        Some("commented") => Some(TimelineReviewState::Commented),
        // Dismissed reviews carry no decision, and a pending one is still a draft.
        Some("dismissed" | "pending") => None,
        _ if optional_string(value, "body").is_some_and(|body| !body.trim().is_empty()) => {
            Some(TimelineReviewState::Commented)
        }
        _ => None,
    }
}
