use std::time::Instant;

use super::*;
use crate::forge::local::forge::LocalForge;
use crate::git::local::checkout::LocalCheckout;
use crate::workspace_runtime::tests::git;
use crate::workspace_runtime::{Entry, ReadState, WorkspaceRuntime, WorkspaceRuntimeSnapshot};

#[test]
fn expired_or_removed_cache_entries_release_queued_reads_without_resurrecting_results() {
    let root = tempfile::tempdir().unwrap();
    let cwd = root.path().to_path_buf();
    let source = WorkspaceRuntime::new(
        Box::new(LocalCheckout::new(root.path().join("managed"))),
        Box::new(LocalForge::new()),
    );
    let mut entry = Entry {
        requested: cwd.to_string_lossy().into_owned(),
        value: WorkspaceRuntimeSnapshot::default(),
        head: None,
        base_ref: None,
        tracking_head: None,
        forge_identity: CheckoutIdentity::default(),
        flight: None,
        pull_request: None,
        forge_seen: false,
        git_read: ReadState {
            running: true,
            ..ReadState::default()
        },
        forge_read: ReadState {
            running: true,
            ..ReadState::default()
        },
        accessed_at: Instant::now().checked_sub(DEMAND_TTL).unwrap(),
        roots: None,
        watched: false,
    };
    let flight = entry.start_forge();
    source
        .inner
        .cache
        .lock()
        .unwrap()
        .insert(cwd.clone(), entry);
    for job in [
        Job::Git(cwd.clone()),
        Job::Forge(cwd.clone(), flight.clone()),
    ] {
        assert!(!has_demand(&source.inner, &job));
    }
    let mut cache = source.inner.cache.lock().unwrap();
    let expired = cache.get(&cwd).unwrap();
    assert!(!expired.git_read.running && !expired.forge_read.running);
    assert!(expired.git_read.completed_at.is_none() && expired.forge_read.completed_at.is_none());
    assert!(
        expired.git_read.dirty && expired.forge_read.dirty,
        "dropped reads stay due for the next reader"
    );
    cache.clear();
    drop(cache);
    assert!(!has_demand(&source.inner, &Job::Git(cwd.clone())));
    read_git(&source.inner, &cwd);
    flight.run(&source.inner, &cwd);
    assert!(source.inner.cache.lock().unwrap().is_empty());
}

/// How the reader of [`idle_entry`] spelled its directory.
const REQUESTED: &str = "/requested/spelling";

fn idle_entry() -> Entry {
    Entry {
        requested: REQUESTED.to_owned(),
        value: WorkspaceRuntimeSnapshot::default(),
        head: None,
        base_ref: None,
        tracking_head: None,
        forge_identity: CheckoutIdentity::default(),
        flight: None,
        pull_request: None,
        forge_seen: false,
        git_read: ReadState {
            running: true,
            ..ReadState::default()
        },
        forge_read: ReadState::default(),
        accessed_at: Instant::now(),
        roots: None,
        watched: false,
    }
}

#[test]
fn unchanged_git_reads_back_off_without_waking_directory_observers() {
    let root = tempfile::tempdir().unwrap();
    let cwd = root.path().canonicalize().unwrap();
    let changes = model::changes::Changes::default();
    let mut observer = changes.subscribe();
    let source = WorkspaceRuntime::new(
        Box::new(LocalCheckout::new(root.path().join("managed"))),
        Box::new(LocalForge::new()),
    )
    .with_changes(changes);
    source
        .inner
        .cache
        .lock()
        .unwrap()
        .insert(cwd.clone(), idle_entry());

    read_git(&source.inner, &cwd);
    assert!(
        observer.has_changed().unwrap(),
        "first completion publishes"
    );
    observer.borrow_and_update();
    for expected in 1..=2 {
        read_git(&source.inner, &cwd);
        assert!(
            !observer.has_changed().unwrap(),
            "identical read stays silent"
        );
        assert_eq!(
            source.inner.cache.lock().unwrap()[&cwd].git_read.unchanged,
            expected
        );
    }

    source
        .inner
        .cache
        .lock()
        .unwrap()
        .get_mut(&cwd)
        .unwrap()
        .forge_read
        .unchanged = 3;
    std::fs::write(cwd.join("README"), "now a checkout\n").unwrap();
    let status = std::process::Command::new("git")
        .args(["init", "-q", "-b", "main"])
        .current_dir(&cwd)
        .status()
        .unwrap();
    assert!(status.success());
    read_git(&source.inner, &cwd);
    assert!(observer.has_changed().unwrap(), "changed facts publish");
    let cache = source.inner.cache.lock().unwrap();
    assert_eq!(cache[&cwd].git_read.unchanged, 0);
    assert_eq!(
        cache[&cwd].forge_read.unchanged, 0,
        "a new Git identity resets the Forge backoff"
    );
}

#[test]
fn unchanged_forge_reads_back_off_without_waking_directory_observers() {
    let root = tempfile::tempdir().unwrap();
    let cwd = root.path().canonicalize().unwrap();
    let changes = model::changes::Changes::default();
    let mut observer = changes.subscribe();
    let source = WorkspaceRuntime::new(
        Box::new(LocalCheckout::new(root.path().join("managed"))),
        Box::new(LocalForge::new()),
    )
    .with_changes(changes);
    let entry = idle_entry();
    let read_forge = || {
        let flight = {
            let mut cache = source.inner.cache.lock().unwrap();
            let entry = cache.get_mut(&cwd).unwrap();
            entry.forge_read.completed_at = None;
            entry.start_forge()
        };
        flight.run(&source.inner, &cwd);
    };
    source
        .inner
        .cache
        .lock()
        .unwrap()
        .insert(cwd.clone(), entry);

    read_forge();
    assert!(observer.has_changed().unwrap(), "first Forge facts publish");
    observer.borrow_and_update();
    for expected in 1..=2 {
        read_forge();
        assert!(
            !observer.has_changed().unwrap(),
            "identical Forge read stays silent"
        );
        assert_eq!(
            source.inner.cache.lock().unwrap()[&cwd]
                .forge_read
                .unchanged,
            expected
        );
    }
}

#[test]
fn a_moved_tracking_ref_makes_the_forge_read_due_again_and_keeps_the_pull_request() {
    let root = tempfile::tempdir().unwrap();
    let cwd = root.path().canonicalize().unwrap();
    git(&cwd, &["init", "-q", "-b", "feature"]);
    std::fs::write(cwd.join("tracked"), "base\n").unwrap();
    git(&cwd, &["add", "."]);
    git(&cwd, &["commit", "-q", "-m", "base"]);
    let source = WorkspaceRuntime::new(
        Box::new(LocalCheckout::new(root.path().join("managed"))),
        Box::new(LocalForge::new()),
    );
    source
        .inner
        .cache
        .lock()
        .unwrap()
        .insert(cwd.clone(), idle_entry());
    read_git(&source.inner, &cwd);
    let published = {
        let mut cache = source.inner.cache.lock().unwrap();
        let entry = cache.get_mut(&cwd).unwrap();
        entry.value.forge = Some(domain::workspace::runtime::WorkspaceForgeSnapshot::default());
        entry.forge_read.finish(false);
        entry.forge_read.unchanged = 3;
        entry.value.forge.clone()
    };

    read_git(&source.inner, &cwd);
    {
        let cache = source.inner.cache.lock().unwrap();
        let forge = &cache[&cwd].forge_read;
        assert!(
            !forge.dirty && forge.unchanged == 3,
            "an unchanged checkout leaves the Forge backoff alone"
        );
    }

    // What a push leaves behind, without a configured upstream to count against.
    git(&cwd, &["update-ref", "refs/remotes/origin/feature", "HEAD"]);
    read_git(&source.inner, &cwd);
    let cache = source.inner.cache.lock().unwrap();
    let entry = &cache[&cwd];
    assert!(
        entry.forge_read.dirty,
        "a push is news for the pull request"
    );
    assert_eq!(entry.forge_read.unchanged, 0);
    assert!(
        entry.forge_read.completed_at.is_some() && entry.value.forge == published,
        "the published pull request stays until the Forge answers"
    );
}
