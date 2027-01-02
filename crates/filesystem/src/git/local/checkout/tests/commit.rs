//! Commits that stage every change first.

use std::path::Path;
use std::process::Command;

use super::{CheckoutFailureKind, CheckoutRuntime, Fixture, LocalCheckout, git, git_output};

/// Stop a merge of `side` into `main` on a conflict in `tracked.txt`.
fn conflicted_merge(repo: &Path) {
    git(repo, &["checkout", "-b", "side"]);
    std::fs::write(repo.join("tracked.txt"), "side\n").expect("write side change");
    git(repo, &["commit", "-am", "side change"]);
    git(repo, &["checkout", "main"]);
    std::fs::write(repo.join("tracked.txt"), "main\n").expect("write main change");
    git(repo, &["commit", "-am", "main change"]);
    let merge = Command::new("git")
        .args(["merge", "side"])
        .current_dir(repo)
        .output()
        .expect("run git merge");
    assert!(!merge.status.success(), "the merge must stop on a conflict");
}

#[test]
fn commit_all_refuses_unmerged_paths_instead_of_committing_conflict_markers() {
    let fixture = Fixture::new();
    let repo = &fixture.repo;
    conflicted_merge(repo);
    let head = git_output(repo, &["rev-parse", "HEAD"]);
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));

    let error = runtime
        .commit(repo.to_str().expect("UTF-8 repository path"), "wip", true)
        .expect_err("commit must be refused");

    assert_eq!(error.kind, CheckoutFailureKind::MergeConflict);
    assert_eq!(
        error.message,
        "Resolve the conflicted files and stage them with git add before committing"
    );
    assert_eq!(git_output(repo, &["rev-parse", "HEAD"]), head);
    assert_eq!(
        git_output(repo, &["diff", "--name-only", "--diff-filter=U"]),
        "tracked.txt"
    );
}

#[test]
fn commit_all_concludes_a_merge_whose_conflicts_are_staged() {
    let fixture = Fixture::new();
    let repo = &fixture.repo;
    conflicted_merge(repo);
    std::fs::write(repo.join("tracked.txt"), "resolved\n").expect("write resolution");
    git(repo, &["add", "tracked.txt"]);
    std::fs::write(repo.join("extra.txt"), "extra\n").expect("write unstaged file");
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));

    runtime
        .commit(repo.to_str().expect("UTF-8 repository path"), "merge", true)
        .expect("commit");

    assert!(!repo.join(".git/MERGE_HEAD").exists());
    assert_eq!(
        git_output(repo, &["rev-parse", "HEAD^2"]),
        git_output(repo, &["rev-parse", "side"])
    );
    assert_eq!(git_output(repo, &["status", "--porcelain"]), "");
}
