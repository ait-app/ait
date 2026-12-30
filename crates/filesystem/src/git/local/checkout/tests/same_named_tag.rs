//! A tag that shares its name with a branch must not stand in for the branch.

use std::path::{Path, PathBuf};

use super::{CheckoutMergeStrategy, CheckoutRuntime, Fixture, LocalCheckout, git, git_output};

/// Commit `file` on the checked-out branch and return the commit.
fn commit_file(repo: &Path, file: &str, message: &str) -> String {
    std::fs::write(repo.join(file), message).expect("write committed file");
    git(repo, &["add", file]);
    git(repo, &["commit", "-m", message]);
    git_output(repo, &["rev-parse", "HEAD"])
}

/// Add a bare `origin` holding `main`.
fn add_origin(fixture: &Fixture) -> PathBuf {
    let remote = fixture.temp.path().join("remote.git");
    let remote_path = remote.to_str().expect("UTF-8 remote path");
    git(
        fixture.temp.path(),
        &["init", "--bare", "-b", "main", remote_path],
    );
    git(&fixture.repo, &["remote", "add", "origin", remote_path]);
    git(&fixture.repo, &["push", "-u", "origin", "main"]);
    remote
}

fn runtime(fixture: &Fixture) -> LocalCheckout {
    LocalCheckout::new(fixture.temp.path().join("managed"))
}

fn cwd(fixture: &Fixture) -> &str {
    fixture.repo.to_str().expect("UTF-8 repository path")
}

#[test]
fn status_names_the_branch_when_a_tag_shares_its_name() {
    let fixture = Fixture::new();
    git(&fixture.repo, &["checkout", "-b", "feature"]);
    git(&fixture.repo, &["tag", "feature"]);

    let status = runtime(&fixture).status(cwd(&fixture)).expect("status");

    assert_eq!(status.current_branch.as_deref(), Some("feature"));
}

#[test]
fn push_publishes_a_branch_that_shares_its_name_with_a_tag() {
    let fixture = Fixture::new();
    let remote = add_origin(&fixture);
    git(&fixture.repo, &["checkout", "-b", "feature"]);
    git(&fixture.repo, &["tag", "feature"]);
    let tip = commit_file(&fixture.repo, "feature.txt", "feature change");

    runtime(&fixture).push(cwd(&fixture)).expect("push");

    assert_eq!(
        git_output(&remote, &["rev-parse", "refs/heads/feature"]),
        tip
    );
    assert_eq!(
        git_output(&fixture.repo, &["config", "branch.feature.merge"]),
        "refs/heads/feature"
    );
}

#[test]
fn push_honors_the_upstream_of_a_branch_that_shares_its_name_with_a_tag() {
    let fixture = Fixture::new();
    let remote = add_origin(&fixture);
    git(&fixture.repo, &["checkout", "-b", "feature"]);
    git(&fixture.repo, &["push", "-u", "origin", "feature:review"]);
    git(&fixture.repo, &["tag", "feature"]);
    let tip = commit_file(&fixture.repo, "feature.txt", "feature change");

    runtime(&fixture).push(cwd(&fixture)).expect("push");

    assert_eq!(
        git_output(
            &remote,
            &[
                "for-each-ref",
                "--format=%(refname) %(objectname)",
                "refs/heads"
            ]
        ),
        format!(
            "refs/heads/main {}\nrefs/heads/review {tip}",
            git_output(&fixture.repo, &["rev-parse", "main"])
        )
    );
}

/// Diverge `feature` and `main` by one commit each, tag the fork point `tag`, and check out
/// `feature`; returns the tips of `feature` and `main`.
fn diverged_branches(fixture: &Fixture, tag: &str) -> (String, String) {
    let repo = &fixture.repo;
    git(repo, &["tag", tag]);
    git(repo, &["checkout", "-b", "feature"]);
    let feature = commit_file(repo, "feature.txt", "feature change");
    git(repo, &["checkout", "main"]);
    let main = commit_file(repo, "main.txt", "main change");
    git(repo, &["checkout", "feature"]);
    (feature, main)
}

fn parents(repo: &Path, revision: &str) -> String {
    git_output(repo, &["log", "-1", "--format=%P", revision])
}

fn subject(repo: &Path, revision: &str) -> String {
    git_output(repo, &["log", "-1", "--format=%s", revision])
}

#[test]
fn merge_to_base_merges_the_branch_when_a_tag_shares_its_name() {
    let fixture = Fixture::new();
    let (feature, main) = diverged_branches(&fixture, "feature");

    runtime(&fixture)
        .merge_to_base(
            cwd(&fixture),
            Some("main"),
            CheckoutMergeStrategy::Merge,
            true,
        )
        .expect("merge");

    assert_eq!(parents(&fixture.repo, "main"), format!("{main} {feature}"));
    assert_eq!(subject(&fixture.repo, "main"), "Merge branch 'feature'");
    assert_eq!(
        git_output(&fixture.repo, &["symbolic-ref", "HEAD"]),
        "refs/heads/feature"
    );
}

#[test]
fn squash_merge_to_base_takes_the_branch_when_a_tag_shares_its_name() {
    let fixture = Fixture::new();
    diverged_branches(&fixture, "feature");

    runtime(&fixture)
        .merge_to_base(
            cwd(&fixture),
            Some("main"),
            CheckoutMergeStrategy::Squash,
            true,
        )
        .expect("squash merge");

    assert_eq!(
        subject(&fixture.repo, "main"),
        "Squash merge feature into main"
    );
    assert_eq!(
        git_output(&fixture.repo, &["show", "main:feature.txt"]),
        "feature change"
    );
}

#[test]
fn merge_from_base_merges_the_branch_when_a_tag_shares_its_name() {
    let fixture = Fixture::new();
    let (feature, main) = diverged_branches(&fixture, "main");

    runtime(&fixture)
        .merge_from_base(cwd(&fixture), Some("main"), true)
        .expect("merge");

    assert_eq!(parents(&fixture.repo, "HEAD"), format!("{feature} {main}"));
    assert_eq!(
        subject(&fixture.repo, "HEAD"),
        "Merge branch 'main' into feature"
    );
}

#[test]
fn merge_from_base_names_the_remote_tracking_branch_it_merges() {
    let fixture = Fixture::new();
    add_origin(&fixture);
    let (feature, main) = diverged_branches(&fixture, "v1");
    git(&fixture.repo, &["push", "origin", "main"]);
    git(&fixture.repo, &["branch", "-f", "main", "main~1"]);

    runtime(&fixture)
        .merge_from_base(cwd(&fixture), Some("main"), true)
        .expect("merge");

    assert_eq!(parents(&fixture.repo, "HEAD"), format!("{feature} {main}"));
    assert_eq!(
        subject(&fixture.repo, "HEAD"),
        "Merge remote-tracking branch 'origin/main' into feature"
    );
}
