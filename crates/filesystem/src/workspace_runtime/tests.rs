//! Offline cache and Forge regressions with local Git and a controlled CLI fixture.

use std::fs;
use std::path::Path;
use std::process::Command;

use serde_json::json;

use super::*;
use crate::forge::local::forge::LocalForge;
use crate::forge::service::Forge;
use crate::git::local::checkout::LocalCheckout;

#[cfg(unix)]
mod cli;

pub(super) fn git(repo: &Path, args: &[&str]) {
    let output = Command::new("git")
        .args([
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .current_dir(repo)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn repository(root: &Path) -> PathBuf {
    let repo = root.join("repo");
    fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "-b", "main"]);
    fs::write(repo.join("tracked.txt"), "base\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-m", "base"]);
    git(&repo, &["checkout", "-b", "feature"]);
    repo
}

fn wait_for(
    source: &WorkspaceRuntime,
    cwd: &Path,
    predicate: impl Fn(&WorkspaceRuntimeSnapshot) -> bool,
) -> WorkspaceRuntimeSnapshot {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let snapshot = source.snapshot(cwd.to_str().unwrap());
        if predicate(&snapshot) {
            return snapshot;
        }
        assert!(
            Instant::now() < deadline,
            "cache did not converge: {snapshot:?}"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Wait until Git workers finish, including watcher registration after a published read.
fn settle(source: &WorkspaceRuntime) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while source.inner.git_reads.load(Ordering::Relaxed) != 0 {
        assert!(Instant::now() < deadline, "Git reads did not finish");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn expire(source: &WorkspaceRuntime, cwd: &Path, is_forge: bool) {
    let mut cache = source.inner.cache.lock().unwrap();
    let entry = cache.get_mut(&cwd.canonicalize().unwrap()).unwrap();
    if is_forge {
        entry.forge_read.completed_at = None;
    } else {
        entry.git_read.completed_at = None;
    }
}

#[test]
fn workspace_runtime_cache_coalesces_clones_and_refreshes_local_edits() {
    let root = tempfile::tempdir().unwrap();
    let repo = repository(root.path());
    let source = WorkspaceRuntime::new(
        Box::new(LocalCheckout::new(root.path().join("managed"))),
        Box::new(LocalForge::new()),
    );
    assert_eq!(
        source.snapshot(repo.to_str().unwrap()),
        WorkspaceRuntimeSnapshot::default()
    );
    let clone = source.clone();
    let cached = wait_for(&clone, &repo, |snapshot| snapshot.git.is_some());
    assert_eq!(
        cached.git.unwrap().current_branch.as_deref(),
        Some("feature")
    );
    settle(&source);
    for _ in 0..20 {
        clone.snapshot(repo.to_str().unwrap());
    }
    let cache = source.inner.cache.lock().unwrap();
    assert_eq!(cache.len(), 1);
    assert!(
        cache.values().all(|entry| !entry.git_read.running),
        "fresh snapshots coalesce without admitting reads"
    );
    drop(cache);

    fs::write(repo.join("tracked.txt"), "base\nnew\n").unwrap();
    expire(&source, &repo, false);
    let changed = wait_for(&source, &repo, |snapshot| {
        snapshot
            .git
            .as_ref()
            .is_some_and(|git| git.diff_stat.is_some())
    });
    assert_eq!(changed.git.unwrap().diff_stat.unwrap().additions, 1);
    fs::remove_dir_all(&repo).unwrap();
    // Missing directories clear stale checkout facts without failing the Workspace directory.
    source
        .inner
        .cache
        .lock()
        .unwrap()
        .values_mut()
        .for_each(|entry| entry.git_read.completed_at = None);
    wait_for(&source, &repo, |snapshot| snapshot.git.is_none());
}

#[test]
fn workspace_runtime_clears_cached_diff_after_remote_base_advances() {
    let root = tempfile::tempdir().unwrap();
    let repo = repository(root.path());
    git(&repo, &["update-ref", "refs/remotes/origin/main", "main"]);
    fs::write(repo.join("tracked.txt"), "base\nnew\n").unwrap();
    git(&repo, &["commit", "-am", "feature"]);
    let source = WorkspaceRuntime::new(
        Box::new(LocalCheckout::new(root.path().join("managed"))),
        Box::new(LocalForge::new()),
    );
    let changed = wait_for(&source, &repo, |snapshot| {
        snapshot
            .git
            .as_ref()
            .is_some_and(|git| git.diff_stat.is_some())
    });
    assert_eq!(changed.git.unwrap().diff_stat.unwrap().additions, 1);

    git(&repo, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
    // Leave HEAD untouched and let the normal cache expiry discover the updated base.
    let merged = wait_for(&source, &repo, |snapshot| {
        snapshot
            .git
            .as_ref()
            .is_some_and(|git| git.diff_stat.is_none() && git.is_dirty == Some(false))
    });
    assert!(merged.git.unwrap().diff_stat.is_none());
}

#[test]
fn workspace_runtime_read_permits_are_bounded_and_released_on_drop() {
    let active = Arc::<AtomicUsize>::default();
    let first = Permit::acquire(&active).unwrap();
    let second = Permit::acquire(&active).unwrap();
    assert!(Permit::acquire(&active).is_none());
    drop(first);
    assert!(Permit::acquire(&active).is_some());
    drop(second);
    assert_eq!(active.load(Ordering::Relaxed), 0);
}

#[test]
fn workspace_runtime_refreshes_every_queued_checkout_without_repeated_snapshot_reads() {
    let root = tempfile::tempdir().unwrap();
    let source = WorkspaceRuntime::new(
        Box::new(LocalCheckout::new(root.path().join("managed"))),
        Box::new(LocalForge::new()),
    );
    let repos: Vec<_> = (0..8)
        .map(|index| {
            let directory = root.path().join(index.to_string());
            fs::create_dir(&directory).unwrap();
            repository(&directory)
        })
        .collect();
    for repo in &repos {
        source.snapshot(repo.to_str().unwrap());
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let mut cache = source.inner.cache.lock().unwrap();
        if cache.values().all(|entry| entry.value.git.is_some()) {
            assert_eq!(cache.len(), repos.len());
            break;
        }
        // Keep demand alive without enqueueing reads; a loaded host can exceed DEMAND_TTL.
        for entry in cache.values_mut() {
            entry.accessed_at = Instant::now();
        }
        drop(cache);
        assert!(Instant::now() < deadline, "queued checkouts were starved");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn workspace_runtime_forge_availability_does_not_fabricate_a_pull_request() {
    use crate::forge::ports::{
        ForgeAuthState, ForgeFailureKind, ForgeRuntimeError, PullRequestStatusRead,
    };
    for auth_state in [
        ForgeAuthState::Unauthenticated,
        ForgeAuthState::CliMissing,
        ForgeAuthState::NoRemote,
    ] {
        let read = forge::snapshot(Ok(PullRequestStatusRead {
            status: None,
            auth_state,
            forge: Some("gitlab".to_owned()),
        }));
        assert!(!read.features_enabled);
        assert!(read.pull_request.is_none());
    }
    let read = forge::snapshot(Err(ForgeRuntimeError {
        forge: Some("github".to_owned()),
        kind: ForgeFailureKind::Unknown,
        message: "network unavailable".to_owned(),
    }));
    assert!(read.features_enabled);
    assert_eq!(read.error.as_deref(), Some("network unavailable"));
}

#[test]
fn workspace_runtime_refresh_backs_off_while_unchanged_and_resets_on_change() {
    let intervals: Vec<_> = (0..6)
        .map(|unchanged| GIT_REFRESH.interval(unchanged))
        .collect();
    assert_eq!(
        intervals,
        [2, 4, 8, 16, 30, 30].map(Duration::from_secs).to_vec()
    );
    assert_eq!(GIT_REFRESH.interval(u32::MAX), GIT_REFRESH.max);
    assert_eq!(FORGE_REFRESH.interval(0), FORGE_REFRESH.base);

    let mut read = ReadState::default();
    assert!(read.due(GIT_REFRESH), "never-read checkouts are due");
    read.finish(false);
    read.finish(false);
    assert_eq!(read.unchanged, 2);
    assert!(!read.due(GIT_REFRESH), "a fresh read is not due");
    read.completed_at = Instant::now().checked_sub(Duration::from_secs(5));
    assert!(!read.due(GIT_REFRESH), "two idle reads wait eight seconds");
    read.completed_at = Instant::now().checked_sub(Duration::from_secs(8));
    assert!(read.due(GIT_REFRESH));
    read.finish(true);
    assert_eq!(read.unchanged, 0);
}

#[cfg(target_os = "macos")]
#[test]
fn workspace_runtime_file_events_refresh_idle_checkouts_without_polling() {
    let root = tempfile::tempdir().unwrap();
    let repo = repository(root.path());
    let source = WorkspaceRuntime::new(
        Box::new(LocalCheckout::new(root.path().join("managed"))),
        Box::new(LocalForge::new()),
    );
    wait_for(&source, &repo, |snapshot| snapshot.git.is_some());
    settle(&source);
    let cwd = repo.canonicalize().unwrap();
    {
        let mut cache = source.inner.cache.lock().unwrap();
        let entry = cache.get_mut(&cwd).unwrap();
        assert!(entry.roots.is_some() && entry.watched);
        // Push the polling backoff far out, so only a file event can admit the next read.
        entry.git_read.unchanged = 16;
        entry.git_read.completed_at = Instant::now().checked_sub(Duration::from_secs(3));
    }
    assert_eq!(
        source
            .inner
            .git_refresh(&source.inner.cache.lock().unwrap()[&cwd])
            .max,
        WATCHED_GIT_REFRESH.max
    );

    fs::write(repo.join("tracked.txt"), "base\nwatched\n").unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let mut cache = source.inner.cache.lock().unwrap();
        let entry = cache.get_mut(&cwd).unwrap();
        if entry
            .value
            .git
            .as_ref()
            .and_then(|git| git.diff_stat)
            .is_some_and(|stat| stat.additions == 1)
        {
            break;
        }
        entry.accessed_at = Instant::now();
        drop(cache);
        assert!(
            Instant::now() < deadline,
            "file event did not refresh the checkout"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn workspace_runtime_dirty_checkouts_refresh_at_the_base_interval() {
    let mut read = ReadState {
        unchanged: 16,
        completed_at: Instant::now().checked_sub(Duration::from_secs(3)),
        ..ReadState::default()
    };
    assert!(
        !read.due(WATCHED_GIT_REFRESH),
        "idle watched checkouts wait for events"
    );
    read.dirty = true;
    assert!(read.due(WATCHED_GIT_REFRESH));
    read.start();
    assert!(read.running && !read.dirty);
    assert!(!read.due(WATCHED_GIT_REFRESH));
}

#[test]
fn workspace_runtime_keeps_news_that_arrives_while_a_read_is_in_flight() {
    let mut read = ReadState {
        unchanged: 3,
        ..ReadState::default()
    };
    read.start();
    // The running read may have asked the Forge before the push landed.
    read.hasten();
    read.finish(false);
    assert!(read.dirty, "the read that finished did not take the news");
    assert_eq!(read.unchanged, 1, "the backoff started over");
    assert!(!read.due(FORGE_REFRESH), "a fresh read is not due");
    read.completed_at = Instant::now().checked_sub(FORGE_REFRESH.base);
    assert!(
        read.completed_at.is_some(),
        "the clock is older than the base"
    );
    assert!(
        read.due(FORGE_REFRESH),
        "due after the base interval, not after the backoff"
    );
    read.start();
    assert!(!read.dirty);
}

/// Make the next snapshot read Git again while keeping the record that it was read before,
/// which [`expire`] erases.
fn age_git_read(source: &WorkspaceRuntime, cwd: &Path) {
    let mut cache = source.inner.cache.lock().unwrap();
    let read = &mut cache
        .get_mut(&cwd.canonicalize().unwrap())
        .unwrap()
        .git_read;
    read.dirty = true;
    read.completed_at = Instant::now().checked_sub(GIT_REFRESH.base);
}

/// Wait until every cache worker has retired, then take what the cache reported meanwhile.
fn reported(
    source: &WorkspaceRuntime,
    changes: &CheckoutChanges,
) -> BTreeMap<String, Option<serde_json::Value>> {
    settle(source);
    let deadline = Instant::now() + Duration::from_secs(10);
    while source.inner.forge_reads.load(Ordering::Relaxed) != 0 {
        assert!(Instant::now() < deadline, "Forge reads did not finish");
        std::thread::yield_now();
    }
    changes.drain()
}

#[test]
fn workspace_runtime_reports_git_status_changes_after_the_first_read() {
    let root = tempfile::tempdir().unwrap();
    let repo = repository(root.path());
    let changes = CheckoutChanges::default();
    let source = WorkspaceRuntime::new(
        Box::new(LocalCheckout::new(root.path().join("managed"))),
        Box::new(LocalForge::new()),
    )
    .with_checkout_changes(changes.clone());
    let local_change = BTreeMap::from([(repo.to_str().unwrap().to_owned(), None)]);

    wait_for(&source, &repo, |snapshot| snapshot.git.is_some());
    assert!(
        reported(&source, &changes).is_empty(),
        "a client that starts reading fetches the status itself"
    );

    fs::write(repo.join("tracked.txt"), "edited\n").unwrap();
    age_git_read(&source, &repo);
    wait_for(&source, &repo, |snapshot| {
        snapshot
            .git
            .as_ref()
            .is_some_and(|git| git.is_dirty == Some(true))
    });
    assert_eq!(reported(&source, &changes), local_change);

    fs::write(repo.join("tracked.txt"), "edited\nagain\n").unwrap();
    age_git_read(&source, &repo);
    wait_for(&source, &repo, |snapshot| {
        snapshot
            .git
            .as_ref()
            .and_then(|git| git.diff_stat)
            .is_some_and(|stat| stat.additions == 2)
    });
    assert!(
        reported(&source, &changes).is_empty(),
        "diff statistics are not part of the checkout status"
    );

    git(&repo, &["commit", "-am", "edit"]);
    age_git_read(&source, &repo);
    wait_for(&source, &repo, |snapshot| {
        snapshot
            .git
            .as_ref()
            .is_some_and(|git| git.is_dirty == Some(false))
    });
    assert_eq!(reported(&source, &changes), local_change);
}

#[test]
fn workspace_runtime_reports_a_base_branch_change_that_leaves_the_counts_alone() {
    use crate::git::ports::checkout::CheckoutRuntime;

    let root = tempfile::tempdir().unwrap();
    let repo = repository(root.path());
    git(&repo, &["branch", "other", "main"]);
    let checkout = LocalCheckout::new(root.path().join("managed"));
    let changes = CheckoutChanges::default();
    let source = WorkspaceRuntime::new(Box::new(checkout.clone()), Box::new(LocalForge::new()))
        .with_checkout_changes(changes.clone());
    let cwd = repo.to_str().unwrap();
    wait_for(&source, &repo, |snapshot| snapshot.git.is_some());
    assert!(reported(&source, &changes).is_empty());

    checkout.set_base(cwd, "other").unwrap();
    age_git_read(&source, &repo);
    source.snapshot(cwd);
    assert_eq!(
        reported(&source, &changes),
        BTreeMap::from([(cwd.to_owned(), None)])
    );

    age_git_read(&source, &repo);
    source.snapshot(cwd);
    assert!(
        reported(&source, &changes).is_empty(),
        "an unchanged base is not a change"
    );
}
