//! One read of a merge request by number for Bot tickets that follow it (ADR-287): state,
//! checks of the head and the newest conversation, with entries the signed-in account wrote
//! marked.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use chrono::{DateTime, Utc};
use domain::forge::{
    AuthorAccess, CHECK_LIMIT, PullItem, PullItemKind, PullSnapshot, PullState, ReviewState,
};
use serde_json::Value;

use super::{
    ForgeContext, ForgeRuntimeError, LocalForge, array, number, optional_number, optional_string,
    page, pipeline, read, repository_arguments, string, web_url,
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
            &["users".to_owned(), "get-user-info".to_owned()],
        )?,
        "username",
    )?;
    let comments = newest(
        forge,
        cwd,
        repository_arguments(context, "pulls", "list-pull-comments"),
        number,
        None,
        COMMENTS,
    )?;
    let reviews = newest(
        forge,
        cwd,
        repository_arguments(context, "pulls", "list-pull-reviews"),
        number,
        None,
        REVIEWS,
    )?;
    let mut entries: Vec<Value> = comments.iter().chain(reviews.iter()).cloned().collect();
    for review in &reviews {
        let id = optional_string(review, "id").unwrap_or_default();
        // A pending review's drafts are not part of the conversation.
        if optional_string(review, "state").as_deref() == Some("pending") {
            continue;
        }
        let inline = newest(
            forge,
            cwd,
            repository_arguments(context, "pulls", "list-pull-review-comments"),
            number,
            Some(id),
            INLINE,
        )?;
        entries.extend(inline.iter().cloned());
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

/// The newest keep entries of a list, reading the last page as well when the first one does
/// not hold them all.
fn newest(
    forge: &LocalForge,
    cwd: &Path,
    mut arguments: Vec<String>,
    number: u64,
    review: Option<String>,
    keep: usize,
) -> Result<Vec<Value>, ForgeRuntimeError> {
    arguments.extend([
        "--number".to_owned(),
        number.to_string(),
        "--page-size".to_owned(),
        PAGE.to_string(),
    ]);
    if let Some(review) = review {
        arguments.extend(["--review-id".to_owned(), review]);
    }
    let first = page(forge, cwd, &arguments, super::READ_TIMEOUT)?;
    let mut items: BTreeMap<String, Value> = BTreeMap::new();
    for item in array(&first.data)? {
        items.insert(identity(item), item.clone());
    }
    if let Some(pages) = first.pages.filter(|pages| *pages > 1) {
        let mut last = arguments.clone();
        last.extend(["--page".to_owned(), pages.to_string()]);
        let tail = page(forge, cwd, &last, super::READ_TIMEOUT)?;
        for item in array(&tail.data)? {
            items.insert(identity(item), item.clone());
        }
    }
    let mut items: Vec<Value> = items.into_values().collect();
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
    read(forge, cwd, &arguments)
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
