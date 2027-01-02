//! Serialized services coordinating ports.
//!
//! Forge search and pull request use cases.

use crate::forge::ports::{
    CheckDetails, ForgeFailureKind, ForgeRuntime, ForgeRuntimeError, ForgeSearch, ForgeSearchKind,
    ForgeSearchStates, PullRequestAction, PullRequestCreated, PullRequestMergeMethod,
    PullRequestObservations, PullRequestStatusRead, PullRequestTimeline, ReviewContent,
    ReviewTarget,
};
use std::sync::Arc;
use tokio::sync::Semaphore;

/// Thin application boundary over the blocking forge adapter.
#[derive(Debug)]
pub struct Forge {
    pub(crate) reads: Arc<ReadLimits>,
    pub(super) cache: Option<Arc<super::cache::Cache>>,
    workspaces: Option<Arc<dyn model::workspace::registry::WorkspaceRegistry>>,
    runtime: Box<dyn ForgeRuntime>,
    observations: Option<Box<dyn PullRequestObservations>>,
}

/// Keep the socket worker free for cached reads, without creating an unbounded
/// queue or consuming all three shared short-job permits with network calls.
#[derive(Debug)]
pub(crate) struct ReadLimits {
    pub(crate) admitted: Arc<Semaphore>,
    pub(crate) network: Semaphore,
}

impl Forge {
    /// Store bounded GitHub read snapshots below the configured host data directory.
    #[must_use]
    pub fn with_review_cache(mut self, data: &std::path::Path) -> Self {
        self.cache = super::cache::Cache::open(data).map(Arc::new);
        self
    }

    /// A separate read-only dispatch lane shares the CLI adapter and snapshot store.
    pub(crate) fn reader(&self) -> Option<Self> {
        self.scoped_reader(None)
    }

    /// Keep concurrent live reads tied to the same account as their snapshot key.
    pub(super) fn scoped_reader(
        &self,
        account: Option<&super::ports::GithubAccount>,
    ) -> Option<Self> {
        Some(Self {
            reads: self.reads.clone(),
            runtime: self.runtime.reader(account)?,
            cache: self.cache.clone(),
            workspaces: None,
            observations: None,
        })
    }

    /// Admit only an owner-visible PR read from the current account's cache.
    pub(crate) fn watch(
        &self,
        params: &serde_json::Value,
        notify: super::ports::GithubNotify,
    ) -> Option<super::ports::GithubWatch> {
        let cwd = params["cwd"].as_str()?;
        let scope = self.github_scope(cwd)?;
        let number = params["number"].as_u64()?;
        let watcher = params["watcher"]
            .as_str()
            .filter(|key| !key.is_empty() && key.len() < 100)?;
        let detail = serde_json::json!({"kind":"pr","action":"detail","number":number});
        let key = super::cache::key(&scope, "github.browse", &detail);
        let snapshot = self.cache.as_ref()?.read(&key)?;
        let pr = &snapshot["data"];
        let url = pr["url"].as_str()?;
        if pr["number"] != number
            || params["url"] != url
            || !url.starts_with("https://github.com/")
            || !url.ends_with(&format!("/pull/{number}"))
        {
            return None;
        }
        Some(self.runtime.watch_github(url, watcher, notify))
    }

    /// Capture one identity for all calls that contribute to this read.
    pub(super) fn github_account(&self, cwd: &str) -> Option<super::ports::GithubAccount> {
        self.runtime.github_account(cwd)
    }

    pub(super) fn github_scope(&self, cwd: &str) -> Option<String> {
        self.runtime.github_scope(cwd)
    }

    /// Dispatch the GitHub extension in `cwd`, invalidating observations after a write.
    /// # Errors
    /// Rejects unsupported platforms, mismatched permissions, stale targets and CLI errors.
    pub(crate) fn github(
        &self,
        cwd: &str,
        input: &serde_json::Value,
        write: bool,
    ) -> Result<crate::forge::ports::GithubResponse, ForgeRuntimeError> {
        let result = self.runtime.github(cwd, input, write)?;
        if write {
            self.written(cwd);
        }
        Ok(result)
    }

    /// Whether the requested `owner` and repository `name` belong to `cwd`'s origin.
    /// Used to confine guest reads made with the Host's forge credentials.
    ///
    /// # Errors
    /// Returns local Git or remote resolution failures.
    pub fn admits_repository(
        &self,
        cwd: &str,
        owner: &str,
        name: &str,
    ) -> Result<bool, ForgeRuntimeError> {
        self.runtime.admits_repository(cwd, owner, name)
    }

    /// Compose forge use cases.
    #[must_use]
    pub fn new(runtime: Box<dyn ForgeRuntime>) -> Self {
        Self {
            reads: Arc::new(ReadLimits {
                admitted: Arc::new(Semaphore::new(8)),
                network: Semaphore::new(2),
            }),
            runtime,
            cache: None,
            workspaces: None,
            observations: None,
        }
    }

    /// Resolve linked GitHub issues from the host's workspace registry.
    #[must_use]
    pub fn with_workspaces(
        mut self,
        workspaces: Arc<dyn model::workspace::registry::WorkspaceRegistry>,
    ) -> Self {
        self.workspaces = Some(workspaces);
        self
    }

    fn closing_issue(&self, cwd: &str) -> Option<std::num::NonZeroU64> {
        let records = self.workspaces.as_ref()?.list().ok()?;
        let mut candidates = records
            .iter()
            .filter(|r| r.cwd == cwd && r.archived_at.is_none());
        let work = candidates.next()?.github.as_ref()?.linked_work.as_ref()?;
        (candidates.next().is_none()
            && work.kind == domain::workspace::records::WorkKind::Issue
            && work.fixes)
            .then_some(work.number)
    }

    /// Bind panel reads and successful writes to the host's shared `observations`.
    #[must_use]
    pub(crate) fn with_observations(
        mut self,
        observations: Box<dyn PullRequestObservations>,
    ) -> Self {
        self.observations = Some(observations);
        self
    }

    fn written(&self, cwd: &str) {
        if let Some(observations) = &self.observations {
            observations.invalidate(cwd);
        }
    }

    /// Installed platform implementations advertised during the server handshake.
    #[must_use]
    pub fn providers(&self) -> &'static [&'static str] {
        self.runtime.providers()
    }

    /// Read committed files for `target` against `base` or the blob at `path`.
    /// # Errors
    /// Rejects unsupported forges, stale identities and Git or CLI failures in `cwd`.
    pub(crate) fn review_content(
        &self,
        cwd: &str,
        target: ReviewTarget<'_>,
        base: &str,
        path: Option<&str>,
    ) -> Result<ReviewContent, ForgeRuntimeError> {
        self.runtime.review_content(cwd, target, base, path)
    }

    /// Rerun the failed jobs of `run` or just `job` for `target`.
    /// # Errors
    /// Rejects unsupported forges, stale identities and Git or CLI failures in `cwd`.
    pub(crate) fn rerun_check(
        &self,
        cwd: &str,
        target: ReviewTarget<'_>,
        run: u64,
        job: Option<u64>,
    ) -> Result<(), ForgeRuntimeError> {
        self.runtime
            .rerun_check(cwd, target, run, job)
            .inspect(|()| self.written(cwd))
    }

    /// Search issues and change requests of the given `kinds` in the given `states`.
    ///
    /// # Errors
    /// Returns categorized CLI, authentication, remote, or parsing failures.
    pub(crate) fn search(
        &self,
        cwd: &str,
        query: &str,
        limit: usize,
        kinds: &[ForgeSearchKind],
        states: ForgeSearchStates,
    ) -> Result<ForgeSearch, ForgeRuntimeError> {
        self.runtime.search(cwd, query, limit, kinds, states)
    }

    /// Create a pull request for the current branch.
    ///
    /// # Errors
    /// Returns invalid metadata, Git push, CLI, authentication, or forge failures.
    pub(crate) fn create_pull_request(
        &self,
        cwd: &str,
        title: &str,
        body: &str,
        base_ref: Option<&str>,
    ) -> Result<PullRequestCreated, ForgeRuntimeError> {
        if title.trim().is_empty() || body.trim().is_empty() {
            return Err(ForgeRuntimeError {
                forge: None,
                kind: ForgeFailureKind::Invalid,
                message: "Pull request title and body are required".to_owned(),
            });
        }
        let mut description = body.trim().to_owned();
        if let Some(number) = self.closing_issue(cwd) {
            let reference = format!("Fixes #{number}");
            if !description
                .lines()
                .any(|line| line.trim().eq_ignore_ascii_case(&reference))
            {
                description.push_str("\n\n");
                description.push_str(&reference);
            }
        }
        self.runtime
            .create_pull_request(cwd, title.trim(), &description, base_ref)
            .inspect(|_| self.written(cwd))
    }

    /// Collect bounded log tails for the first failed Actions job in this observation.
    #[must_use]
    pub fn failure_log(&self, cwd: &str, status: &serde_json::Value) -> Option<String> {
        let check = status["checks"]
            .as_array()?
            .iter()
            .find(|check| check["status"] == "failure" && check["checkRunId"].is_u64())?;
        let job = check["checkRunId"].as_u64()?;
        let details = self
            .check_details(
                cwd,
                crate::forge::ports::CheckDetailsQuery {
                    repo_owner: status["repoOwner"].as_str(),
                    repo_name: status["repoName"].as_str(),
                    check_run_id: Some(job),
                    workflow_run_id: check["workflowRunId"].as_u64(),
                    change_request_number: status["number"].as_u64(),
                    ..Default::default()
                },
            )
            .ok()?;
        details
            .failed_jobs
            .into_iter()
            .find(|failed| failed.job_id == job)?
            .log_tail
    }

    /// Read the current branch's pull request.
    ///
    /// # Errors
    /// Returns categorized local Git or forge failures.
    pub(crate) fn current_pull_request_status(
        &self,
        cwd: &str,
        prefer_cached: bool,
    ) -> Result<PullRequestStatusRead, ForgeRuntimeError> {
        match &self.observations {
            Some(observations) => observations.read(cwd, prefer_cached),
            None => self.runtime.current_pull_request_status(cwd),
        }
    }

    /// Apply `action` to the current request of `cwd` if it still matches `expected_url`.
    /// Only legacy merges may omit the URL.
    ///
    /// # Errors
    /// Returns current-request resolution, validation, or forge command failures.
    pub(crate) fn update_current_pull_request(
        &self,
        cwd: &str,
        expected_url: Option<&str>,
        action: PullRequestAction,
    ) -> Result<(), ForgeRuntimeError> {
        self.runtime
            .update_current_pull_request(cwd, expected_url, action)
            .inspect(|()| self.written(cwd))
    }

    /// Enable or disable auto-merge.
    ///
    /// # Errors
    /// Rejects a missing enable method, an unexpected disable method, or forge failures.
    pub(crate) fn set_current_pull_request_auto_merge(
        &self,
        cwd: &str,
        enabled: bool,
        merge_method: Option<PullRequestMergeMethod>,
    ) -> Result<(), ForgeRuntimeError> {
        if enabled && merge_method.is_none() {
            return Err(ForgeRuntimeError {
                forge: None,
                kind: ForgeFailureKind::Invalid,
                message: "mergeMethod is required when enabling auto-merge".to_owned(),
            });
        }
        if !enabled && merge_method.is_some() {
            return Err(ForgeRuntimeError {
                forge: None,
                kind: ForgeFailureKind::Invalid,
                message: "mergeMethod is not allowed when disabling auto-merge".to_owned(),
            });
        }
        self.runtime
            .set_current_pull_request_auto_merge(cwd, enabled, merge_method)
            .inspect(|()| self.written(cwd))
    }

    /// Read a pull request timeline.
    ///
    /// # Errors
    /// Returns identity, CLI, authentication, or forge failures.
    pub(crate) fn pull_request_timeline(
        &self,
        cwd: &str,
        pr_number: u64,
        repo_owner: &str,
        repo_name: &str,
    ) -> Result<PullRequestTimeline, ForgeRuntimeError> {
        self.runtime
            .pull_request_timeline(cwd, pr_number, repo_owner, repo_name)
    }

    /// Read pull request `number` of `cwd`'s origin repository with its checks and newest
    /// review activity, for Bot tickets that follow it (ADR-287). The CLI call blocks; run it
    /// on a blocking thread.
    ///
    /// # Errors
    /// Returns `NotFound` for a missing pull request, and local Git, CLI, authentication or
    /// forge failures.
    pub fn pull_request(
        &self,
        cwd: &str,
        number: u64,
    ) -> Result<domain::forge::PullSnapshot, ForgeRuntimeError> {
        self.runtime.pull_request(cwd, number)
    }

    /// Whether `login` can write to `cwd`'s origin repository, for authors of pull request
    /// entries whose write access a read leaves to confirm (ADR-287). The CLI call blocks; run
    /// it on a blocking thread.
    ///
    /// # Errors
    /// Returns local Git, CLI, authentication or forge failures.
    pub fn can_write(&self, cwd: &str, login: &str) -> Result<bool, ForgeRuntimeError> {
        self.runtime.can_write(cwd, login)
    }

    /// Read detailed check data.
    ///
    /// # Errors
    /// Returns invalid check identity, CLI, authentication, or forge failures.
    pub(crate) fn check_details(
        &self,
        cwd: &str,
        query: crate::forge::ports::CheckDetailsQuery<'_>,
    ) -> Result<CheckDetails, ForgeRuntimeError> {
        if query.check_run_id.is_none() && query.workflow_run_id.is_none() {
            return Err(ForgeRuntimeError {
                forge: None,
                kind: ForgeFailureKind::Invalid,
                message:
                    "Check details request must address a check by checkRunId or workflowRunId"
                        .to_owned(),
            });
        }
        self.runtime.check_details(cwd, query)
    }
}

#[cfg(test)]
mod tests;
