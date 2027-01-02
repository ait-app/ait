//! GitHub review snapshots and Actions details.

use crate::forge::ports::ForgeRuntime;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
type PinMap = BTreeMap<(String, u64), Pin>;

/// Short-lived evidence from the latest PR detail. Only immutable blob/diff reads use it.
#[derive(Clone, Debug, Default)]
pub(super) struct Pins(Arc<Mutex<PinMap>>);
#[derive(Debug)]
struct Pin {
    url: String,
    base: String,
    head: String,
    at: Instant,
}
impl Pins {
    pub(super) fn record(&self, scope: String, pr: &Value) {
        let (Some(number), Some(url), Some(base), Some(head)) = (
            pr["number"].as_u64(),
            pr["url"].as_str(),
            pr["baseRefOid"].as_str(),
            pr["headRefOid"].as_str(),
        ) else {
            return;
        };
        if let Ok(mut pins) = self.0.lock() {
            pins.retain(|_, p| p.at.elapsed() < Duration::from_secs(30));
            if pins.len() >= 128 {
                pins.pop_first();
            }
            pins.insert(
                (scope, number),
                Pin {
                    url: url.to_owned(),
                    base: base.to_owned(),
                    head: head.to_owned(),
                    at: Instant::now(),
                },
            );
        }
    }
    fn matches(&self, scope: String, target: ReviewTarget<'_>, base: &str) -> bool {
        let Some(number) = target.number else {
            return false;
        };
        self.0.lock().is_ok_and(|pins| {
            pins.get(&(scope, number)).is_some_and(|p| {
                p.at.elapsed() < Duration::from_secs(30)
                    && p.url == target.url
                    && p.base == base
                    && p.head == target.head
            })
        })
    }
}

use domain::workspace::protocol::workspace::CheckStatus;
use serde_json::{Value, json};

use super::command::git_command;
use super::parse::{check_duration, nodes};
use super::{
    CommandFamily, ForgeContext, ForgeFailureKind, ForgeRuntimeError, LocalForge, READ_TIMEOUT,
    ReviewContent, ReviewTarget, WRITE_TIMEOUT, forge_error, git_optional, git_required,
    parse_json, parse_repo_from_pull_url, renamed_upstream, require_git_directory, run_command,
    strings,
};
use crate::forge::ports::CheckStep;
use crate::support::process::CURRENT_BRANCH_ARGUMENTS;

/// Return login or team to latest review state for a GraphQL PR or a flat gh list row.
/// Pending requests supersede old reviews. Ignore missing identities and absent collections.
pub(super) fn reviewers(pr: &Value) -> BTreeMap<String, &str> {
    let entries = |key: &str| {
        let field = &pr[key];
        field
            .get("nodes")
            .unwrap_or(field)
            .as_array()
            .into_iter()
            .flatten()
    };
    let mut reviewers = BTreeMap::new();
    for review in entries("latestReviews") {
        if let Some(login) = review["author"]["login"]
            .as_str()
            .filter(|name| !name.is_empty())
        {
            reviewers.insert(
                login.to_owned(),
                review["state"].as_str().unwrap_or("COMMENTED"),
            );
        }
    }
    for request in entries("reviewRequests") {
        let target = request.get("requestedReviewer").unwrap_or(request);
        if let Some(login) = target["login"].as_str() {
            reviewers.insert(login.to_owned(), "PENDING");
        } else if let Some(slug) = target["slug"].as_str() {
            reviewers.insert(format!("team/{slug}"), "PENDING");
        }
    }
    reviewers
}

/// Project the PR and each thread's original patch once, including outdated threads.
pub(super) fn summary(pr: &Value) -> Option<Value> {
    let url = pr["url"].as_str()?;
    let mut bots = BTreeSet::new();
    let mut patches = BTreeMap::new();
    let mut roles = BTreeMap::new();
    let mut record_author = |item: &Value| {
        if let (Some(id), Some(role)) = (item["id"].as_str(), item["authorAssociation"].as_str()) {
            roles.insert(id.to_owned(), role.to_owned());
        }
        if item["author"]["__typename"] == "Bot"
            && let Some(login) = item["author"]["login"].as_str()
        {
            bots.insert(login.to_owned());
        }
    };
    for item in nodes(pr, "comments")
        .into_iter()
        .chain(nodes(pr, "reviews"))
    {
        record_author(item);
    }
    for thread in nodes(pr, "reviewThreads") {
        let comments = nodes(thread, "comments");
        if let (Some(id), Some(first)) = (thread["id"].as_str(), comments.first()) {
            patches.insert(
                id,
                json!({
                    "side": thread["diffSide"],
                    "patch": first["diffHunk"].as_str().unwrap_or_default(),
                }),
            );
        }
        for comment in comments {
            record_author(comment);
        }
    }
    let reviewers = reviewers(pr);
    let assignees: Vec<_> = nodes(pr, "assignees")
        .into_iter()
        .filter_map(|user| user["login"].as_str())
        .collect();
    Some(json!({
        "merge":super::github::merge::policy(pr),
        "events":nodes(pr,"timelineItems").into_iter().filter_map(event).collect::<Vec<_>>(),
        "earlierEvents":pr["timelineItems"]["pageInfo"]["hasPreviousPage"]==true,
        "createdAt":pr["createdAt"],"commitCount":pr["commits"]["totalCount"],
        "baseOwner":pr["repository"]["owner"]["login"],"headOwner":pr["headRepositoryOwner"]["login"],
        "authorAssociation":pr["authorAssociation"],"associations":roles,
        "viewed": nodes(pr,"files").into_iter().filter(|file|file["viewerViewedState"]=="VIEWED").filter_map(|file|file["path"].as_str()).collect::<Vec<_>>(),
        "url":url, "body":pr["body"], "author":pr["author"]["login"],
        "updatedAt":pr["updatedAt"], "headSha":pr["headRefOid"], "baseSha":pr["baseRefOid"],
        "additions":pr["additions"], "deletions":pr["deletions"], "changedFiles":pr["changedFiles"],
        "assignees":assignees, "reviewers":reviewers, "bots":bots, "threads":patches,
        "labels":nodes(pr, "labels"), "issues":nodes(pr, "closingIssuesReferences"),
    }))
}

/// Extract the workflow run and job ids when gh omits databaseId from its rollup.
pub(super) fn action_ids(check: &Value) -> Option<(u64, u64)> {
    let url = check["detailsUrl"].as_str()?;
    let (_, path) = url.split_once("/actions/runs/")?;
    let (run, job) = path.split_once("/job/")?;
    Some((
        run.parse().ok()?,
        job.split(['?', '#', '/']).next()?.parse().ok()?,
    ))
}

/// Limit a job attachment by both line count and bytes, preserving UTF-8 boundaries.
pub(super) fn log_tail(log: &str) -> (&str, bool) {
    let end = log.trim_end_matches(['\r', '\n']);
    let line = end
        .rmatch_indices('\n')
        .nth(149)
        .map_or(0, |(index, _)| index + 1);
    let start = line.max(end.ceil_char_boundary(end.len().saturating_sub(32 * 1024)));
    (&end[start..], start != 0)
}

fn invalid() -> ForgeRuntimeError {
    forge_error(
        ForgeFailureKind::Invalid,
        "Pull request or revision changed. Refresh and try again.",
    )
}

/// The checked-out branch. A detached HEAD has no pull request of its own.
fn current_branch(cwd: &Path) -> Result<String, ForgeRuntimeError> {
    git_optional(cwd, &CURRENT_BRANCH_ARGUMENTS, READ_TIMEOUT)?.ok_or_else(invalid)
}

fn valid_oid(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Resolve a PR in the checkout's GitHub repository. Never pass a client URL to gh.
/// Without an explicit number, keep the workspace's tracking-branch semantics.
pub(super) fn view_pr(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    number: Option<u64>,
    fields: &str,
) -> Result<Value, ForgeRuntimeError> {
    let mut args = strings(&["pr", "view"]);
    match number {
        Some(0) => return Err(invalid()),
        Some(id) => args.push(id.to_string()),
        None => {
            let branch = current_branch(cwd)?;
            args.extend(renamed_upstream(cwd, &branch)?);
        }
    }
    args.extend(strings(&["--json", fields]));
    let pr = parse_json(&forge.gh(cwd, context, &args, READ_TIMEOUT)?)?;
    if number.is_some_and(|id| pr["number"] != id) {
        return Err(invalid());
    }
    Ok(pr)
}

/// Read files against the merge base, or one head blob. Fail on stale `target` or `base`.
pub(super) fn review_content(
    forge: &LocalForge,
    cwd: &str,
    target: ReviewTarget<'_>,
    base: &str,
    path: Option<&str>,
) -> Result<ReviewContent, ForgeRuntimeError> {
    let cwd = require_git_directory(cwd)?;
    let context = forge.github_context(&cwd, false)?;
    let head = target.head;
    if !valid_oid(head) || !valid_oid(base) {
        return Err(invalid());
    }
    if !cwd
        .to_str()
        .and_then(|dir| forge.github_scope(dir))
        .is_some_and(|scope| forge.pins.matches(scope, target, base))
    {
        let fields = "number,url,headRefOid,baseRefOid";
        let branch;
        let selection = match target.number {
            Some(0) => return Err(invalid()),
            Some(number) => super::read::Target::Number(number),
            None => {
                let local = current_branch(&cwd)?;
                let upstream = renamed_upstream(&cwd, &local)?;
                let explicit = upstream.is_some();
                branch = upstream.unwrap_or(local);
                super::read::Target::Branch {
                    name: &branch,
                    explicit,
                }
            }
        };
        let request = super::read::Request::Items(super::read::Items {
            kind: "pr",
            fields,
            target: selection,
        });
        let pr = parse_json(&forge.fetch(&cwd, &context, request, || {
            view_pr(forge, &cwd, &context, target.number, fields).map(|v| v.to_string())
        })?)?;
        if target.number.is_some_and(|n| pr["number"] != n)
            || pr["url"] != target.url
            || pr["headRefOid"] != head
            || pr["baseRefOid"] != base
        {
            return Err(invalid());
        }
    }
    let (owner, name) = parse_repo_from_pull_url(target.url).ok_or_else(invalid)?;
    let repo = format!("repos/{owner}/{name}");
    if let Some(path) = path {
        let text = head_source(forge, &cwd, &context, &repo, (head, path))?;
        if text.contains('\0') || !crate::support::budget::fits(&text) {
            return Err(forge_error(
                ForgeFailureKind::Invalid,
                "Binary or oversized file",
            ));
        }
        return Ok(ReviewContent::Source(text));
    }
    let merge_base = git_required(&cwd, &["merge-base", base, head], READ_TIMEOUT);
    let (diff, old) = if let Ok(old) = merge_base {
        let command = git_command(
            &cwd,
            &[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--no-relative",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                "-M",
                "-U3",
                &old,
                head,
                "--",
            ],
        );
        (
            run_command(command, READ_TIMEOUT, CommandFamily::Git)?.stdout,
            old,
        )
    } else {
        let path = format!("{repo}/compare/{base}...{head}");
        let args = strings(&["api", &path, "-H", "Accept: application/vnd.github.diff"]);
        (
            forge.fetch_gh(
                &cwd,
                &context,
                super::read::Request::Rest(&path, "application/vnd.github.diff"),
                &args,
            )?,
            base.to_owned(),
        )
    };
    Ok(ReviewContent::Files(
        crate::git::ports::checkout::CheckoutDiff::from_review_patch(&cwd, &diff, &old, head),
    ))
}

fn head_source(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    repo: &str,
    file: (&str, &str),
) -> Result<String, ForgeRuntimeError> {
    let (head, path) = file;
    if path.split('/').any(|part| matches!(part, "" | "." | "..")) || path.contains('\0') {
        return Err(invalid());
    }
    let command = git_command(cwd, &["cat-file", "blob", &format!("{head}:{path}")]);
    if let Ok(output) = run_command(command, READ_TIMEOUT, CommandFamily::Git) {
        return Ok(output.stdout);
    }
    let mut encoded = String::new();
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"/-_.~".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            write!(encoded, "%{byte:02X}").expect("formatting into a String cannot fail");
        }
    }
    let url = format!("{repo}/contents/{encoded}?ref={head}");
    forge.fetch_gh(
        cwd,
        context,
        super::read::Request::Rest(&url, "application/vnd.github.raw+json"),
        &strings(&["api", &url, "-H", "Accept: application/vnd.github.raw+json"]),
    )
}

/// Retry failed jobs in a workflow or one completed job only if it still belongs to the open PR and head.
pub(super) fn rerun_check(
    forge: &LocalForge,
    cwd: &str,
    target: ReviewTarget<'_>,
    run: u64,
    job: Option<u64>,
) -> Result<(), ForgeRuntimeError> {
    let cwd = require_git_directory(cwd)?;
    let context = forge.github_context(&cwd, true)?;
    let status = if target.number.is_some() {
        let pr = view_pr(forge, &cwd, &context, target.number, super::STATUS_FIELDS)?;
        super::parse_status(&pr, "", &context)
    } else {
        forge.status_with_context(true, &cwd, &context)?.status
    };
    let status = status
        .filter(|pr| {
            pr.url == target.url
                && pr.state == "open"
                && pr.head_sha.as_deref() == Some(target.head)
                && pr.checks.iter().any(|check| {
                    check.workflow_run_id == Some(run)
                        && match job {
                            None => check.status == CheckStatus::Failure,
                            Some(id) => {
                                check.check_run_id == Some(id)
                                    && matches!(
                                        check.status,
                                        CheckStatus::Success
                                            | CheckStatus::Failure
                                            | CheckStatus::Cancelled
                                    )
                            }
                        }
                })
        })
        .ok_or_else(invalid)?;
    let (owner, name) = parse_repo_from_pull_url(&status.url).ok_or_else(invalid)?;
    // Check-run detail URLs can be supplied by third parties. Verify the Actions
    // resource itself before issuing a write with the host's credentials.
    let resource = match job {
        Some(id) => format!("jobs/{id}"),
        None => format!("runs/{run}"),
    };
    let path = format!("repos/{owner}/{name}/actions/{resource}");
    let details =
        parse_json(&forge.gh(&cwd, &context, &strings(&["api", &path]), READ_TIMEOUT)?)?;
    if details["head_sha"] != target.head
        || (job.is_some()
            && (details["run_id"] != run
                || details["status"] != "completed"
                || details["conclusion"] == "skipped"))
    {
        return Err(invalid());
    }
    let action = match job {
        Some(id) => format!("jobs/{id}/rerun"),
        None => format!("runs/{run}/rerun-failed-jobs"),
    };
    let endpoint = format!("repos/{owner}/{name}/actions/{action}");
    forge.gh(
        &cwd,
        &context,
        &strings(&["api", "-X", "POST", &endpoint]),
        WRITE_TIMEOUT,
    )?;
    Ok(())
}

pub(super) fn selected_job(jobs: &Value, check_id: u64) -> Option<&Value> {
    jobs["jobs"]
        .as_array()?
        .iter()
        .find(|job| job["id"] == check_id)
}

/// Read only the selected job. Missing or expired logs must not hide the steps.
pub(super) fn load_log(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    repo: &str,
    jobs: &Value,
    job_id: u64,
) -> Option<(String, bool)> {
    let job = selected_job(jobs, job_id)?;
    if !matches!(
        job["conclusion"].as_str(),
        Some("success" | "failure" | "timed_out" | "action_required" | "cancelled")
    ) {
        return None;
    }
    download_log(forge, cwd, context, repo, job_id)
}

/// Fetch the bounded, plain-text tail in parallel with run membership verification.
pub(super) fn download_log(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    repo: &str,
    job_id: u64,
) -> Option<(String, bool)> {
    let endpoint = format!("{repo}/actions/jobs/{job_id}/logs");
    // gh rejects colored logs even with piped stdout. Older versions have no flag.
    let result = forge.fetch_gh(
        cwd,
        context,
        super::read::Request::Rest(&endpoint, "application/vnd.github+json"),
        &strings(&["api", &endpoint, "--allow-escape-sequences"]),
    );
    let log = match result {
        Err(error)
            if error
                .message
                .contains("unknown flag: --allow-escape-sequences") =>
        {
            forge
                .gh(cwd, context, &strings(&["api", &endpoint]), READ_TIMEOUT)
                .ok()?
        }
        other => other.ok()?,
    };
    let (tail, truncated) = log_tail(&log);
    Some((plain_log(tail), truncated))
}

/// Strip terminal control sequences before returning output to clients or agents.
fn plain_log(log: &str) -> String {
    let mut output = String::with_capacity(log.len());
    let mut chars = log.chars();
    while let Some(c) = chars.next() {
        match c {
            '\x1b' => match chars.next() {
                Some('[') => {
                    chars.find(|c| ('@'..='~').contains(c));
                }
                Some(']') => {
                    chars.find(|c| matches!(c, '\x07' | '\x1b'));
                }
                _ => {}
            },
            '\n' | '\t' => output.push(c),
            _ if !c.is_control() && c != '\u{feff}' => output.push(c),
            _ => {}
        }
    }
    output
}

/// Extract steps for the selected check only. Other jobs may have identical names.
pub(super) fn job_steps(jobs: &Value, check_id: u64) -> Vec<CheckStep> {
    let Some(steps) = selected_job(jobs, check_id).and_then(|job| job["steps"].as_array()) else {
        return Vec::new();
    };
    steps
        .iter()
        .filter_map(|step| {
            Some(CheckStep {
                name: step["name"].as_str()?.to_owned(),
                status: step["conclusion"]
                    .as_str()
                    .or_else(|| step["status"].as_str())
                    .unwrap_or("unknown")
                    .to_owned(),
                duration: check_duration(
                    &json!({"startedAt":step["started_at"],"completedAt":step["completed_at"]}),
                ),
            })
        })
        .collect()
}

/// Project recognized activity only. Reviews and comments keep their existing
/// independent IDs, bodies, and threads.
fn event(row: &Value) -> Option<Value> {
    let kind = row["__typename"].as_str()?;
    let commit = &row["commit"];
    let mut url = None;
    let mut color = None;
    let mut actor = row["actor"]["login"].as_str();
    let mut at = row["createdAt"].as_str();
    let detail = match kind {
        "PullRequestCommit" => {
            actor = commit
                .pointer("/author/user/login")
                .and_then(Value::as_str)
                .or_else(|| commit["author"]["name"].as_str());
            at = commit["committedDate"].as_str();
            url = commit["url"].as_str();
            commit["messageHeadline"].as_str()?.to_owned()
        }
        "HeadRefForcePushedEvent" => {
            url = row["afterCommit"]["url"].as_str();
            format!(
                "{} -> {}",
                short(&row["beforeCommit"]),
                short(&row["afterCommit"])
            )
        }
        "ReviewRequestedEvent" | "ReviewRequestRemovedEvent" => {
            let target = &row["requestedReviewer"];
            target["login"]
                .as_str()
                .or_else(|| target["slug"].as_str())?
                .to_owned()
        }
        "LabeledEvent" | "UnlabeledEvent" => {
            color = row["label"]["color"].as_str();
            row["label"]["name"].as_str()?.to_owned()
        }
        "AssignedEvent" | "UnassignedEvent" => row["assignee"]["login"].as_str()?.to_owned(),
        "RenamedTitleEvent" => format!(
            "{} -> {}",
            row["previousTitle"].as_str()?,
            row["currentTitle"].as_str()?
        ),
        "ConnectedEvent" | "DisconnectedEvent" | "CrossReferencedEvent" => {
            let issue = if kind == "CrossReferencedEvent" {
                &row["source"]
            } else {
                &row["subject"]
            };
            url = issue["url"].as_str();
            format!(
                "#{} {}",
                issue["number"].as_u64()?,
                issue["title"].as_str()?
            )
        }
        "MergedEvent" => {
            url = commit["url"].as_str();
            short(commit).to_owned()
        }
        "ClosedEvent" | "ReopenedEvent" | "ReadyForReviewEvent" | "ConvertToDraftEvent" => {
            String::new()
        }
        _ => return None,
    };
    Some(
        json!({"kind":kind,"id":row["id"].as_str()?,"at":at?,"actor":actor,"text":detail,"url":url,"color":color}),
    )
}
fn short(commit: &Value) -> &str {
    commit["oid"]
        .as_str()
        .and_then(|oid| oid.get(..7))
        .unwrap_or_default()
}
