//! Transport-independent request decoding and projection.
//!
//! Forge request validation and response projection.

/// Client methods implemented by this component; consumed by capability discovery.
pub const METHODS: &[MethodSpec] = &[
    MethodSpec::request("checkout.github.browse.request").read(GuestTarget::Git),
    MethodSpec::request("checkout.github.change.request").write(GuestTarget::GitRemote),
    MethodSpec::request("github.account.request"),
    MethodSpec::request("forge.search.request").read(GuestTarget::Git),
    MethodSpec::request("github.search.request").read(GuestTarget::Git),
    MethodSpec::request("checkout.pr.create.request").write(GuestTarget::GitRemote),
    MethodSpec::request("checkout.pr.merge.request").write(GuestTarget::GitRemote),
    MethodSpec::request("checkout.pr.update.request").write(GuestTarget::GitRemote),
    MethodSpec::request("checkout.pr.diff.request").read(GuestTarget::Git),
    MethodSpec::request("checkout.pr.rerun.request").write(GuestTarget::GitRemote),
    MethodSpec::request("checkout.pr.status.request").read(GuestTarget::Git),
    MethodSpec::request("checkout.pr.timeline.request").read(GuestTarget::Git),
    MethodSpec::request("checkout.forge.set_auto_merge.request").write(GuestTarget::GitRemote),
    MethodSpec::request("checkout.forge.get_check_details.request").read(GuestTarget::Git),
    MethodSpec::request("checkout.github.set_auto_merge.request").write(GuestTarget::GitRemote),
    MethodSpec::request("checkout.github.get_check_details.request").read(GuestTarget::Git),
];

use model::methods::{GuestTarget, MethodSpec};
use serde_json::Value;

use crate::forge::ports as port;
use crate::forge::protocol;
use crate::forge::service::Forge;
use crate::git::protocol::{CheckoutError, CheckoutErrorCode};
use crate::support::error::ErrorCode;
use model::methods::{Method, split};
use model::rpc::{decode, encode};

/// Execute a filesystem request.
///
/// # Errors
/// Rejects invalid parameters, unknown methods, or failed result encoding.
pub(crate) fn execute(forge: &Forge, method: &Method, params: Value) -> Result<Value, ErrorCode> {
    if let ("checkout", path) = method.split()
        && matches!(
            split(path),
            ("github", "browse") | ("pr", "timeline" | "diff")
        )
    {
        return read_snapshot(forge, method, path, params);
    }
    execute_live(forge, method, params)
}

fn read_snapshot(
    forge: &Forge,
    method: &Method,
    path: &str,
    params: Value,
) -> Result<Value, ErrorCode> {
    let cwd = params["cwd"].as_str().ok_or(ErrorCode::InvalidMessage)?;
    let account = forge.cache.as_ref().and_then(|_| forge.github_account(cwd));
    let scope = account.as_ref().map(|a| a.scope.clone());
    let browse = split(path) == ("github", "browse");
    if browse && params["action"] == "identity" {
        let mut identity = serde_json::json!({"data":{"scope":scope},"error":null});
        if params["cacheOnly"] == true
            && let (Some(cache), Some(scope)) = (&forge.cache, scope.as_deref())
            && let Some(initial) = cache.initial(scope, cwd)
        {
            identity["data"]["initial"] = initial;
        }
        return Ok(identity);
    }
    if browse && params["action"] == "budget" {
        return execute_live(forge, method, params);
    }
    let only = params["cacheOnly"] == true;
    let files = split(path) == ("pr", "diff")
        && params["prNumber"].is_u64()
        && params.get("path").is_none();
    let key = scope
        .as_ref()
        .map(|scope| super::cache::key(scope, path, &params));
    if let (Some(cache), Some(key)) = (&forge.cache, &key)
        && (only || files)
        && let Some(mut data) = cache.read(key)
    {
        if data.get("cwd").is_some() {
            data["cwd"] = Value::String(cwd.to_owned());
        }
        return Ok(data);
    }
    if only {
        return Ok(serde_json::json!({"data":null,"error":null}));
    }
    let should_store = browse || files || split(path) == ("pr", "timeline");
    let directory = cwd.to_owned();
    let reader = account.as_ref().and_then(|a| forge.scoped_reader(Some(a)));
    let data = execute_live(reader.as_ref().unwrap_or(forge), method, params)?;
    if scope.is_some() && forge.github_scope(&directory) != scope {
        return Err(ErrorCode::ProjectIo);
    }
    if should_store
        && data["error"].is_null()
        && let (Some(cache), Some(key)) = (&forge.cache, key)
    {
        let _ = cache.store(&key, &data);
    }
    Ok(data)
}

fn execute_live(forge: &Forge, method: &Method, params: Value) -> Result<Value, ErrorCode> {
    match method.split() {
        ("github", "account") => Ok(github(
            forge,
            "",
            &serde_json::json!({"action":"account"}),
            false,
        )),
        ("forge", "search") => search(forge, &decode(params)?, false),
        ("github", "search") => search(forge, &decode(params)?, true),
        ("checkout", path) => match split(path) {
            ("github", action @ ("browse" | "change")) => {
                let cwd = params["cwd"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .ok_or(ErrorCode::InvalidMessage)?;
                Ok(github(forge, cwd, &params, action == "change"))
            }
            ("pr", action) => match action {
                "create" => create(forge, decode(params)?),
                "merge" => merge(forge, &decode(params)?),
                "update" => update(forge, &decode(params)?),
                "diff" => review_diff(forge, &decode(params)?),
                "rerun" => rerun(forge, &decode(params)?),
                "status" => status(forge, &decode(params)?),
                "timeline" => timeline(forge, decode(params)?),
                _ => Err(ErrorCode::MethodNotFound),
            },
            ("forge" | "github", "set_auto_merge") => auto_merge(forge, decode(params)?),
            ("forge" | "github", "get_check_details") => check_details(forge, decode(params)?),
            _ => Err(ErrorCode::MethodNotFound),
        },
        _ => Err(ErrorCode::MethodNotFound),
    }
}

fn github(forge: &Forge, cwd: &str, input: &Value, write: bool) -> Value {
    match forge.github(cwd, input, write) {
        Ok(port::GithubResponse { mut data, status }) => {
            if let Some(status) = status {
                data["prStatus"] = serde_json::json!(protocol_status(status));
            }
            serde_json::json!({"data":data,"error":null})
        }
        Err(error) => serde_json::json!({"data":null,"error":protocol_error(error)}),
    }
}

fn search(
    forge: &Forge,
    request: &protocol::ForgeSearchRequest,
    github_compatibility: bool,
) -> Result<Value, ErrorCode> {
    let limit = request.limit.unwrap_or(20);
    if !(1..=50).contains(&limit) {
        return Err(ErrorCode::InvalidMessage);
    }
    let kinds = normalized_kinds(request.kinds.as_deref());
    let states = match request.state {
        Some(protocol::ForgeSearchState::All) => port::ForgeSearchStates::All,
        Some(protocol::ForgeSearchState::Open) | None => port::ForgeSearchStates::Open,
    };
    let result = forge.search(&request.cwd, &request.query, limit, &kinds, states);
    match (github_compatibility, result) {
        (false, Ok(result)) => encode(
            protocol::ForgeSearchResult {
                items: result
                    .items
                    .into_iter()
                    .map(|item| protocol_search_item(item, false))
                    .collect(),
                auth_state: Some(protocol_auth_state(result.auth_state)),
                error: None,
            },
            ErrorCode::ProjectIo,
        ),
        (true, Ok(result)) => {
            let enabled = result.auth_state == port::ForgeAuthState::Authenticated;
            encode(
                protocol::GithubSearchResult {
                    items: result
                        .items
                        .into_iter()
                        .map(|item| protocol_search_item(item, true))
                        .collect(),
                    features_enabled: enabled,
                    auth_state: Some(protocol_auth_state(result.auth_state)),
                    github_features_enabled: enabled,
                    error: None,
                },
                ErrorCode::ProjectIo,
            )
        }
        (false, Err(error)) => encode(
            protocol::ForgeSearchResult {
                items: Vec::new(),
                auth_state: Some(protocol_auth_state(auth_state_for_error(&error))),
                error: Some(error.message),
            },
            ErrorCode::ProjectIo,
        ),
        (true, Err(error)) => encode(
            protocol::GithubSearchResult {
                items: Vec::new(),
                features_enabled: false,
                auth_state: Some(protocol_auth_state(auth_state_for_error(&error))),
                github_features_enabled: false,
                error: Some(error.message),
            },
            ErrorCode::ProjectIo,
        ),
    }
}

fn create(forge: &Forge, request: protocol::PullRequestCreateRequest) -> Result<Value, ErrorCode> {
    let result = forge.create_pull_request(
        &request.cwd,
        request.title.as_deref().unwrap_or_default(),
        request.body.as_deref().unwrap_or_default(),
        request.base_ref.as_deref(),
    );
    match result {
        Ok(created) => encode(
            protocol::PullRequestCreateResult {
                cwd: request.cwd,
                url: Some(created.url),
                number: Some(created.number),
                error: None,
            },
            ErrorCode::ProjectIo,
        ),
        Err(error) => encode(
            protocol::PullRequestCreateResult {
                cwd: request.cwd,
                url: None,
                number: None,
                error: Some(protocol_error(error)),
            },
            ErrorCode::ProjectIo,
        ),
    }
}

fn merge(forge: &Forge, request: &protocol::PullRequestMergeRequest) -> Result<Value, ErrorCode> {
    mutation(
        &request.cwd,
        forge.update_current_pull_request(
            &request.cwd,
            request.expected_url.as_deref(),
            port::PullRequestAction::Merge(port_merge_method(request.merge_method)),
        ),
    )
}

fn update(forge: &Forge, request: &protocol::PullRequestUpdateRequest) -> Result<Value, ErrorCode> {
    let action = match request.action {
        protocol::PullRequestUpdate::Ready => port::PullRequestAction::Ready,
        protocol::PullRequestUpdate::Close => port::PullRequestAction::Close,
    };
    mutation(
        &request.cwd,
        forge.update_current_pull_request(&request.cwd, Some(&request.expected_url), action),
    )
}

fn review_diff(forge: &Forge, request: &protocol::ReviewRequest) -> Result<Value, ErrorCode> {
    let target = port::ReviewTarget {
        number: request.pr_number,
        url: &request.expected_url,
        head: &request.head_sha,
    };
    let response = match forge.review_content(
        &request.cwd,
        target,
        &request.base_sha,
        request.path.as_deref(),
    ) {
        Ok(port::ReviewContent::Files(files)) => {
            return encode(
                crate::git::protocol::CheckoutDiffResult::from_diff(&request.cwd, files),
                ErrorCode::ProjectIo,
            );
        }
        Ok(port::ReviewContent::Source(source)) => serde_json::json!({
            "cwd":request.cwd, "files":[], "source":source, "error":null
        }),
        Err(error) => serde_json::json!({
            "cwd":request.cwd, "files":[], "error":protocol_error(error)
        }),
    };
    Ok(response)
}

fn rerun(forge: &Forge, request: &protocol::RerunRequest) -> Result<Value, ErrorCode> {
    let target = port::ReviewTarget {
        number: request.pr_number,
        url: &request.expected_url,
        head: &request.head_sha,
    };
    mutation(
        &request.cwd,
        forge.rerun_check(&request.cwd, target, request.run_id, request.job_id),
    )
}

fn auto_merge(
    forge: &Forge,
    request: protocol::PullRequestAutoMergeRequest,
) -> Result<Value, ErrorCode> {
    let result = forge.set_current_pull_request_auto_merge(
        &request.cwd,
        request.enabled,
        request.merge_method.map(port_merge_method),
    );
    match result {
        Ok(()) => encode(
            protocol::PullRequestAutoMergeResult {
                cwd: request.cwd,
                enabled: request.enabled,
                success: true,
                error: None,
            },
            ErrorCode::ProjectIo,
        ),
        Err(error) => encode(
            protocol::PullRequestAutoMergeResult {
                cwd: request.cwd,
                enabled: request.enabled,
                success: false,
                error: Some(protocol_error(error)),
            },
            ErrorCode::ProjectIo,
        ),
    }
}

fn status(forge: &Forge, request: &protocol::PullRequestStatusRequest) -> Result<Value, ErrorCode> {
    let result = forge.current_pull_request_status(&request.cwd, request.prefer_cached);
    match result {
        Ok(read) => encode(
            pull_request_status_result(&request.cwd, read),
            ErrorCode::ProjectIo,
        ),
        Err(error) => {
            let auth_state = auth_state_for_error(&error);
            encode(
                protocol::PullRequestStatusResult {
                    cwd: request.cwd.clone(),
                    status: None,
                    github_features_enabled: matches!(
                        auth_state,
                        port::ForgeAuthState::Authenticated | port::ForgeAuthState::Error
                    ),
                    auth_state: Some(protocol_auth_state(auth_state)),
                    forge: error.forge.clone().or_else(|| {
                        (auth_state != port::ForgeAuthState::NoRemote).then(|| "github".to_owned())
                    }),
                    error: Some(protocol_error(error)),
                },
                ErrorCode::ProjectIo,
            )
        }
    }
}

/// The `prStatus` payload that a checkout status event carries for a successful current pull
/// request `read` of `cwd`. Clients validate it with the schema of the correlated status
/// response, so it has the empty request id of an unsolicited message.
pub(crate) fn pull_request_status_event(
    cwd: &str,
    read: port::PullRequestStatusRead,
) -> Option<Value> {
    let mut payload = serde_json::to_value(pull_request_status_result(cwd, read)).ok()?;
    payload
        .as_object_mut()?
        .insert("requestId".to_owned(), Value::String(String::new()));
    Some(payload)
}

/// The status payload of a successful current pull request `read` for `cwd`.
fn pull_request_status_result(
    cwd: &str,
    read: port::PullRequestStatusRead,
) -> protocol::PullRequestStatusResult {
    protocol::PullRequestStatusResult {
        cwd: cwd.to_owned(),
        status: read.status.map(protocol_status),
        github_features_enabled: matches!(
            read.auth_state,
            port::ForgeAuthState::Authenticated | port::ForgeAuthState::Error
        ),
        auth_state: Some(protocol_auth_state(read.auth_state)),
        forge: read.forge,
        error: None,
    }
}

fn timeline(
    forge: &Forge,
    request: protocol::PullRequestTimelineRequest,
) -> Result<Value, ErrorCode> {
    if request.pr_number == 0
        || !valid_repo_segment(&request.repo_owner)
        || !valid_repo_segment(&request.repo_name)
    {
        return encode(
            protocol::PullRequestTimelineResult {
                summary: None,
                cwd: request.cwd,
                pr_number: Some(request.pr_number),
                items: Vec::new(),
                truncated: false,
                error: Some(protocol::TimelineError {
                    kind: protocol::TimelineErrorKind::Unknown,
                    message: "Pull request timeline request has invalid PR identity".to_owned(),
                }),
                github_features_enabled: true,
                auth_state: None,
            },
            ErrorCode::ProjectIo,
        );
    }
    match forge.pull_request_timeline(
        &request.cwd,
        request.pr_number,
        &request.repo_owner,
        &request.repo_name,
    ) {
        Ok(timeline) => encode(
            protocol::PullRequestTimelineResult {
                summary: timeline.summary,
                cwd: request.cwd,
                pr_number: Some(timeline.pr_number),
                items: timeline
                    .items
                    .into_iter()
                    .map(protocol_timeline_item)
                    .collect(),
                truncated: timeline.truncated,
                error: timeline.error.map(protocol_timeline_error),
                github_features_enabled: timeline.auth_state == port::ForgeAuthState::Authenticated,
                auth_state: (timeline.auth_state != port::ForgeAuthState::Authenticated)
                    .then(|| protocol_auth_state(timeline.auth_state)),
            },
            ErrorCode::ProjectIo,
        ),
        Err(error) => {
            let auth_state = auth_state_for_error(&error);
            let features = !matches!(
                auth_state,
                port::ForgeAuthState::NoRemote
                    | port::ForgeAuthState::CliMissing
                    | port::ForgeAuthState::Unauthenticated
            );
            encode(
                protocol::PullRequestTimelineResult {
                    summary: None,
                    cwd: request.cwd,
                    pr_number: Some(request.pr_number),
                    items: Vec::new(),
                    truncated: false,
                    error: Some(protocol::TimelineError {
                        kind: protocol::TimelineErrorKind::Unknown,
                        message: error.message,
                    }),
                    github_features_enabled: features,
                    auth_state: Some(protocol_auth_state(auth_state)),
                },
                ErrorCode::ProjectIo,
            )
        }
    }
}

// Older hosts stored empty steps when the selected job was beyond the first page.
// Ignore those incomplete overviews without invalidating unrelated jobs or logs.
fn reusable_check_part(part: Option<&str>, details: &Value) -> bool {
    match part {
        Some("log") => details["logTail"].is_string(),
        Some("overview") if details["truncated"] == true => details["steps"]
            .as_array()
            .is_some_and(|steps| !steps.is_empty()),
        _ => true,
    }
}

fn check_details(
    forge: &Forge,
    request: protocol::CheckDetailsRequest,
) -> Result<Value, ErrorCode> {
    if request
        .repo_owner
        .as_deref()
        .is_some_and(|value| !valid_repo_segment(value))
        || request
            .repo_name
            .as_deref()
            .is_some_and(|value| !valid_repo_segment(value))
        || request.check_run_id == Some(0)
        || request.workflow_run_id == Some(0)
        || request.change_request_number == Some(0)
    {
        return Err(ErrorCode::InvalidMessage);
    }
    let part = request.part.as_deref();
    if part.is_some()
        && (!matches!(part, Some("overview" | "log"))
            || request.workflow_run_id.is_none()
            || request.check_run_id.is_none()
            || request.repo_owner.is_none()
            || request.repo_name.is_none())
    {
        return Err(ErrorCode::InvalidMessage);
    }
    let account = part
        .and(forge.cache.as_ref())
        .and_then(|_| forge.github_account(&request.cwd));
    let scope = account.as_ref().map(|a| a.scope.clone());
    let entry = scope.as_ref().and_then(|id| {
        let key = serde_json::json!([
            id,
            "actions",
            part,
            request.repo_owner,
            request.repo_name,
            request.workflow_run_id,
            request.check_run_id
        ])
        .to_string();
        Some((forge.cache.as_ref()?, key))
    });
    if let Some((cache, key)) = &entry
        && let Some(mut cached) = cache.read(key)
        && reusable_check_part(part, &cached["details"])
    {
        cached["cwd"] = Value::String(request.cwd);
        return Ok(cached);
    }
    let reader = account.as_ref().and_then(|a| forge.scoped_reader(Some(a)));
    let result = reader.as_ref().unwrap_or(forge).check_details(
        &request.cwd,
        crate::forge::ports::CheckDetailsQuery {
            part,
            scope: scope.as_deref(),
            repo_owner: request.repo_owner.as_deref(),
            repo_name: request.repo_name.as_deref(),
            check_run_id: request.check_run_id,
            workflow_run_id: request.workflow_run_id,
            change_request_number: request.change_request_number,
        },
    );
    let cwd = request.cwd.clone();
    let response = match result {
        Ok(details) => encode(
            protocol::CheckDetailsResult {
                cwd: request.cwd,
                success: true,
                details: Some(protocol_check_details(details)),
                error: None,
            },
            ErrorCode::ProjectIo,
        ),
        Err(error) => encode(
            protocol::CheckDetailsResult {
                cwd: request.cwd,
                success: false,
                details: None,
                error: Some(protocol_error(error)),
            },
            ErrorCode::ProjectIo,
        ),
    }?;
    if scope.is_some() && forge.github_scope(&cwd) != scope {
        return Err(ErrorCode::ProjectIo);
    }
    let detail = &response["details"];
    if let Some((cache, key)) = entry
        && detail["checkRunId"].as_u64() == request.check_run_id
        && detail["status"] == "completed"
        && reusable_check_part(part, detail)
    {
        let _ = cache.store(&key, &response);
    }
    Ok(response)
}

fn mutation(cwd: &str, result: Result<(), port::ForgeRuntimeError>) -> Result<Value, ErrorCode> {
    match result {
        Ok(()) => encode(
            protocol::PullRequestMutationResult {
                cwd: cwd.to_owned(),
                success: true,
                error: None,
            },
            ErrorCode::ProjectIo,
        ),
        Err(error) => encode(
            protocol::PullRequestMutationResult {
                cwd: cwd.to_owned(),
                success: false,
                error: Some(protocol_error(error)),
            },
            ErrorCode::ProjectIo,
        ),
    }
}

fn normalized_kinds(kinds: Option<&[protocol::ForgeSearchKind]>) -> Vec<port::ForgeSearchKind> {
    let values = kinds.unwrap_or(&[
        protocol::ForgeSearchKind::Issue,
        protocol::ForgeSearchKind::ChangeRequest,
    ]);
    let mut normalized = Vec::new();
    for kind in values {
        let kind = match kind {
            protocol::ForgeSearchKind::Issue | protocol::ForgeSearchKind::GithubIssue => {
                port::ForgeSearchKind::Issue
            }
            protocol::ForgeSearchKind::ChangeRequest
            | protocol::ForgeSearchKind::GithubPr
            | protocol::ForgeSearchKind::Pr => port::ForgeSearchKind::ChangeRequest,
        };
        if !normalized.contains(&kind) {
            normalized.push(kind);
        }
    }
    normalized
}

fn protocol_search_item(item: port::ForgeSearchItem, legacy: bool) -> protocol::ForgeSearchItem {
    protocol::ForgeSearchItem {
        kind: match item.kind {
            port::ForgeSearchKind::Issue => "issue",
            port::ForgeSearchKind::ChangeRequest if legacy => "pr",
            port::ForgeSearchKind::ChangeRequest => "change_request",
        }
        .to_owned(),
        forge: item.forge,
        number: item.number,
        title: item.title,
        url: item.url,
        state: item.state,
        body: item.body,
        labels: item.labels,
        project_path: item.project_path,
        base_ref_name: item.base_ref_name,
        head_ref_name: item.head_ref_name,
        updated_at: item.updated_at,
        author: item.author,
        author_avatar_url: item.author_avatar_url,
        additions: item.diff_stat.map(|stat| stat.additions),
        deletions: item.diff_stat.map(|stat| stat.deletions),
        changed_files: item.diff_stat.map(|stat| stat.changed_files),
        is_draft: item.is_draft,
    }
}

fn protocol_status(status: port::PullRequestStatus) -> protocol::PullRequestStatus {
    protocol::PullRequestStatus {
        forge: status.forge,
        project_path: status.project_path,
        number: status.number,
        url: status.url,
        title: status.title,
        state: status.state,
        base_ref_name: status.base_ref_name,
        head_ref_name: status.head_ref_name,
        head_sha: status.head_sha,
        is_merged: status.is_merged,
        is_draft: status.is_draft,
        mergeable: status.mergeable,
        checks: status
            .checks
            .into_iter()
            .map(|check| protocol::PullRequestCheck {
                name: check.name,
                status: check.status,
                url: check.url,
                workflow: check.workflow,
                duration: check.duration,
                check_run_id: check.check_run_id,
                workflow_run_id: check.workflow_run_id,
                traits: check.traits,
            })
            .collect(),
        checks_status: status.checks_status,
        review_decision: status.review_decision,
        repo_owner: status.repo_owner,
        repo_name: status.repo_name,
        github: status.github,
        forge_specific: status.forge_specific,
    }
}

fn protocol_timeline_item(
    item: port::PullRequestTimelineItem,
) -> protocol::PullRequestTimelineItem {
    match item {
        port::PullRequestTimelineItem::Review {
            id,
            author,
            author_url,
            avatar_url,
            body,
            created_at,
            url,
            review_state,
        } => protocol::PullRequestTimelineItem::Review {
            id,
            author,
            author_url,
            avatar_url,
            body,
            created_at,
            url,
            review_state: match review_state {
                port::TimelineReviewState::Approved => protocol::TimelineReviewState::Approved,
                port::TimelineReviewState::ChangesRequested => {
                    protocol::TimelineReviewState::ChangesRequested
                }
                port::TimelineReviewState::Commented => protocol::TimelineReviewState::Commented,
            },
        },
        port::PullRequestTimelineItem::Comment {
            id,
            author,
            author_url,
            avatar_url,
            body,
            created_at,
            url,
            review_id,
            thread_id,
            thread_is_resolved,
            location,
        } => protocol::PullRequestTimelineItem::Comment {
            id,
            author,
            author_url,
            avatar_url,
            body,
            created_at,
            url,
            review_id,
            thread_id,
            thread_is_resolved,
            location: location.map(|location| protocol::TimelineCommentLocation {
                path: location.path,
                line: location.line,
                start_line: location.start_line,
                thread_id: location.thread_id,
                is_resolved: location.is_resolved,
                is_outdated: location.is_outdated,
            }),
        },
    }
}

fn protocol_timeline_error(error: port::TimelineError) -> protocol::TimelineError {
    protocol::TimelineError {
        kind: match error.kind {
            port::TimelineErrorKind::NotFound => protocol::TimelineErrorKind::NotFound,
            port::TimelineErrorKind::Forbidden => protocol::TimelineErrorKind::Forbidden,
        },
        message: error.message,
    }
}

fn protocol_check_details(details: port::CheckDetails) -> protocol::CheckDetails {
    protocol::CheckDetails {
        log_tail: details.log_tail,
        log_truncated: details.log_truncated,
        steps: details
            .steps
            .into_iter()
            .map(|step| protocol::CheckStep {
                name: step.name,
                status: step.status,
                duration: step.duration,
            })
            .collect(),
        check_run_id: details.check_run_id,
        workflow_run_id: details.workflow_run_id,
        name: details.name,
        status: details.status,
        conclusion: details.conclusion,
        url: details.url,
        details_url: details.details_url,
        output: details.output.map(|output| protocol::CheckOutput {
            title: output.title,
            summary: output.summary,
            text: output.text,
        }),
        annotations: details
            .annotations
            .into_iter()
            .map(|annotation| protocol::CheckAnnotation {
                path: annotation.path,
                start_line: annotation.start_line,
                end_line: annotation.end_line,
                annotation_level: annotation.annotation_level,
                message: annotation.message,
                title: annotation.title,
                raw_details: annotation.raw_details,
            })
            .collect(),
        failed_jobs: details
            .failed_jobs
            .into_iter()
            .map(|job| protocol::CheckFailedJob {
                job_id: job.job_id,
                name: job.name,
                status: job.status,
                conclusion: job.conclusion,
                url: job.url,
                log_tail: job.log_tail,
                log_truncated: job.log_truncated,
            })
            .collect(),
        truncated: details.truncated,
        pipeline: details.pipeline,
    }
}

const fn port_merge_method(
    method: protocol::PullRequestMergeMethod,
) -> port::PullRequestMergeMethod {
    match method {
        protocol::PullRequestMergeMethod::Merge => port::PullRequestMergeMethod::Merge,
        protocol::PullRequestMergeMethod::Squash => port::PullRequestMergeMethod::Squash,
        protocol::PullRequestMergeMethod::Rebase => port::PullRequestMergeMethod::Rebase,
    }
}

const fn protocol_auth_state(state: port::ForgeAuthState) -> protocol::ForgeAuthState {
    match state {
        port::ForgeAuthState::Authenticated => protocol::ForgeAuthState::Authenticated,
        port::ForgeAuthState::Unauthenticated => protocol::ForgeAuthState::Unauthenticated,
        port::ForgeAuthState::CliMissing => protocol::ForgeAuthState::CliMissing,
        port::ForgeAuthState::NoRemote => protocol::ForgeAuthState::NoRemote,
        port::ForgeAuthState::Error => protocol::ForgeAuthState::Error,
    }
}

const fn auth_state_for_error(error: &port::ForgeRuntimeError) -> port::ForgeAuthState {
    match error.kind {
        port::ForgeFailureKind::CliMissing => port::ForgeAuthState::CliMissing,
        port::ForgeFailureKind::Unauthenticated => port::ForgeAuthState::Unauthenticated,
        port::ForgeFailureKind::NoRemote => port::ForgeAuthState::NoRemote,
        port::ForgeFailureKind::NotGitRepository
        | port::ForgeFailureKind::NotAllowed
        | port::ForgeFailureKind::MergeConflict
        | port::ForgeFailureKind::NotFound
        | port::ForgeFailureKind::Forbidden
        | port::ForgeFailureKind::Invalid
        | port::ForgeFailureKind::Unknown => port::ForgeAuthState::Error,
    }
}

fn protocol_error(error: port::ForgeRuntimeError) -> CheckoutError {
    CheckoutError {
        code: match error.kind {
            port::ForgeFailureKind::NotGitRepository => CheckoutErrorCode::NotGitRepo,
            port::ForgeFailureKind::NotAllowed => CheckoutErrorCode::NotAllowed,
            port::ForgeFailureKind::MergeConflict => CheckoutErrorCode::MergeConflict,
            port::ForgeFailureKind::CliMissing
            | port::ForgeFailureKind::Unauthenticated
            | port::ForgeFailureKind::NoRemote
            | port::ForgeFailureKind::NotFound
            | port::ForgeFailureKind::Forbidden
            | port::ForgeFailureKind::Invalid
            | port::ForgeFailureKind::Unknown => CheckoutErrorCode::Unknown,
        },
        message: error.message,
    }
}

fn valid_repo_segment(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

#[cfg(test)]
mod tests;
