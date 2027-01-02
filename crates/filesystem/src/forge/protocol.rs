//! Wire request and response schemas.
//!
//! Forge search, pull request, timeline, and check-detail payloads.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use domain::workspace::protocol::workspace::{
    CheckStatus, ChecksStatus, Mergeable, ReviewDecision,
};

/// Stable forge availability state copied from Paseo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ForgeAuthState {
    /// The forge CLI is installed and authenticated.
    Authenticated,
    /// The CLI is installed but has no usable credentials.
    Unauthenticated,
    /// The forge CLI is absent.
    CliMissing,
    /// The checkout has no supported forge remote.
    NoRemote,
    /// A non-authentication forge read failed.
    Error,
}

/// Search categories, including Paseo's temporary GitHub aliases.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub(crate) enum ForgeSearchKind {
    /// Forge-neutral issue.
    #[serde(rename = "issue")]
    Issue,
    /// Forge-neutral pull or merge request.
    #[serde(rename = "change_request")]
    ChangeRequest,
    /// Legacy GitHub issue spelling.
    #[serde(rename = "github-issue")]
    GithubIssue,
    /// Legacy GitHub pull request spelling.
    #[serde(rename = "github-pr")]
    GithubPr,
    /// Legacy short pull request spelling.
    #[serde(rename = "pr")]
    Pr,
}

/// Item states a search reaches; absent means open items only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ForgeSearchState {
    /// Open items only.
    Open,
    /// Open, merged and closed items.
    All,
}

/// Forge or compatibility GitHub search request.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ForgeSearchRequest {
    /// Checkout used to resolve the forge and repository.
    pub(crate) cwd: String,
    /// Forge search query.
    pub(crate) query: String,
    /// Optional result limit, from one through fifty.
    pub(crate) limit: Option<usize>,
    /// Optional result categories.
    pub(crate) kinds: Option<Vec<ForgeSearchKind>>,
    /// Optional item states; open items only when absent.
    pub(crate) state: Option<ForgeSearchState>,
}

/// One forge search result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ForgeSearchItem {
    /// `issue`, `change_request`, or the legacy `pr` projection.
    pub(crate) kind: String,
    /// Resolved forge brand.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) forge: Option<String>,
    /// Forge-local issue or change-request number.
    pub(crate) number: u64,
    /// Display title.
    pub(crate) title: String,
    /// Browser URL.
    pub(crate) url: String,
    /// Open forge state.
    pub(crate) state: String,
    /// Optional body.
    pub(crate) body: Option<String>,
    /// Label names.
    pub(crate) labels: Vec<String>,
    /// Full repository path when known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) project_path: Option<String>,
    /// Base branch for change requests.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) base_ref_name: Option<String>,
    /// Head branch for change requests.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) head_ref_name: Option<String>,
    /// Forge timestamp.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) updated_at: Option<String>,
    /// Author login.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) author: Option<String>,
    /// Author avatar image URL.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) author_avatar_url: Option<String>,
    /// Added lines of a change request.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) additions: Option<u64>,
    /// Deleted lines of a change request.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) deletions: Option<u64>,
    /// Changed files of a change request.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) changed_files: Option<u64>,
    /// Whether a change request is a draft.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) is_draft: Option<bool>,
}

/// Neutral forge search response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ForgeSearchResult {
    /// Matching issues and change requests.
    pub(crate) items: Vec<ForgeSearchItem>,
    /// Forge availability when it is known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) auth_state: Option<ForgeAuthState>,
    /// Non-authentication failure text.
    pub(crate) error: Option<String>,
}

/// GitHub compatibility search response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GithubSearchResult {
    /// Matching issues and pull requests.
    pub(crate) items: Vec<ForgeSearchItem>,
    /// Legacy availability flag.
    pub(crate) features_enabled: bool,
    /// Forge availability.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) auth_state: Option<ForgeAuthState>,
    /// Older legacy availability flag.
    pub(crate) github_features_enabled: bool,
    /// Non-authentication failure text.
    pub(crate) error: Option<String>,
}

/// Create a pull request for the current branch.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PullRequestCreateRequest {
    /// Checkout directory.
    pub(crate) cwd: String,
    /// Optional explicit title.
    pub(crate) title: Option<String>,
    /// Optional explicit body.
    pub(crate) body: Option<String>,
    /// Optional base branch or ref.
    pub(crate) base_ref: Option<String>,
}

/// Pull request merge method.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PullRequestMergeMethod {
    /// Create a merge commit.
    Merge,
    /// Squash the pull request.
    Squash,
    /// Rebase the pull request.
    Rebase,
}

/// Merge the pull request associated with the current branch.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PullRequestMergeRequest {
    /// Checkout directory.
    pub(crate) cwd: String,
    /// URL the user saw, absent on clients that merge by checkout alone.
    pub(crate) expected_url: Option<String>,
    /// Requested forge merge method.
    pub(crate) merge_method: PullRequestMergeMethod,
}

/// Read a PR comparison or one head blob.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReviewRequest {
    /// A PR selected by number in the checkout's repository, independent of HEAD.
    pub(crate) pr_number: Option<u64>,
    /// Checkout directory.
    pub(crate) cwd: String,
    /// URL and commit ids are preconditions, never input to repository resolution.
    pub(crate) expected_url: String,
    /// Displayed head.
    pub(crate) head_sha: String,
    /// Displayed base.
    pub(crate) base_sha: String,
    /// Read the head blob instead of the comparison.
    pub(crate) path: Option<String>,
}

/// Retry an Actions workflow or job after revalidating the current pull request.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RerunRequest {
    /// A PR selected by number in the checkout's repository, independent of HEAD.
    pub(crate) pr_number: Option<u64>,
    /// Checkout directory.
    pub(crate) cwd: String,
    /// Displayed pull request.
    pub(crate) expected_url: String,
    /// Displayed commit.
    pub(crate) head_sha: String,
    /// Workflow containing a failed check.
    pub(crate) run_id: u64,
    /// Optional individual job.
    pub(crate) job_id: Option<u64>,
}

/// State change for an open pull request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PullRequestUpdate {
    /// Publish a draft for review.
    Ready,
    /// Close without merging or deleting the branch.
    Close,
}

/// Update the current pull request only if it still matches the displayed URL.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PullRequestUpdateRequest {
    /// Checkout directory.
    pub(crate) cwd: String,
    /// Expected identity, never used to select a repository.
    pub(crate) expected_url: String,
    /// Requested state change.
    pub(crate) action: PullRequestUpdate,
}

/// Enable or disable auto-merge for the current pull request.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PullRequestAutoMergeRequest {
    /// Checkout directory.
    pub(crate) cwd: String,
    /// Desired auto-merge state.
    pub(crate) enabled: bool,
    /// Required when enabling and forbidden when disabling.
    pub(crate) merge_method: Option<PullRequestMergeMethod>,
}

/// A checkout-scoped pull request observation.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PullRequestStatusRequest {
    /// Checkout directory.
    pub(crate) cwd: String,
    /// Initial panel loads may share a recent observation. Existing callers refresh.
    #[serde(default)]
    pub(crate) prefer_cached: bool,
}

/// Pull request timeline request.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PullRequestTimelineRequest {
    /// Checkout directory.
    pub(crate) cwd: String,
    /// Pull request number.
    pub(crate) pr_number: u64,
    /// GitHub repository owner.
    pub(crate) repo_owner: String,
    /// GitHub repository name.
    pub(crate) repo_name: String,
}

/// Detailed check request.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CheckDetailsRequest {
    /// Optional independently routed Actions result, negotiated with github-check-parts-v1.
    pub(crate) part: Option<String>,
    /// Checkout directory.
    pub(crate) cwd: String,
    /// GitHub repository owner.
    pub(crate) repo_owner: Option<String>,
    /// GitHub repository name.
    pub(crate) repo_name: Option<String>,
    /// GitHub check-run identifier.
    pub(crate) check_run_id: Option<u64>,
    /// GitHub Actions workflow-run identifier.
    pub(crate) workflow_run_id: Option<u64>,
    /// Change request number used by other forge families.
    pub(crate) change_request_number: Option<u64>,
}

/// Pull request creation response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct PullRequestCreateResult {
    /// Echoed checkout directory.
    pub(crate) cwd: String,
    /// Browser URL on success.
    pub(crate) url: Option<String>,
    /// Pull request number on success.
    pub(crate) number: Option<u64>,
    /// Inline checkout-shaped error.
    pub(crate) error: Option<crate::git::protocol::CheckoutError>,
}

/// Generic pull request mutation response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct PullRequestMutationResult {
    /// Echoed checkout directory.
    pub(crate) cwd: String,
    /// Whether the operation completed.
    pub(crate) success: bool,
    /// Inline checkout-shaped error.
    pub(crate) error: Option<crate::git::protocol::CheckoutError>,
}

/// Auto-merge mutation response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct PullRequestAutoMergeResult {
    /// Echoed checkout directory.
    pub(crate) cwd: String,
    /// Requested state.
    pub(crate) enabled: bool,
    /// Whether the operation completed.
    pub(crate) success: bool,
    /// Inline checkout-shaped error.
    pub(crate) error: Option<crate::git::protocol::CheckoutError>,
}

/// One normalized CI check.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PullRequestCheck {
    /// Check name.
    pub(crate) name: String,
    /// Normalized lifecycle.
    pub(crate) status: CheckStatus,
    /// Details URL.
    pub(crate) url: Option<String>,
    /// Workflow display name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) workflow: Option<String>,
    /// Formatted run duration.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) duration: Option<String>,
    /// Check-run identifier.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) check_run_id: Option<u64>,
    /// Workflow-run identifier.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) workflow_run_id: Option<u64>,
    /// Open forge-neutral refinements.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) traits: Option<Vec<String>>,
}

/// Current pull request status.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PullRequestStatus {
    /// Resolved forge brand.
    pub(crate) forge: String,
    /// Full forge project path.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) project_path: Option<String>,
    /// Pull request number.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) number: Option<u64>,
    /// Browser URL.
    pub(crate) url: String,
    /// Display title.
    pub(crate) title: String,
    /// Forge state.
    pub(crate) state: String,
    /// Base branch.
    pub(crate) base_ref_name: String,
    /// Head branch.
    pub(crate) head_ref_name: String,
    /// Source commit recorded by this request; absent for older forge adapters.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) head_sha: Option<String>,
    /// Whether the request is merged.
    pub(crate) is_merged: bool,
    /// Whether it is a draft.
    pub(crate) is_draft: bool,
    /// Forge mergeability.
    pub(crate) mergeable: Mergeable,
    /// Normalized checks.
    pub(crate) checks: Vec<PullRequestCheck>,
    /// Aggregate check state.
    pub(crate) checks_status: ChecksStatus,
    /// Review decision.
    pub(crate) review_decision: Option<ReviewDecision>,
    /// Repository owner.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) repo_owner: Option<String>,
    /// Repository name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) repo_name: Option<String>,
    /// Legacy GitHub facts mirror.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) github: Option<Value>,
    /// Open forge-specific facts envelope.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) forge_specific: Option<Value>,
}

/// Current pull request status response.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PullRequestStatusResult {
    /// Echoed checkout directory.
    pub(crate) cwd: String,
    /// Current pull request, or null.
    pub(crate) status: Option<PullRequestStatus>,
    /// Paseo compatibility availability flag.
    pub(crate) github_features_enabled: bool,
    /// Forge availability.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) auth_state: Option<ForgeAuthState>,
    /// Resolved forge brand.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) forge: Option<String>,
    /// Inline checkout-shaped error.
    pub(crate) error: Option<crate::git::protocol::CheckoutError>,
}

/// Pull request timeline review state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TimelineReviewState {
    /// Approved review.
    Approved,
    /// Changes requested.
    ChangesRequested,
    /// General review comment.
    Commented,
}

/// Optional file position for a timeline comment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TimelineCommentLocation {
    /// Repository-relative path.
    pub(crate) path: String,
    /// Ending line.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) line: Option<u64>,
    /// Starting line.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) start_line: Option<u64>,
    /// Forge thread identifier.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) thread_id: Option<String>,
    /// Resolution state.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) is_resolved: Option<bool>,
    /// Whether the location is stale.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) is_outdated: Option<bool>,
}

/// Timeline review or comment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum PullRequestTimelineItem {
    /// Pull request review.
    Review {
        /// Forge node identifier.
        id: String,
        /// Author login.
        author: String,
        /// Author profile URL.
        #[serde(rename = "authorUrl")]
        author_url: Option<String>,
        /// Author avatar URL.
        #[serde(rename = "avatarUrl")]
        avatar_url: Option<String>,
        /// Markdown body.
        body: String,
        /// Unix epoch milliseconds.
        #[serde(rename = "createdAt")]
        created_at: i64,
        /// Browser URL.
        url: String,
        /// Normalized review decision.
        #[serde(rename = "reviewState")]
        review_state: TimelineReviewState,
    },
    /// General or inline comment.
    Comment {
        /// Forge node identifier.
        id: String,
        /// Author login.
        author: String,
        /// Author profile URL.
        #[serde(rename = "authorUrl")]
        author_url: Option<String>,
        /// Author avatar URL.
        #[serde(rename = "avatarUrl")]
        avatar_url: Option<String>,
        /// Markdown body.
        body: String,
        /// Unix epoch milliseconds.
        #[serde(rename = "createdAt")]
        created_at: i64,
        /// Browser URL.
        url: String,
        /// Parent review identifier.
        #[serde(rename = "reviewId", skip_serializing_if = "Option::is_none")]
        review_id: Option<String>,
        /// Thread identifier independent of a file location.
        #[serde(rename = "threadId", skip_serializing_if = "Option::is_none")]
        thread_id: Option<String>,
        /// General-thread resolution state.
        #[serde(rename = "threadIsResolved", skip_serializing_if = "Option::is_none")]
        thread_is_resolved: Option<bool>,
        /// Optional inline position.
        #[serde(skip_serializing_if = "Option::is_none")]
        location: Option<TimelineCommentLocation>,
    },
}

/// Pull request timeline error category.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TimelineErrorKind {
    /// Pull request not found.
    NotFound,
    /// Caller lacks permission.
    Forbidden,
    /// Another failure occurred.
    Unknown,
}

/// Inline timeline error.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct TimelineError {
    /// Stable category.
    pub(crate) kind: TimelineErrorKind,
    /// Local diagnostic.
    pub(crate) message: String,
}

/// Pull request timeline response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PullRequestTimelineResult {
    /// Optional review metadata supplied by the forge.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) summary: Option<Value>,
    /// Echoed checkout directory.
    pub(crate) cwd: String,
    /// Pull request number.
    pub(crate) pr_number: Option<u64>,
    /// Stable timeline items.
    pub(crate) items: Vec<PullRequestTimelineItem>,
    /// Whether a forge page limit truncated the timeline.
    pub(crate) truncated: bool,
    /// Inline timeline error.
    pub(crate) error: Option<TimelineError>,
    /// Paseo compatibility availability flag.
    pub(crate) github_features_enabled: bool,
    /// Forge availability.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) auth_state: Option<ForgeAuthState>,
}

/// Check-run annotation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CheckAnnotation {
    /// Repository-relative path.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) path: Option<String>,
    /// First annotated line.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) start_line: Option<u64>,
    /// Last annotated line.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) end_line: Option<u64>,
    /// Forge annotation severity.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) annotation_level: Option<String>,
    /// Main message.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) message: Option<String>,
    /// Annotation title.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) title: Option<String>,
    /// Additional details.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) raw_details: Option<String>,
}

/// Failed workflow job summary.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CheckFailedJob {
    /// Job identifier.
    pub(crate) job_id: u64,
    /// Job name.
    pub(crate) name: String,
    /// Forge job state.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) status: Option<String>,
    /// Forge conclusion.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) conclusion: Option<String>,
    /// Browser URL.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) url: Option<String>,
    /// Bounded log tail.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) log_tail: Option<String>,
    /// Whether the log was truncated.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) log_truncated: Option<bool>,
}

/// GitHub check output.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct CheckOutput {
    /// Output title.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) title: Option<String>,
    /// Markdown summary.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) summary: Option<String>,
    /// Markdown details.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) text: Option<String>,
}

/// One ordered Actions job step.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct CheckStep {
    /// Step title from the workflow.
    pub(crate) name: String,
    /// Step conclusion, or the current state for an unfinished step.
    pub(crate) status: String,
    /// Elapsed time when reported.
    pub(crate) duration: Option<String>,
}

/// Forge check details. `pipeline` remains an open envelope for non-GitHub adapters.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CheckDetails {
    /// Selected job output when it isn't already attached to a failed job.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) log_tail: Option<String>,
    /// Whether earlier lines of the selected job output were omitted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) log_truncated: Option<bool>,
    /// Steps of this job when the forge supplies them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) steps: Vec<CheckStep>,
    /// Check-run identifier.
    pub(crate) check_run_id: u64,
    /// Workflow-run identifier.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) workflow_run_id: Option<u64>,
    /// Check name.
    pub(crate) name: String,
    /// Forge state.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) status: Option<String>,
    /// Forge conclusion.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) conclusion: Option<String>,
    /// Browser URL.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) url: Option<String>,
    /// Additional details URL.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) details_url: Option<String>,
    /// Check output.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) output: Option<CheckOutput>,
    /// Check annotations.
    pub(crate) annotations: Vec<CheckAnnotation>,
    /// Failed jobs in the workflow.
    pub(crate) failed_jobs: Vec<CheckFailedJob>,
    /// Whether annotations, jobs, or logs were truncated.
    pub(crate) truncated: bool,
    /// Structured pipeline for pipeline-oriented forges.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) pipeline: Option<Value>,
}

/// Check-details response.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct CheckDetailsResult {
    /// Echoed checkout directory.
    pub(crate) cwd: String,
    /// Whether the read completed.
    pub(crate) success: bool,
    /// Details on success.
    pub(crate) details: Option<CheckDetails>,
    /// Inline checkout-shaped error.
    pub(crate) error: Option<crate::git::protocol::CheckoutError>,
}

#[cfg(test)]
mod tests;
