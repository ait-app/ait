//! GitHub provisioning payload validation and projection.

/// Client methods implemented by this component; consumed by capability discovery.
pub const METHODS: &[MethodSpec] = &[
    MethodSpec::request("workspace.github.search_repositories.request")
        .read(GuestTarget::HostOperator),
    MethodSpec::request("project.github.clone.request").write(GuestTarget::HostOperator),
];

/// Connection event emitted for each requested GitHub clone progress observation.
pub(crate) const PROGRESS_EVENT: &str = "project.github.clone.progress";

use domain::workspace::protocol::projection::project_descriptor;
use model::methods::{GuestTarget, MethodSpec};
use serde_json::Value;

use domain::workspace::provisioning::{
    GithubClonePhase, GithubCloneProgress, GithubCloneProtocol, GithubProjectsError,
    GithubRepositoryVisibility,
};

use crate::directory::protocol::github_projects::{
    GithubCloneProtocol as WireCloneProtocol, GithubRepositoryPayload,
    GithubRepositorySearchRequest, GithubRepositorySearchResult, GithubRepositorySearchStatus,
    GithubRepositoryVisibility as WireVisibility, ProjectGithubCloneRequest,
    ProjectGithubCloneResult,
};
use crate::directory::service::github_projects::GithubProjects;
use crate::support::error::ErrorCode;
use crate::support::time::now_timestamp;
use model::methods::{Method, split};
use model::rpc::{decode, encode};

/// Execute a GitHub repository search or clone request.
///
/// # Errors
/// Rejects unknown methods, invalid parameters, or result encoding failures.
pub(crate) fn execute(
    directory: &GithubProjects,
    method: &Method,
    params: Value,
) -> Result<Value, ErrorCode> {
    execute_with_progress(directory, method, params, &mut |_, _| {})
}

/// Execute a GitHub request and forward clone progress for the normalized repository.
///
/// # Errors
/// Rejects unknown methods, invalid parameters, or result encoding failures.
pub(crate) fn execute_with_progress(
    directory: &GithubProjects,
    method: &Method,
    params: Value,
    progress: &mut dyn FnMut(&str, GithubCloneProgress),
) -> Result<Value, ErrorCode> {
    let (root, path) = method.split();
    match (root, split(path)) {
        ("project", ("github", "clone")) => {
            project_github_clone(directory, &decode(params)?, progress)
        }
        ("workspace", ("github", "search_repositories")) => {
            github_repository_search(directory, &decode(params)?)
        }
        _ => Err(ErrorCode::MethodNotFound),
    }
}

/// Build the connection-event payload for one clone progress observation.
pub(crate) fn progress_payload(
    request_id: &str,
    repo: &str,
    progress: GithubCloneProgress,
) -> Value {
    serde_json::json!({
        "requestId": request_id,
        "repo": repo,
        "phase": phase_name(progress.phase),
        "percent": progress.overall_percent(),
    })
}

const fn phase_name(phase: GithubClonePhase) -> &'static str {
    match phase {
        GithubClonePhase::Starting => "starting",
        GithubClonePhase::Counting => "counting",
        GithubClonePhase::Compressing => "compressing",
        GithubClonePhase::Receiving => "receiving",
        GithubClonePhase::Resolving => "resolving",
        GithubClonePhase::Checkout => "checkout",
        GithubClonePhase::Registering => "registering",
    }
}
fn github_repository_search(
    directory: &GithubProjects,
    request: &GithubRepositorySearchRequest,
) -> Result<Value, ErrorCode> {
    let limit = request.limit.unwrap_or(20);
    if !(1..=50).contains(&limit) {
        return Err(ErrorCode::InvalidMessage);
    }
    match directory.search_github_repositories(&request.query, limit) {
        Ok(repositories) => encode(
            GithubRepositorySearchResult {
                status: GithubRepositorySearchStatus::Success,
                repositories: repositories
                    .into_iter()
                    .map(|repository| GithubRepositoryPayload {
                        id: repository.id,
                        name: repository.name,
                        name_with_owner: repository.name_with_owner,
                        description: repository.description,
                        visibility: match repository.visibility {
                            GithubRepositoryVisibility::Public => WireVisibility::Public,
                            GithubRepositoryVisibility::Private => WireVisibility::Private,
                        },
                        updated_at: repository.updated_at,
                        clone_url: repository.clone_url,
                    })
                    .collect(),
                available: true,
                reason: None,
                error: None,
            },
            ErrorCode::RegistryIo,
        ),
        Err(error) => {
            let (status, available, reason) = match error {
                GithubProjectsError::CliMissing => (
                    GithubRepositorySearchStatus::Unavailable,
                    false,
                    Some("gh_missing"),
                ),
                GithubProjectsError::Unauthenticated => {
                    (GithubRepositorySearchStatus::Unauthenticated, false, None)
                }
                GithubProjectsError::SearchFailed
                | GithubProjectsError::InvalidTarget
                | GithubProjectsError::TargetExists
                | GithubProjectsError::CloneFailed => {
                    (GithubRepositorySearchStatus::Error, true, None)
                }
            };
            encode(
                GithubRepositorySearchResult {
                    status,
                    repositories: Vec::new(),
                    available,
                    reason,
                    error: Some(error.to_string()),
                },
                ErrorCode::RegistryIo,
            )
        }
    }
}

fn project_github_clone(
    directory: &GithubProjects,
    request: &ProjectGithubCloneRequest,
    progress: &mut dyn FnMut(&str, GithubCloneProgress),
) -> Result<Value, ErrorCode> {
    if request.repo.trim().len() < 3 || request.target_directory.trim().is_empty() {
        return Err(ErrorCode::InvalidMessage);
    }
    let protocol = request.clone_protocol.map(|protocol| match protocol {
        WireCloneProtocol::Https => GithubCloneProtocol::Https,
        WireCloneProtocol::Ssh => GithubCloneProtocol::Ssh,
    });
    let wants_progress = request.progress == Some(true);
    let mut report = |repo: &str, update: GithubCloneProgress| {
        if wants_progress {
            progress(repo, update);
        }
    };
    let outcome = directory.clone_github_project(
        &request.repo,
        protocol,
        &request.target_directory,
        &now_timestamp(),
        &mut report,
    );
    encode(
        ProjectGithubCloneResult {
            repo: outcome.repo,
            checkout_path: outcome.checkout_path,
            project: outcome.project.as_ref().map(project_descriptor),
            error: outcome.error,
        },
        ErrorCode::RegistryIo,
    )
}
