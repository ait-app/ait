//! Worktree request validation and response projection.

/// Client methods implemented by this component; consumed by capability discovery. The host
/// composes the member and turn methods with other components.
///
/// A member of a super workspace is a checkout of another project, so only a whole-Host share
/// reaches the `workspace.member` methods. `workspace.directory.apply` writes to the original
/// directory of a Workspace, which can hold configuration that runs commands on the Host.
pub const METHODS: &[MethodSpec] = &[
    MethodSpec::request("workspace.worktree.list.request").read(GuestTarget::WorktreePaths),
    MethodSpec::request("workspace.worktree.create.request").write(GuestTarget::WorktreeCreate),
    MethodSpec::request("workspace.worktree.archive.request").write(GuestTarget::WorktreeArchive),
    MethodSpec::request("workspace.turn.rewind.request").write(GuestTarget::WorkspaceManage),
    MethodSpec::request("workspace.turn.fork.request").write(GuestTarget::WorkspaceFork),
    MethodSpec::request("workspace.member.add.request").write(GuestTarget::Node),
    MethodSpec::request("workspace.member.remove.request").write(GuestTarget::Node),
    MethodSpec::request("workspace.directory.apply.request").write(GuestTarget::HostOperator),
];

use domain::workspace::worktrees::AppliedDirectory;
use model::methods::{GuestTarget, Method, MethodSpec, split};
use serde::Serialize;
use serde_json::Value;

use crate::support::error::ErrorCode;
use crate::support::time::now_timestamp;
use crate::worktrees::protocol::worktrees::{
    CheckoutError, CheckoutErrorCode, WorkspaceDirectoryApplyRequest,
    WorkspaceDirectoryApplyResult, WorkspaceMemberRequest, WorkspaceResult,
    WorkspaceTurnForkRequest, WorkspaceTurnRewindRequest, WorkspaceTurnRewindResult,
    WorktreeArchiveRequest, WorktreeArchiveResult, WorktreeArchiveScope, WorktreeCreateAction,
    WorktreeCreateRequest, WorktreeCreateResult, WorktreeListEntry, WorktreeListRequest,
    WorktreeListResult,
};
use crate::worktrees::service::worktrees::turns::ForkWorkspace;
use crate::worktrees::service::worktrees::{
    ArchiveScope, ArchiveWorktree, CreateAction, CreateWorktree, CreatedWorkspace,
    WorktreeFailureKind, Worktrees, WorktreesError,
};
use model::rpc::{decode, encode};

/// Completed dispatch plus an optional workspace event sent after the response.
pub(crate) struct Dispatched {
    /// Serialized response.
    pub(crate) value: Value,
    /// Workspace update to publish after the response.
    pub(crate) event: Option<Value>,
    /// Workspace whose setup should be scheduled by the host.
    pub(crate) created_workspace_id: Option<String>,
}

/// Execute a managed worktree request.
///
/// # Errors
/// Rejects invalid parameters, unknown methods, or failed result encoding.
pub(crate) fn execute(
    worktrees: &mut Worktrees,
    method: &Method,
    params: Value,
) -> Result<Dispatched, ErrorCode> {
    let ("workspace", path) = method.split() else {
        return Err(ErrorCode::MethodNotFound);
    };
    match split(path) {
        ("worktree", "list") => list(worktrees, decode(params)?),
        ("worktree", "create") => create(worktrees, decode(params)?),
        ("worktree", "archive") => archive(worktrees, decode(params)?),
        ("directory", "apply") => apply_directory(worktrees, decode(params)?),
        _ => Err(ErrorCode::MethodNotFound),
    }
}

fn list(worktrees: &Worktrees, request: WorktreeListRequest) -> Result<Dispatched, ErrorCode> {
    let Some(cwd) = request.repo_root.or(request.cwd) else {
        return value(WorktreeListResult {
            worktrees: Vec::new(),
            error: Some(CheckoutError {
                code: CheckoutErrorCode::Unknown,
                message: "cwd or repoRoot is required".to_owned(),
            }),
        });
    };
    match worktrees.list(&cwd) {
        Ok(entries) => value(WorktreeListResult {
            worktrees: entries
                .into_iter()
                .map(|entry| WorktreeListEntry {
                    worktree_path: entry.path,
                    created_at: entry.created_at,
                    branch_name: entry.branch_name,
                    head: entry.head,
                })
                .collect(),
            error: None,
        }),
        Err(error) => value(WorktreeListResult {
            worktrees: Vec::new(),
            error: Some(checkout_error(&error)),
        }),
    }
}

fn create(worktrees: &Worktrees, request: WorktreeCreateRequest) -> Result<Dispatched, ErrorCode> {
    let context = request.first_agent_context;
    let input = CreateWorktree {
        linked_work: None,
        workspace_id: None,
        title: None,
        branch_name: None,
        base_branch: None,
        cwd: request.cwd,
        project_id: request.project_id,
        worktree_slug: request.worktree_slug,
        ref_name: request.ref_name,
        action: match request.action.unwrap_or(WorktreeCreateAction::BranchOff) {
            WorktreeCreateAction::BranchOff => CreateAction::BranchOff,
            WorktreeCreateAction::Checkout => CreateAction::Checkout,
        },
        checkout_source: request
            .checkout_source
            .map(domain::workspace::protocol::worktree_source::ChangeRequestCheckoutSource::into_intent)
            .or_else(|| {
                request.github_pr_number.map(|number| {
                    domain::workspace::worktrees::WorktreeChangeRequest {
                        forge: Some("github".to_owned()),
                        number,
                        project_path: None,
                        expected_head_sha: None,
                        expected_base_sha: None,
                    }
                })
            }),
        first_agent_prompt: context.as_ref().and_then(|context| context.prompt.clone()),
        expects_initial_agent: context.is_some(),
        sandbox: None,
    };
    match worktrees.create(&input, &now_timestamp()) {
        Ok(created) => {
            if let Some(context) = context
                && let Some(source) = domain::workspace::naming::first_agent_source(
                    context.prompt.as_deref(),
                    &context.attachments,
                )
            {
                worktrees.name_workspace(created.workspace.workspace_id.clone(), source);
            }
            let descriptor = domain::workspace::protocol::projection::workspace_descriptor(
                &created.workspace,
                Some(&created.project),
            );
            let event = serde_json::json!({
                "kind": "upsert",
                "workspace": descriptor,
            });
            dispatched(
                WorktreeCreateResult {
                    workspace: Some(descriptor),
                    error: None,
                    error_code: None,
                    setup_terminal_id: None,
                    setup_skipped_reason: None,
                },
                Some(event),
                Some(created.workspace.workspace_id),
            )
        }
        Err(error) => dispatched(
            WorktreeCreateResult {
                workspace: None,
                error: Some(error.to_string()),
                error_code: Some(create_error_code(&error).to_owned()),
                setup_terminal_id: None,
                setup_skipped_reason: None,
            },
            None,
            None,
        ),
    }
}

fn archive(
    worktrees: &Worktrees,
    request: WorktreeArchiveRequest,
) -> Result<Dispatched, ErrorCode> {
    let input = archive_input(request);
    match worktrees.archive(&input, &now_timestamp()) {
        Ok(_) => value(WorktreeArchiveResult {
            success: true,
            removed_agents: Some(Vec::new()),
            error: None,
        }),
        Err(error) => value(WorktreeArchiveResult {
            success: false,
            removed_agents: Some(Vec::new()),
            error: Some(checkout_error(&error)),
        }),
    }
}

fn apply_directory(
    worktrees: &Worktrees,
    request: WorkspaceDirectoryApplyRequest,
) -> Result<Dispatched, ErrorCode> {
    let outcome = worktrees.apply_directory(&request.workspace_id, request.force);
    let (applied, error) = match outcome {
        Ok(applied) => (applied, None),
        Err(error) => (AppliedDirectory::default(), Some(error)),
    };
    value(apply_reply(request.workspace_id, applied, error))
}

fn apply_reply(
    workspace_id: String,
    applied: AppliedDirectory,
    error: Option<WorktreesError>,
) -> WorkspaceDirectoryApplyResult {
    WorkspaceDirectoryApplyResult {
        workspace_id,
        written: applied.written,
        deleted: applied.deleted,
        conflicts: applied.conflicts,
        error_code: error.as_ref().map(WorktreesError::code),
        error: error.map(|error| error.to_string()),
    }
}

/// Translate a decoded archive request for the host's resource-close coordination.
#[must_use]
pub fn archive_input(request: WorktreeArchiveRequest) -> ArchiveWorktree {
    ArchiveWorktree {
        worktree_path: request.worktree_path,
        repo_root: request.repo_root,
        worktree_slug: None,
        branch_name: request.branch_name,
        workspace_id: request.workspace_id,
        scope: match request.scope {
            WorktreeArchiveScope::Workspace => ArchiveScope::Workspace,
            WorktreeArchiveScope::Worktree => ArchiveScope::Worktree,
        },
    }
}

/// Decode a request to add a project to a super workspace or remove one from it.
/// # Errors
/// Returns `InvalidMessage` for parameters that do not name a Workspace and a Project.
pub fn member_request(params: Value) -> Result<WorkspaceMemberRequest, ErrorCode> {
    Ok(decode(params)?)
}

/// Decode a request to go back to the files of a turn.
/// # Errors
/// Returns `InvalidMessage` for parameters that do not name a Workspace and a commit.
pub fn rewind_request(params: Value) -> Result<WorkspaceTurnRewindRequest, ErrorCode> {
    Ok(decode(params)?)
}

/// Encode the reply to a rewind: the checkpoint `commit`, or why the files stayed.
/// # Errors
/// Returns `RegistryIo` when the reply cannot be encoded.
pub fn rewind_reply(
    commit: String,
    outcome: Result<(), WorktreesError>,
) -> Result<Value, ErrorCode> {
    let error = outcome.err();
    encode(
        WorkspaceTurnRewindResult {
            commit: error.is_none().then_some(commit),
            error_code: error.as_ref().map(WorktreesError::code),
            error: error.map(|error| error.to_string()),
        },
        ErrorCode::RegistryIo,
    )
}

/// Decode a request for a Workspace with the files of a turn.
/// # Errors
/// Returns `InvalidMessage` for parameters that do not name a Workspace and a commit.
pub fn fork_request(params: Value) -> Result<ForkWorkspace, ErrorCode> {
    let request: WorkspaceTurnForkRequest = decode(params)?;
    Ok(ForkWorkspace {
        source_workspace_id: request.source_workspace_id,
        commit: request.commit,
        branch_name: request.branch_name,
        title: request.title,
    })
}

/// Descriptor of a Workspace that was just created, for [`workspace_reply`].
/// # Errors
/// Returns `RegistryIo` when the descriptor cannot be encoded.
pub fn created_descriptor(created: &CreatedWorkspace) -> Result<Value, ErrorCode> {
    encode(
        domain::workspace::protocol::projection::workspace_descriptor(
            &created.workspace,
            Some(&created.project),
        ),
        ErrorCode::RegistryIo,
    )
}

/// Encode the reply to a request that changed or created one workspace: its descriptor, or why
/// nothing changed.
/// # Errors
/// Returns `RegistryIo` when the reply cannot be encoded.
pub fn workspace_reply(outcome: Result<Value, WorktreesError>) -> Result<Value, ErrorCode> {
    encode(
        match outcome {
            Ok(workspace) => WorkspaceResult {
                workspace: Some(workspace),
                error: None,
                error_code: None,
            },
            Err(error) => WorkspaceResult {
                workspace: None,
                error_code: Some(error.code()),
                error: Some(error.to_string()),
            },
        },
        ErrorCode::RegistryIo,
    )
}

/// Project a categorized worktree failure into its public, safe checkout error.
#[must_use]
pub fn checkout_error(error: &WorktreesError) -> CheckoutError {
    let code = checkout_error_code(error.kind());
    CheckoutError {
        code,
        message: error.to_string(),
    }
}

const fn checkout_error_code(kind: WorktreeFailureKind) -> CheckoutErrorCode {
    match kind {
        WorktreeFailureKind::NotGitRepository => CheckoutErrorCode::NotGitRepo,
        WorktreeFailureKind::NotAllowed => CheckoutErrorCode::NotAllowed,
        WorktreeFailureKind::BranchAlreadyCheckedOut
        | WorktreeFailureKind::MissingCheckoutTarget
        | WorktreeFailureKind::UnknownBranch
        | WorktreeFailureKind::Other => CheckoutErrorCode::Unknown,
    }
}

fn create_error_code(error: &WorktreesError) -> &'static str {
    create_error_code_for_kind(error.kind())
}

const fn create_error_code_for_kind(kind: WorktreeFailureKind) -> &'static str {
    match kind {
        WorktreeFailureKind::BranchAlreadyCheckedOut => "branch_already_checked_out",
        WorktreeFailureKind::MissingCheckoutTarget => "missing_checkout_target",
        WorktreeFailureKind::UnknownBranch => "unknown_branch",
        WorktreeFailureKind::NotGitRepository
        | WorktreeFailureKind::NotAllowed
        | WorktreeFailureKind::Other => "unknown",
    }
}

fn value(value: impl Serialize) -> Result<Dispatched, ErrorCode> {
    dispatched(value, None, None)
}

fn dispatched(
    value: impl Serialize,
    event: Option<Value>,
    created_workspace_id: Option<String>,
) -> Result<Dispatched, ErrorCode> {
    Ok(Dispatched {
        value: encode(value, ErrorCode::RegistryIo)?,
        event,
        created_workspace_id,
    })
}

#[cfg(test)]
mod tests;
