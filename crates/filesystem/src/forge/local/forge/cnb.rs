//! CNB operations through the cnb CLI, projected into the same neutral protocol as the
//! GitHub and GitLab adapters.
//!
//! The CLI answers with an envelope (status, data and pagination totals) and exits 0 even when
//! the request failed, so every read classifies the envelope status instead of the exit code.
//! Left alone the CLI picks its instance from any remote of the checkout, then
//! `CNB_API_ENDPOINT`, then its most recent login, so every call hides the remotes and names
//! the context's host, and a merge request another instance answered with is rejected.

use std::path::Path;
use std::process::Command;
use std::time::Duration;

use domain::workspace::protocol::workspace::Mergeable;
use serde_json::Value;

use super::{
    CommandFamily, ForgeAuthState, ForgeContext, ForgeFailureKind, ForgeRuntimeError, ForgeSearch,
    ForgeSearchItem, ForgeSearchKind, ForgeSearchStates, LocalForge, PullRequestAction,
    PullRequestCreated, PullRequestMergeMethod, PullRequestStatusRead, PullRequestTarget,
    READ_TIMEOUT, WRITE_TIMEOUT, forge_error, git_optional, malformed, optional_string, parse_json,
    run_command, string, unavailable_search,
};

pub(super) mod checkout;
pub(super) mod follow;
pub(super) mod pipeline;
mod status;
pub(super) mod timeline;

/// Environment variable naming the API endpoint of the instance the CLI talks to.
const ENDPOINT: &str = "CNB_API_ENDPOINT";
/// A Git directory that is no repository, which leaves the CLI without remotes to read.
const NO_REPOSITORY: &str = "/dev/null";
/// Items read per list request.
const PAGE_SIZE: usize = 100;
/// Pages read of a list CNB cannot filter by what is looked for.
const SCAN_PAGES: u64 = 3;

/// One CLI response: the payload of a successful request and the pagination totals it reports.
#[derive(Debug)]
struct Envelope {
    /// Payload of a successful response.
    data: Value,
    /// Total items of a paginated response.
    total: Option<u64>,
    /// Total pages of a paginated response.
    pages: Option<u64>,
}

/// The host the server's own `CNB_API_ENDPOINT` names.
pub(super) fn endpoint_host() -> Option<String> {
    host_of(&std::env::var(ENDPOINT).ok()?)
}

/// The lowercased host of a URL, without the leading `api.` label the CLI drops as well.
fn host_of(url: &str) -> Option<String> {
    let authority = url.trim().split_once("://")?.1.split('/').next()?;
    let host = authority.to_ascii_lowercase();
    let host = host.strip_prefix("api.").unwrap_or(&host);
    (!host.is_empty()).then(|| host.to_owned())
}

/// Run the CLI with arguments against the context's host and return its raw output.
///
/// # Errors
/// Returns CLI, timeout and output-limit failures; a CLI without a usable login is
/// `Unauthenticated`.
fn run(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    arguments: &[String],
    timeout: Duration,
) -> Result<String, ForgeRuntimeError> {
    let mut command = Command::new(&forge.cnb_executable);
    command
        .args(arguments)
        // The envelope is the only machine-readable form; the default output is a summary.
        .arg("--verbose")
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_DIR", NO_REPOSITORY);
    if endpoint_host().as_deref() != Some(context.host.as_str()) {
        command.env(ENDPOINT, format!("https://api.{}", context.host));
    }
    run_command(command, timeout, CommandFamily::Forge)
        .map(|output| output.stdout)
        .map_err(|mut error| {
            if error.kind == ForgeFailureKind::CliMissing {
                "CNB CLI (cnb) is not installed or not in PATH".clone_into(&mut error.message);
            } else if error.message.contains("cnb login") {
                // Without a usable login the CLI exits non-zero and says so in Chinese, which
                // the shared classifier does not read; every such message names this command.
                error.kind = ForgeFailureKind::Unauthenticated;
            }
            error.forge = Some("cnb".to_owned());
            error
        })
}

/// Run the CLI and return its envelope, classifying a failed request by its status.
///
/// # Errors
/// Returns CLI failures, malformed output and the classified request failure.
fn page(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    arguments: &[String],
    timeout: Duration,
) -> Result<Envelope, ForgeRuntimeError> {
    envelope(&run(forge, cwd, context, arguments, timeout)?)
}

/// Run a read command and return its payload.
///
/// # Errors
/// Returns the same failures as page.
fn read(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    arguments: &[String],
) -> Result<Value, ForgeRuntimeError> {
    page(forge, cwd, context, arguments, READ_TIMEOUT).map(|envelope| envelope.data)
}

fn envelope(output: &str) -> Result<Envelope, ForgeRuntimeError> {
    let value = parse_json(output)?;
    let status = value
        .get("status")
        .and_then(Value::as_u64)
        .ok_or_else(|| malformed("CNB response is missing its status"))?;
    let data = value.get("data").cloned().unwrap_or(Value::Null);
    if !(200..300).contains(&status) {
        return Err(failure(status, &data));
    }
    Ok(Envelope {
        data,
        total: value.get("total").and_then(Value::as_u64),
        pages: value.get("totalPages").and_then(Value::as_u64),
    })
}

/// The failure for a request CNB answered with status: its own message when it sent one.
fn failure(status: u64, data: &Value) -> ForgeRuntimeError {
    let kind = match status {
        401 => ForgeFailureKind::Unauthenticated,
        403 => ForgeFailureKind::Forbidden,
        404 => ForgeFailureKind::NotFound,
        _ => ForgeFailureKind::Unknown,
    };
    let message = optional_string(data, "errmsg")
        .unwrap_or_else(|| format!("CNB request failed with status {status}"));
    let mut error = forge_error(kind, message);
    error.forge = Some("cnb".to_owned());
    error
}

fn array(value: &Value) -> Result<&[Value], ForgeRuntimeError> {
    value
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| malformed("CNB response must be an array"))
}

fn rows(value: Value) -> Result<Vec<Value>, ForgeRuntimeError> {
    match value {
        Value::Array(rows) => Ok(rows),
        _ => Err(malformed("CNB response must be an array")),
    }
}

/// CNB sends identifiers as strings; accept a JSON number as well.
fn number(value: &Value, field: &str) -> Result<u64, ForgeRuntimeError> {
    optional_number(value, field)
        .ok_or_else(|| malformed(format!("CNB response is missing {field}")))
}

fn optional_number(value: &Value, field: &str) -> Option<u64> {
    match value.get(field)? {
        Value::String(text) => text.parse().ok(),
        Value::Number(number) => number.as_u64(),
        _ => None,
    }
}

/// The branch name of a refs/heads reference CNB reports under field.
fn branch(value: &Value, field: &str) -> Option<String> {
    let reference = value.get(field)?.get("ref")?.as_str()?;
    Some(
        reference
            .strip_prefix("refs/heads/")
            .unwrap_or(reference)
            .to_owned(),
    )
}

/// The browser URL of change request or issue number in the context's repository.
fn web_url(context: &ForgeContext, kind: &str, number: u64) -> String {
    format!(
        "https://{}/{}/-/{kind}/{number}",
        context.host, context.project_path
    )
}

/// The module, tool and repository arguments every repository-scoped command starts with.
fn repository_arguments(context: &ForgeContext, module: &str, tool: &str) -> Vec<String> {
    vec![
        module.to_owned(),
        tool.to_owned(),
        "--repo".to_owned(),
        context.project_path.clone(),
    ]
}

/// Reject a merge request another instance answered with: without a login for the context's
/// host the CLI falls back to its most recent one, whose instance may hold a repository of the
/// same path.
///
/// # Errors
/// Returns `Unauthenticated` unless the target repository of pull is on the context's host.
fn on_host(context: &ForgeContext, pull: &Value) -> Result<(), ForgeRuntimeError> {
    let host = pull
        .pointer("/base/repo/web_url")
        .and_then(Value::as_str)
        .and_then(host_of);
    if host.is_some_and(|host| host.eq_ignore_ascii_case(&context.host)) {
        return Ok(());
    }
    let mut error = forge_error(
        ForgeFailureKind::Unauthenticated,
        format!(
            "The CNB CLI has no login for {0}; run cnb login --host {0}",
            context.host
        ),
    );
    error.forge = Some("cnb".to_owned());
    Err(error)
}

/// Read merge request number of the context's repository.
///
/// # Errors
/// Returns CLI, authentication or malformed-response failures.
pub(super) fn view(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    number: u64,
) -> Result<Value, ForgeRuntimeError> {
    let mut arguments = repository_arguments(context, "pulls", "get-pull");
    arguments.extend(["--number".to_owned(), number.to_string()]);
    let pull = read(forge, cwd, context, &arguments)?;
    on_host(context, &pull)?;
    Ok(pull)
}

/// Read one page of the repository's merge requests in state, most recently updated first.
/// The page is a (size, number) pair.
///
/// # Errors
/// Returns CLI, authentication or malformed-response failures.
fn pulls(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    state: &str,
    (size, number): (usize, u64),
) -> Result<Envelope, ForgeRuntimeError> {
    let mut arguments = repository_arguments(context, "pulls", "list-pulls");
    arguments.extend(
        [
            "--state",
            state,
            "--order-by",
            "-updated_at",
            "--page-size",
            &size.to_string(),
            "--page",
            &number.to_string(),
        ]
        .map(str::to_owned),
    );
    let listed = page(forge, cwd, context, &arguments, READ_TIMEOUT)?;
    array(&listed.data)?
        .iter()
        .try_for_each(|pull| on_host(context, pull))?;
    Ok(listed)
}

/// Read the current branch's merge request, preferring an open one and otherwise a closed one
/// whose source commit is still HEAD. Its source is the local branch name or the tracked branch;
/// of the open ones read, one from the local name comes first. A fork's merge request counts
/// only when the branch tracks a remote other than origin, as a checkout of that merge request
/// does; any fork may name its branch like this one.
///
/// # Errors
/// Returns local Git, CLI, authentication or malformed-response failures.
fn current(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
) -> Result<Option<super::PullRequestStatus>, ForgeRuntimeError> {
    let Some(head) = git_optional(
        cwd,
        &["symbolic-ref", "--quiet", "--short", "HEAD"],
        READ_TIMEOUT,
    )?
    else {
        return Ok(None);
    };
    let sha = git_optional(cwd, &["rev-parse", "HEAD"], READ_TIMEOUT)?;
    let mut candidates = vec![head.clone()];
    candidates.extend(super::tracked_branch(cwd, &head)?);
    let tracks_fork = git_optional(
        cwd,
        &[
            "config",
            "--local",
            "--get",
            &format!("branch.{head}.remote"),
        ],
        READ_TIMEOUT,
    )?
    .is_some_and(|remote| remote != "origin");
    let reset_at = super::workspace_reset_at(cwd, &head)?;
    let matches_branch = |pull: &&Value| {
        branch(pull, "head").is_some_and(|branch| candidates.contains(&branch))
            && (tracks_fork || !checkout::is_fork(pull))
            && !super::predates_reset(pull["created_at"].as_str(), reset_at)
    };
    let is_open = |pull: &Value| pull.get("state").and_then(Value::as_str) == Some("open");
    let recent = pulls(forge, cwd, context, "all", (PAGE_SIZE, 1))?;
    let more = recent.pages.is_some_and(|pages| pages > 1);
    let mut listed = rows(recent.data)?;
    if more && !listed.iter().filter(matches_branch).any(is_open) {
        // CNB cannot filter by source branch, and an open merge request without recent
        // activity is past the first page of a busy repository.
        for number in 1..=SCAN_PAGES {
            let open = pulls(forge, cwd, context, "open", (PAGE_SIZE, number))?;
            let last = open.pages.is_none_or(|pages| number >= pages);
            listed.extend(rows(open.data)?);
            if last {
                break;
            }
        }
    }
    let position = |pull: &&Value| {
        branch(pull, "head").and_then(|branch| candidates.iter().position(|name| *name == branch))
    };
    let candidate = listed
        .iter()
        .filter(matches_branch)
        .filter(|pull| is_open(pull))
        // The first of equals: the most recently updated request of the earlier candidate.
        .min_by_key(position)
        .or_else(|| {
            listed.iter().filter(matches_branch).find(|pull| {
                sha.as_deref().is_some_and(|sha| {
                    pull.pointer("/head/sha").and_then(Value::as_str) == Some(sha)
                })
            })
        });
    let Some(candidate) = candidate else {
        return Ok(None);
    };
    let number = number(candidate, "number")?;
    let pull = view(forge, cwd, context, number)?;
    let statuses = pipeline::statuses(forge, cwd, context, number)?;
    status::parse(&pull, &statuses, context).map(Some)
}

/// Resolve the current branch's merge request status.
///
/// # Errors
/// Returns local Git, CLI, authentication or malformed-response failures.
pub(super) fn status(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
) -> Result<PullRequestStatusRead, ForgeRuntimeError> {
    match current(forge, cwd, context) {
        Ok(status) => Ok(PullRequestStatusRead {
            status,
            auth_state: ForgeAuthState::Authenticated,
            forge: Some("cnb".to_owned()),
        }),
        Err(error)
            if matches!(
                error.kind,
                ForgeFailureKind::CliMissing | ForgeFailureKind::Unauthenticated
            ) =>
        {
            Ok(PullRequestStatusRead {
                status: None,
                auth_state: if error.kind == ForgeFailureKind::CliMissing {
                    ForgeAuthState::CliMissing
                } else {
                    ForgeAuthState::Unauthenticated
                },
                forge: Some("cnb".to_owned()),
            })
        }
        Err(error) => Err(error),
    }
}

/// Search issues and merge requests.
///
/// # Errors
/// Returns non-authentication command failures or malformed search responses.
pub(super) fn search(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    input: (&str, usize, &[ForgeSearchKind], ForgeSearchStates),
) -> Result<ForgeSearch, ForgeRuntimeError> {
    let (query, limit, kinds, states) = input;
    let limit = limit.clamp(1, 50);
    let mut items = Vec::new();
    for kind in kinds {
        let found = match kind {
            ForgeSearchKind::Issue => issues(forge, cwd, context, (query, limit, states)),
            ForgeSearchKind::ChangeRequest => {
                matching_pulls(forge, cwd, context, (query, limit, states))
            }
        };
        let found = match found {
            Ok(found) => found,
            Err(error) if error.kind == ForgeFailureKind::CliMissing => {
                return Ok(unavailable_search(ForgeAuthState::CliMissing));
            }
            Err(error) if error.kind == ForgeFailureKind::Unauthenticated => {
                return Ok(unavailable_search(ForgeAuthState::Unauthenticated));
            }
            Err(error) => return Err(error),
        };
        for item in &found {
            items.push(search_item(item, *kind, context)?);
        }
    }
    items.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    items.truncate(limit);
    Ok(ForgeSearch {
        items,
        auth_state: ForgeAuthState::Authenticated,
    })
}

/// The issues answering a (query, limit, states) search, which CNB filters by keyword itself.
///
/// # Errors
/// Returns CLI, authentication or malformed-response failures.
fn issues(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    (query, limit, states): (&str, usize, ForgeSearchStates),
) -> Result<Vec<Value>, ForgeRuntimeError> {
    let mut arguments = repository_arguments(context, "issues", "list-issues");
    if states == ForgeSearchStates::Open {
        arguments.extend(["--state".to_owned(), "open".to_owned()]);
    }
    if !query.trim().is_empty() {
        arguments.extend(["--keyword".to_owned(), query.to_owned()]);
    }
    arguments.extend(["--page-size".to_owned(), limit.to_string()]);
    rows(read(forge, cwd, context, &arguments)?)
}

/// The merge requests answering a (query, limit, states) search, most recently updated first.
/// CNB has no keyword filter for them, so a query reads full pages and filters them here until
/// limit of them match or `SCAN_PAGES` are read.
///
/// # Errors
/// Returns CLI, authentication or malformed-response failures.
fn matching_pulls(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    (query, limit, states): (&str, usize, ForgeSearchStates),
) -> Result<Vec<Value>, ForgeRuntimeError> {
    let state = if states == ForgeSearchStates::All {
        "all"
    } else {
        "open"
    };
    let size = if query.trim().is_empty() {
        limit
    } else {
        PAGE_SIZE
    };
    let mut found = Vec::new();
    for number in 1..=SCAN_PAGES {
        let listed = pulls(forge, cwd, context, state, (size, number))?;
        let last = listed.pages.is_none_or(|pages| number >= pages);
        found.extend(
            rows(listed.data)?
                .into_iter()
                .filter(|pull| matches_query(pull, query)),
        );
        if last || found.len() >= limit {
            break;
        }
    }
    Ok(found)
}

/// Whether item answers query: a case-insensitive substring of its title or body, or its
/// number when the query is numeric.
fn matches_query(item: &Value, query: &str) -> bool {
    let query = query.trim();
    if query.is_empty() {
        return true;
    }
    let lower = query.to_lowercase();
    ["title", "body"].iter().any(|field| {
        item.get(field)
            .and_then(Value::as_str)
            .is_some_and(|text| text.to_lowercase().contains(&lower))
    }) || optional_number(item, "number") == lower.trim_start_matches('#').parse().ok()
}

fn search_item(
    value: &Value,
    kind: ForgeSearchKind,
    context: &ForgeContext,
) -> Result<ForgeSearchItem, ForgeRuntimeError> {
    let number = number(value, "number")?;
    let path = match kind {
        ForgeSearchKind::Issue => "issues",
        ForgeSearchKind::ChangeRequest => "pulls",
    };
    Ok(ForgeSearchItem {
        kind,
        forge: Some("cnb".to_owned()),
        number,
        title: string(value, "title")?,
        url: web_url(context, path, number),
        state: string(value, "state")?.to_ascii_lowercase(),
        body: optional_string(value, "body"),
        labels: value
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
        base_ref_name: branch(value, "base"),
        head_ref_name: branch(value, "head"),
        updated_at: optional_string(value, "updated_at"),
        author: value
            .pointer("/author/username")
            .and_then(Value::as_str)
            .map(str::to_owned),
        // CNB lists neither an avatar URL nor a diff size, and one extra request per row is
        // not worth it.
        author_avatar_url: None,
        diff_stat: None,
        is_draft: value.get("is_wip").and_then(Value::as_bool),
    })
}

/// Validated creation metadata after the caller pushed the branch.
#[derive(Debug, Clone, Copy)]
pub(super) struct CreateRequest<'a> {
    /// Merge request title.
    pub(crate) title: &'a str,
    /// Merge request body.
    pub(crate) body: &'a str,
    /// Pushed source branch.
    pub(crate) head: &'a str,
    /// Target branch.
    pub(crate) base: &'a str,
}

/// Create a merge request from the already-pushed branch.
///
/// # Errors
/// Returns command failures or a response without a merge request number.
pub(super) fn create(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    request: CreateRequest<'_>,
) -> Result<PullRequestCreated, ForgeRuntimeError> {
    let mut arguments = repository_arguments(context, "pulls", "post-pull");
    arguments.extend([
        "--title".to_owned(),
        request.title.to_owned(),
        "--body".to_owned(),
        request.body.to_owned(),
        "--head".to_owned(),
        request.head.to_owned(),
        "--base".to_owned(),
        request.base.to_owned(),
    ]);
    let created = page(forge, cwd, context, &arguments, WRITE_TIMEOUT)?.data;
    let number = number(&created, "number")?;
    Ok(PullRequestCreated {
        url: web_url(context, "pulls", number),
        number,
    })
}

/// Publish a draft, close it, or merge using the current request in `target`.
/// Uses the resolved `context` and `forge` CLI for `cwd`.
///
/// # Errors
/// Returns invalid state, identity or CLI failures.
pub(super) fn update(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    target: PullRequestTarget<'_>,
    action: PullRequestAction,
) -> Result<(), ForgeRuntimeError> {
    let (field, value) = match action {
        PullRequestAction::Ready => {
            // CNB marks drafts with a leading [WIP] in the title.
            let title = target
                .status
                .title
                .strip_prefix("[WIP]")
                .map(str::trim_start)
                .filter(|title| !title.is_empty())
                .ok_or_else(|| {
                    forge_error(
                        ForgeFailureKind::Invalid,
                        "Expected a [WIP] title with text",
                    )
                })?;
            ("--data", serde_json::json!({ "title": title }).to_string())
        }
        PullRequestAction::Close => ("--state", "closed".to_owned()),
        PullRequestAction::Merge(method) => return merge(forge, cwd, context, target, method),
    };
    let mut arguments = repository_arguments(context, "pulls", "patch-pull");
    arguments.extend([
        "--number".to_owned(),
        target.number.to_string(),
        field.to_owned(),
        value,
    ]);
    page(forge, cwd, context, &arguments, WRITE_TIMEOUT)?;
    Ok(())
}

/// Merge immediately only when CNB's current facts allow it.
///
/// # Errors
/// Rejects blocked or conflicting merge requests, command failures and refusals.
fn merge(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    target: PullRequestTarget<'_>,
    method: PullRequestMergeMethod,
) -> Result<(), ForgeRuntimeError> {
    let PullRequestTarget {
        number,
        status: pull,
    } = target;
    let facts = pull
        .forge_specific
        .as_ref()
        .ok_or_else(|| malformed("CNB merge facts are unavailable"))?;
    if pull.mergeable != Mergeable::Mergeable
        || facts.get("blockedOn").and_then(Value::as_str) != Some("unblocked")
        || facts.get("ban").and_then(Value::as_bool) == Some(true)
    {
        return Err(forge_error(
            ForgeFailureKind::Invalid,
            "CNB does not report this merge request as ready for direct merge",
        ));
    }
    let mut arguments = repository_arguments(context, "pulls", "merge-pull");
    arguments.extend([
        "--number".to_owned(),
        number.to_string(),
        "--merge-style".to_owned(),
        match method {
            PullRequestMergeMethod::Merge => "merge",
            PullRequestMergeMethod::Squash => "squash",
            PullRequestMergeMethod::Rebase => "rebase",
        }
        .to_owned(),
    ]);
    let response = page(forge, cwd, context, &arguments, WRITE_TIMEOUT)?.data;
    // CNB may answer 200 with a refusal instead of an error status.
    if response.get("merged").and_then(Value::as_bool) == Some(false) {
        return Err(forge_error(
            ForgeFailureKind::Invalid,
            optional_string(&response, "message")
                .unwrap_or_else(|| "CNB refused the merge".to_owned()),
        ));
    }
    Ok(())
}

/// Refuse auto-merge: CNB has no API for it. A pipeline's git:auto-merge step is the only way
/// to merge a merge request automatically.
///
/// # Errors
/// Always returns an Invalid failure naming the platform boundary.
pub(super) fn auto_merge(
    _forge: &LocalForge,
    _cwd: &Path,
    _context: &ForgeContext,
    _read: &PullRequestStatusRead,
    _options: (bool, Option<PullRequestMergeMethod>),
) -> Result<(), ForgeRuntimeError> {
    Err(forge_error(
        ForgeFailureKind::Invalid,
        "CNB has no auto-merge API; use a pipeline git:auto-merge step instead",
    ))
}

#[cfg(test)]
mod tests;
