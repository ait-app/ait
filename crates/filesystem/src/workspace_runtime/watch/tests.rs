//! Path relevance rules and recursive-watch coverage for checkout invalidation.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::Instant;

use super::{WatchRoots, admit, cover};
use crate::forge::local::forge::LocalForge;
use crate::git::local::checkout::LocalCheckout;
use crate::git::ports::checkout::CheckoutRuntimeError;
use crate::git::ports::summary::{CheckoutIdentity, GitDirs, GitSummary, SummaryRuntime};
use crate::workspace_runtime::reads::read_git;
use crate::workspace_runtime::tests::git;
use crate::workspace_runtime::{
    Entry, ReadState, WATCHED_GIT_REFRESH, WorkspaceRuntime, WorkspaceRuntimeSnapshot,
};

fn linked() -> WatchRoots {
    WatchRoots::new(
        Path::new("/work/feature/sub"),
        Some(GitDirs {
            work_tree: PathBuf::from("/work/feature"),
            git_dir: PathBuf::from("/repo/.git/worktrees/feature"),
            common_dir: PathBuf::from("/repo/.git"),
        }),
    )
}

fn main_checkout() -> WatchRoots {
    WatchRoots::new(
        Path::new("/repo"),
        Some(GitDirs {
            work_tree: PathBuf::from("/repo"),
            git_dir: PathBuf::from("/repo/.git"),
            common_dir: PathBuf::from("/repo/.git"),
        }),
    )
}

#[test]
fn linked_worktrees_follow_their_files_private_state_and_shared_references() {
    let roots = linked();
    for relevant in [
        "/work/feature",
        "/work/feature/src/main.rs",
        "/repo/.git/worktrees/feature/index",
        "/repo/.git/worktrees/feature/HEAD",
        "/repo/.git/refs/remotes/origin/main",
        "/repo/.git/packed-refs",
        "/repo/.git/config",
        "/repo/.git/info/exclude",
    ] {
        assert!(roots.affects(Path::new(relevant)), "{relevant}");
    }
    for unrelated in [
        "/work/feature-other/file",
        "/work/featurex",
        "/repo/.git/worktrees/other/index",
        "/repo/.git/worktrees/feature/logs/HEAD",
        "/repo/.git/objects/ab/cdef",
        "/repo/.git/index",
        "/repo/.git/HEAD",
        "/repo/src/main.rs",
    ] {
        assert!(!roots.affects(Path::new(unrelated)), "{unrelated}");
    }
}

#[test]
fn main_checkouts_follow_their_own_git_state_but_not_linked_worktrees() {
    let roots = main_checkout();
    for relevant in ["/repo/src/lib.rs", "/repo/.git/index", "/repo/.git/HEAD"] {
        assert!(roots.affects(Path::new(relevant)), "{relevant}");
    }
    for unrelated in [
        "/repo/.git/worktrees/feature/index",
        "/repo/.git/objects/pack/pack-1.pack",
        "/repo/.git/logs/HEAD",
    ] {
        assert!(!roots.affects(Path::new(unrelated)), "{unrelated}");
    }
    let plain = WatchRoots::new(Path::new("/plain"), None);
    assert!(plain.affects(Path::new("/plain/.git/HEAD")));
    assert!(!plain.affects(Path::new("/plainer")));
}

#[test]
fn checkouts_count_as_watched_only_when_every_root_is_covered() {
    let roots = linked();
    let mut watched = BTreeSet::from([PathBuf::from("/work")]);
    assert!(
        !roots.covered_by(&watched),
        "shared Git directory is not watched"
    );
    watched.insert(PathBuf::from("/repo"));
    assert!(roots.covered_by(&watched));
}

#[test]
fn recursive_watch_cover_drops_nested_and_duplicate_roots() {
    let linked = linked();
    let main = main_checkout();
    let covered = cover(linked.paths().chain(main.paths()));
    assert_eq!(
        covered.into_iter().collect::<Vec<_>>(),
        [PathBuf::from("/repo"), PathBuf::from("/work/feature")]
    );
}

/// Git reads whose first summary is held back after it has looked at the checkout.
#[derive(Debug)]
struct HeldRead {
    git: LocalCheckout,
    /// Taken by the first read: it reports that it has read Git, then waits to be released.
    gate: Mutex<Option<(Sender<()>, Receiver<()>)>>,
}

impl SummaryRuntime for HeldRead {
    fn sidebar_summary(&self, cwd: &str) -> Result<GitSummary, CheckoutRuntimeError> {
        let summary = self.git.sidebar_summary(cwd);
        if let Some((read, released)) = self.gate.lock().unwrap().take() {
            read.send(()).unwrap();
            released.recv().unwrap();
        }
        summary
    }

    fn identity(&self, cwd: &Path) -> Result<CheckoutIdentity, CheckoutRuntimeError> {
        self.git.identity(cwd)
    }
}

fn additions(source: &WorkspaceRuntime, cwd: &Path) -> Option<u64> {
    source.inner.cache.lock().unwrap()[cwd]
        .value
        .git
        .as_ref()
        .and_then(|git| git.diff_stat)
        .map(|stat| stat.additions)
}

#[test]
fn an_edit_during_a_git_read_keeps_the_checkout_due_for_another_read() {
    let root = tempfile::tempdir().unwrap();
    let cwd = root.path().canonicalize().unwrap();
    git(&cwd, &["init", "-q", "-b", "main"]);
    std::fs::write(cwd.join("tracked"), "base\n").unwrap();
    git(&cwd, &["add", "."]);
    git(&cwd, &["commit", "-q", "-m", "base"]);
    let (read, has_read) = channel();
    let (release, released) = channel();
    let source = WorkspaceRuntime::new(
        Box::new(HeldRead {
            git: LocalCheckout::new(root.path().join("managed")),
            gate: Mutex::new(Some((read, released))),
        }),
        Box::new(LocalForge::new()),
    );
    let git_dir = cwd.join(".git");
    source.inner.cache.lock().unwrap().insert(
        cwd.clone(),
        Entry {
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
            forge_read: ReadState::default(),
            accessed_at: Instant::now(),
            roots: Some(WatchRoots::new(
                &cwd,
                Some(GitDirs {
                    work_tree: cwd.clone(),
                    git_dir: git_dir.clone(),
                    common_dir: git_dir,
                }),
            )),
            watched: true,
        },
    );

    std::thread::scope(|scope| {
        let reading = scope.spawn(|| read_git(&source.inner, &cwd));
        has_read.recv().unwrap();
        std::fs::write(cwd.join("tracked"), "base\nedit\n").unwrap();
        assert!(
            admit(&source.inner, &[cwd.join("tracked")], false).is_empty(),
            "one checkout runs one read at a time"
        );
        release.send(()).unwrap();
        reading.join().unwrap();
    });
    assert_eq!(
        additions(&source, &cwd),
        None,
        "the read looked before the edit"
    );

    let due = {
        let mut cache = source.inner.cache.lock().unwrap();
        let entry = cache.get_mut(&cwd).unwrap();
        // Push the polling backoff far out, so only the edit can make the next read due.
        entry.watched = true;
        entry.git_read.unchanged = 16;
        entry.git_read.completed_at = Instant::now().checked_sub(WATCHED_GIT_REFRESH.base);
        let due = entry.git_read.due(WATCHED_GIT_REFRESH);
        entry.git_read.start();
        due
    };
    assert!(due, "the edit outlives the read that missed it");
    read_git(&source.inner, &cwd);
    assert_eq!(additions(&source, &cwd), Some(1));
}
