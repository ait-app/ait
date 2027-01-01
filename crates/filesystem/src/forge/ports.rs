//! Blocking adapter boundaries.
//!
//! Blocking forge adapter contract.

use domain::workspace::protocol::workspace::{
    CheckStatus, ChecksStatus, Mergeable, ReviewDecision,
};
use serde_json::Value;

/// Forge failure category.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ForgeFailureKind {
    /// Directory is outside a Git repository.
    NotGitRepository,
    /// Input or path is not allowed.
    NotAllowed,
    /// Pull request has merge conflicts.
    MergeConflict,
    /// Required forge CLI is absent.
    CliMissing,
    /// Forge CLI is not authenticated.
    Unauthenticated,
    /// No supported forge remote is configured.
    NoRemote,
    /// Forge object was not found.
    NotFound,
    /// Forge denied access.
    Forbidden,
    /// Request parameters are invalid.
    Invalid,
    /// Command, network, parsing, or another forge failure.
    Unknown,
}

/// Forge adapter failure with a local diagnostic.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct ForgeRuntimeError {
    /// Resolved forge when the failure happened after platform detection.
    pub(crate) forge: Option<String>,
    /// Stable failure category.
    pub(crate) kind: ForgeFailureKind,
    /// Human-readable diagnostic.
    pub(crate) message: String,
}

impl ForgeRuntimeError {
    /// Whether the forge has no such object, such as a pull request number it does not know.
    #[must_use]
    pub fn is_not_found(&self) -> bool {
        self.kind == ForgeFailureKind::NotFound
    }

    /// Whether the host cannot use a forge here at all: the CLI is missing or signed out, or
    /// the directory is not a Git checkout with a supported remote.
    #[must_use]
    pub fn is_unavailable(&self) -> bool {
        matches!(
            self.kind,
            ForgeFailureKind::CliMissing
                | ForgeFailureKind::Unauthenticated
                | ForgeFailureKind::NoRemote
                | ForgeFailureKind::NotGitRepository
                | ForgeFailureKind::NotAllowed
        )
    }
}

/// Forge availability state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ForgeAuthState {
    /// CLI is available and authenticated.
    Authenticated,
    /// CLI has no usable credentials.
    Unauthenticated,
    /// CLI executable is absent.
    CliMissing,
    /// Checkout has no supported forge remote.
    NoRemote,
    /// A non-authentication forge read failed.
    Error,
}

/// Normalized forge search category.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForgeSearchKind {
    /// Issue.
    Issue,
    /// Pull or merge request.
    ChangeRequest,
}

/// Which item states a forge search reaches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForgeSearchStates {
    /// Open items only: what a picker of things to work on offers.
    Open,
    /// Every state, for looking up one known item that may be merged or closed.
    All,
}

/// One forge search item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ForgeSearchItem {
    /// Result category.
    pub(crate) kind: ForgeSearchKind,
    /// Forge brand when resolved.
    pub(crate) forge: Option<String>,
    /// Forge-local number.
    pub(crate) number: u64,
    /// Title.
    pub(crate) title: String,
    /// Browser URL.
    pub(crate) url: String,
    /// Open forge state.
    pub(crate) state: String,
    /// Body.
    pub(crate) body: Option<String>,
    /// Label names.
    pub(crate) labels: Vec<String>,
    /// Full project path.
    pub(crate) project_path: Option<String>,
    /// Base branch for change requests.
    pub(crate) base_ref_name: Option<String>,
    /// Head branch for change requests.
    pub(crate) head_ref_name: Option<String>,
    /// Forge timestamp.
    pub(crate) updated_at: Option<String>,
    /// Author login.
    pub(crate) author: Option<String>,
    /// Author avatar image URL.
    pub(crate) author_avatar_url: Option<String>,
    /// Diff size for change requests whose forge lists it.
    pub(crate) diff_stat: Option<ChangeRequestDiffStat>,
    /// Whether a change request is a draft, when its forge lists it. Always unset for issues.
    pub(crate) is_draft: Option<bool>,
}

/// Size of a change request's diff as its forge reports it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ChangeRequestDiffStat {
    /// Added lines.
    pub(crate) additions: u64,
    /// Deleted lines.
    pub(crate) deletions: u64,
    /// Changed files.
    pub(crate) changed_files: u64,
}

/// Forge search outcome, including unavailable results that are not request failures.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForgeSearch {
    /// Search results.
    pub(crate) items: Vec<ForgeSearchItem>,
    /// Availability state.
    pub(crate) auth_state: ForgeAuthState,
}

/// Pull request merge method.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PullRequestMergeMethod {
    /// Merge commit.
    Merge,
    /// Squash merge.
    Squash,
    /// Rebase merge.
    Rebase,
}

/// A change to the current pull request, resolved again before writing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PullRequestAction {
    /// Publish a draft for review.
    Ready,
    /// Close without merging.
    Close,
    /// Merge using the specified strategy.
    Merge(PullRequestMergeMethod),
}

/// Created pull request identity.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PullRequestCreated {
    /// Browser URL.
    pub(crate) url: String,
    /// Pull request number.
    pub(crate) number: u64,
}

/// One normalized pull request check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PullRequestCheck {
    /// Check name.
    pub(crate) name: String,
    /// Normalized lifecycle.
    pub(crate) status: CheckStatus,
    /// Details URL.
    pub(crate) url: Option<String>,
    /// Workflow display name.
    pub(crate) workflow: Option<String>,
    /// Formatted duration.
    pub(crate) duration: Option<String>,
    /// Check-run identifier.
    pub(crate) check_run_id: Option<u64>,
    /// Workflow-run identifier.
    pub(crate) workflow_run_id: Option<u64>,
    /// Open refinements.
    pub(crate) traits: Option<Vec<String>>,
}

/// Current pull request status.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct PullRequestStatus {
    /// Forge brand.
    pub(crate) forge: String,
    /// Full project path.
    pub(crate) project_path: Option<String>,
    /// Pull request number.
    pub(crate) number: Option<u64>,
    /// Browser URL.
    pub(crate) url: String,
    /// Title.
    pub(crate) title: String,
    /// Forge state.
    pub(crate) state: String,
    /// Base branch.
    pub(crate) base_ref_name: String,
    /// Head branch.
    pub(crate) head_ref_name: String,
    /// Source commit recorded by this pull request, including after closure.
    pub(crate) head_sha: Option<String>,
    /// Merged state.
    pub(crate) is_merged: bool,
    /// Draft state.
    pub(crate) is_draft: bool,
    /// Mergeability.
    pub(crate) mergeable: Mergeable,
    /// Checks.
    pub(crate) checks: Vec<PullRequestCheck>,
    /// Aggregate check state.
    pub(crate) checks_status: ChecksStatus,
    /// Review decision.
    pub(crate) review_decision: Option<ReviewDecision>,
    /// Repository owner.
    pub(crate) repo_owner: Option<String>,
    /// Repository name.
    pub(crate) repo_name: Option<String>,
    /// Legacy GitHub facts mirror.
    pub(crate) github: Option<Value>,
    /// Forge-specific facts.
    pub(crate) forge_specific: Option<Value>,
}

/// Current pull request read, including forge availability.
#[derive(Debug, Clone, PartialEq)]
pub struct PullRequestStatusRead {
    /// Current pull request, or none.
    pub(crate) status: Option<PullRequestStatus>,
    /// Availability state.
    pub(crate) auth_state: ForgeAuthState,
    /// Resolved forge brand.
    pub(crate) forge: Option<String>,
}

/// Timeline review state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TimelineReviewState {
    /// Approved review.
    Approved,
    /// Changes requested.
    ChangesRequested,
    /// General review comment.
    Commented,
}

/// Optional inline comment location.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TimelineCommentLocation {
    /// Repository-relative path.
    pub(crate) path: String,
    /// Ending line.
    pub(crate) line: Option<u64>,
    /// Starting line.
    pub(crate) start_line: Option<u64>,
    /// Thread identifier.
    pub(crate) thread_id: Option<String>,
    /// Resolution state.
    pub(crate) is_resolved: Option<bool>,
    /// Outdated state.
    pub(crate) is_outdated: Option<bool>,
}

/// Pull request review or comment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PullRequestTimelineItem {
    /// Review.
    Review {
        /// Node identifier.
        id: String,
        /// Author login.
        author: String,
        /// Author profile URL.
        author_url: Option<String>,
        /// Author avatar URL.
        avatar_url: Option<String>,
        /// Markdown body.
        body: String,
        /// Unix epoch milliseconds.
        created_at: i64,
        /// Browser URL.
        url: String,
        /// Review decision.
        review_state: TimelineReviewState,
    },
    /// Comment.
    Comment {
        /// Node identifier.
        id: String,
        /// Author login.
        author: String,
        /// Author profile URL.
        author_url: Option<String>,
        /// Author avatar URL.
        avatar_url: Option<String>,
        /// Markdown body.
        body: String,
        /// Unix epoch milliseconds.
        created_at: i64,
        /// Browser URL.
        url: String,
        /// Parent review identifier.
        review_id: Option<String>,
        /// General thread identifier.
        thread_id: Option<String>,
        /// General thread resolution state.
        thread_is_resolved: Option<bool>,
        /// Inline location.
        location: Option<TimelineCommentLocation>,
    },
}

/// Timeline error category.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TimelineErrorKind {
    /// Pull request not found.
    NotFound,
    /// Access forbidden.
    Forbidden,
}

/// Inline timeline error.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TimelineError {
    /// Stable category.
    pub(crate) kind: TimelineErrorKind,
    /// Local diagnostic.
    pub(crate) message: String,
}

/// Pull request timeline.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PullRequestTimeline {
    /// Forge-specific review metadata from the same snapshot as the comments.
    pub(crate) summary: Option<Value>,
    /// Pull request number.
    pub(crate) pr_number: u64,
    /// Stable items.
    pub(crate) items: Vec<PullRequestTimelineItem>,
    /// Page truncation.
    pub(crate) truncated: bool,
    /// Inline forge error.
    pub(crate) error: Option<TimelineError>,
    /// Forge availability.
    pub(crate) auth_state: ForgeAuthState,
}

/// Check annotation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CheckAnnotation {
    /// Repository-relative path.
    pub(crate) path: Option<String>,
    /// First line.
    pub(crate) start_line: Option<u64>,
    /// Last line.
    pub(crate) end_line: Option<u64>,
    /// Severity.
    pub(crate) annotation_level: Option<String>,
    /// Message.
    pub(crate) message: Option<String>,
    /// Title.
    pub(crate) title: Option<String>,
    /// Additional details.
    pub(crate) raw_details: Option<String>,
}

/// Failed workflow job.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CheckFailedJob {
    /// Job identifier.
    pub(crate) job_id: u64,
    /// Job name.
    pub(crate) name: String,
    /// Forge state.
    pub(crate) status: Option<String>,
    /// Forge conclusion.
    pub(crate) conclusion: Option<String>,
    /// Browser URL.
    pub(crate) url: Option<String>,
    /// Bounded log tail.
    pub(crate) log_tail: Option<String>,
    /// Log truncation.
    pub(crate) log_truncated: Option<bool>,
}

/// Check output.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CheckOutput {
    /// Title.
    pub(crate) title: Option<String>,
    /// Markdown summary.
    pub(crate) summary: Option<String>,
    /// Markdown detail.
    pub(crate) text: Option<String>,
}

/// One ordered Actions job step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CheckStep {
    /// Step title from the workflow.
    pub(crate) name: String,
    /// Step conclusion, or the current state for an unfinished step.
    pub(crate) status: String,
    /// Elapsed time when reported.
    pub(crate) duration: Option<String>,
}

/// Detailed check result.
#[derive(Debug, Clone, PartialEq)]
pub struct CheckDetails {
    /// Selected job output when it isn't already attached to a failed job.
    pub(crate) log_tail: Option<String>,
    /// Whether earlier lines of the selected job output were omitted.
    pub(crate) log_truncated: Option<bool>,
    /// Steps of this job when the forge supplies them.
    pub(crate) steps: Vec<CheckStep>,
    /// Check-run identifier.
    pub(crate) check_run_id: u64,
    /// Workflow-run identifier.
    pub(crate) workflow_run_id: Option<u64>,
    /// Check name.
    pub(crate) name: String,
    /// Forge state.
    pub(crate) status: Option<String>,
    /// Forge conclusion.
    pub(crate) conclusion: Option<String>,
    /// Browser URL.
    pub(crate) url: Option<String>,
    /// Details URL.
    pub(crate) details_url: Option<String>,
    /// Output.
    pub(crate) output: Option<CheckOutput>,
    /// Annotations.
    pub(crate) annotations: Vec<CheckAnnotation>,
    /// Failed jobs.
    pub(crate) failed_jobs: Vec<CheckFailedJob>,
    /// Truncation flag.
    pub(crate) truncated: bool,
    /// Pipeline-oriented forge details.
    pub(crate) pipeline: Option<Value>,
}

/// Shared observations of the current pull request. Writes always use the live Forge adapter.
pub(crate) trait PullRequestObservations: std::fmt::Debug + Send {
    /// Read the status for `cwd`, sharing recent reads only when `prefer_cached` is set.
    /// # Errors
    /// Returns the local Git or Forge failure for this observation.
    fn read(
        &self,
        cwd: &str,
        prefer_cached: bool,
    ) -> Result<PullRequestStatusRead, ForgeRuntimeError>;

    /// Prevent reuse of observations of `cwd` that predate a successful write.
    fn invalidate(&self, cwd: &str);
}

/// GitHub extension result with normalized checks and branch information for a PR detail.
#[derive(Debug, Clone, PartialEq)]
pub struct GithubResponse {
    /// Operation-specific data.
    pub(crate) data: Value,
    /// Present only when reading a PR by number.
    pub(crate) status: Option<PullRequestStatus>,
}

impl From<Value> for GithubResponse {
    fn from(data: Value) -> Self {
        Self { data, status: None }
    }
}

/// Identity of the review visible when the action was initiated.
#[derive(Debug, Clone, Copy)]
pub struct ReviewTarget<'a> {
    /// Repository PR selected in Tasks. Without it, resolve the current branch as usual.
    pub(crate) number: Option<u64>,
    /// Expected pull request URL.
    pub(crate) url: &'a str,
    /// Expected head commit.
    pub(crate) head: &'a str,
}

/// A parsed comparison, or a single file's unmodified text at the head commit.
#[derive(Debug)]
pub enum ReviewContent {
    /// Files compared with the merge base.
    Files(crate::git::ports::checkout::CheckoutDiff),
    /// UTF-8 text read from the committed blob.
    Source(String),
}

/// Opaque invalidation sink, never a raw GitHub event.
pub(crate) type GithubNotify = Box<dyn Fn(u8) + Send + Sync>;
/// Lease admission for an optional GitHub events stream.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GithubWatch {
    /// Renewed an active lease.
    Watching,
    /// Retry while the pull remains visible.
    Busy,
    /// The installed CLI lacks this command.
    Unsupported,
}
/// Private snapshot identity. Only the preexisting opaque scope goes over the wire.
#[derive(Debug, Clone)]
pub struct GithubAccount {
    /// gh account pinned for this request.
    pub(crate) login: String,
    /// Hash of the exact host, account, project and remote configuration.
    pub(crate) scope: String,
}

/// Blocking forge runtime.
pub trait ForgeRuntime: std::fmt::Debug + Send {
    /// Subscribe to status invalidations for a verified open pull at `url` with `number`.
    /// A missing receiver leaves the checkout on its usual polling schedule.
    fn follow_github(
        &self,
        _url: &str,
        _number: u64,
    ) -> Option<tokio::sync::watch::Receiver<std::time::Instant>> {
        None
    }

    /// Refresh the lease of a connection viewing an authorized pull.
    fn watch_github(&self, _url: &str, _key: &str, _notify: GithubNotify) -> GithubWatch {
        GithubWatch::Unsupported
    }
    /// Clone the adapter for parallel reads when its runtime permits it.
    fn reader(&self, _account: Option<&GithubAccount>) -> Option<Box<dyn ForgeRuntime>> {
        None
    }
    /// Resolve the account and checkout for this read. Unknown credentials disable caching.
    fn github_scope(&self, cwd: &str) -> Option<String> {
        self.github_account(cwd).map(|user| user.scope)
    }

    /// Pin the local login and scope together before looking up any snapshot.
    fn github_account(&self, _cwd: &str) -> Option<GithubAccount> {
        None
    }

    /// Run a GitHub-specific operation in the checkout selected by `cwd`.
    /// The route supplies `write` independently of the tagged operation in `input`.
    /// # Errors
    /// Rejects unsupported platforms, mismatched permissions, stale targets and CLI errors.
    fn github(
        &self,
        _cwd: &str,
        _input: &Value,
        _write: bool,
    ) -> Result<GithubResponse, ForgeRuntimeError> {
        Err(ForgeRuntimeError {
            kind: ForgeFailureKind::Invalid,
            forge: None,
            message: "Unsupported GitHub operation".to_owned(),
        })
    }

    /// Whether `owner` and `name` identify the origin repository of `cwd`.
    /// Adapters without repository resolution refuse explicit identities by default.
    ///
    /// # Errors
    /// Returns local Git or remote resolution failures.
    fn admits_repository(
        &self,
        _cwd: &str,
        _owner: &str,
        _name: &str,
    ) -> Result<bool, ForgeRuntimeError> {
        Ok(false)
    }

    /// Installed platform implementations; authentication remains per-host.
    fn providers(&self) -> &'static [&'static str] {
        &["github"]
    }

    /// Read committed files for `target` against `base` or the blob at `path`.
    /// # Errors
    /// Rejects unsupported forges, stale identities and Git or CLI failures in `cwd`.
    fn review_content(
        &self,
        _cwd: &str,
        _target: ReviewTarget<'_>,
        _base: &str,
        _path: Option<&str>,
    ) -> Result<ReviewContent, ForgeRuntimeError> {
        Err(ForgeRuntimeError {
            forge: None,
            kind: ForgeFailureKind::Invalid,
            message: "Pull request review is unavailable".to_owned(),
        })
    }

    /// Rerun the failed jobs of `run` or just `job` for `target`.
    /// # Errors
    /// Rejects unsupported forges, stale identities and Git or CLI failures in `cwd`.
    fn rerun_check(
        &self,
        _cwd: &str,
        _target: ReviewTarget<'_>,
        _run: u64,
        _job: Option<u64>,
    ) -> Result<(), ForgeRuntimeError> {
        Err(ForgeRuntimeError {
            forge: None,
            kind: ForgeFailureKind::Invalid,
            message: "Pull request review is unavailable".to_owned(),
        })
    }

    /// Search issues and change requests of the given `kinds` in the given `states`.
    ///
    /// # Errors
    /// Returns categorized local Git, CLI, authentication, or forge failures.
    fn search(
        &self,
        cwd: &str,
        query: &str,
        limit: usize,
        kinds: &[ForgeSearchKind],
        states: ForgeSearchStates,
    ) -> Result<ForgeSearch, ForgeRuntimeError>;

    /// Push the current branch and create a pull request.
    ///
    /// # Errors
    /// Returns categorized local Git, push, CLI, authentication, or forge failures.
    fn create_pull_request(
        &self,
        cwd: &str,
        title: &str,
        body: &str,
        base_ref: Option<&str>,
    ) -> Result<PullRequestCreated, ForgeRuntimeError>;

    /// Read the current branch's pull request.
    ///
    /// # Errors
    /// Returns categorized local Git, CLI, authentication, or forge failures.
    fn current_pull_request_status(
        &self,
        cwd: &str,
    ) -> Result<PullRequestStatusRead, ForgeRuntimeError>;

    /// Apply `action` to the open request of `cwd`, checking `expected_url` when supplied.
    ///
    /// # Errors
    /// Returns resolution, validation, CLI, authentication, or forge failures.
    fn update_current_pull_request(
        &self,
        cwd: &str,
        expected_url: Option<&str>,
        action: PullRequestAction,
    ) -> Result<(), ForgeRuntimeError>;

    /// Enable or disable auto-merge on the current pull request.
    ///
    /// # Errors
    /// Returns resolution, validation, CLI, authentication, or forge failures.
    fn set_current_pull_request_auto_merge(
        &self,
        cwd: &str,
        enabled: bool,
        merge_method: Option<PullRequestMergeMethod>,
    ) -> Result<(), ForgeRuntimeError>;

    /// Read a pull request timeline.
    ///
    /// # Errors
    /// Returns identity, CLI, authentication, or forge failures.
    fn pull_request_timeline(
        &self,
        cwd: &str,
        pr_number: u64,
        repo_owner: &str,
        repo_name: &str,
    ) -> Result<PullRequestTimeline, ForgeRuntimeError>;

    /// Read pull request `number` of `cwd`'s origin repository by number, with its checks and
    /// newest review activity (ADR-287). Adapters without it refuse.
    ///
    /// # Errors
    /// Returns `NotFound` for a missing pull request, and local Git, CLI, authentication or
    /// forge failures.
    fn pull_request(
        &self,
        _cwd: &str,
        _number: u64,
    ) -> Result<domain::forge::PullSnapshot, ForgeRuntimeError> {
        Err(ForgeRuntimeError {
            forge: None,
            kind: ForgeFailureKind::Unknown,
            message: "Reading a pull request by number is not supported".to_owned(),
        })
    }

    /// Whether `login` can write to `cwd`'s origin repository, for the authors of pull request
    /// entries whose write access a read leaves to confirm (ADR-287). Adapters without it
    /// refuse.
    ///
    /// # Errors
    /// Returns local Git, CLI, authentication or forge failures.
    fn can_write(&self, _cwd: &str, _login: &str) -> Result<bool, ForgeRuntimeError> {
        Err(ForgeRuntimeError {
            forge: None,
            kind: ForgeFailureKind::Unknown,
            message: "Looking up write access is not supported".to_owned(),
        })
    }

    /// Read detailed CI check data.
    ///
    /// # Errors
    /// Returns check identity, CLI, authentication, or forge failures.
    fn check_details(
        &self,
        cwd: &str,
        query: CheckDetailsQuery<'_>,
    ) -> Result<CheckDetails, ForgeRuntimeError>;
}

/// Identity of a CI check lookup within a checkout.
#[derive(Debug, Clone, Copy, Default)]
pub struct CheckDetailsQuery<'a> {
    /// Absent for legacy requests that load both metadata and logs.
    pub(crate) part: Option<&'a str>,
    /// Host-verified namespace for sharing completed job lists within a run.
    pub(crate) scope: Option<&'a str>,
    /// Repository owner when required by the forge.
    pub(crate) repo_owner: Option<&'a str>,
    /// Repository name when required by the forge.
    pub(crate) repo_name: Option<&'a str>,
    /// Individual check run ID.
    pub(crate) check_run_id: Option<u64>,
    /// Workflow run ID.
    pub(crate) workflow_run_id: Option<u64>,
    /// Associated pull or merge request number.
    pub(crate) change_request_number: Option<u64>,
}
