//! Project, checkout and workspace descriptors exchanged with clients.
//! Adapted from workspace schemas at 2c8e8a8. See third-party/paseo/NOTICE and LICENSE.

use serde::{Deserialize, Serialize};
use serde_json::Number;

mod checkout;
pub(crate) mod serde_fields;
pub use checkout::ProjectCheckoutLitePayload;
use serde_fields::{optional_positive_integer, present, required_nullable};

use crate::workspace::activity::WorkspaceStateBucket;
use crate::workspace::records::{PersistedProjectKind, PersistedWorkspaceKind};

/// How a project command is run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum WorkspaceScriptType {
    Script,
    Service,
}

/// Whether the command has a running process.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum WorkspaceScriptLifecycle {
    Running,
    Stopped,
}

/// Most recent result of a service health check.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum WorkspaceScriptHealth {
    Healthy,
    Unhealthy,
}

/// Outcome of an individual forge check.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckStatus {
    /// The check passed.
    Success,
    /// The check failed.
    Failure,
    /// The check has not finished.
    Pending,
    /// The check was skipped.
    Skipped,
    /// The check was cancelled.
    Cancelled,
}

/// Overall result of the checks for a change request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChecksStatus {
    /// No checks are reported.
    None,
    /// At least one check is outstanding.
    Pending,
    /// Required checks passed.
    Success,
    /// A check failed.
    Failure,
}

/// Current review decision reported by the forge.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewDecision {
    /// Reviewers approved the change.
    Approved,
    /// Reviewers requested changes.
    ChangesRequested,
    /// The change is awaiting review.
    Pending,
}

/// Whether the forge can merge the change without conflicts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Mergeable {
    /// The change has no conflicts.
    Mergeable,
    /// Conflicts must be resolved first.
    Conflicting,
    /// The forge has no conclusive result.
    Unknown,
}

fn service_type() -> WorkspaceScriptType {
    WorkspaceScriptType::Service
}

/// Project metadata visible in the directory.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceProjectDescriptorPayload {
    /// Host-local project identity.
    pub project_id: String,
    /// Project grouping key shared across checkouts.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) project_key: Option<String>,
    /// Resolved display name, including any user override.
    pub(crate) project_display_name: String,
    /// User override before falling back to the derived display name.
    pub(crate) project_custom_name: Option<String>,
    /// Revision of the user-selected icon.
    pub(crate) project_custom_icon_revision: Option<String>,
    /// Revision used to invalidate cached project icons.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) project_icon_revision: Option<String>,
    /// Registered root of the owning project.
    pub(crate) project_root_path: String,
    /// Whether the project is backed by Git.
    pub(crate) project_kind: PersistedProjectKind,
    /// Directory sequence of this projection.
    #[serde(
        default,
        deserialize_with = "optional_positive_integer",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) sync_seq: Option<u64>,
}

/// Project and checkout containing an Agent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPlacementPayload {
    /// Project grouping key shared across checkouts.
    pub project_key: String,
    /// Display name of the containing project.
    pub project_name: String,
    /// Name of the workspace when the Agent belongs to one.
    pub workspace_name: Option<String>,
    /// Selected directory and its Git placement.
    pub checkout: ProjectCheckoutLitePayload,
}

/// Workspace script state retained by the current Ait wire protocol.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceScriptPayload {
    script_name: String,
    #[serde(rename = "type", default = "service_type")]
    script_type: WorkspaceScriptType,
    hostname: String,
    #[serde(deserialize_with = "serde_fields::nullable_positive_integer")]
    port: Option<u64>,
    lifecycle: WorkspaceScriptLifecycle,
    #[serde(deserialize_with = "required_nullable")]
    health: Option<WorkspaceScriptHealth>,
    #[serde(default)]
    exit_code: Option<Number>,
    #[serde(default)]
    terminal_id: Option<String>,
}

/// Commit counts relative to a comparison ref.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AheadBehind {
    /// Commits unique to the current branch.
    pub ahead: Number,
    /// Commits unique to the comparison ref.
    pub behind: Number,
}

/// Latest Git observations for the workspace directory.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceGitRuntimePayload {
    /// Checked-out branch, if attached.
    pub current_branch: Option<String>,
    /// Configured repository remote.
    pub remote_url: Option<String>,
    /// Whether Ait manages the linked worktree, when known.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub is_managed_worktree: Option<bool>,
    /// Whether the working tree has local changes.
    pub is_dirty: Option<bool>,
    /// Divergence from the comparison branch.
    pub ahead_behind: Option<AheadBehind>,
    /// Local commits missing from the remote branch.
    pub ahead_of_origin: Option<Number>,
    /// Remote commits missing from the local branch.
    pub behind_of_origin: Option<Number>,
}

/// One check reported by the forge.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCheck {
    /// Name reported by the forge.
    pub name: String,
    /// Current result of the check.
    pub status: CheckStatus,
    /// Link to the check details.
    #[serde(deserialize_with = "required_nullable")]
    pub url: Option<String>,
    /// Workflow that produced this check.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub workflow: Option<String>,
    /// Duration as displayed by the forge.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub duration: Option<String>,
    /// Additional forge-provided check attributes.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub traits: Option<Vec<String>>,
}

/// Change request associated with the current branch.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePullRequest {
    /// Forge-local change request number.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub number: Option<Number>,
    /// Link to the change request.
    pub url: String,
    /// Change request title.
    pub title: String,
    /// Current state reported by the forge.
    pub state: String,
    /// Target branch.
    pub base_ref_name: String,
    /// Source branch.
    pub head_ref_name: String,
    /// Whether the forge has merged the change.
    pub is_merged: bool,
    /// Whether the author marked this change as a draft.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub is_draft: Option<bool>,
    /// Conflict assessment, when the forge supplies one.
    #[serde(
        default,
        deserialize_with = "serde_fields::mergeable",
        skip_serializing_if = "Option::is_none"
    )]
    pub mergeable: Option<Mergeable>,
    /// Individual check results.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub checks: Option<Vec<WorkspaceCheck>>,
    /// Aggregate result for the reported checks.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub checks_status: Option<ChecksStatus>,
    /// Current review outcome.
    pub review_decision: Option<ReviewDecision>,
    /// Repository owner or organization.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub repo_owner: Option<String>,
    /// Repository name within its owner.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub repo_name: Option<String>,
    /// GitHub-specific details for clients that use them.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub github: Option<serde_json::Value>,
}

/// Public failure message for a workspace refresh.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRuntimeError {
    /// Displayable explanation of the failure.
    pub message: String,
}

/// Forge state from the most recent workspace refresh.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceGitHubRuntimePayload {
    /// Whether forge integration is enabled for this repository.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub features_enabled: Option<bool>,
    /// Change request for the selected branch, if any.
    pub pull_request: Option<WorkspacePullRequest>,
    /// Failure of the most recent refresh.
    pub error: Option<WorkspaceRuntimeError>,
    /// Time of the last refresh.
    pub refreshed_at: Option<String>,
}

/// Line counts for the current diff.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffStat {
    /// Lines added.
    pub additions: Number,
    /// Lines deleted.
    pub deletions: Number,
}

/// Member checkouts of a super workspace, as clients see them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuperWorkspacePayload {
    /// Member worktrees inside the Workspace directory, in creation order.
    pub members: Vec<SuperWorkspaceMemberPayload>,
}

/// One project's worktree inside a super workspace directory, as clients see it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuperWorkspaceMemberPayload {
    /// The member's own Git project on this host.
    pub project_id: String,
    /// Directory name below the Workspace directory.
    pub name: String,
    /// Absolute member checkout root.
    pub worktree_root: String,
    /// Branch created for the member.
    pub branch: String,
}

/// Origin of an isolated copy of a directory outside Git, as clients see it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IsolatedDirectoryPayload {
    /// Directory that was copied and that takes the changes back.
    pub source_directory: String,
}

/// Workspace identity, placement, activity and optional runtime observations.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDescriptorPayload {
    /// Linked work and follow preferences for this workspace.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github: Option<crate::workspace::records::WorkspaceGithub>,
    /// Stable workspace identity on this host.
    pub id: String,
    /// Host-local project identity.
    pub project_id: String,
    /// Resolved display name, including any user override.
    pub(crate) project_display_name: String,
    /// User override before falling back to the derived display name.
    pub(crate) project_custom_name: Option<String>,
    /// Revision of the user-selected icon.
    pub(crate) project_custom_icon_revision: Option<String>,
    /// Registered root of the owning project.
    pub(crate) project_root_path: String,
    /// Selected directory, which may be below the checkout root.
    pub workspace_directory: String,
    /// Basename of the managed worktree root.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub worktree_slug: Option<String>,
    /// Branch name recorded when this worktree was created.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_branch: Option<String>,
    /// Whether the project is backed by Git.
    pub(crate) project_kind: PersistedProjectKind,
    /// Backing directory classification, independent of ownership.
    pub(crate) workspace_kind: PersistedWorkspaceKind,
    /// Member checkouts, present only on a super workspace.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub super_workspace: Option<SuperWorkspacePayload>,
    /// Original directory, present only on an isolated copy of a directory outside Git.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub isolated_directory: Option<IsolatedDirectoryPayload>,
    /// OS-enforced Agent write confinement, when enabled: the `sandbox` or `readOnly` key
    /// (see `sandbox::split`).
    #[serde(flatten, with = "crate::workspace::sandbox::split")]
    pub sandbox: Option<crate::workspace::sandbox::WorkspaceSandbox>,
    /// Resolved workspace display name.
    pub name: String,
    /// User-selected workspace name, if any.
    pub(crate) title: Option<String>,
    /// Time the user pinned this workspace.
    pub(crate) pinned_at: Option<String>,
    /// User-assigned workspace labels.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) labels: Option<Vec<String>>,
    /// Time the archive operation began.
    #[serde(default)]
    pub(crate) archiving_at: Option<String>,
    /// Activity bucket used in the directory.
    pub status: WorkspaceStateBucket,
    /// Time the workspace entered its current activity bucket.
    #[serde(default)]
    pub status_entered_at: Option<String>,
    /// Most recent workspace activity.
    #[serde(deserialize_with = "required_nullable")]
    pub activity_at: Option<String>,
    /// Line changes if a diff has been observed.
    pub diff_stat: Option<DiffStat>,
    /// State of the configured project commands.
    #[serde(default)]
    pub(crate) scripts: Vec<WorkspaceScriptPayload>,
    /// Git observations for the selected directory.
    pub git_runtime: Option<WorkspaceGitRuntimePayload>,
    /// Forge observations for the current branch.
    pub github_runtime: Option<WorkspaceGitHubRuntimePayload>,
    /// Forge providing this workspace's change request data.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub forge: Option<String>,
    /// Placement when a client associates the descriptor with an Agent.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) project: Option<ProjectPlacementPayload>,
    /// Directory sequence of this projection.
    #[serde(
        default,
        deserialize_with = "optional_positive_integer",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) sync_seq: Option<u64>,
}

#[cfg(test)]
mod tests;
