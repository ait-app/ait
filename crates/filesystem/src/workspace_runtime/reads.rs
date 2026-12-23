//! Fair refresh admission: two local and two remote workers drain bounded demand queues.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::AtomicUsize;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::workspace::runtime::WorkspaceGitSnapshot;

use super::{CheckoutIdentity, Entry, Inner, Permit, status::Flight, watch};

/// Queued reads are skipped once no reader requested the checkout for this long.
pub(super) const DEMAND_TTL: Duration = Duration::from_secs(5);

#[derive(Debug)]
/// One coalesced refresh admitted by the directory cache.
pub(super) enum Job {
    /// Read local Git status and statistics.
    Git(PathBuf),
    /// Read Forge facts for one captured Git identity.
    Forge(PathBuf, Flight),
}

impl Job {
    fn cwd(&self) -> &PathBuf {
        match self {
            Self::Git(cwd) | Self::Forge(cwd, _) => cwd,
        }
    }

    fn current(&self, entry: &Entry) -> bool {
        match self {
            Self::Git(_) => true,
            Self::Forge(_, flight) => flight.current(entry),
        }
    }

    fn is_forge(&self) -> bool {
        matches!(self, Self::Forge(..))
    }
}

fn queue(inner: &Inner, is_forge: bool) -> (&Mutex<VecDeque<Job>>, &Arc<AtomicUsize>) {
    if is_forge {
        (&inner.forge_jobs, &inner.forge_reads)
    } else {
        (&inner.git_jobs, &inner.git_reads)
    }
}

/// Queue `job` in FIFO order and start a bounded worker when capacity is available.
/// Thread admission failures release queued read state and are logged for diagnostics.
pub(super) fn enqueue(inner: &Arc<Inner>, job: Job) {
    let is_forge = job.is_forge();
    let (jobs, active) = queue(inner, is_forge);
    let mut jobs = jobs
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    jobs.push_back(job);
    let Some(permit) = Permit::acquire(active) else {
        return;
    };
    let worker = inner.clone();
    // Admission and idle-worker retirement share the queue lock, preventing lost wakeups.
    let started = std::thread::Builder::new()
        .name(format!(
            "workspace-{}-read",
            if is_forge { "forge" } else { "git" }
        ))
        .spawn(move || drain(&worker, is_forge, permit));
    if let Err(error) = started {
        tracing::warn!(%error, "could not start Workspace runtime read");
        let abandoned: Vec<_> = jobs.drain(..).collect();
        drop(jobs);
        let mut cache = inner
            .cache
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for job in abandoned {
            if let Some(entry) = cache.get_mut(job.cwd()).filter(|entry| job.current(entry)) {
                let read = if is_forge {
                    entry.flight = None;
                    &mut entry.forge_read
                } else {
                    &mut entry.git_read
                };
                // Delay the retry, but keep the pending change visible to the next reader.
                read.finish(false);
                read.dirty = true;
            }
        }
    }
}

fn drain(inner: &Arc<Inner>, is_forge: bool, permit: Permit) {
    let (jobs, _) = queue(inner, is_forge);
    loop {
        let mut jobs = jobs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(job) = jobs.pop_front() else {
            drop(permit);
            return;
        };
        drop(jobs);
        if !has_demand(inner, &job) {
            continue;
        }
        match job {
            Job::Git(cwd) => read_git(inner, &cwd),
            Job::Forge(cwd, flight) => {
                flight.run(inner, &cwd);
            }
        }
    }
}

fn has_demand(inner: &Inner, job: &Job) -> bool {
    let mut cache = inner
        .cache
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(entry) = cache.get_mut(job.cwd()).filter(|entry| job.current(entry)) else {
        return false;
    };
    if entry.accessed_at.elapsed() < DEMAND_TTL {
        return true;
    }
    if job.is_forge() {
        entry.flight = None;
        entry.forge_read.abandon();
    } else {
        entry.git_read.abandon();
    }
    false
}

/// Run one admitted Git read of `cwd` and commit its facts to the cache.
pub(super) fn read_git(inner: &Arc<Inner>, cwd: &std::path::Path) {
    let read = inner
        .git
        .sidebar_summary(&cwd.to_string_lossy())
        .unwrap_or_default();
    let mut cache = inner
        .cache
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(entry) = cache.get_mut(cwd) else {
        return;
    };
    let identity = CheckoutIdentity {
        head: read.head.clone(),
        branch: read.git.as_ref().and_then(|git| git.current_branch.clone()),
        remote: read.git.as_ref().and_then(|git| git.remote_url.clone()),
    };
    if entry.forge_identity != identity {
        entry.set_forge_identity(identity);
    } else if entry.git_read.completed_at.is_some() && entry.tracking_head != read.tracking_head {
        // A push, or a fetch of someone else's, moves the pull request's head and restarts its
        // checks. The pull request shown stays until the Forge answers.
        entry.forge_read.hasten();
    }
    // The first completion also changes the published Forge placeholder for non-Git directories.
    let changed = entry.git_read.completed_at.is_none()
        || entry.head != read.head
        || entry.value.git != read.git;
    // A client that starts reading fetches the status itself; only later changes are reported.
    let reported = (inner.checkout_changes.is_some()
        && entry.git_read.completed_at.is_some()
        && (entry.head != read.head
            || entry.base_ref != read.base_ref
            || entry.value.git.as_ref().map(status_facts) != read.git.as_ref().map(status_facts)))
    .then(|| entry.requested.clone());
    entry.head = read.head;
    entry.base_ref = read.base_ref;
    entry.tracking_head = read.tracking_head;
    entry.value.git = read.git;
    entry.git_read.finish(changed);
    let roots = Some(watch::WatchRoots::new(cwd, read.git_dirs));
    let roots_changed = entry.roots != roots;
    entry.roots = roots;
    drop(cache);
    if roots_changed {
        watch::sync(inner);
    }
    notify_if(inner, changed);
    if let (Some(changes), Some(requested)) = (&inner.checkout_changes, reported) {
        changes.local(&requested);
    }
}

/// The Git facts that checkout status reports. Diff statistics change with every edit and are
/// not among them.
fn status_facts(git: &WorkspaceGitSnapshot) -> impl PartialEq + '_ {
    let WorkspaceGitSnapshot {
        current_branch,
        remote_url,
        is_managed_worktree,
        is_dirty,
        ahead_behind,
        ahead_of_origin,
        behind_of_origin,
        diff_stat: _,
    } = git;
    (
        current_branch,
        remote_url,
        is_managed_worktree,
        is_dirty,
        ahead_behind,
        ahead_of_origin,
        behind_of_origin,
    )
}

/// Wake directory observers only when a read changed published facts. Unchanged reads must stay
/// silent: every wakeup re-projects all Workspace and Agent directories, which re-admits due
/// reads and would otherwise keep refreshing every checkout back to back.
pub(super) fn notify_if(inner: &Inner, changed: bool) {
    if changed && let Some(changes) = &inner.changes {
        changes.notify();
    }
}

#[cfg(test)]
mod tests;
