//! Bounded GitHub and GitLab CLI adapters for forge operations.

mod follow;
mod worktree_checkout;

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::DateTime;
use serde_json::{Value, json};

use crate::forge::ports::{
    CheckDetails, CheckOutput, ForgeAuthState, ForgeFailureKind, ForgeRuntime, ForgeRuntimeError,
    ForgeSearch, ForgeSearchItem, ForgeSearchKind, ForgeSearchStates, PullRequestAction,
    PullRequestCreated, PullRequestMergeMethod, PullRequestStatus, PullRequestStatusRead,
    PullRequestTimeline, TimelineError, TimelineErrorKind,
};
use crate::support::process::CURRENT_BRANCH_ARGUMENTS;

mod base;
mod cnb;
mod command;
mod gitlab;
mod parse;
mod resolver;

use base::{renamed_upstream, resolve_base, tracked_branch};
use command::{CommandFamily, git_optional, git_required, run_command};
pub(crate) use command::{run_bounded_command, run_bounded_command_with_progress};
use parse::{
    author_field, parse_annotations, parse_checks, parse_failed_jobs, parse_search_items,
    parse_status, parse_timeline, predates_reset, timeline_key, workspace_reset_at,
};
use resolver::{ForgeKind, HostCache};

const READ_TIMEOUT: Duration = Duration::from_secs(30);
const WRITE_TIMEOUT: Duration = Duration::from_secs(120);
const OUTPUT_LIMIT: u64 = 4 * 1024 * 1024;
const STDERR_LIMIT: u64 = 64 * 1024;
/// Progress-enabled commands retain their update stream beyond the diagnostic limit.
const PROGRESS_STDERR_LIMIT: u64 = 1024 * 1024;
const CHECK_ANNOTATION_LIMIT: usize = 20;
const CHECK_JOB_LIMIT: usize = 100;
const FAILED_JOB_LIMIT: usize = 5;
const ISSUE_SEARCH_FIELDS: &str = "number,title,url,state,body,labels,updatedAt,author";
const CHANGE_REQUEST_SEARCH_FIELDS: &str = "number,title,url,state,body,labels,baseRefName,headRefName,updatedAt,author,additions,deletions,changedFiles,isDraft";
const STATUS_FIELDS: &str = concat!(
    "number,url,title,state,isDraft,baseRefName,headRefName,headRefOid,createdAt,mergedAt,",
    "reviewDecision,mergeable,mergeStateStatus,autoMergeRequest,statusCheckRollup"
);

const MERGE_METHODS_QUERY: &str = r"
query MergeMethods($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
  }
}";

const TIMELINE_QUERY: &str = r"
query PullRequestTimeline($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number
      reviews(first: 100) {
        nodes { id state body url submittedAt author { login url avatarUrl } }
        pageInfo { hasNextPage }
      }
      comments(first: 100) {
        nodes { id body url createdAt author { login url avatarUrl } }
        pageInfo { hasNextPage }
      }
      reviewThreads(first: 100) {
        nodes {
          id path line startLine isResolved isOutdated
          comments(first: 100) {
            nodes { id body url createdAt author { login url avatarUrl } pullRequestReview { id } }
            pageInfo { hasNextPage }
          }
        }
        pageInfo { hasNextPage }
      }
    }
  }
}";

/// Forge router using the host's existing GitHub/GitLab CLI authentication.
#[derive(Debug, Clone)]
pub struct LocalForge {
    executable: PathBuf,
    gitlab_executable: PathBuf,
    cnb_executable: PathBuf,
    ssh_executable: PathBuf,
    hosts: Arc<Mutex<HostCache>>,
}

impl Default for LocalForge {
    fn default() -> Self {
        Self::new()
    }
}

impl LocalForge {
    /// Resolve `gh`, `glab`, `cnb` and SSH aliases from the server process environment.
    #[must_use]
    pub fn new() -> Self {
        Self {
            executable: PathBuf::from("gh"),
            gitlab_executable: PathBuf::from("glab"),
            cnb_executable: PathBuf::from("cnb"),
            ssh_executable: PathBuf::from("ssh"),
            hosts: Arc::default(),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_executable(executable: PathBuf) -> Self {
        Self {
            gitlab_executable: executable.with_file_name("glab"),
            cnb_executable: executable.with_file_name("cnb"),
            ssh_executable: executable.with_file_name("ssh"),
            executable,
            hosts: Arc::default(),
        }
    }

    fn forge_context(&self, cwd: &Path) -> Result<ForgeContext, ForgeRuntimeError> {
        resolver::resolve(self, cwd)
    }

    fn gh(
        &self,
        cwd: &Path,
        context: &ForgeContext,
        arguments: &[String],
        timeout: Duration,
    ) -> Result<String, ForgeRuntimeError> {
        let mut command = Command::new(&self.executable);
        command
            .args(arguments)
            .current_dir(cwd)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GH_PROMPT_DISABLED", "1");
        command.env("GH_HOST", &context.host).env_remove("GH_REPO");
        run_command(command, timeout, CommandFamily::Forge).map(|output| output.stdout)
    }

    fn github_merge_methods(
        &self,
        cwd: &Path,
        context: &ForgeContext,
        owner: &str,
        name: &str,
    ) -> Option<Value> {
        // Cache only repository settings across worktrees. PR readiness changes on each push.
        let arguments = [
            "api".to_owned(),
            "graphql".to_owned(),
            "--cache".to_owned(),
            "1m".to_owned(),
            "-f".to_owned(),
            format!("query={MERGE_METHODS_QUERY}"),
            "-f".to_owned(),
            format!("owner={owner}"),
            "-f".to_owned(),
            format!("name={name}"),
        ];
        let output = self
            .gh(cwd, context, &arguments, Duration::from_secs(5))
            .ok()?;
        let value = parse_json(&output).ok()?;
        let repository = value.pointer("/data/repository")?;
        Some(json!({
            "mergeCommitAllowed": repository["mergeCommitAllowed"].as_bool()?,
            "squashMergeAllowed": repository["squashMergeAllowed"].as_bool()?,
            "rebaseMergeAllowed": repository["rebaseMergeAllowed"].as_bool()?,
        }))
    }

    fn status_with_context(
        &self,
        cwd: &Path,
        context: &ForgeContext,
    ) -> Result<PullRequestStatusRead, ForgeRuntimeError> {
        if context.kind == ForgeKind::Gitlab {
            return gitlab::status(self, cwd, context).map_err(|mut error| {
                error.forge = Some("gitlab".to_owned());
                error
            });
        }
        if context.kind == ForgeKind::Cnb {
            return cnb::status(self, cwd, context);
        }
        let branch = git_optional(cwd, &CURRENT_BRANCH_ARGUMENTS, READ_TIMEOUT)?;
        let Some(branch) = branch else {
            return Ok(PullRequestStatusRead {
                status: None,
                auth_state: ForgeAuthState::NoRemote,
                forge: Some("github".to_owned()),
            });
        };
        let mut arguments = strings(&["pr", "view"]);
        arguments.extend(renamed_upstream(cwd, &branch)?);
        arguments.extend(strings(&["--json", STATUS_FIELDS]));
        match self.gh(cwd, context, &arguments, READ_TIMEOUT) {
            Ok(output) => {
                let value = parse_json(&output)?;
                let reset_at = workspace_reset_at(cwd, &branch)?;
                let status = if predates_reset(value["createdAt"].as_str(), reset_at) {
                    None
                } else {
                    parse_status(&value, &branch, context)
                };
                Ok(PullRequestStatusRead {
                    status,
                    auth_state: ForgeAuthState::Authenticated,
                    forge: Some("github".to_owned()),
                })
            }
            Err(error) if error.kind == ForgeFailureKind::NotFound => Ok(PullRequestStatusRead {
                status: None,
                auth_state: ForgeAuthState::Authenticated,
                forge: Some("github".to_owned()),
            }),
            Err(error) if error.kind == ForgeFailureKind::CliMissing => Ok(PullRequestStatusRead {
                status: None,
                auth_state: ForgeAuthState::CliMissing,
                forge: Some("github".to_owned()),
            }),
            Err(error) if error.kind == ForgeFailureKind::Unauthenticated => {
                Ok(PullRequestStatusRead {
                    status: None,
                    auth_state: ForgeAuthState::Unauthenticated,
                    forge: Some("github".to_owned()),
                })
            }
            Err(error) => Err(error),
        }
    }
}

impl ForgeRuntime for LocalForge {
    fn admits_repository(
        &self,
        cwd: &str,
        owner: &str,
        name: &str,
    ) -> Result<bool, ForgeRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        let context = self.forge_context(&cwd)?;
        let Some((remote_owner, remote_name)) = context.project_path.rsplit_once('/') else {
            return Ok(false);
        };
        Ok(remote_owner.eq_ignore_ascii_case(owner) && remote_name.eq_ignore_ascii_case(name))
    }

    fn providers(&self) -> &'static [&'static str] {
        &["github", "gitlab", "cnb"]
    }

    fn search(
        &self,
        cwd: &str,
        query: &str,
        limit: usize,
        kinds: &[ForgeSearchKind],
        states: ForgeSearchStates,
    ) -> Result<ForgeSearch, ForgeRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        let context = match self.forge_context(&cwd) {
            Ok(context) => context,
            Err(error) if error.kind == ForgeFailureKind::NoRemote => {
                return Ok(unavailable_search(ForgeAuthState::NoRemote));
            }
            Err(error) => return Err(error),
        };
        if context.kind == ForgeKind::Gitlab {
            return gitlab::search(self, &cwd, &context, (query, limit, kinds, states));
        }
        if context.kind == ForgeKind::Cnb {
            return cnb::search(self, &cwd, &context, (query, limit, kinds, states));
        }
        let limit = limit.clamp(1, 50);
        let attempts: Vec<_> = [
            (ForgeSearchKind::Issue, "issue", ISSUE_SEARCH_FIELDS),
            (
                ForgeSearchKind::ChangeRequest,
                "pr",
                CHANGE_REQUEST_SEARCH_FIELDS,
            ),
        ]
        .into_iter()
        .filter(|(kind, ..)| kinds.contains(kind))
        .map(|(kind, command, fields)| {
            let mut arguments = strings(&[command, "list", "--search", query, "--json", fields]);
            // `gh` lists open items unless told otherwise.
            if states == ForgeSearchStates::All {
                arguments.extend(strings(&["--state", "all"]));
            }
            arguments.extend(strings(&["--limit", &limit.to_string()]));
            (kind, self.gh(&cwd, &context, &arguments, READ_TIMEOUT))
        })
        .collect();
        let requested = attempts.len();
        let mut items = Vec::new();
        let mut failures = Vec::new();
        for (kind, attempt) in attempts {
            match attempt {
                Ok(output) => items.extend(parse_search_items(&output, kind, &context)?),
                Err(error) => failures.push(error),
            }
        }
        if requested > 0 && failures.len() == requested {
            if failures
                .iter()
                .any(|error| error.kind == ForgeFailureKind::CliMissing)
            {
                return Ok(unavailable_search(ForgeAuthState::CliMissing));
            }
            if failures
                .iter()
                .all(|error| error.kind == ForgeFailureKind::Unauthenticated)
            {
                return Ok(unavailable_search(ForgeAuthState::Unauthenticated));
            }
        }
        items.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
        items.truncate(limit);
        Ok(ForgeSearch {
            items,
            auth_state: ForgeAuthState::Authenticated,
        })
    }

    fn create_pull_request(
        &self,
        cwd: &str,
        title: &str,
        body: &str,
        base_ref: Option<&str>,
    ) -> Result<PullRequestCreated, ForgeRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        let context = self.forge_context(&cwd)?;
        let head = git_required(&cwd, &CURRENT_BRANCH_ARGUMENTS, READ_TIMEOUT)?;
        let base = resolve_base(&cwd, base_ref, &head)?;
        // The bare name is ambiguous as a source when a tag shares it.
        git_required(
            &cwd,
            &["push", "-u", "origin", &format!("HEAD:refs/heads/{head}")],
            WRITE_TIMEOUT,
        )?;
        if context.kind == ForgeKind::Gitlab {
            return gitlab::create(
                self,
                &cwd,
                &context,
                gitlab::CreateRequest {
                    title,
                    body,
                    head: &head,
                    base: &base,
                },
            );
        }
        if context.kind == ForgeKind::Cnb {
            return cnb::create(
                self,
                &cwd,
                &context,
                cnb::CreateRequest {
                    title,
                    body,
                    head: &head,
                    base: &base,
                },
            );
        }
        let arguments = vec![
            "api".to_owned(),
            "-X".to_owned(),
            "POST".to_owned(),
            format!("repos/{}/pulls", context.project_path),
            "-f".to_owned(),
            format!("title={title}"),
            "-f".to_owned(),
            format!("head={head}"),
            "-f".to_owned(),
            format!("base={base}"),
            "-f".to_owned(),
            format!("body={body}"),
        ];
        let output = self.gh(&cwd, &context, &arguments, WRITE_TIMEOUT)?;
        let value = parse_json(&output)?;
        let number = integer(&value, "number")?;
        let url = optional_string(&value, "html_url")
            .or_else(|| optional_string(&value, "url"))
            .ok_or_else(|| malformed("Pull request response is missing url"))?;
        Ok(PullRequestCreated { url, number })
    }

    fn current_pull_request_status(
        &self,
        cwd: &str,
    ) -> Result<PullRequestStatusRead, ForgeRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        let context = match self.forge_context(&cwd) {
            Ok(context) => context,
            Err(error) if error.kind == ForgeFailureKind::NoRemote => {
                return Ok(PullRequestStatusRead {
                    status: None,
                    auth_state: ForgeAuthState::NoRemote,
                    forge: None,
                });
            }
            Err(error) => return Err(error),
        };
        let mut read = self.status_with_context(&cwd, &context)?;
        if let Some(status) = &mut read.status
            && let Some(facts) = &mut status.github
        {
            // A fork's PR uses the target repository's policy, which may differ from origin.
            if let (Some(owner), Some(name)) = (&status.repo_owner, &status.repo_name)
                && let Some(methods) = self.github_merge_methods(&cwd, &context, owner, name)
            {
                facts["repository"] = methods;
            }
            let mut tagged = facts.clone();
            tagged["forge"] = Value::from("github");
            status.forge_specific = Some(tagged);
        }
        Ok(read)
    }

    fn update_current_pull_request(
        &self,
        cwd: &str,
        expected_url: Option<&str>,
        action: PullRequestAction,
    ) -> Result<(), ForgeRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        let context = self.forge_context(&cwd)?;
        let read = self.status_with_context(&cwd, &context)?;
        let target = pull_request_target(&read, expected_url, action)?;
        match context.kind {
            ForgeKind::Gitlab => gitlab::update(self, &cwd, &context, target, action),
            ForgeKind::Cnb => cnb::update(self, &cwd, &context, target, action),
            ForgeKind::Github => {
                // gh resolves the target repository from the URL, including for fork PRs.
                let url = &target.status.url;
                let arguments = match action {
                    PullRequestAction::Ready => strings(&["pr", "ready", url]),
                    PullRequestAction::Close => strings(&["pr", "close", url]),
                    PullRequestAction::Merge(method) => {
                        strings(&["pr", "merge", url, merge_method_flag(method)])
                    }
                };
                self.gh(&cwd, &context, &arguments, WRITE_TIMEOUT)?;
                Ok(())
            }
        }
    }

    fn set_current_pull_request_auto_merge(
        &self,
        cwd: &str,
        enabled: bool,
        merge_method: Option<PullRequestMergeMethod>,
    ) -> Result<(), ForgeRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        let context = self.forge_context(&cwd)?;
        let status = self.status_with_context(&cwd, &context)?;
        if context.kind == ForgeKind::Gitlab {
            return gitlab::auto_merge(self, &cwd, &context, &status, (enabled, merge_method));
        }
        if context.kind == ForgeKind::Cnb {
            return cnb::auto_merge(self, &cwd, &context, &status, (enabled, merge_method));
        }
        let number = current_number(&status, "auto-merge")?;
        let mut arguments = strings(&["pr", "merge", &number.to_string()]);
        if enabled {
            let method = merge_method.ok_or_else(|| {
                forge_error(
                    ForgeFailureKind::Invalid,
                    "mergeMethod is required when enabling auto-merge",
                )
            })?;
            arguments.push("--auto".to_owned());
            arguments.push(merge_method_flag(method).to_owned());
        } else {
            arguments.push("--disable-auto".to_owned());
        }
        self.gh(&cwd, &context, &arguments, WRITE_TIMEOUT)?;
        Ok(())
    }

    fn pull_request_timeline(
        &self,
        cwd: &str,
        pr_number: u64,
        repo_owner: &str,
        repo_name: &str,
    ) -> Result<PullRequestTimeline, ForgeRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        let context = self.forge_context(&cwd)?;
        if context.kind == ForgeKind::Gitlab {
            return gitlab::timeline::timeline(self, &cwd, &context, pr_number);
        }
        if context.kind == ForgeKind::Cnb {
            return cnb::timeline::timeline(self, &cwd, &context, pr_number);
        }
        let arguments = vec![
            "api".to_owned(),
            "graphql".to_owned(),
            "-f".to_owned(),
            format!("query={TIMELINE_QUERY}"),
            // `-f` keeps names as strings; `-F` would coerce "2048" or read "@file".
            "-f".to_owned(),
            format!("owner={repo_owner}"),
            "-f".to_owned(),
            format!("name={repo_name}"),
            "-F".to_owned(),
            format!("number={pr_number}"),
        ];
        match self.gh(&cwd, &context, &arguments, READ_TIMEOUT) {
            Ok(output) => parse_timeline(&output, pr_number),
            Err(error)
                if matches!(
                    error.kind,
                    ForgeFailureKind::NotFound | ForgeFailureKind::Forbidden
                ) =>
            {
                Ok(PullRequestTimeline {
                    pr_number,
                    items: Vec::new(),
                    truncated: false,
                    error: Some(TimelineError {
                        kind: if error.kind == ForgeFailureKind::NotFound {
                            TimelineErrorKind::NotFound
                        } else {
                            TimelineErrorKind::Forbidden
                        },
                        message: error.message,
                    }),
                    auth_state: ForgeAuthState::Authenticated,
                })
            }
            Err(error) => Err(error),
        }
    }

    fn pull_request(
        &self,
        cwd: &str,
        number: u64,
    ) -> Result<domain::forge::PullSnapshot, ForgeRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        let context = self.forge_context(&cwd)?;
        if context.kind == ForgeKind::Gitlab {
            return gitlab::follow::pull_request(self, &cwd, &context, number).map_err(
                |mut error| {
                    error.forge = Some("gitlab".to_owned());
                    error
                },
            );
        }
        if context.kind == ForgeKind::Cnb {
            return cnb::follow::pull_request(self, &cwd, &context, number);
        }
        follow::github(self, &cwd, &context, number)
    }

    fn can_write(&self, cwd: &str, login: &str) -> Result<bool, ForgeRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        let context = self.forge_context(&cwd)?;
        if context.kind == ForgeKind::Gitlab {
            return Err(forge_error(
                ForgeFailureKind::Unknown,
                "GitLab reads confirm write access themselves",
            ));
        }
        if context.kind == ForgeKind::Cnb {
            return Err(forge_error(
                ForgeFailureKind::Unknown,
                "CNB reads confirm write access themselves",
            ));
        }
        follow::github_can_write(self, &cwd, &context, login)
    }

    fn check_details(
        &self,
        cwd: &str,
        query: crate::forge::ports::CheckDetailsQuery<'_>,
    ) -> Result<CheckDetails, ForgeRuntimeError> {
        let cwd = require_git_directory(cwd)?;
        let context = self.forge_context(&cwd)?;
        if context.kind == ForgeKind::Gitlab {
            return gitlab::pipeline::check_details(self, &cwd, &context, query);
        }
        if context.kind == ForgeKind::Cnb {
            return cnb::pipeline::check_details(self, &cwd, &context, query);
        }
        let crate::forge::ports::CheckDetailsQuery {
            repo_owner,
            repo_name,
            check_run_id,
            workflow_run_id,
            ..
        } = query;
        let owner = repo_owner.ok_or_else(|| {
            forge_error(
                ForgeFailureKind::Invalid,
                "GitHub getCheckDetails requires repoOwner and repoName",
            )
        })?;
        let name = repo_name.ok_or_else(|| {
            forge_error(
                ForgeFailureKind::Invalid,
                "GitHub getCheckDetails requires repoOwner and repoName",
            )
        })?;
        let check_run_id = check_run_id.ok_or_else(|| {
            forge_error(
                ForgeFailureKind::Invalid,
                "GitHub getCheckDetails requires checkRunId",
            )
        })?;
        let repo = format!("repos/{owner}/{name}");
        let check = parse_json(&self.gh(
            &cwd,
            &context,
            &strings(&["api", &format!("{repo}/check-runs/{check_run_id}")]),
            READ_TIMEOUT,
        )?)?;
        let annotations = parse_annotations(&parse_json(&self.gh(
            &cwd,
            &context,
            // Query parameters stay in the path: `gh api` turns `-f` fields into a POST body.
            &strings(&[
                "api",
                &format!(
                    "{repo}/check-runs/{check_run_id}/annotations?per_page={CHECK_ANNOTATION_LIMIT}"
                ),
            ]),
            READ_TIMEOUT,
        )?)?)?;
        let workflow_run_id = workflow_run_id.or_else(|| {
            check
                .pointer("/check_suite/workflow_run/id")
                .and_then(Value::as_u64)
        });
        let (failed_jobs, jobs_truncated) = match workflow_run_id {
            Some(run_id) => parse_failed_jobs(&parse_json(&self.gh(
                &cwd,
                &context,
                &strings(&[
                    "api",
                    &format!("{repo}/actions/runs/{run_id}/jobs?per_page={CHECK_JOB_LIMIT}"),
                ]),
                READ_TIMEOUT,
            )?)?)?,
            None => (Vec::new(), false),
        };
        Ok(CheckDetails {
            check_run_id: integer(&check, "id")?,
            workflow_run_id,
            name: string(&check, "name")?,
            status: optional_string(&check, "status"),
            conclusion: optional_string(&check, "conclusion"),
            url: optional_string(&check, "html_url"),
            details_url: optional_string(&check, "details_url"),
            output: check
                .get("output")
                .filter(|value| !value.is_null())
                .map(|value| CheckOutput {
                    title: optional_string(value, "title"),
                    summary: optional_string(value, "summary"),
                    text: optional_string(value, "text"),
                }),
            truncated: annotations.len() >= CHECK_ANNOTATION_LIMIT || jobs_truncated,
            annotations,
            failed_jobs,
            pipeline: None,
        })
    }
}

#[derive(Debug)]
struct ForgeContext {
    kind: ForgeKind,
    host: String,
    project_path: String,
}

#[derive(Debug)]
struct RemoteLocation {
    host: String,
    project_path: String,
}

fn unavailable_search(auth_state: ForgeAuthState) -> ForgeSearch {
    ForgeSearch {
        items: Vec::new(),
        auth_state,
    }
}

fn require_git_directory(value: &str) -> Result<PathBuf, ForgeRuntimeError> {
    let path = crate::support::directory::existing_directory(value)
        .map_err(|error| forge_error(ForgeFailureKind::NotAllowed, error.to_string()))?;
    if git_optional(&path, &["rev-parse", "--show-toplevel"], READ_TIMEOUT)?.is_none() {
        return Err(forge_error(
            ForgeFailureKind::NotGitRepository,
            "Not a git repository",
        ));
    }
    Ok(path)
}

fn parse_remote(remote: &str) -> Option<RemoteLocation> {
    let remote = remote.trim();
    let url = ["https://", "http://", "ssh://"]
        .iter()
        .find_map(|scheme| remote.strip_prefix(scheme));
    let (authority, path) = match url {
        Some(rest) => rest.split_once('/')?,
        None => remote.split_once(':')?,
    };
    // Drop userinfo, such as an SSH user or an access token embedded in an HTTPS URL.
    let host = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    let host = host.split(':').next()?.trim();
    let project_path = path.trim_matches('/').trim_end_matches(".git");
    if host.is_empty()
        || project_path.split('/').count() < 2
        || project_path.chars().any(char::is_control)
    {
        return None;
    }
    Some(RemoteLocation {
        host: host.to_ascii_lowercase(),
        project_path: project_path.to_owned(),
    })
}

/// A freshly resolved, open request with a known identity.
#[derive(Debug, Clone, Copy)]
struct PullRequestTarget<'a> {
    number: u64,
    status: &'a PullRequestStatus,
}

fn pull_request_target<'a>(
    read: &'a PullRequestStatusRead,
    expected_url: Option<&str>,
    action: PullRequestAction,
) -> Result<PullRequestTarget<'a>, ForgeRuntimeError> {
    let status = read
        .status
        .as_ref()
        .filter(|pull| {
            !pull.is_merged
                && pull.state == "open"
                && match expected_url {
                    Some(url) => url == pull.url,
                    None => matches!(action, PullRequestAction::Merge(_)),
                }
        })
        .ok_or_else(|| {
            forge_error(
                ForgeFailureKind::Invalid,
                "The current pull request changed or is no longer open. Refresh and try again.",
            )
        })?;
    if action == PullRequestAction::Ready && !status.is_draft {
        return Err(forge_error(
            ForgeFailureKind::Invalid,
            "The pull request is not a draft",
        ));
    }
    if matches!(action, PullRequestAction::Merge(_)) && status.is_draft {
        return Err(forge_error(
            ForgeFailureKind::Invalid,
            "A draft cannot be merged",
        ));
    }
    Ok(PullRequestTarget {
        status,
        number: current_number(read, "update")?,
    })
}

fn current_number(
    status: &PullRequestStatusRead,
    operation: &str,
) -> Result<u64, ForgeRuntimeError> {
    status
        .status
        .as_ref()
        .and_then(|status| status.number)
        .ok_or_else(|| {
            forge_error(
                ForgeFailureKind::Unknown,
                format!("Unable to determine current change request number for {operation}"),
            )
        })
}

const fn merge_method_flag(method: PullRequestMergeMethod) -> &'static str {
    match method {
        PullRequestMergeMethod::Merge => "--merge",
        PullRequestMergeMethod::Squash => "--squash",
        PullRequestMergeMethod::Rebase => "--rebase",
    }
}

fn parse_repo_from_pull_url(url: &str) -> Option<(String, String)> {
    let (_, rest) = url.split_once("://")?;
    let (_, path) = rest.split_once('/')?;
    let mut parts = path.split('/');
    let owner = parts.next()?;
    let name = parts.next()?;
    (parts.next()? == "pull").then(|| (owner.to_owned(), name.to_owned()))
}

fn parse_time(value: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|time| time.timestamp_millis())
}

fn current_time_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|duration| i64::try_from(duration.as_millis()).ok())
        .unwrap_or(0)
}

fn parse_json(value: &str) -> Result<Value, ForgeRuntimeError> {
    serde_json::from_str(value).map_err(|error| malformed(format!("Invalid forge JSON: {error}")))
}

fn string(value: &Value, field: &str) -> Result<String, ForgeRuntimeError> {
    optional_string(value, field)
        .ok_or_else(|| malformed(format!("Forge response is missing {field}")))
}

fn optional_string(value: &Value, field: &str) -> Option<String> {
    value.get(field).and_then(Value::as_str).map(str::to_owned)
}

fn integer(value: &Value, field: &str) -> Result<u64, ForgeRuntimeError> {
    value
        .get(field)
        .and_then(Value::as_u64)
        .ok_or_else(|| malformed(format!("Forge response is missing {field}")))
}

fn strings(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_owned()).collect()
}

fn malformed(message: impl Into<String>) -> ForgeRuntimeError {
    forge_error(ForgeFailureKind::Unknown, message)
}

fn io_error(error: &std::io::Error) -> ForgeRuntimeError {
    forge_error(ForgeFailureKind::Unknown, error.to_string())
}

fn forge_error(kind: ForgeFailureKind, message: impl Into<String>) -> ForgeRuntimeError {
    ForgeRuntimeError {
        forge: None,
        kind,
        message: message.into(),
    }
}

#[cfg(test)]
mod tests;
