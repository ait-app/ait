use serde::{Deserialize, Serialize};

use super::serde_fields::required_nullable;

/// Checkout placement for a non-Git directory, an external checkout or a managed worktree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", try_from = "CheckoutInput")]
pub struct ProjectCheckoutLitePayload {
    /// Selected directory, which can be below the checkout root.
    pub cwd: String,
    /// Whether Git metadata was observed.
    pub is_git: bool,
    /// Current branch; null for a non-Git directory or detached HEAD.
    pub current_branch: Option<String>,
    /// Observed remote URL, if any.
    pub remote_url: Option<String>,
    /// Explicit Git root, null for non-Git directories.
    pub worktree_root: Option<String>,
    /// Ait manages this worktree and knows its main repository root.
    pub is_managed_worktree: bool,
    /// Main repository root, null when unavailable.
    pub main_repo_root: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckoutInput {
    cwd: String,
    is_git: bool,
    #[serde(deserialize_with = "required_nullable")]
    current_branch: Option<String>,
    #[serde(deserialize_with = "required_nullable")]
    remote_url: Option<String>,
    #[serde(deserialize_with = "required_nullable")]
    worktree_root: Option<String>,
    is_managed_worktree: bool,
    #[serde(deserialize_with = "required_nullable")]
    main_repo_root: Option<String>,
}

impl TryFrom<CheckoutInput> for ProjectCheckoutLitePayload {
    type Error = &'static str;

    fn try_from(input: CheckoutInput) -> Result<Self, Self::Error> {
        if input.is_git {
            if input.worktree_root.is_none()
                || (input.is_managed_worktree && input.main_repo_root.is_none())
            {
                return Err("invalid Git checkout placement");
            }
        } else if input.current_branch.is_some()
            || input.remote_url.is_some()
            || input.is_managed_worktree
            || input.worktree_root.is_some()
            || input.main_repo_root.is_some()
        {
            return Err("invalid non-Git checkout placement");
        }
        Ok(Self {
            cwd: input.cwd,
            is_git: input.is_git,
            current_branch: input.current_branch,
            remote_url: input.remote_url,
            worktree_root: input.worktree_root,
            is_managed_worktree: input.is_managed_worktree,
            main_repo_root: input.main_repo_root,
        })
    }
}
