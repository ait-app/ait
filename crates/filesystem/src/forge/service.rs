//! Serialized services coordinating ports.
//!
//! Forge search and pull request use cases.

use crate::forge::ports::{
    CheckDetails, ForgeFailureKind, ForgeRuntime, ForgeRuntimeError, ForgeSearch, ForgeSearchKind,
    ForgeSearchStates, PullRequestAction, PullRequestCreated, PullRequestMergeMethod,
    PullRequestObservations, PullRequestStatusRead, PullRequestTimeline,
};

/// Thin application boundary over the blocking forge adapter.
#[derive(Debug)]
pub struct Forge {
    runtime: Box<dyn ForgeRuntime>,
    observations: Option<Box<dyn PullRequestObservations>>,
}

impl Forge {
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
            runtime,
            observations: None,
        }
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
        self.runtime
            .create_pull_request(cwd, title.trim(), body.trim(), base_ref)
            .inspect(|_| self.written(cwd))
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
