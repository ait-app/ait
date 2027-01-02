//! Worktree creation, listing and archive payloads.

use domain::workspace::protocol::workspace::WorkspaceDescriptorPayload;
use domain::workspace::protocol::worktree_source::ChangeRequestCheckoutSource;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

/// List server-managed worktrees for one repository.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorktreeListRequest {
    /// Any directory inside the repository.
    #[serde(default)]
    pub(crate) cwd: Option<String>,
    /// Compatibility spelling that takes precedence over `cwd`.
    #[serde(default)]
    pub(crate) repo_root: Option<String>,
}

/// One server-managed linked checkout.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorktreeListEntry {
    /// Absolute linked checkout root.
    pub(crate) worktree_path: String,
    /// Filesystem creation time, or the Unix epoch when it cannot be read.
    pub(crate) created_at: String,
    /// Checked-out local branch; detached worktrees serialize null.
    pub(crate) branch_name: Option<String>,
    /// Checked-out commit object name.
    pub(crate) head: Option<String>,
}

/// Error shared by checkout and worktree RPCs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CheckoutError {
    /// Stable error category.
    pub(crate) code: CheckoutErrorCode,
    /// Safe diagnostic message.
    pub(crate) message: String,
}

/// Checkout error categories.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub(crate) enum CheckoutErrorCode {
    /// The selected path does not belong to a Git repository.
    NotGitRepo,
    /// The target is outside the server-owned worktree root.
    NotAllowed,
    /// Another Git, filesystem, or registry error occurred.
    Unknown,
}

/// Worktree list outcome.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct WorktreeListResult {
    /// Managed worktrees, in Git's worktree-list order.
    pub(crate) worktrees: Vec<WorktreeListEntry>,
    /// Inline checkout error.
    pub(crate) error: Option<CheckoutError>,
}

/// Archive granularity.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum WorktreeArchiveScope {
    /// Archive one workspace record and delete the worktree after its last active reference.
    #[default]
    Workspace,
    /// Archive every active workspace in the worktree and then delete it.
    Worktree,
}

/// Archive a workspace record or a complete server-owned worktree.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeArchiveRequest {
    /// Exact worktree or descendant workspace directory.
    #[serde(default)]
    pub(crate) worktree_path: Option<String>,
    /// Main repository root used with `branchName`.
    #[serde(default)]
    pub(crate) repo_root: Option<String>,
    /// Branch used to find a managed worktree.
    #[serde(default)]
    pub(crate) branch_name: Option<String>,
    /// Exact workspace record to archive.
    #[serde(default)]
    pub(crate) workspace_id: Option<String>,
    /// Archive granularity. The default targets only one workspace.
    #[serde(default)]
    pub(crate) scope: WorktreeArchiveScope,
}

/// Worktree archive outcome.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorktreeArchiveResult {
    /// Whether the requested archive operation completed.
    pub(crate) success: bool,
    /// Agent identities removed during archive.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) removed_agents: Option<Vec<String>>,
    /// Inline checkout error.
    pub(crate) error: Option<CheckoutError>,
}

/// Worktree creation action.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum WorktreeCreateAction {
    /// Create a new branch from a base ref.
    BranchOff,
    /// Check out an existing branch.
    Checkout,
}

/// Prompt context used by the first Agent after worktree creation.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub(crate) struct FirstAgentContext {
    /// Optional initial prompt.
    #[serde(default)]
    pub prompt: Option<String>,
    /// Supported attachments from the initial prompt.
    #[serde(default, deserialize_with = "attachments")]
    pub attachments: Vec<Value>,
}

/// Create and register one server-owned linked worktree.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorktreeCreateRequest {
    /// Source checkout directory, possibly below its Git root.
    pub(crate) cwd: String,
    /// Optional active project record to own the workspace.
    #[serde(default)]
    pub(crate) project_id: Option<String>,
    /// Optional user-facing worktree directory seed.
    #[serde(default)]
    pub(crate) worktree_slug: Option<String>,
    /// Current first-Agent prompt context.
    #[serde(default)]
    pub(crate) first_agent_context: Option<FirstAgentContext>,
    /// Base ref for branch-off, or target branch for checkout.
    #[serde(default)]
    pub(crate) ref_name: Option<String>,
    /// Creation action; omission defaults to branch-off.
    #[serde(default)]
    pub(crate) action: Option<WorktreeCreateAction>,
    /// Forge-neutral change-request checkout source.
    #[serde(default)]
    pub(crate) checkout_source: Option<ChangeRequestCheckoutSource>,
    /// Legacy GitHub pull-request number.
    #[serde(default, deserialize_with = "optional_positive_u64")]
    pub(crate) github_pr_number: Option<u64>,
}

/// Worktree creation outcome.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorktreeCreateResult {
    /// Newly registered workspace descriptor.
    pub(crate) workspace: Option<WorkspaceDescriptorPayload>,
    /// Inline error text.
    pub(crate) error: Option<String>,
    /// Stable worktree-specific error code.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) error_code: Option<String>,
    /// Terminal associated with setup, when available.
    pub(crate) setup_terminal_id: Option<String>,
    /// Reason automation was intentionally skipped.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) setup_skipped_reason: Option<String>,
}

/// Add a project to a super workspace, or remove one from it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceMemberRequest {
    /// Super workspace to change.
    pub workspace_id: String,
    /// Project to add, or whose member to remove.
    pub project_id: String,
}

/// Replace the files of a Workspace with those a turn left behind.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTurnRewindRequest {
    /// Workspace whose checkout to change.
    pub workspace_id: String,
    /// Checkpoint commit of the turn, as its Timeline entry names it.
    pub commit: String,
}

/// Outcome of a rewind.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceTurnRewindResult {
    /// Checkpoint the files now are at; null after a failure.
    pub(crate) commit: Option<String>,
    /// Inline error text.
    pub(crate) error: Option<String>,
    /// Stable error category, present with `error`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) error_code: Option<&'static str>,
}

/// Create a Workspace with the files a turn of another one left behind.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceTurnForkRequest {
    /// Workspace that ran the turn.
    pub(crate) source_workspace_id: String,
    /// Checkpoint commit of the turn, as its Timeline entry names it.
    pub(crate) commit: String,
    /// New branch name; derived from the source's branch when absent.
    #[serde(default)]
    pub(crate) branch_name: Option<String>,
    /// Title of the new Workspace.
    #[serde(default)]
    pub(crate) title: Option<String>,
}

/// Outcome of a request that changed or created one workspace.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceResult {
    /// Workspace descriptor; null after a failure.
    pub(crate) workspace: Option<Value>,
    /// Inline error text.
    pub(crate) error: Option<String>,
    /// Stable error category, present with `error`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) error_code: Option<&'static str>,
}

/// Write the changes of an isolated directory to its original directory.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceDirectoryApplyRequest {
    /// Workspace on the isolated directory.
    pub(crate) workspace_id: String,
    /// Overwrite files that also changed in the original directory.
    #[serde(default)]
    pub(crate) force: bool,
}

/// Outcome of writing an isolated directory's changes back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceDirectoryApplyResult {
    /// Echoed Workspace identity.
    pub(crate) workspace_id: String,
    /// Files written to the original directory.
    pub(crate) written: usize,
    /// Files deleted from the original directory.
    pub(crate) deleted: usize,
    /// Paths relative to the original directory that changed on both sides; when there are any,
    /// nothing was written.
    pub(crate) conflicts: Vec<String>,
    /// Inline error text.
    pub(crate) error: Option<String>,
    /// Stable error category, present with `error`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) error_code: Option<&'static str>,
}

fn optional_positive_u64<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<u64>, D::Error> {
    Option::<u64>::deserialize(deserializer)?.map_or(Ok(None), |number| {
        if number == 0 || number > 9_007_199_254_740_991 {
            Err(serde::de::Error::custom("expected a positive integer"))
        } else {
            Ok(Some(number))
        }
    })
}

fn attachments<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<Value>, D::Error> {
    let Value::Array(items) = Value::deserialize(deserializer)? else {
        return Ok(Vec::new());
    };
    Ok(items.into_iter().filter(valid_attachment).collect())
}

fn valid_attachment(value: &Value) -> bool {
    let Some(object) = value.as_object() else {
        return false;
    };
    let Some(kind) = object.get("type").and_then(Value::as_str) else {
        return false;
    };
    match kind {
        "forge_change_request" => {
            literal(object, "mimeType", "application/paseo-forge-change-request")
                && positive(object, "number")
                && strings(object, &["title", "url"])
        }
        "forge_issue" => {
            literal(object, "mimeType", "application/paseo-forge-issue")
                && positive(object, "number")
                && strings(object, &["title", "url"])
        }
        "github_pr" => {
            literal(object, "mimeType", "application/github-pr")
                && positive(object, "number")
                && strings(object, &["title", "url"])
        }
        "github_issue" => {
            literal(object, "mimeType", "application/github-issue")
                && positive(object, "number")
                && strings(object, &["title", "url"])
        }
        "text" => literal(object, "mimeType", "text/plain") && strings(object, &["text"]),
        "review" => {
            literal(object, "mimeType", "application/paseo-review")
                && strings(object, &["cwd", "mode"])
                && matches!(
                    object.get("mode").and_then(Value::as_str),
                    Some("uncommitted" | "base" | "all")
                )
                && object.get("comments").is_some_and(Value::is_array)
        }
        "uploaded_file" => {
            strings(object, &["id", "fileName", "mimeType", "path"])
                && object.get("size").and_then(Value::as_u64).is_some()
        }
        _ => false,
    }
}

fn literal(object: &serde_json::Map<String, Value>, key: &str, expected: &str) -> bool {
    object.get(key).and_then(Value::as_str) == Some(expected)
}

fn strings(object: &serde_json::Map<String, Value>, keys: &[&str]) -> bool {
    keys.iter()
        .all(|key| object.get(*key).is_some_and(Value::is_string))
}

fn positive(object: &serde_json::Map<String, Value>, key: &str) -> bool {
    object
        .get(key)
        .and_then(Value::as_u64)
        .is_some_and(|value| value > 0)
}

#[cfg(test)]
mod tests;
