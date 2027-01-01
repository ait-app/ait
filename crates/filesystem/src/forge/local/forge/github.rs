//! GitHub operations outside the forge-neutral change request contract.
pub(super) mod limits;
pub(super) mod merge;
mod pages;
use std::path::Path;
use std::process::Command;

use super::command::classify_command_error;
use super::read::{Items, Request, Target};
use super::{
    CommandFamily, ForgeContext, ForgeFailureKind, ForgeKind, ForgeRuntimeError, LocalForge,
    OUTPUT_LIMIT, READ_TIMEOUT, ReviewContent, ReviewTarget, STDERR_LIMIT, WRITE_TIMEOUT,
    forge_error, parse_json, parse_repo_from_pull_url, require_git_directory, review, run_command,
    strings,
};
use crate::forge::ports::GithubResponse;
use crate::support::process::{self, Bounds};
use serde_json::{Value, json};

type Result<T> = std::result::Result<T, ForgeRuntimeError>;

fn invalid() -> ForgeRuntimeError {
    forge_error(
        ForgeFailureKind::Invalid,
        "Invalid GitHub operation or stale pull request. Refresh and try again.",
    )
}

fn field<'a>(data: &'a Value, key: &str) -> Result<&'a str> {
    data[key]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 65_536 && !s.contains('\0'))
        .ok_or_else(invalid)
}

fn review_number(input: &Value) -> Result<Option<u64>> {
    input
        .get("prNumber")
        .map(|value| value.as_u64().filter(|id| *id > 0).ok_or_else(invalid))
        .transpose()
}

fn number(input: &Value) -> Result<u64> {
    input["number"]
        .as_u64()
        .filter(|n| *n > 0)
        .ok_or_else(invalid)
}

impl LocalForge {
    fn quota(&self, cwd: &Path, host: &str) -> Result<Value> {
        let mut command = Command::new(&self.executable);
        command
            .current_dir(cwd)
            .env("GH_HOST", host)
            .env_remove("GH_REPO")
            .env("GH_PROMPT_DISABLED", "1")
            .args(["api", "rate_limit"]);
        let context = ForgeContext {
            host: host.to_owned(),
            kind: ForgeKind::Github,
            project_path: String::new(),
        };
        let data = parse_json(&self.fetch(
            cwd,
            &context,
            Request::Rest("rate_limit", "application/vnd.github+json"),
            || run_command(command, READ_TIMEOUT, CommandFamily::Forge).map(|o| o.stdout),
        )?)?;
        Ok(data["resources"].clone())
    }

    pub(super) fn note_limit(&self, cwd: &Path, context: &ForgeContext, error: &ForgeRuntimeError) {
        let message = error.message.to_ascii_lowercase();
        if message.contains("rate limit") || message.contains("http 429") {
            let resources = self.quota(cwd, &context.host).unwrap_or_default();
            self.limits.record(&context.host, &resources, true);
        }
    }

    /// Resolve a GitHub checkout for a read or a write. Keep write preflights scoped
    /// to origin and reject a checkout belonging to another forge.
    pub(super) fn github_context(&self, cwd: &Path, write: bool) -> Result<ForgeContext> {
        let context = if write {
            self.forge_context(cwd)?
        } else {
            self.read_context(cwd)?
        };
        if context.kind != ForgeKind::Github {
            return Err(invalid());
        }
        Ok(context)
    }

    pub(super) fn github_operation(
        &self,
        cwd: &str,
        input: &Value,
        write: bool,
    ) -> Result<GithubResponse> {
        let action = field(input, "action")?;
        if !write && action == "account" && cwd.is_empty() {
            let host = std::env::var("GH_HOST").unwrap_or_else(|_| "github.com".to_owned());
            let context = ForgeContext {
                host,
                kind: ForgeKind::Github,
                project_path: String::new(),
            };
            let cwd = std::env::current_dir().map_err(|_| invalid())?;
            let resources = self.quota(&cwd, &context.host)?;
            self.limits.record(&context.host, &resources, false);
            let user = self.gh(
                &cwd,
                &context,
                &strings(&["api", "user", "--jq", ".login"]),
                READ_TIMEOUT,
            )?;
            // Do not expose gh auth status, which can include a token, to the client.
            let scopes = self
                .gh(
                    &cwd,
                    &context,
                    &strings(&["api", "--include", "--silent", "user"]),
                    READ_TIMEOUT,
                )
                .ok()
                .and_then(|s| {
                    s.lines().find_map(|line| {
                        line.split_once(':')
                            .filter(|(name, _)| name.eq_ignore_ascii_case("x-oauth-scopes"))
                            .map(|(_, v)| v.trim().to_owned())
                    })
                });
            return Ok(
                json!({"host":context.host,"login":user.trim(),"scopes":scopes,"resources":resources}).into(),
            );
        }
        let cwd = require_git_directory(cwd)?;
        let context = self.github_context(&cwd, write)?;
        let api = Github {
            forge: self,
            cwd: &cwd,
            context: &context,
        };
        if write {
            if action == "assignIssue" || (action == "comment" && input.get("number").is_some()) {
                return api.change_issue(input, action).map(Into::into);
            }
            match action {
                "merge" | "ready" | "reopen" | "updateBranch" | "autoMerge" | "cancelAutoMerge"
                | "deleteHead" => api.merge_action(input, action)?,
                _ => api.change(input, action)?,
            }
            return Ok(json!({"success":true}).into());
        }
        self.limits.check(&context.host)?;
        if action == "commits" {
            return api.commits(input).map(Into::into);
        }
        if action == "choices" {
            return api.choices(input).map(Into::into);
        }
        if action == "budget" {
            if let Some(login) = super::read::auth::login(&self.executable, &cwd, &context.host)
                && context.host == "github.com"
                && let Some(allow) = self.limits.allow(&login)
            {
                return Ok(json!({"allow":allow}).into());
            }
            let quota = self.quota(&cwd, &context.host)?;
            let rate = &quota["graphql"];
            return Ok(json!({"allow":rate["limit"].as_u64().zip(rate["remaining"].as_u64()).is_some_and(|(total,left)|total>0&&left.saturating_mul(5)>=total)}).into());
        }
        if action == "detail" && input["kind"] == "pr" {
            let fields = format!(
                "{},baseRefOid,author,body,labels,assignees,updatedAt,comments",
                super::STATUS_FIELDS
            );
            let mut data = api.view("pr", number(input)?, &fields)?;
            let status = super::parse_status(&data, "", &context).ok_or_else(invalid)?;
            if let Some(scope) = cwd
                .to_str()
                .and_then(|dir| crate::forge::ports::ForgeRuntime::github_scope(self, dir))
            {
                self.pins.record(scope, &data);
            }
            // Send normalized checks just once. Keep the original metadata for worktree creation.
            if let Some(fields) = data.as_object_mut() {
                fields.remove("statusCheckRollup");
            }
            return Ok(GithubResponse {
                data,
                status: Some(status),
            });
        }
        api.browse(input, action).map(Into::into)
    }
}

struct Github<'a> {
    forge: &'a LocalForge,
    cwd: &'a Path,
    context: &'a ForgeContext,
}

// Keep the list consistent with the detail pane without forwarding review bodies or job URLs.
fn summarize_pull(item: &mut Value) -> Result<()> {
    let reviewers = json!(review::reviewers(item));
    let fields = item.as_object_mut().ok_or_else(invalid)?;
    let checks = super::parse_checks(fields.remove("statusCheckRollup").as_ref());
    let statuses: Vec<_> = checks.into_iter().map(|check| check.status).collect();
    fields.insert("checkStatuses".to_owned(), json!(statuses));

    fields.remove("latestReviews");
    fields.remove("reviewRequests");
    fields.insert("reviewers".to_owned(), reviewers);
    Ok(())
}

impl Github<'_> {
    fn view(&self, kind: &str, n: u64, fields: &str) -> Result<Value> {
        let args = strings(&[kind, "view", &n.to_string(), "--json", fields]);
        let request = Request::Items(Items {
            kind,
            fields,
            target: Target::Number(n),
        });
        let item = parse_json(
            &self
                .forge
                .fetch_gh(self.cwd, self.context, request, &args)?,
        )?;
        if item["number"] != n {
            return Err(invalid());
        }
        Ok(item)
    }

    fn read(&self, args: &[String]) -> Result<Value> {
        parse_json(&self.forge.gh(self.cwd, self.context, args, READ_TIMEOUT)?)
    }

    // JSON travels on stdin. Never use gh -F with a user-authored body or file path.
    fn api(&self, verb: &str, url: &str, data: &Value) -> Result<Value> {
        let mut command = Command::new(&self.forge.executable);
        command
            .current_dir(self.cwd)
            .env("GH_HOST", &self.context.host)
            .env_remove("GH_REPO")
            .env("GH_PROMPT_DISABLED", "1")
            .args(["api", "-X", verb, url, "--input", "-"]);
        let output = process::run_bounded_with_input(
            &mut command,
            &serde_json::to_vec(data).map_err(|_| invalid())?,
            Bounds {
                timeout: WRITE_TIMEOUT,
                stdout_limit: OUTPUT_LIMIT,
                stderr_limit: STDERR_LIMIT,
            },
        )
        .map_err(|_| {
            forge_error(
                ForgeFailureKind::Unknown,
                "GitHub request failed or timed out",
            )
        })?;
        if output.code() != 0 {
            let message = String::from_utf8_lossy(&output.stderr);
            let error = forge_error(
                classify_command_error(CommandFamily::Forge, &message),
                message.trim(),
            );
            self.forge.note_limit(self.cwd, self.context, &error);
            return Err(error);
        }
        if output.stdout.is_empty() {
            return Ok(Value::Null);
        }
        let response: Value = serde_json::from_slice(&output.stdout).map_err(|_| invalid())?;
        if let Some(message) = response
            .pointer("/errors/0/message")
            .and_then(Value::as_str)
        {
            return Err(forge_error(ForgeFailureKind::Unknown, message));
        }
        Ok(response)
    }

    fn graphql(&self, query: &str, variables: &Value) -> Result<Value> {
        self.api(
            "POST",
            "graphql",
            &json!({"query":query,"variables":variables}),
        )
    }

    fn browse(&self, input: &Value, action: &str) -> Result<Value> {
        let kind = match input["kind"].as_str() {
            Some("issue") => "issue",
            Some("pr") => "pr",
            _ => return Err(invalid()),
        };
        let fields =
            "number,title,url,state,author,body,labels,assignees,createdAt,updatedAt,comments";
        match action {
            "list" => {
                let mut columns = fields.replace(",body", "").replace(",comments", "");
                if kind == "pr" {
                    columns.push_str(concat!(
                        ",isDraft,mergeable,mergeStateStatus,reviewDecision,",
                        "reviewRequests,latestReviews,statusCheckRollup"
                    ));
                }
                let mut args = strings(&[
                    kind, "list", "--state", "open", "--limit", "1000", "--json", &columns,
                ]);
                match input["filter"].as_str().unwrap_or("all") {
                    "assigned" => args.extend(strings(&["--assignee", "@me"])),
                    "authored" => args.extend(strings(&["--author", "@me"])),
                    "review" if kind == "pr" => {
                        args.extend(strings(&["--search", "review-requested:@me"]));
                    }
                    "all" => {}
                    _ => return Err(invalid()),
                }
                if let Some(label) = input["label"].as_str().filter(|s| !s.is_empty()) {
                    args.push(format!("--label={label}"));
                }
                let request = Request::Items(Items {
                    kind,
                    fields: &columns,
                    target: Target::List(input),
                });
                let mut items = parse_json(&self.forge.fetch_gh(
                    self.cwd,
                    self.context,
                    request,
                    &args,
                )?)?;
                if kind == "pr" {
                    for item in items.as_array_mut().ok_or_else(invalid)? {
                        summarize_pull(item)?;
                    }
                }
                Ok(json!({"items":items,"repository":self.context.project_path}))
            }
            "detail" => self.view(kind, number(input)?, fields),
            _ => Err(invalid()),
        }
    }

    fn change_issue(&self, input: &Value, action: &str) -> Result<Value> {
        if review_number(input)?.is_some() || input.get("headSha").is_some() {
            return Err(invalid());
        }
        let issue = number(input)?.to_string();
        let current = self.read(&strings(&[
            "issue",
            "view",
            &issue,
            "--json",
            "id,url,state",
        ]))?;
        let url = field(&current, "url")?;
        if url != field(input, "expectedUrl")?
            || !url.ends_with(&format!("/issues/{issue}"))
            || current["state"] != "OPEN"
        {
            return Err(invalid());
        }
        if action == "comment" {
            // Use the verified node id even when gh resolves a fork to its upstream.
            self.graphql(
                concat!(
                    "mutation($id:ID!,$body:String!){",
                    "addComment(input:{subjectId:$id,body:$body}){clientMutationId}}"
                ),
                &json!({"id":field(&current,"id")?, "body":field(input,"body")?}),
            )?;
        } else {
            self.forge.gh(
                self.cwd,
                self.context,
                &strings(&["issue", "edit", &issue, "--add-assignee", "@me"]),
                WRITE_TIMEOUT,
            )?;
        }
        Ok(json!({"success":true}))
    }

    fn current(&self, input: &Value) -> Result<Value> {
        let pr = review::view_pr(
            self.forge,
            self.cwd,
            self.context,
            review_number(input)?,
            if input["action"] == "description" {
                "id,number,url,headRefOid,baseRefOid,state,body"
            } else {
                "id,number,url,headRefOid,baseRefOid,state"
            },
        )?;
        if pr["url"] != field(input, "expectedUrl")?
            || pr["headRefOid"] != field(input, "headSha")?
            || pr["state"] != "OPEN"
        {
            return Err(invalid());
        }
        Ok(pr)
    }

    fn change(&self, input: &Value, action: &str) -> Result<()> {
        let pr = self.current(input)?;
        let (owner, name) = parse_repo_from_pull_url(field(&pr, "url")?).ok_or_else(invalid)?;
        let repo = format!("repos/{owner}/{name}");
        let number = number(&pr)?;
        let issues = format!("{repo}/issues/{number}");
        let pulls = format!("{repo}/pulls/{number}");
        match action {
            "comment" => {
                self.api(
                    "POST",
                    &format!("{issues}/comments"),
                    &json!({"body":field(input,"body")?}),
                )?;
            }
            "description" => {
                let body = input["body"]
                    .as_str()
                    .filter(|s| s.len() <= 65536)
                    .ok_or_else(invalid)?;
                if !input["originalBody"].is_string() || input["originalBody"] != pr["body"] {
                    return Err(forge_error(
                        ForgeFailureKind::Invalid,
                        "The PR description changed. Refresh and compare before saving.",
                    ));
                }
                self.api("PATCH", &pulls, &json!({"body":body}))?;
            }
            "assignees" | "labels" | "reviewers" => {
                let endpoint = if action == "reviewers" {
                    format!("{pulls}/requested_reviewers")
                } else {
                    format!("{issues}/{action}")
                };
                self.apply_names(&endpoint, action, input)?;
            }
            "reply" | "resolve" | "unresolve" | "react" => self.discussion(&pr, action, input)?,
            "viewed" | "unviewed" => {
                let mutation = if action == "viewed" {
                    "markFileAsViewed"
                } else {
                    "unmarkFileAsViewed"
                };
                let query = format!(
                    "mutation($pr:ID!,$path:String!){{{mutation}(input:{{pullRequestId:$pr,path:$path}}){{clientMutationId}}}}"
                );
                self.graphql(&query, &json!({"pr":pr["id"],"path":field(input,"path")?}))?;
            }
            "inline" | "review" => self.review(&pr, &pulls, input, action)?,
            _ => return Err(invalid()),
        }
        Ok(())
    }

    // The client sends only explicit toggles relative to the editor's opening snapshot.
    fn apply_names(&self, endpoint: &str, action: &str, input: &Value) -> Result<()> {
        let add = names(&input["addNames"])?;
        let remove = names(&input["removeNames"])?;
        if input.get("names").is_some()
            || add.iter().any(|name| remove.contains(name))
            || (action == "labels" && remove.iter().any(|v| matches!(*v, "." | "..")))
        {
            return Err(invalid());
        }
        for (method, values) in [("POST", add), ("DELETE", remove)] {
            if values.is_empty() {
                continue;
            }
            if action == "labels" && method == "DELETE" {
                for value in values {
                    let path = format!("{endpoint}/{}", super::encode_segment(value));
                    self.api(method, &path, &json!({}))?;
                }
                continue;
            }
            let mut payload = json!({});
            if action == "reviewers" {
                let mut teams = Vec::new();
                let mut users = Vec::new();
                for value in values {
                    if let Some(team) = value.strip_prefix("team/") {
                        teams.push(team);
                    } else {
                        users.push(value);
                    }
                }
                if !users.is_empty() {
                    payload["reviewers"] = json!(users);
                }
                if !teams.is_empty() {
                    payload["team_reviewers"] = json!(teams);
                }
            } else {
                payload[action] = json!(values);
            }
            self.api(method, endpoint, &payload)?;
        }
        Ok(())
    }

    fn discussion(&self, pr: &Value, action: &str, input: &Value) -> Result<()> {
        let target = field(input, "target")?;
        let reaction = action == "react";
        let kind = if reaction {
            "...on PullRequestReviewComment{pullRequest{id}} ...on IssueComment{issue{id}}"
        } else {
            "...on PullRequestReviewThread{pullRequest{id}}"
        };
        let check = format!("query($id:ID!){{node(id:$id){{{kind}}}}}");
        let result = self.graphql(&check, &json!({"id":target}))?;
        let node = &result["data"]["node"];
        let id = field(pr, "id")?;
        if node["pullRequest"]["id"] != id && node["issue"]["id"] != id {
            return Err(invalid());
        }
        let query = match action {
            "reply" => {
                "mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){clientMutationId}}"
            }
            "resolve" => {
                "mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){clientMutationId}}"
            }
            "unresolve" => {
                "mutation($id:ID!){unresolveReviewThread(input:{threadId:$id}){clientMutationId}}"
            }
            "react" => {
                "mutation($id:ID!,$content:ReactionContent!){addReaction(input:{subjectId:$id,content:$content}){clientMutationId}}"
            }
            _ => return Err(invalid()),
        };
        let mut variables = json!({"id":target});
        if action == "reply" {
            variables["body"] = json!(field(input, "body")?);
        }
        if reaction {
            variables["content"] = json!(field(input, "reaction")?);
        }
        self.graphql(query, &variables)?;
        Ok(())
    }

    fn review(&self, pr: &Value, pulls: &str, input: &Value, action: &str) -> Result<()> {
        let head = field(pr, "headRefOid")?;
        let mut data = json!({"commit_id":head});
        let inline = action == "inline";
        let comments = input["comments"].as_array().ok_or_else(invalid)?;
        if comments.len() > 50 || (inline && comments.len() != 1) {
            return Err(invalid());
        }
        if !comments.is_empty() {
            let target = ReviewTarget {
                number: review_number(input)?,
                url: field(pr, "url")?,
                head,
            };
            let base = field(input, "baseSha")?;
            // A cached diff can still match the submitted version after the base moved.
            // Only the live write preflight may authorize a comment's line coordinates.
            if pr["baseRefOid"] != base {
                return Err(forge_error(
                    ForgeFailureKind::Invalid,
                    "The PR base changed. Refresh and review the affected lines again.",
                ));
            }
            let ReviewContent::Files(diff) = review::review_content(
                self.forge,
                &self.cwd.to_string_lossy(),
                target,
                base,
                None,
            )?
            else {
                return Err(invalid());
            };
            let mut payload = Vec::new();
            for comment in comments {
                let path = field(comment, "path")?;
                let line = comment["line"]
                    .as_u64()
                    .filter(|n| *n > 0)
                    .ok_or_else(invalid)?;
                let start = comment["startLine"].as_u64().unwrap_or(line);
                let side = field(comment, "side")?;
                if !matches!(side, "LEFT" | "RIGHT")
                    || start == 0
                    || start > line
                    || !diff.files.iter().any(|file| {
                        file.path == path
                            && file.hunks.iter().any(|h| {
                                let (first, count) = if side == "LEFT" {
                                    (h.old_start, h.old_count)
                                } else {
                                    (h.new_start, h.new_count)
                                };
                                start >= first && line < first.saturating_add(count)
                            })
                    })
                {
                    return Err(invalid());
                }
                let mut item =
                    json!({"path":path,"side":side,"line":line,"body":field(comment,"body")?});
                if start < line {
                    item["start_line"] = json!(start);
                    item["start_side"] = json!(side);
                }
                payload.push(item);
            }
            if inline {
                let mut item = payload.pop().ok_or_else(invalid)?;
                item["commit_id"] = json!(head);
                self.api("POST", &format!("{pulls}/comments"), &item)?;
                return Ok(());
            }
            data["comments"] = Value::Array(payload);
        }
        let event = field(input, "event")?;
        if !matches!(event, "APPROVE" | "REQUEST_CHANGES" | "COMMENT") {
            return Err(invalid());
        }
        data["event"] = json!(event);
        data["body"] = json!(input["body"].as_str().unwrap_or_default());
        self.api("POST", &format!("{pulls}/reviews"), &data)?;
        Ok(())
    }
}

fn names(input: &Value) -> Result<Vec<&str>> {
    let names = input
        .as_array()
        .filter(|items| items.len() <= 100)
        .ok_or_else(invalid)?;
    names
        .iter()
        .map(|name| {
            name.as_str()
                .filter(|s| !s.trim().is_empty() && s.len() <= 100)
                .ok_or_else(invalid)
        })
        .collect()
}
