//! One current PR observation for the Workspace directory, checkout RPC and push stream.

use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::Instant;

use super::{
    CheckoutIdentity, Entry, FollowStatus, Inner, PullRequestStatusRead, WorkspaceRuntime, forge,
    reads,
};
use crate::forge::ports::{ForgeRuntime, ForgeRuntimeError, PullRequestObservations};
use crate::forge::service::Forge;
use crate::support::directory::existing_directory;

type Outcome = Result<Arc<PullRequestStatusRead>, ForgeRuntimeError>;

/// A queued poll and an initial panel request can run the same read. Replacing the handle
/// revokes the previous read's right to publish, even if Git switches away and back.
#[derive(Debug, Clone, Default)]
pub(super) struct Flight(Arc<OnceLock<Option<Outcome>>>);

impl Flight {
    /// Whether this observation still owns publication for `entry`.
    pub(super) fn current(&self, entry: &Entry) -> bool {
        entry
            .flight
            .as_ref()
            .is_some_and(|active| Arc::ptr_eq(&self.0, &active.0))
    }

    /// Perform the blocking read once, outside the directory lock. A displaced read has
    /// no result for a panel waiting on it.
    pub(super) fn run(&self, inner: &Inner, cwd: &Path) -> Option<&Outcome> {
        self.0
            .get_or_init(|| {
                let result = inner
                    .forge
                    .current_pull_request_status(&cwd.to_string_lossy())
                    .map(Arc::new);
                self.publish(inner, cwd, &result).then_some(result)
            })
            .as_ref()
    }

    fn publish(&self, inner: &Inner, cwd: &Path, result: &Outcome) -> bool {
        let mut summary = forge::snapshot(result.as_deref().cloned().map_err(Clone::clone));
        let mut cache = inner
            .cache
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(entry) = cache.get_mut(cwd).filter(|entry| self.current(entry)) else {
            return false;
        };
        if summary.features_enabled && summary.error.is_some() {
            summary.pull_request = entry
                .value
                .forge
                .as_ref()
                .and_then(|old| old.pull_request.clone());
        }
        let changed = entry.value.forge.as_ref() != Some(&summary);
        entry.value.forge = Some(summary);
        entry.flight = None;
        // An unchanged manual read between polls must not postpone the next CI update.
        entry.forge_read.running = false;
        if changed || entry.forge_read.due(inner.forge_refresh) {
            entry.forge_read.finish(changed);
        }
        let seen = std::mem::replace(&mut entry.forge_seen, true);
        if let Ok(read) = result {
            let previous = entry.pull_request.replace((Instant::now(), read.clone()));
            if seen
                && differs(previous.map(|(_, old)| old), read)
                && let Some(changes) = &inner.checkout_changes
                && let Some(payload) = crate::forge::rpc::pull_request_status_event(
                    &entry.requested,
                    read.as_ref().clone(),
                )
            {
                // Record in commit order. The publisher performs its Git read asynchronously.
                changes.pull_request(&entry.requested, payload);
            }
        }
        drop(cache);
        reads::notify_if(inner, changed);
        true
    }
}

/// Keep durations in both responses, but ignore them when comparing a running check.
fn differs(previous: Option<Arc<PullRequestStatusRead>>, read: &PullRequestStatusRead) -> bool {
    let Some(mut old) = previous.map(Arc::unwrap_or_clone) else {
        return true;
    };
    if let (Some(old), Some(new)) = (&mut old.status, &read.status) {
        for (old_check, new_check) in old.checks.iter_mut().zip(&new.checks) {
            old_check.duration.clone_from(&new_check.duration);
        }
    }
    &old != read
}

enum Observation {
    Cached(Arc<PullRequestStatusRead>),
    Pending(Flight),
}

impl Entry {
    fn observe(&mut self, identity: CheckoutIdentity, prefer_cached: bool) -> Observation {
        self.set_forge_identity(identity);
        if !self.git_matches_forge() {
            self.git_read.hasten();
        }
        if prefer_cached && !self.forge_read.dirty {
            if let Some(flight) = &self.flight {
                return Observation::Pending(flight.clone());
            }
            if let Some((at, read)) = &self.pull_request
                && at.elapsed() < super::FORGE_REFRESH.base
                && self
                    .value
                    .forge
                    .as_ref()
                    .is_some_and(|summary| summary.error.is_none())
            {
                return Observation::Cached(read.clone());
            }
        }
        Observation::Pending(self.start_forge())
    }
}

impl WorkspaceRuntime {
    /// Observe the current PR of `requested`, sharing the directory's refresh schedule.
    /// A `changed_at` signal only bypasses reads older than the event. Returns no status
    /// on failure or when the checkout no longer has a GitHub pull request.
    #[must_use]
    pub fn follow_status(
        &self,
        requested: &str,
        changed_at: Option<Instant>,
    ) -> Option<FollowStatus> {
        let cwd = existing_directory(requested).ok()?;
        let identity = self.inner.git.identity(&cwd).ok()?;
        identity.remote.as_ref()?;
        let observation = self.with_entry(&cwd, requested, |entry| {
            entry.set_forge_identity(identity);
            if changed_at
                .is_some_and(|at| entry.forge_read.started_at.is_none_or(|start| start < at))
            {
                return Some(Observation::Pending(entry.start_forge()));
            }
            if let Some(flight) = &entry.flight {
                return Some(Observation::Pending(flight.clone()));
            }
            if entry.forge_read.due(self.inner.forge_refresh) {
                return Some(Observation::Pending(entry.start_forge()));
            }
            if entry.value.forge.as_ref()?.error.is_some() || entry.forge_read.dirty {
                return None;
            }
            entry
                .pull_request
                .as_ref()
                .map(|(_, read)| Observation::Cached(read.clone()))
        })??;
        let read = match observation {
            Observation::Cached(read) => read,
            Observation::Pending(flight) => flight.run(&self.inner, &cwd)?.as_ref().ok()?.clone(),
        };
        let pr = read.status.as_ref()?;
        if pr.forge != "github" {
            return None;
        }
        let changes = pr
            .number
            .filter(|_| pr.state == "open" && !pr.is_merged)
            .and_then(|number| self.inner.forge.follow_github(&pr.url, number));
        let mut payload =
            crate::forge::rpc::pull_request_status_event(requested, Arc::unwrap_or_clone(read))?;
        Some(FollowStatus {
            status: payload["status"].take(),
            changes,
        })
    }

    /// Build the Host Forge service using this runtime for current PR observations and
    /// `operations` for independent operations, including write validation.
    #[must_use]
    pub fn forge_service(&self, operations: Box<dyn ForgeRuntime>) -> Forge {
        Forge::new(operations).with_observations(Box::new(self.clone()))
    }
}

impl PullRequestObservations for WorkspaceRuntime {
    fn read(
        &self,
        requested: &str,
        prefer_cached: bool,
    ) -> Result<PullRequestStatusRead, ForgeRuntimeError> {
        let Ok(cwd) = existing_directory(requested) else {
            return self.inner.forge.current_pull_request_status(requested);
        };
        // A Git change during a read can displace it. Retry once against the new identity.
        for _ in 0..2 {
            let Ok(identity) = self.inner.git.identity(&cwd) else {
                break;
            };
            let admitted = self.with_entry(&cwd, requested, |entry| {
                entry.observe(identity, prefer_cached)
            });
            match admitted {
                Some(Observation::Cached(read)) => return Ok(Arc::unwrap_or_clone(read)),
                Some(Observation::Pending(flight)) => {
                    if let Some(result) = flight.run(&self.inner, &cwd) {
                        return result.as_deref().cloned().map_err(Clone::clone);
                    }
                }
                None => break,
            }
        }
        // Preserve live reads for invalid Git paths and when every cache slot is busy.
        self.inner.forge.current_pull_request_status(requested)
    }

    fn invalidate(&self, requested: &str) {
        let Ok(cwd) = existing_directory(requested) else {
            return;
        };
        let mut cache = self
            .inner
            .cache
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(entry) = cache.get_mut(&cwd) {
            entry.flight = None;
            entry.forge_read.abandon();
            entry.forge_read.hasten();
        }
    }
}
