//! Pull refusals that protect an operation already in progress.

use std::process::Command;

use super::{CheckoutFailureKind, CheckoutRuntime, Fixture, LocalCheckout, git, git_output};

#[test]
fn pull_refuses_while_a_merge_is_in_progress_and_keeps_its_resolutions() {
    let fixture = Fixture::new();
    let repo = &fixture.repo;
    let remote = fixture.temp.path().join("remote.git");
    let remote_path = remote.to_str().expect("UTF-8 remote path");
    git(
        fixture.temp.path(),
        &["init", "--bare", "-b", "main", remote_path],
    );
    git(repo, &["remote", "add", "origin", remote_path]);
    git(repo, &["push", "-u", "origin", "main"]);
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
    std::fs::write(repo.join("tracked.txt"), "resolved\n").expect("write resolution");
    git(repo, &["add", "tracked.txt"]);
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));

    let error = runtime
        .pull(repo.to_str().expect("UTF-8 repository path"))
        .expect_err("pull must be refused");

    assert!(repo.join(".git/MERGE_HEAD").exists());
    assert_eq!(git_output(repo, &["show", ":tracked.txt"]), "resolved");
    assert_eq!(error.kind, CheckoutFailureKind::NotAllowed);
    assert_eq!(
        error.message,
        "Finish or abort the operation in progress before pulling"
    );
}
