//! Project a server-defined set of gh JSON fields from the GraphQL connections.
use std::path::Path;

#[cfg(test)]
mod tests;

use octocrab::Octocrab;
use serde_json::{Value, json};

use super::super::{
    ForgeContext, ForgeFailureKind, OUTPUT_LIMIT, READ_TIMEOUT, git_optional, parse_remote,
};
use super::api::{Failure, refused};
use super::{Items, Target};

type Result<T> = std::result::Result<T, Failure>;
const PAGE: &str = "pageInfo { endCursor hasNextPage }";
const CHECKS: &str = r"commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{
 __typename
 ...on StatusContext { context state targetUrl startedAt:createdAt }
 ...on CheckRun { name checkSuite{workflowRun{workflow{name}}} status conclusion
 startedAt completedAt detailsUrl }
}}}}}}";

fn selection(fields: &str) -> String {
    fields
        .split(',')
        .map(|key| match key {
            "author" => "author { __typename login ...on User { id name } }",
            "assignees" => "assignees(first:100){nodes{id login name databaseId}}",
            "labels" => "labels(first:100){nodes{id name description color}}",
            "comments" => {
                r"comments(first:100){nodes{id author{login} authorAssociation body
            createdAt includesCreatedEdit isMinimized minimizedReason
            reactionGroups{content users{totalCount}} url viewerDidAuthor}}"
            }
            "latestReviews" => "latestReviews(first:100){nodes{author{login} state}}",
            "reviewRequests" => {
                r"reviewRequests(first:100){nodes{requestedReviewer{
            __typename ...on User{login} ...on Team{organization{login} slug} }}}"
            }
            "autoMergeRequest" => {
                r"autoMergeRequest{authorEmail commitBody commitHeadline
            enabledAt enabledBy{login ...on User{id name}} mergeMethod}"
            }
            "statusCheckRollup" => CHECKS,
            plain => plain,
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) enum Operation {
    Rest(String, &'static str),
    Graph(String, Value),
    Items {
        query: String,
        vars: Value,
        result: Shape,
    },
}

pub(super) enum Shape {
    One,
    List(usize),
    Search(usize, String),
    Branch(String),
}

fn malformed() -> Failure {
    refused(ForgeFailureKind::Unknown)
}

/// gh persists the base remote on the checkout. Never derive a request host from its URL.
fn repository(cwd: &Path, context: &ForgeContext) -> Option<String> {
    let resolved = git_optional(
        cwd,
        &["config", "--get-regexp", r"^remote\..*\.gh-resolved$"],
        READ_TIMEOUT,
    )
    .ok()?;
    let Some(setting) = resolved else {
        let remotes = git_optional(cwd, &["remote"], READ_TIMEOUT).ok()??;
        return (remotes.lines().count() == 1).then(|| context.project_path.clone());
    };
    let mut settings = setting.lines();
    let (remote, value) = settings.next()?.split_once(' ')?;
    if settings.next().is_some() {
        return None;
    }
    if value != "base" {
        let name = value.strip_prefix("github.com/").unwrap_or(value);
        return (name.split('/').count() == 2).then(|| name.to_owned());
    }
    let url = format!("{}.url", remote.strip_suffix(".gh-resolved")?);
    let location =
        parse_remote(&git_optional(cwd, &["config", "--get", &url], READ_TIMEOUT).ok()??)?;
    (location.host == context.host).then_some(location.project_path)
}

pub(super) fn prepare(cwd: &Path, context: &ForgeContext, items: Items<'_>) -> Option<Operation> {
    let repo = repository(cwd, context)?;
    let (owner, name) = repo.split_once('/')?;
    if ![owner, name].iter().all(|part| {
        !part.is_empty()
            && part
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))
    }) {
        return None;
    }
    let mut vars = json!({"owner":owner,"name":name});
    let fields = selection(items.fields);
    let pr = items.kind == "pr";
    let node = if pr { "pullRequest" } else { "issue" };
    let root = "repository(owner:$owner,name:$name)";
    let params = "$owner:String!,$name:String!";
    let (query, result) = match items.target {
        Target::Number(n) => {
            vars["n"] = json!(n);
            (
                format!("query({params},$n:Int!){{{root}{{item:{node}(number:$n){{{fields}}}}}}}"),
                Shape::One,
            )
        }
        Target::Branch(head) => {
            vars["head"] = json!(head);
            let query = format!(
                "query({params},$head:String!){{{root}{{
              defaultBranchRef{{name}}
              page:pullRequests(headRefName:$head,first:30,
                orderBy:{{field:CREATED_AT,direction:DESC}}){{
                nodes{{state headRefName headRepository{{nameWithOwner}} {fields}}}
              }}
            }}}}"
            );
            (query, Shape::Branch(context.project_path.clone()))
        }
        Target::List(input) if input["filter"].as_str().unwrap_or("all") == "all" => {
            let labels = if let Some(label) = input["label"].as_str().filter(|s| !s.is_empty()) {
                vars["labels"] = json!([label]);
                "labels:$labels,"
            } else {
                ""
            };
            let extra = if labels.is_empty() {
                ""
            } else {
                ",$labels:[String!]"
            };
            let query = format!(
                "query({params},$cursor:String{extra}){{{root}{{
                page:{node}s(first:100,after:$cursor,{labels}states:OPEN,
                    orderBy:{{field:CREATED_AT,direction:DESC}})
                {{nodes{{{fields}}} {PAGE}}}
            }}}}"
            );
            (query, Shape::List(1000))
        }
        target => {
            let (term, limit) = match target {
                Target::Search(term, all, limit) => (
                    format!("{} {term}", if all { "" } else { "is:open" }),
                    limit,
                ),
                Target::List(input) => {
                    let filter = match input["filter"].as_str()? {
                        "assigned" => "assignee:@me",
                        "authored" => "author:@me",
                        "review" => "review-requested:@me",
                        _ => return None,
                    };
                    let label = input["label"]
                        .as_str()
                        .filter(|v| !v.is_empty())
                        .map(|v| format!(" label:{}", json!(v)))
                        .unwrap_or_default();
                    (format!("is:open {filter}{label}"), 1000)
                }
                _ => return None,
            };
            vars = json!({"q":format!("repo:{repo} is:{} {term}", items.kind)});
            let ty = if pr { "PullRequest" } else { "Issue" };
            let size = limit.min(100);
            let query = format!(
                "query($q:String!,$cursor:String){{
                page:search(query:$q,type:ISSUE,first:{size},after:$cursor){{
                    nodes{{...on {ty}{{repository{{nameWithOwner}} {fields}}}}}
                    {PAGE}
                }}
            }}"
            );
            (query, Shape::Search(limit, repo))
        }
    };
    Some(Operation::Items {
        query,
        vars,
        result,
    })
}

impl Operation {
    pub(super) async fn graph(&self, client: &Octocrab) -> Result<String> {
        let (query, mut vars, result) = match self {
            Self::Graph(query, vars) => {
                let data: Value = client
                    .graphql(&json!({"query":query,"variables":vars}))
                    .await?;
                return Ok(json!({"data":data}).to_string());
            }
            Self::Items {
                query,
                vars,
                result,
            } => (query, vars.clone(), result),
            Self::Rest(..) => return Err(malformed()),
        };
        let mut rows = Vec::new();
        let mut pages = 0;
        loop {
            let mut data: Value = client
                .graphql(&json!({"query":query,"variables":vars}))
                .await?;
            let repo = if data.get("repository").is_some() {
                &mut data["repository"]
            } else {
                &mut data
            };
            if let Shape::One = result {
                let item = repo["item"].take();
                if item.is_null() {
                    return Err(refused(ForgeFailureKind::NotFound));
                }
                return Ok(project(item).to_string());
            }
            if let Shape::Branch(source) = result {
                let item = branch_item(repo, source)?;
                return Ok(project(item).to_string());
            }
            let page = repo.get_mut("page").ok_or_else(malformed)?;
            let nodes = page["nodes"].as_array_mut().ok_or_else(malformed)?;
            let limit = match result {
                Shape::List(limit) | Shape::Search(limit, _) => *limit,
                Shape::One | Shape::Branch(_) => return Err(malformed()),
            };
            pages += 1;
            let count = nodes.len();
            rows.extend(nodes.drain(..).filter(|v| result.includes(v)).map(project));
            let info = &page["pageInfo"];
            if rows.len() >= limit || info["hasNextPage"] != true {
                rows.truncate(limit);
                let output = Value::Array(rows).to_string();
                return if output.len() as u64 > OUTPUT_LIMIT {
                    Err(malformed())
                } else {
                    Ok(output)
                };
            }
            let next = info["endCursor"].as_str().ok_or_else(malformed)?;
            if pages >= 10 || count == 0 || vars["cursor"] == next {
                return Err(malformed());
            }
            vars["cursor"] = json!(next);
        }
    }
}

// gh prefers open PRs, preserving creation order. A closed PR on the default branch
// must not be mistaken for the workspace's current pull request.
fn branch_item(repo: &mut Value, source: &str) -> Result<Value> {
    let default = repo.pointer_mut("/defaultBranchRef/name").map(Value::take);
    let mut item = repo["page"]["nodes"]
        .as_array_mut()
        .ok_or_else(malformed)?
        .iter_mut()
        .filter(|row| {
            row["headRepository"]["nameWithOwner"]
                .as_str()
                .is_some_and(|name| name.eq_ignore_ascii_case(source))
                && (row["state"] == "OPEN" || row.get("headRefName") != default.as_ref())
        })
        .min_by_key(|row| row["state"] != "OPEN")
        .ok_or_else(|| refused(ForgeFailureKind::NotFound))?
        .take();
    item.as_object_mut()
        .ok_or_else(malformed)?
        .remove("headRepository");
    Ok(item)
}

impl Shape {
    fn includes(&self, row: &Value) -> bool {
        // A free-form GitHub search can add more repo: qualifiers. Only return local results.
        row["number"].is_u64()
            && match self {
                Self::Search(_, repo) => row["repository"]["nameWithOwner"]
                    .as_str()
                    .is_some_and(|name| name.eq_ignore_ascii_case(repo)),
                _ => true,
            }
    }
}

// Match gh's Author.MarshalJSON, including its representation of deleted accounts.
fn author(value: &Value) -> Value {
    let login = value["login"].as_str().unwrap_or_default();
    match value["id"].as_str() {
        Some(id) if !id.is_empty() => json!({
            "id":id, "login":login, "is_bot":false,
            "name":value["name"].as_str().unwrap_or_default()
        }),
        _ => json!({"login":format!("app/{login}"), "is_bot":true}),
    }
}

fn project(mut item: Value) -> Value {
    if let Some(fields) = item.as_object_mut() {
        fields.remove("repository");
    }

    if let Some(a) = item.get_mut("author") {
        *a = author(a);
    }
    if let Some(enabled_by) = item.pointer_mut("/autoMergeRequest/enabledBy") {
        *enabled_by = author(enabled_by);
    }
    for key in [
        "assignees",
        "labels",
        "comments",
        "reviewRequests",
        "latestReviews",
    ] {
        if let Some(field) = item.get_mut(key) {
            *field = field.get_mut("nodes").map(Value::take).unwrap_or_default();
            if let Some(nodes) = field.as_array_mut() {
                nodes.retain(Value::is_object);
                for node in nodes {
                    match key {
                        "reviewRequests" => {
                            let reviewer = &mut node["requestedReviewer"];
                            if reviewer["__typename"] == "Bot" {
                                *reviewer = Value::Null;
                            } else if let (Some(org), Some(slug)) = (
                                reviewer["organization"]["login"].as_str(),
                                reviewer["slug"].as_str(),
                            ) {
                                reviewer["slug"] = json!(format!("{org}/{slug}"));
                            }
                        }
                        "comments" => {
                            if node["author"].is_null() {
                                node["author"] = json!({"login":""});
                            }
                            if node["minimizedReason"].is_null() {
                                node["minimizedReason"] = json!("");
                            }
                            if let Some(groups) = node["reactionGroups"].as_array_mut() {
                                groups.retain(|g| g["users"]["totalCount"] != 0);
                            }
                        }
                        "labels" if node["description"].is_null() => {
                            node["description"] = json!("");
                        }
                        "assignees" if node["name"].is_null() => node["name"] = json!(""),
                        _ => {}
                    }
                }
            }
        }
    }
    if item.get("reviewDecision").is_some_and(Value::is_null) {
        item["reviewDecision"] = json!("");
    }
    if let Some(mut commits) = item.as_object_mut().and_then(|m| m.remove("commits")) {
        let mut checks = commits
            .pointer_mut("/nodes/0/commit/statusCheckRollup/contexts/nodes")
            .and_then(Value::as_array_mut)
            .map(std::mem::take)
            .unwrap_or_default();
        for check in &mut checks {
            if let Some(suite) = check.as_object_mut().and_then(|m| m.remove("checkSuite")) {
                check["workflowName"] = json!(
                    suite["workflowRun"]["workflow"]["name"]
                        .as_str()
                        .unwrap_or_default()
                );
            }
        }
        item["statusCheckRollup"] = Value::Array(checks);
    }
    item
}
