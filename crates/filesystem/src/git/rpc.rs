//! Transport-independent request decoding and projection.
//!
//! Checkout request dispatch and wire projections.

use model::methods::{GuestTarget, MethodSpec};
use serde::Serialize;
use serde_json::Value;

use crate::git::ports::checkout as port;
use crate::git::protocol;
use crate::git::service::checkout::Checkout;
use crate::support::budget::{
    OUTPUT_BUDGET as DIFF_OUTPUT_BUDGET, encoded_len as encoded_diff_len,
    fits as fits_diff_output_budget,
};
use crate::support::error::ErrorCode;
use model::methods::Method;
use model::rpc::{decode, encode};

/// Client methods implemented by this component; consumed by capability discovery.
pub const METHODS: &[MethodSpec] = &[
    MethodSpec::request("checkout.status.get.request").read(GuestTarget::Git),
    MethodSpec::request("checkout.refresh.request").write(GuestTarget::Git),
    MethodSpec::request("checkout.diff.get.request").read(GuestTarget::Git),
    MethodSpec::request("checkout.diff.subscribe.request").read(GuestTarget::Git),
    MethodSpec::request("checkout.diff.unsubscribe.request").read(GuestTarget::Open),
    MethodSpec::request("checkout.commits.list.request").read(GuestTarget::Git),
    MethodSpec::request("checkout.commits.file_diff.request").read(GuestTarget::Git),
    MethodSpec::request("checkout.branch.validate.request").read(GuestTarget::Git),
    MethodSpec::request("checkout.branch.suggestions.request").read(GuestTarget::Git),
    MethodSpec::request("checkout.branch.switch.request").write(GuestTarget::Git),
    MethodSpec::request("checkout.rename_branch.request").write(GuestTarget::Git),
    MethodSpec::request("checkout.commit.request").write(GuestTarget::Git),
    MethodSpec::request("checkout.merge.request").write(GuestTarget::Git),
    MethodSpec::request("checkout.merge_from_base.request").write(GuestTarget::Git),
    MethodSpec::request("checkout.reset_workspace.request").write(GuestTarget::Git),
    MethodSpec::request("checkout.set_base.request").write(GuestTarget::Git),
    MethodSpec::request("checkout.pull.request").write(GuestTarget::GitRemote),
    MethodSpec::request("checkout.rebase.request").write(GuestTarget::Git),
    MethodSpec::request("checkout.push.request").write(GuestTarget::GitPush),
    MethodSpec::request("checkout.discard_changes.request").write(GuestTarget::Git),
    MethodSpec::request("checkout.stash.save.request").write(GuestTarget::Git),
    MethodSpec::request("checkout.stash.pop.request").write(GuestTarget::Git),
    MethodSpec::request("checkout.stash.list.request").read(GuestTarget::Git),
];

/// Decode and execute a checkout request; `method` is positioned after `checkout`.
///
/// # Errors
/// Rejects unknown methods, invalid parameters, or result encoding failures.
pub(crate) fn execute(
    checkout: &Checkout,
    method: &Method,
    params: Value,
) -> Result<Value, ErrorCode> {
    match method.split() {
        ("status", "get") => status(checkout, &decode(params)?),
        ("diff", "get") => diff(checkout, decode(params)?),
        ("commits", "list") => commits(checkout, &decode(params)?),
        ("commits", "file_diff") => commit_file_diff(checkout, decode(params)?),
        ("branch", action) => match action {
            "validate" => validate_branch(checkout, &decode(params)?),
            "suggestions" => branch_suggestions(checkout, &decode(params)?),
            "switch" => switch_branch(checkout, decode(params)?),
            _ => Err(ErrorCode::MethodNotFound),
        },
        ("stash", action) => match action {
            "save" => stash_save(checkout, &decode(params)?),
            "pop" => stash_pop(checkout, &decode(params)?),
            "list" => stash_list(checkout, decode(params)?),
            _ => Err(ErrorCode::MethodNotFound),
        },
        (action, "") => match action {
            "refresh" => refresh(checkout, &decode(params)?),
            "rename_branch" => rename_branch(checkout, decode(params)?),
            "commit" => commit(checkout, decode(params)?),
            "merge" => merge_to_base(checkout, &decode(params)?),
            "merge_from_base" => merge_from_base(checkout, &decode(params)?),
            "reset_workspace" => reset_workspace(checkout, &decode(params)?),
            "set_base" => set_base(checkout, &decode(params)?),
            "pull" => mutate_path(checkout, &decode(params)?, Checkout::pull),
            "rebase" => mutate_path(checkout, &decode(params)?, Checkout::rebase),
            "push" => mutate_path(checkout, &decode(params)?, Checkout::push),
            "discard_changes" => discard_changes(checkout, &decode(params)?),
            _ => Err(ErrorCode::MethodNotFound),
        },
        _ => Err(ErrorCode::MethodNotFound),
    }
}

fn status(
    checkout: &Checkout,
    request: &protocol::CheckoutPathRequest,
) -> Result<Value, ErrorCode> {
    let result = checkout.status(&request.cwd);
    value(protocol_status(&request.cwd, result))
}

fn refresh(
    checkout: &Checkout,
    request: &protocol::CheckoutPathRequest,
) -> Result<Value, ErrorCode> {
    let result = checkout.refresh(&request.cwd);
    value(protocol::CheckoutRefreshResult {
        cwd: request.cwd.clone(),
        success: result.is_ok(),
        error: result.err().map(protocol_error),
    })
}

fn diff(
    checkout: &Checkout,
    request: protocol::CheckoutDiffGetRequest,
) -> Result<Value, ErrorCode> {
    let result = checkout.diff(&request.cwd, &port_compare(request.compare));
    value(protocol_diff_result(&request.cwd, result))
}

fn commits(
    checkout: &Checkout,
    request: &protocol::CheckoutPathRequest,
) -> Result<Value, ErrorCode> {
    let result = match checkout.commits(&request.cwd) {
        Ok(result) => protocol::CheckoutCommitsListResult {
            cwd: request.cwd.clone(),
            base_ref: result.base_ref,
            commits: result.commits.into_iter().map(protocol_commit).collect(),
            error: None,
        },
        Err(error) => protocol::CheckoutCommitsListResult {
            cwd: request.cwd.clone(),
            base_ref: None,
            commits: Vec::new(),
            error: Some(protocol_error(error)),
        },
    };
    value(result)
}

fn commit_file_diff(
    checkout: &Checkout,
    request: protocol::CheckoutCommitFileDiffRequest,
) -> Result<Value, ErrorCode> {
    let result = match checkout.commit_file_diff(&request.cwd, &request.sha, &request.path) {
        Ok(file) => protocol::CheckoutCommitFileDiffResult {
            cwd: request.cwd,
            sha: request.sha,
            path: request.path,
            file: file.map(protocol_diff_file),
            error: None,
        },
        Err(error) => protocol::CheckoutCommitFileDiffResult {
            cwd: request.cwd,
            sha: request.sha,
            path: request.path,
            file: None,
            error: Some(protocol_error(error)),
        },
    };
    value(result)
}

fn validate_branch(
    checkout: &Checkout,
    request: &protocol::CheckoutBranchValidateRequest,
) -> Result<Value, ErrorCode> {
    let result = match checkout.validate_branch(&request.cwd, &request.branch_name) {
        Ok(port::CheckoutBranchResolution::Local(name)) => protocol::CheckoutBranchValidateResult {
            exists: true,
            resolved_ref: Some(name),
            is_remote: false,
            error: None,
        },
        Ok(port::CheckoutBranchResolution::RemoteOnly { name, .. }) => {
            protocol::CheckoutBranchValidateResult {
                exists: true,
                resolved_ref: Some(name),
                is_remote: true,
                error: None,
            }
        }
        Ok(port::CheckoutBranchResolution::NotFound) => protocol::CheckoutBranchValidateResult {
            exists: false,
            resolved_ref: None,
            is_remote: false,
            error: None,
        },
        Err(error) => protocol::CheckoutBranchValidateResult {
            exists: false,
            resolved_ref: None,
            is_remote: false,
            error: Some(error.message),
        },
    };
    value(result)
}

fn branch_suggestions(
    checkout: &Checkout,
    request: &protocol::CheckoutBranchSuggestionsRequest,
) -> Result<Value, ErrorCode> {
    let limit = request.limit.unwrap_or(50);
    if !(1..=200).contains(&limit) {
        return Err(ErrorCode::InvalidMessage);
    }
    let result = match checkout.branch_suggestions(&request.cwd, request.query.as_deref(), limit) {
        Ok(suggestions) => {
            let details = suggestions
                .into_iter()
                .map(protocol_branch_suggestion)
                .collect::<Vec<_>>();
            protocol::CheckoutBranchSuggestionsResult {
                branches: details
                    .iter()
                    .map(|suggestion| suggestion.name.clone())
                    .collect(),
                branch_details: Some(details),
                error: None,
            }
        }
        Err(error) => protocol::CheckoutBranchSuggestionsResult {
            branches: Vec::new(),
            branch_details: None,
            error: Some(error.message),
        },
    };
    value(result)
}

fn switch_branch(
    checkout: &Checkout,
    request: protocol::CheckoutBranchSwitchRequest,
) -> Result<Value, ErrorCode> {
    let result = checkout.switch_branch(&request.cwd, &request.branch);
    value(protocol::CheckoutBranchSwitchResult {
        cwd: request.cwd,
        success: result.is_ok(),
        branch: request.branch,
        source: result.as_ref().ok().map(|source| match source {
            port::CheckoutBranchSource::Local => protocol::CheckoutBranchSource::Local,
            port::CheckoutBranchSource::Remote => protocol::CheckoutBranchSource::Remote,
        }),
        error: result.err().map(protocol_error),
    })
}

fn rename_branch(
    checkout: &Checkout,
    request: protocol::CheckoutBranchRenameRequest,
) -> Result<Value, ErrorCode> {
    let result = checkout.rename_branch(&request.cwd, &request.branch);
    value(protocol::CheckoutBranchRenameResult {
        success: result.is_ok(),
        cwd: request.cwd,
        current_branch: result.as_ref().ok().cloned(),
        error: result.err().map(protocol_error),
    })
}

fn commit(
    checkout: &Checkout,
    request: protocol::CheckoutCommitRequest,
) -> Result<Value, ErrorCode> {
    let message = request.message.unwrap_or_default();
    mutation(
        request.cwd.clone(),
        checkout.commit(
            &request.cwd,
            message.trim(),
            request.add_all.unwrap_or(true),
        ),
    )
}

fn merge_to_base(
    checkout: &Checkout,
    request: &protocol::CheckoutMergeRequest,
) -> Result<Value, ErrorCode> {
    let strategy = match request
        .strategy
        .unwrap_or(protocol::CheckoutMergeStrategy::Merge)
    {
        protocol::CheckoutMergeStrategy::Merge => port::CheckoutMergeStrategy::Merge,
        protocol::CheckoutMergeStrategy::Squash => port::CheckoutMergeStrategy::Squash,
    };
    mutation(
        request.cwd.clone(),
        checkout.merge_to_base(
            &request.cwd,
            request.base_ref.as_deref(),
            strategy,
            request.require_clean_target.unwrap_or(false),
        ),
    )
}

fn merge_from_base(
    checkout: &Checkout,
    request: &protocol::CheckoutMergeFromBaseRequest,
) -> Result<Value, ErrorCode> {
    mutation(
        request.cwd.clone(),
        checkout.merge_from_base(
            &request.cwd,
            request.base_ref.as_deref(),
            request.require_clean_target.unwrap_or(true),
        ),
    )
}

fn reset_workspace(
    checkout: &Checkout,
    request: &protocol::CheckoutResetWorkspaceRequest,
) -> Result<Value, ErrorCode> {
    mutation(
        request.cwd.clone(),
        checkout.reset_workspace(&request.cwd, &request.workspace_id, &request.initial_branch),
    )
}

fn set_base(
    checkout: &Checkout,
    request: &protocol::CheckoutSetBaseRequest,
) -> Result<Value, ErrorCode> {
    mutation(
        request.cwd.clone(),
        checkout.set_base(
            &request.cwd,
            &request.base_ref,
            request.workspace_id.as_deref(),
        ),
    )
}

fn mutate_path(
    checkout: &Checkout,
    request: &protocol::CheckoutPathRequest,
    operation: fn(&Checkout, &str) -> Result<(), port::CheckoutRuntimeError>,
) -> Result<Value, ErrorCode> {
    mutation(request.cwd.clone(), operation(checkout, &request.cwd))
}

fn discard_changes(
    checkout: &Checkout,
    request: &protocol::CheckoutDiscardChangesRequest,
) -> Result<Value, ErrorCode> {
    if request.paths.is_empty() {
        return Err(ErrorCode::InvalidMessage);
    }
    mutation(
        request.cwd.clone(),
        checkout.discard_changes(&request.cwd, &request.paths),
    )
}

fn stash_save(
    checkout: &Checkout,
    request: &protocol::CheckoutStashSaveRequest,
) -> Result<Value, ErrorCode> {
    mutation(
        request.cwd.clone(),
        checkout.stash_save(&request.cwd, request.branch.as_deref()),
    )
}

fn stash_pop(
    checkout: &Checkout,
    request: &protocol::CheckoutStashPopRequest,
) -> Result<Value, ErrorCode> {
    mutation(
        request.cwd.clone(),
        checkout.stash_pop(&request.cwd, request.stash_index),
    )
}

fn stash_list(
    checkout: &Checkout,
    request: protocol::CheckoutStashListRequest,
) -> Result<Value, ErrorCode> {
    let result = match checkout.stashes(&request.cwd, request.paseo_only.unwrap_or(true)) {
        Ok(entries) => protocol::CheckoutStashListResult {
            cwd: request.cwd,
            entries: entries
                .into_iter()
                .map(|entry| protocol::CheckoutStashEntry {
                    index: entry.index,
                    message: entry.message,
                    branch: entry.branch,
                    is_paseo: entry.is_paseo,
                })
                .collect(),
            error: None,
        },
        Err(error) => protocol::CheckoutStashListResult {
            cwd: request.cwd,
            entries: Vec::new(),
            error: Some(protocol_error(error)),
        },
    };
    value(result)
}

fn mutation(
    cwd: String,
    result: Result<(), port::CheckoutRuntimeError>,
) -> Result<Value, ErrorCode> {
    value(protocol::CheckoutMutationResult {
        cwd,
        success: result.is_ok(),
        error: result.err().map(protocol_error),
    })
}

fn protocol_branch_suggestion(
    suggestion: port::CheckoutBranchSuggestion,
) -> protocol::CheckoutBranchSuggestion {
    protocol::CheckoutBranchSuggestion {
        name: suggestion.name,
        committer_date: suggestion.committer_date,
        has_local: suggestion.has_local,
        has_remote: suggestion.has_remote,
        local_ahead: suggestion.local_ahead,
        local_behind: suggestion.local_behind,
    }
}

pub(crate) fn protocol_status(
    cwd: &str,
    result: Result<port::CheckoutStatus, port::CheckoutRuntimeError>,
) -> protocol::CheckoutStatusResult {
    let (status, error) = match result {
        Ok(status) => (status, None),
        Err(error) => (port::CheckoutStatus::default(), Some(protocol_error(error))),
    };
    protocol::CheckoutStatusResult {
        cwd: cwd.to_owned(),
        is_git: status.is_git,
        repo_root: status.repo_root,
        main_repo_root: status.main_repo_root,
        current_branch: status.current_branch,
        is_dirty: status.is_dirty,
        branch_status: status
            .branch_status
            .map(|branch| protocol::CheckoutBranchStatus {
                head_sha: branch.head_sha,
                has_conflicts: branch.has_conflicts,
                remote_ref: branch.remote_ref,
                ahead_behind: branch.ahead_behind.map(protocol_counts),
            }),
        base_ref: status.base_ref,
        ahead_behind: status.ahead_behind.map(protocol_counts),
        upstream_ref: status.upstream_ref,
        ahead_of_origin: status.ahead_of_origin,
        behind_of_origin: status.behind_of_origin,
        has_remote: status.has_remote,
        remote_url: status.remote_url,
        is_managed_worktree: status.is_managed_worktree,
        can_isolate_directory: status.can_isolate_directory,
        error,
    }
}

const fn protocol_counts(counts: port::AheadBehind) -> protocol::AheadBehind {
    protocol::AheadBehind {
        ahead: counts.ahead,
        behind: counts.behind,
    }
}

impl protocol::CheckoutDiffResult {
    /// Apply the response budget shared by checkout and review comparisons.
    pub(crate) fn from_diff(cwd: &str, diff: port::CheckoutDiff) -> Self {
        let mut result = Self {
            cwd: cwd.to_owned(),
            files: diff.files.into_iter().map(protocol_diff_file).collect(),
            error: None,
            diff_too_large: diff.diff_too_large.then_some(true),
        };
        if !fits_diff_output_budget(&result) {
            for file in &mut result.files {
                clear_diff_tokens(file);
            }
            if !fits_diff_output_budget(&result) {
                collapse_largest_files(&mut result);
            }
        }
        result
    }
}

fn protocol_diff_result(
    cwd: &str,
    result: Result<port::CheckoutDiff, port::CheckoutRuntimeError>,
) -> protocol::CheckoutDiffResult {
    match result {
        Ok(result) => protocol::CheckoutDiffResult::from_diff(cwd, result),
        Err(error) => protocol::CheckoutDiffResult {
            cwd: cwd.to_owned(),
            files: Vec::new(),
            error: Some(protocol_error(error)),
            diff_too_large: None,
        },
    }
}

/// Replace the largest files' hunks with the `too_large` placeholder until the snapshot fits,
/// keeping every path and count; a file list that alone exceeds the budget is dropped whole.
fn collapse_largest_files(result: &mut protocol::CheckoutDiffResult) {
    let mut remaining = encoded_diff_len(&*result);
    let mut sizes = result
        .files
        .iter()
        .enumerate()
        .map(|(index, file)| (encoded_diff_len(file), index))
        .collect::<Vec<_>>();
    sizes.sort_unstable_by(|left, right| right.cmp(left));
    for (size, index) in sizes {
        if remaining <= DIFF_OUTPUT_BUDGET {
            break;
        }
        let file = &mut result.files[index];
        file.hunks.clear();
        file.status = Some(protocol::ParsedDiffStatus::TooLarge);
        remaining = remaining.saturating_sub(size) + encoded_diff_len(&*file);
    }
    if !fits_diff_output_budget(&*result) {
        result.files.clear();
        result.diff_too_large = Some(true);
    }
}

fn protocol_diff_file(file: port::ParsedDiffFile) -> protocol::ParsedDiffFile {
    let mut file = protocol::ParsedDiffFile {
        path: file.path,
        old_path: file.old_path,
        is_new: file.is_new,
        is_deleted: file.is_deleted,
        additions: file.additions,
        deletions: file.deletions,
        hunks: file
            .hunks
            .into_iter()
            .map(|hunk| protocol::DiffHunk {
                old_start: hunk.old_start,
                old_count: hunk.old_count,
                new_start: hunk.new_start,
                new_count: hunk.new_count,
                lines: hunk
                    .lines
                    .into_iter()
                    .map(|line| protocol::DiffLine {
                        kind: match line.kind {
                            port::DiffLineKind::Add => protocol::DiffLineKind::Add,
                            port::DiffLineKind::Remove => protocol::DiffLineKind::Remove,
                            port::DiffLineKind::Context => protocol::DiffLineKind::Context,
                            port::DiffLineKind::Header => protocol::DiffLineKind::Header,
                        },
                        content: line.content,
                        tokens: line.tokens.map(|tokens| {
                            tokens
                                .into_iter()
                                .map(|token| protocol::HighlightToken {
                                    text: token.text,
                                    style: token.style,
                                })
                                .collect()
                        }),
                    })
                    .collect(),
            })
            .collect(),
        status: file.status.map(|status| match status {
            port::ParsedDiffStatus::Binary => protocol::ParsedDiffStatus::Binary,
        }),
    };
    if !fits_diff_output_budget(&file) {
        clear_diff_tokens(&mut file);
        if !fits_diff_output_budget(&file) {
            file.hunks.clear();
            file.status = Some(protocol::ParsedDiffStatus::TooLarge);
        }
    }
    file
}

fn clear_diff_tokens(file: &mut protocol::ParsedDiffFile) {
    for line in file.hunks.iter_mut().flat_map(|hunk| &mut hunk.lines) {
        line.tokens = None;
    }
}

fn protocol_commit(commit: port::CheckoutCommit) -> protocol::CheckoutCommit {
    protocol::CheckoutCommit {
        sha: commit.sha,
        short_sha: commit.short_sha,
        subject: commit.subject,
        author_name: commit.author_name,
        author_date: commit.author_date,
        is_on_remote: commit.is_on_remote,
        is_on_base: commit.is_on_base,
        files: commit
            .files
            .into_iter()
            .map(|file| protocol::CheckoutCommitFile {
                path: file.path,
                additions: file.additions,
                deletions: file.deletions,
                status: file.status.map(|status| match status {
                    port::CheckoutCommitFileStatus::Added => {
                        protocol::CheckoutCommitFileStatus::Added
                    }
                    port::CheckoutCommitFileStatus::Modified => {
                        protocol::CheckoutCommitFileStatus::Modified
                    }
                    port::CheckoutCommitFileStatus::Deleted => {
                        protocol::CheckoutCommitFileStatus::Deleted
                    }
                    port::CheckoutCommitFileStatus::Renamed => {
                        protocol::CheckoutCommitFileStatus::Renamed
                    }
                }),
            })
            .collect(),
    }
}

fn port_compare(compare: protocol::CheckoutDiffCompare) -> port::CheckoutDiffCompare {
    port::CheckoutDiffCompare {
        mode: match compare.mode {
            protocol::CheckoutDiffMode::Uncommitted => port::CheckoutDiffMode::Uncommitted,
            protocol::CheckoutDiffMode::Base => port::CheckoutDiffMode::Base,
            protocol::CheckoutDiffMode::All => port::CheckoutDiffMode::All,
        },
        base_ref: compare.base_ref,
        ignore_whitespace: compare.ignore_whitespace,
    }
}

fn protocol_error(error: port::CheckoutRuntimeError) -> protocol::CheckoutError {
    protocol::CheckoutError {
        code: match error.kind {
            port::CheckoutFailureKind::NotGitRepository => protocol::CheckoutErrorCode::NotGitRepo,
            port::CheckoutFailureKind::NotAllowed => protocol::CheckoutErrorCode::NotAllowed,
            port::CheckoutFailureKind::MergeConflict => protocol::CheckoutErrorCode::MergeConflict,
            port::CheckoutFailureKind::Unknown => protocol::CheckoutErrorCode::Unknown,
        },
        message: error.message,
    }
}

fn value(value: impl Serialize) -> Result<Value, ErrorCode> {
    encode(value, ErrorCode::ProjectIo)
}

#[cfg(test)]
mod tests;

/// Diff selection and change detection, independent of host polling and cancellation.
#[derive(Debug)]
pub(crate) struct DiffObservation {
    subscription_id: String,
    cwd: String,
    compare: port::CheckoutDiffCompare,
    previous: protocol::CheckoutDiffResult,
}
impl DiffObservation {
    /// Validate a subscription and capture its initial response before the host activates polling.
    ///
    /// # Errors
    /// Returns invalid parameters or serialization failures.
    pub(crate) fn prepare(checkout: &Checkout, params: Value) -> Result<(Self, Value), ErrorCode> {
        let request: protocol::CheckoutDiffSubscribeRequest = decode(params)?;
        let subscription_id = request
            .subscription_id
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        if !model::valid_id(&subscription_id) {
            return Err(ErrorCode::InvalidMessage);
        }
        let compare = port_compare(request.compare);
        let initial = protocol_diff_result(&request.cwd, checkout.diff(&request.cwd, &compare));
        let value = diff_update(&subscription_id, &initial)?;
        Ok((
            Self {
                subscription_id,
                cwd: request.cwd,
                compare,
                previous: initial,
            },
            value,
        ))
    }
    /// Connection-local subscription identity.
    #[must_use]
    pub(crate) fn id(&self) -> &str {
        &self.subscription_id
    }
    /// Selected checkout path.
    #[must_use]
    pub(crate) fn cwd(&self) -> &str {
        &self.cwd
    }
    /// Comparison used for every observation.
    #[must_use]
    pub(crate) fn compare(&self) -> &port::CheckoutDiffCompare {
        &self.compare
    }
    /// Project a changed snapshot; identical observations produce no event.
    ///
    /// # Errors
    /// Returns serialization failures without publishing an event.
    pub(crate) fn update(
        &mut self,
        snapshot: Result<port::CheckoutDiff, port::CheckoutRuntimeError>,
    ) -> Result<Option<Value>, ErrorCode> {
        let next = protocol_diff_result(&self.cwd, snapshot);
        if next == self.previous {
            return Ok(None);
        }
        let value = diff_update(&self.subscription_id, &next)?;
        self.previous = next;
        Ok(Some(value))
    }
}
fn diff_update(
    subscription_id: &str,
    next: &protocol::CheckoutDiffResult,
) -> Result<Value, ErrorCode> {
    let mut value = encode(next, ErrorCode::ProjectIo)?;
    value["subscriptionId"] = Value::String(subscription_id.to_owned());
    Ok(value)
}
