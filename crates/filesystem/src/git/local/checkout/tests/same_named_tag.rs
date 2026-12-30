//! A tag that shares its name with a branch must not stand in for the branch.

use std::path::{Path, PathBuf};

use super::{CheckoutRuntime, Fixture, LocalCheckout, git, git_output};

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
