//! Fair refresh admission: two local and two remote workers drain bounded demand queues.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::AtomicUsize;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::workspace::runtime::WorkspaceGitSnapshot;

use super::{Identity, Inner, Permit, forge, watch};
use crate::forge::ports::{ForgeRuntime, PullRequestStatusRead};

/// Queued reads are skipped once no reader requested the checkout for this long.
pub(super) const DEMAND_TTL: Duration = Duration::from_secs(5);

#[derive(Debug)]
/// One coalesced refresh admitted by the directory cache.
pub(super) enum Job {
    /// Read local Git status and statistics.
    Git(PathBuf),
    /// Read Forge facts for one captured Git identity.
    Forge(PathBuf, Identity),
}

impl Job {
    fn cwd(&self) -> &PathBuf {
        match self {
            Self::Git(cwd) | Self::Forge(cwd, _) => cwd,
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
            if let Some(entry) = cache.get_mut(job.cwd()) {
                let read = if is_forge {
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
            Job::Forge(cwd, identity) => read_forge(inner, &cwd, &identity),
        }
    }
}

fn has_demand(inner: &Inner, job: &Job) -> bool {
    let mut cache = inner
        .cache
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(entry) = cache.get_mut(job.cwd()) else {
        return false;
    };
    if entry.accessed_at.elapsed() < DEMAND_TTL {
        return true;
    }
    if job.is_forge() {
        entry.forge_read.abandon();
    } else {
        entry.git_read.abandon();
    }
    false
}

fn read_git(inner: &Arc<Inner>, cwd: &std::path::Path) {
    let read = inner
        .checkout
        .sidebar_summary(&cwd.to_string_lossy())
        .unwrap_or_default();
    let mut cache = inner
        .cache
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(entry) = cache.get_mut(cwd) else {
        return;
    };
    let identity_changed = entry.head != read.head
        || entry
            .value
            .git
            .as_ref()
            .map(|git| (&git.current_branch, &git.remote_url))
            != read
                .git
                .as_ref()
                .map(|git| (&git.current_branch, &git.remote_url));
    if identity_changed {
        entry.value.forge = None;
        // In-flight/queued Forge reads retain admission; their identity check rejects old results.
        entry.forge_read.completed_at = None;
        entry.forge_read.unchanged = 0;
    } else if entry.tracking_head != read.tracking_head {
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

/// `read` without the fields that differ between two reads of an unchanged pull request: the
/// duration of a running check counts up to the time of the read.
fn steady(mut read: PullRequestStatusRead) -> PullRequestStatusRead {
    for check in read.status.iter_mut().flat_map(|status| &mut status.checks) {
        check.duration = None;
    }
    read
}

fn read_forge(inner: &Inner, cwd: &std::path::Path, identity: &Identity) {
    let result = inner
        .forge
        .current_pull_request_status(&cwd.to_string_lossy());
    // Failed reads are not reported: clients keep the pull request they last saw.
    let pull_request = inner
        .checkout_changes
        .as_ref()
        .and_then(|_| result.as_ref().ok().cloned());
    let read = forge::snapshot(result);
    let mut cache = inner
        .cache
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(entry) = cache.get_mut(cwd) else {
        return;
    };
    entry.forge_read.running = false;
    if identity != &Identity::from_entry(entry) {
        return;
    }
    let mut read = read;
    if read.features_enabled && read.error.is_some() && read.pull_request.is_none() {
        read.pull_request = entry
            .value
            .forge
            .as_ref()
            .and_then(|forge| forge.pull_request.clone());
    }
    let changed = entry.value.forge.as_ref() != Some(&read);
    entry.value.forge = Some(read);
    entry.forge_read.finish(changed);
    // As with Git facts, the first read is what a client that starts reading fetches itself.
    // A first read that failed counts: the client's own read may have failed with it.
    let seen = std::mem::replace(&mut entry.forge_seen, true);
    let reported = pull_request.and_then(|read| {
        let steady = steady(read.clone());
        if entry.pull_request.as_ref() == Some(&steady) {
            return None;
        }
        entry.pull_request = Some(steady);
        seen.then(|| (entry.requested.clone(), read))
    });
    drop(cache);
    notify_if(inner, changed);
    if let (Some(changes), Some((requested, read))) = (&inner.checkout_changes, reported)
        && let Some(payload) = crate::forge::rpc::pull_request_status_event(&requested, read)
    {
        changes.pull_request(&requested, payload);
    }
}

/// Wake directory observers only when a read changed published facts. Unchanged reads must stay
/// silent: every wakeup re-projects all Workspace and Agent directories, which re-admits due
/// reads and would otherwise keep refreshing every checkout back to back.
fn notify_if(inner: &Inner, changed: bool) {
    if changed && let Some(changes) = &inner.changes {
        changes.notify();
    }
}

#[cfg(test)]
mod tests;
