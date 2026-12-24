//! Paseo registry records, translated from workspace-registry.ts at 2c8e8a8.
//! These identities and timestamps intentionally remain strings, including legacy IDs.
//! Rust translation and modifications: see third-party/paseo/NOTICE and LICENSE.
//!
//! In 0.4.0, drop the Paseo naming and compatibility fields such as `is_paseo_owned_worktree`
//! (docs/plans/README.md, compatibility cleanup).

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::workspace::protocol::workspace::serde_fields::{
    positive_integer, present, required_nullable,
};

/// The two persisted project kinds; the wire protocol separately accepts `directory`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PersistedProjectKind {
    /// A Git-backed project.
    Git,
    /// A directory without Git metadata.
    NonGit,
}

/// A workspace's backing directory classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PersistedWorkspaceKind {
    /// An ordinary repository checkout.
    LocalCheckout,
    /// A linked worktree, whether managed or external.
    Worktree,
    /// A non-Git directory.
    Directory,
}

/// Persisted project identity and user metadata, independent of execution history.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedProjectRecord {
    /// Opaque identity; readers also accept historical non-prefixed IDs.
    pub project_id: String,
    /// Registered root spelling; registry comparison does not resolve symlinks.
    pub root_path: String,
    /// Git or non-Git classification.
    pub kind: PersistedProjectKind,
    /// Derived display name, preserved during root reconciliation.
    pub display_name: String,
    /// Optional project grouping key; missing input normalizes to null.
    #[serde(default)]
    pub project_key: Option<String>,
    /// User name override; an empty override still takes precedence.
    #[serde(default)]
    pub custom_name: Option<String>,
    /// Stored custom icon identity.
    #[serde(default)]
    pub custom_icon_revision: Option<String>,
    /// Original creation timestamp string, without schema-level date validation.
    pub created_at: String,
    /// Last update timestamp string.
    pub updated_at: String,
    /// Required nullable archive timestamp.
    #[serde(deserialize_with = "required_nullable")]
    pub archived_at: Option<String>,
}

impl PersistedProjectRecord {
    /// Resolve the user override, falling back to the derived name only for null.
    #[must_use]
    pub fn display_name(&self) -> &str {
        self.custom_name.as_deref().unwrap_or(&self.display_name)
    }

    /// Whether the project is archived; an empty archive timestamp counts as active.
    #[must_use]
    pub fn is_archived(&self) -> bool {
        self.archived_at
            .as_ref()
            .is_some_and(|value| !value.is_empty())
    }
}

/// Provenance that requires an explicit automation trust decision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum UntrustedWorkspaceSource {
    /// A checkout obtained from a change request.
    ChangeRequest {
        /// Forge identifier.
        forge: String,
        /// Positive JavaScript-safe integer.
        #[serde(deserialize_with = "positive_integer")]
        number: u64,
        /// Repository supplying the head branch.
        #[serde(rename = "headRepository")]
        head_repository: String,
    },
}

/// Member checkouts of a super workspace: one Workspace whose directory holds a managed
/// worktree of each of several Git projects.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuperWorkspace {
    /// Member worktrees inside the Workspace directory, in creation order.
    pub members: Vec<SuperWorkspaceMember>,
}

/// One project's managed worktree inside a super workspace directory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuperWorkspaceMember {
    /// The member's own Git project, distinct from the project that owns the Workspace.
    pub project_id: String,
    /// Directory name below the Workspace directory.
    pub name: String,
    /// Member checkout root.
    pub worktree_root: String,
    /// Directory inside the checkout that corresponds to the project root; it differs from
    /// `worktree_root` only for a project registered on a repository subdirectory.
    pub cwd: String,
    /// Main checkout root of the member's repository.
    pub main_repo_root: String,
    /// Branch created for the member.
    pub branch: String,
    /// Branch recorded as the member's base, when one was.
    #[serde(default)]
    pub base_branch: Option<String>,
}

/// Persisted workspace identity and placement; several workspaces can share a project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedWorkspaceRecord {
    /// Opaque workspace identity, distinct from the project identity.
    pub workspace_id: String,
    /// Owning project identity.
    pub project_id: String,
    /// Selected working directory, possibly below the worktree root.
    pub cwd: String,
    /// Backing placement classification.
    pub kind: PersistedWorkspaceKind,
    /// Derived durable name, independent of later branch observations.
    pub display_name: String,
    /// Explicit workspace title override.
    #[serde(default)]
    pub title: Option<String>,
    /// Pending automatic naming; absent for explicit, generated, or legacy titles.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_name: Option<PendingWorkspaceName>,
    /// Git branch identity, independent of the title.
    #[serde(default)]
    pub branch: Option<String>,
    /// Exact backing checkout/worktree root, retained after deletion.
    #[serde(default)]
    pub worktree_root: Option<String>,
    /// Base branch recorded at creation, else the creation-time comparison base; retained on
    /// reconciliation and restore.
    #[serde(default)]
    pub base_branch: Option<String>,
    /// Original Paseo field spelling is retained for serialized compatibility.
    #[serde(default)]
    pub is_paseo_owned_worktree: bool,
    /// Main checkout root for a linked worktree.
    #[serde(default)]
    pub main_repo_root: Option<String>,
    /// Original creation timestamp string.
    pub created_at: String,
    /// Last update timestamp string.
    pub updated_at: String,
    /// Required nullable archive timestamp.
    #[serde(deserialize_with = "required_nullable")]
    pub archived_at: Option<String>,
    /// GitHub work item and follow preferences, absent on legacy records.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github: Option<WorkspaceGithub>,
    /// Change request whose automatic archive was consumed.
    #[serde(default)]
    pub auto_archived_change_request_url: Option<String>,
    /// Pin timestamp, missing input normalizes to null.
    #[serde(default)]
    pub pinned_at: Option<String>,
    /// Omitted and empty labels remain distinguishable; null is invalid.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub labels: Option<Vec<String>>,
    /// Omitted and present provenance remain distinguishable; null is invalid.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub untrusted_source: Option<UntrustedWorkspaceSource>,
    /// Member checkouts when this is a super workspace; absent for every other record, and
    /// null is invalid.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub super_workspace: Option<SuperWorkspace>,
    /// OS-enforced Agent write confinement; absent for every unsandboxed or legacy record.
    /// Stored as the `sandbox` or `readOnly` key (see `sandbox::split`).
    #[serde(flatten, with = "crate::workspace::sandbox::split")]
    pub sandbox: Option<crate::workspace::sandbox::WorkspaceSandbox>,
}

/// Durable eligibility for first-prompt workspace naming, cleared by a manual title edit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingWorkspaceName {
    /// System-created placeholder branch eligible for renaming; directory titles use none.
    pub placeholder_branch: Option<String>,
}

impl PersistedWorkspaceRecord {
    /// Resolve the user title without treating an empty title as absent.
    #[must_use]
    pub fn display_name(&self) -> &str {
        self.title.as_deref().unwrap_or(&self.display_name)
    }

    /// Whether the workspace is archived; an empty archive timestamp counts as active.
    #[must_use]
    pub fn is_archived(&self) -> bool {
        self.archived_at
            .as_ref()
            .is_some_and(|value| !value.is_empty())
    }
}

#[cfg(test)]
mod tests;

/// GitHub work item selected at workspace creation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedWork {
    /// Issue or pull request.
    pub kind: WorkKind,
    /// Repository-local work number.
    pub number: std::num::NonZeroU64,
    /// Original work item title.
    pub title: String,
    /// Canonical GitHub URL when known.
    #[serde(default)]
    pub url: String,
    /// Include a closing reference when opening a pull request.
    #[serde(default)]
    pub fixes: bool,
}

/// Kind of linked GitHub work.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkKind {
    /// An issue.
    Issue,
    /// A pull request.
    Pr,
}

/// Host default or workspace override for pull request activity.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PrFollow {
    /// Ignore updates.
    Off,
    /// Report to the conversation.
    Notify,
    /// Ask the designated idle agent to repair CI.
    Autofix,
}

/// Persistent GitHub state for a managed or local workspace.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkspaceGithub {
    /// Issue or pull request that created this workspace.
    pub linked_work: Option<LinkedWork>,
    /// Absent inherits the host preference.
    pub pr_follow: Option<PrFollow>,
    /// Optional designated recipient within this workspace.
    pub agent_id: Option<String>,
    /// Pending archive deadline in Unix milliseconds.
    pub archive_at: Option<i64>,
    /// Merged pull request awaiting archive.
    pub archive_url: Option<String>,
    /// Bounded notification history to suppress repeat polling events after restarts.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub delivered: Vec<String>,
    /// Accepted automatic repairs by PR URL. Each distinct head consumes one attempt.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub repair_heads: BTreeMap<String, BTreeSet<String>>,
}
