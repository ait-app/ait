//! One read of a merge request by number for Bot tickets that follow it (ADR-287): state,
//! checks of the head and the newest conversation, with entries the signed-in account wrote
//! marked.

use std::collections::BTreeSet;
use std::path::Path;

use chrono::{DateTime, Utc};
use domain::forge::{
    AuthorAccess, CHECK_LIMIT, PullItem, PullItemKind, PullSnapshot, PullState, ReviewState,
};
use serde_json::Value;

use super::{
    ForgeContext, ForgeRuntimeError, LocalForge, number, optional_number, optional_string, page,
    pipeline, read, repository_arguments, rows, string, web_url,
};
use crate::forge::local::forge::follow::check;

/// Items read per list request.
const PAGE: usize = 100;
/// Newest comments kept.
const COMMENTS: usize = 50;
/// Newest reviews kept.
const REVIEWS: usize = 30;
/// Newest inline comments kept per review.
const INLINE: usize = 10;
/// Repository roles that can push.
const WRITE_ROLES: &[&str] = &["Developer", "Master", "Owner"];

/// Read CNB merge request number of the context's repository through forge in cwd.
///
/// # Errors
/// Returns `NotFound` when the repository has no such merge request, and CLI, authentication or
/// malformed-response failures of the reads it depends on.
pub(in super::super) fn pull_request(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    requested: u64,
) -> Result<PullSnapshot, ForgeRuntimeError> {
    let pull = super::view(forge, cwd, context, requested)?;
    let number = number(&pull, "number")?;
    let statuses = pipeline::statuses(forge, cwd, context, number)?;
    let url = web_url(context, "pulls", number);
    let state = string(&pull, "state")?.to_ascii_lowercase();
    let viewer = string(
        &read(
            forge,
            cwd,
            context,
            &["users".to_owned(), "get-user-info".to_owned()],
        )?,
        "username",
    )?;
    let mut entries = newest(
        forge,
        cwd,
        context,
        ("list-pull-comments", number, None),
        COMMENTS,
    )?;
    let reviews = newest(
        forge,
        cwd,
        context,
        ("list-pull-reviews", number, None),
        REVIEWS,
    )?;
    // A pending review is a draft and a dismissed one was withdrawn: neither is feedback.
    entries.extend(
        reviews
            .iter()
            .filter(|review| review_state(review).is_some())
            .cloned(),
    );
    for review in &reviews {
        let id = optional_string(review, "id").unwrap_or_default();
        // A pending review's drafts are not part of the conversation.
        if optional_string(review, "state").as_deref() == Some("pending") {
            continue;
        }
        entries.extend(newest(
            forge,
            cwd,
            context,
            ("list-pull-review-comments", number, Some(id)),
            INLINE,
        )?);
    }
    let writers = writers(forge, cwd, context, &entries);
    let items = entries
        .iter()
        .filter_map(|entry| item(entry, &url, &viewer, &writers))
        .collect();
    Ok(PullSnapshot {
        number,
        url,
        title: string(&pull, "title")?,
        state: if state == "merged" || pull.get("is_merged").and_then(Value::as_bool) == Some(true)
        {
            PullState::Merged
        } else if state == "open" {
            PullState::Open
        } else {
            PullState::Closed
        },
        head: pull
            .pointer("/head/sha")
            .and_then(Value::as_str)
            .map(str::to_owned),
        checks: pipeline::checks(&statuses)
            .into_iter()
            .take(CHECK_LIMIT)
            .map(check)
            .collect(),
        items,
    })
}

/// The newest keep entries of a (tool, merge request number, review id) list. CNB lists
/// oldest first, so they are on the last page and, when that one is short, the page before it.
fn newest(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    (tool, number, review): (&str, u64, Option<String>),
    keep: usize,
) -> Result<Vec<Value>, ForgeRuntimeError> {
    let mut arguments = repository_arguments(context, "pulls", tool);
    arguments.extend([
        "--number".to_owned(),
        number.to_string(),
        "--page-size".to_owned(),
        PAGE.to_string(),
    ]);
    if let Some(review) = review {
        arguments.extend(["--review-id".to_owned(), review]);
    }
    let first = page(forge, cwd, context, &arguments, super::READ_TIMEOUT)?;
    let mut items = Vec::new();
    for index in (2..=first.pages.unwrap_or(1)).rev() {
        if items.len() >= keep {
            break;
        }
        let mut paged = arguments.clone();
        paged.extend(["--page".to_owned(), index.to_string()]);
        items.extend(rows(
            page(forge, cwd, context, &paged, super::READ_TIMEOUT)?.data,
        )?);
    }
    if items.len() < keep {
        items.extend(rows(first.data)?);
    }
    items.sort_by_key(|item| std::cmp::Reverse(created_at(item)));
    items.truncate(keep);
    Ok(items)
}

fn identity(value: &Value) -> String {
    optional_string(value, "id")
        .unwrap_or_else(|| number(value, "id").unwrap_or_default().to_string())
}

fn created_at(value: &Value) -> Option<DateTime<Utc>> {
    optional_string(value, "created_at")
        .and_then(|date| DateTime::parse_from_rfc3339(&date).ok())
        .map(|date| date.with_timezone(&Utc))
}

/// The usernames among the entries' authors that can push to the repository. A read the
/// account may not make leaves every author unconfirmed, which keeps entries away from a
/// worker instead of failing the whole read.
fn writers(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    entries: &[Value],
) -> BTreeSet<String> {
    let names: BTreeSet<String> = entries
        .iter()
        .filter_map(|entry| entry.pointer("/author/username").and_then(Value::as_str))
        .map(str::to_owned)
        .collect();
    if names.is_empty() {
        return BTreeSet::new();
    }
    let arguments = vec![
        "members".to_owned(),
        "list-all-members".to_owned(),
        "--slug".to_owned(),
        context.project_path.clone(),
        "--names".to_owned(),
        names.into_iter().collect::<Vec<_>>().join(","),
        "--page-size".to_owned(),
        PAGE.to_string(),
    ];
    read(forge, cwd, context, &arguments)
        .ok()
        .and_then(|value| value.as_array().cloned())
        .map(|members| {
            members
                .iter()
                .filter(|member| {
                    optional_string(member, "access_level")
                        .is_some_and(|role| WRITE_ROLES.contains(&role.as_str()))
                })
                .filter_map(|member| optional_string(member, "username"))
                .collect()
        })
        .unwrap_or_default()
}

/// The neutral entry of one comment, review or inline review comment.
fn item(value: &Value, url: &str, viewer: &str, writers: &BTreeSet<String>) -> Option<PullItem> {
    let author = value
        .pointer("/author/username")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let access = if value.pointer("/author/is_npc").and_then(Value::as_bool) == Some(true) {
        AuthorAccess::Bot
    } else if writers.contains(author) {
        AuthorAccess::Writer
    } else {
        AuthorAccess::Other
    };
    let path = optional_string(value, "path");
    let kind = if path.is_some() {
        PullItemKind::ReviewComment
    } else if let Some(state) = review_state(value) {
        PullItemKind::Review(state)
    } else {
        PullItemKind::Comment
    };
    Some(PullItem {
        id: identity(value),
        kind,
        author: author.to_owned(),
        own: author.eq_ignore_ascii_case(viewer),
        access,
        body: optional_string(value, "body").unwrap_or_default(),
        url: url.to_owned(),
        created_at: created_at(value)?,
        path,
        line: optional_number(value, "end_line").or_else(|| optional_number(value, "start_line")),
    })
}

fn review_state(value: &Value) -> Option<ReviewState> {
    match optional_string(value, "state").as_deref() {
        Some("approved") => Some(ReviewState::Approved),
        Some("changes_requested") => Some(ReviewState::ChangesRequested),
        Some("commented") => Some(ReviewState::Commented),
        _ => None,
    }
}
