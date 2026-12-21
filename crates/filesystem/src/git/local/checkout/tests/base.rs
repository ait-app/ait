use super::*;
use crate::git::ports::checkout::AheadBehind;
use crate::git::ports::summary::SummaryRuntime;

/// `main` with one commit, `develop` one commit ahead of it, and `feature` one commit ahead of
/// `develop`, checked out.
fn stacked() -> (Fixture, LocalCheckout) {
    let fixture = Fixture::new();
    git(&fixture.repo, &["checkout", "-b", "develop"]);
    std::fs::write(fixture.repo.join("develop.txt"), "develop\n").unwrap();
    git(&fixture.repo, &["add", "develop.txt"]);
    git(&fixture.repo, &["commit", "-m", "develop change"]);
    git(&fixture.repo, &["checkout", "-b", "feature"]);
    std::fs::write(fixture.repo.join("feature.txt"), "feature\n").unwrap();
    git(&fixture.repo, &["add", "feature.txt"]);
    git(&fixture.repo, &["commit", "-m", "feature change"]);
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));
    (fixture, runtime)
}

fn base_diff_paths(runtime: &LocalCheckout, cwd: &str) -> Vec<String> {
    runtime
        .diff(
            cwd,
            &CheckoutDiffCompare {
                mode: CheckoutDiffMode::Base,
                base_ref: None,
                ignore_whitespace: false,
            },
        )
        .unwrap()
        .files
        .into_iter()
        .map(|file| file.path)
        .collect()
}

#[test]
fn a_recorded_base_replaces_the_default_branch_in_status_history_and_diff() {
    let (fixture, runtime) = stacked();
    let cwd = fixture.repo.to_str().unwrap();
    let status = runtime.status(cwd).unwrap();
    assert_eq!(status.base_ref.as_deref(), Some("main"));
    assert_eq!(
        status.ahead_behind,
        Some(AheadBehind {
            ahead: 2,
            behind: 0
        })
    );
    assert_eq!(
        base_diff_paths(&runtime, cwd),
        ["develop.txt", "feature.txt"]
    );

    runtime.set_base(cwd, "develop").unwrap();

    let status = runtime.status(cwd).unwrap();
    assert_eq!(status.base_ref.as_deref(), Some("develop"));
    assert_eq!(
        status.ahead_behind,
        Some(AheadBehind {
            ahead: 1,
            behind: 0
        })
    );
    let commits = runtime.commits(cwd).unwrap();
    assert_eq!(commits.base_ref.as_deref(), Some("develop"));
    assert_eq!(
        commits
            .commits
            .iter()
            .filter(|commit| !commit.is_on_base)
            .map(|commit| commit.subject.as_str())
            .collect::<Vec<_>>(),
        ["feature change"]
    );
    assert_eq!(base_diff_paths(&runtime, cwd), ["feature.txt"]);
}

#[test]
fn a_recorded_base_follows_the_worktree_across_renames_and_new_branches() {
    let (fixture, runtime) = stacked();
    let cwd = fixture.repo.to_str().unwrap();
    runtime.set_base(cwd, "develop").unwrap();

    git(&fixture.repo, &["branch", "-m", "renamed"]);
    assert_eq!(
        runtime.status(cwd).unwrap().base_ref.as_deref(),
        Some("develop")
    );
    git(&fixture.repo, &["checkout", "-b", "another"]);
    assert_eq!(
        runtime.status(cwd).unwrap().base_ref.as_deref(),
        Some("develop")
    );
}

#[test]
fn a_recorded_base_belongs_to_one_worktree() {
    let (fixture, runtime) = stacked();
    let linked = fixture.temp.path().join("linked");
    git(
        &fixture.repo,
        &["worktree", "add", "-b", "other", linked.to_str().unwrap()],
    );
    runtime
        .set_base(linked.to_str().unwrap(), "develop")
        .unwrap();

    assert_eq!(
        runtime
            .status(linked.to_str().unwrap())
            .unwrap()
            .base_ref
            .as_deref(),
        Some("develop")
    );
    assert_eq!(
        runtime
            .status(fixture.repo.to_str().unwrap())
            .unwrap()
            .base_ref
            .as_deref(),
        Some("main")
    );
}

#[test]
fn set_base_accepts_local_and_origin_branches_by_name_or_reference() {
    let (fixture, runtime) = stacked();
    let cwd = fixture.repo.to_str().unwrap();
    git(
        &fixture.repo,
        &["update-ref", "refs/remotes/origin/release", "main"],
    );
    for (requested, recorded) in [
        ("develop", "develop"),
        ("refs/heads/develop", "develop"),
        ("origin/release", "release"),
        ("refs/remotes/origin/release", "release"),
        ("release", "release"),
    ] {
        runtime.set_base(cwd, requested).unwrap();
        assert_eq!(
            runtime.status(cwd).unwrap().base_ref.as_deref(),
            Some(recorded),
            "{requested}"
        );
    }
}

#[test]
fn set_base_rejects_missing_foreign_and_malformed_branches() {
    let (fixture, runtime) = stacked();
    let cwd = fixture.repo.to_str().unwrap();
    runtime.set_base(cwd, "develop").unwrap();
    git(
        &fixture.repo,
        &["update-ref", "refs/remotes/upstream/release", "main"],
    );

    let missing = runtime.set_base(cwd, "absent").unwrap_err();
    assert_eq!(missing.kind, CheckoutFailureKind::Unknown);
    assert!(missing.message.contains("Base branch not found"));
    let foreign = runtime
        .set_base(cwd, "refs/remotes/upstream/release")
        .unwrap_err();
    assert!(foreign.message.contains("No local merge target"));
    for malformed in ["", "--force", "a b", "a..b", "HEAD"] {
        assert_eq!(
            runtime.set_base(cwd, malformed).unwrap_err().kind,
            CheckoutFailureKind::NotAllowed,
            "{malformed}"
        );
    }
    assert!(
        runtime
            .set_base("/nonexistent/checkout", "develop")
            .is_err()
    );

    assert_eq!(
        runtime.status(cwd).unwrap().base_ref.as_deref(),
        Some("develop")
    );
}

#[test]
fn a_recorded_base_whose_branch_is_gone_falls_back_to_the_default_branch() {
    let (fixture, runtime) = stacked();
    let cwd = fixture.repo.to_str().unwrap();
    git(&fixture.repo, &["branch", "gone", "develop"]);
    runtime.set_base(cwd, "gone").unwrap();
    assert_eq!(
        runtime.status(cwd).unwrap().base_ref.as_deref(),
        Some("gone")
    );
    git(&fixture.repo, &["branch", "-D", "gone"]);

    let status = runtime.status(cwd).unwrap();
    assert_eq!(status.base_ref.as_deref(), Some("main"));
    assert_eq!(
        status.ahead_behind,
        Some(AheadBehind {
            ahead: 2,
            behind: 0
        })
    );
    let summary = runtime.sidebar_summary(cwd).unwrap();
    assert_eq!(summary.base_ref.as_deref(), Some("main"));
    assert_eq!(summary.git.unwrap().ahead_behind, Some((2, 0)));
    assert_eq!(
        runtime.commits(cwd).unwrap().base_ref.as_deref(),
        Some("main")
    );
    assert_eq!(
        base_diff_paths(&runtime, cwd),
        ["develop.txt", "feature.txt"]
    );

    // The record is kept: the branch coming back, here only on origin, restores it.
    git(
        &fixture.repo,
        &["update-ref", "refs/remotes/origin/gone", "develop"],
    );
    assert_eq!(
        runtime.status(cwd).unwrap().base_ref.as_deref(),
        Some("gone")
    );
    assert_eq!(
        runtime.sidebar_summary(cwd).unwrap().base_ref.as_deref(),
        Some("gone")
    );
}

#[test]
fn merges_without_a_requested_base_use_the_recorded_one() {
    let (fixture, runtime) = stacked();
    let cwd = fixture.repo.to_str().unwrap();
    runtime.set_base(cwd, "develop").unwrap();
    git(&fixture.repo, &["checkout", "develop"]);
    std::fs::write(fixture.repo.join("later.txt"), "later\n").unwrap();
    git(&fixture.repo, &["add", "later.txt"]);
    git(&fixture.repo, &["commit", "-m", "later develop change"]);
    git(&fixture.repo, &["checkout", "feature"]);
    let main = git_output(&fixture.repo, &["rev-parse", "main"]);

    runtime.merge_from_base(cwd, None, true).unwrap();
    assert!(fixture.repo.join("later.txt").exists());
    runtime
        .merge_to_base(cwd, None, CheckoutMergeStrategy::Merge, true)
        .unwrap();

    assert_eq!(
        git_output(&fixture.repo, &["rev-parse", "develop"]),
        git_output(&fixture.repo, &["rev-parse", "feature"])
    );
    assert_eq!(git_output(&fixture.repo, &["rev-parse", "main"]), main);
}

#[test]
fn the_sidebar_summary_counts_against_the_recorded_base() {
    let (fixture, runtime) = stacked();
    let cwd = fixture.repo.to_str().unwrap();
    let before = runtime.sidebar_summary(cwd).unwrap().git.unwrap();
    assert_eq!(before.ahead_behind, Some((2, 0)));
    assert_eq!(before.diff_stat.map(|stat| stat.additions), Some(2));

    runtime.set_base(cwd, "develop").unwrap();
    // The remote copy of the base is preferred, as it is for the default branch.
    git(
        &fixture.repo,
        &["update-ref", "refs/remotes/origin/develop", "develop"],
    );
    git(&fixture.repo, &["checkout", "develop"]);
    git(
        &fixture.repo,
        &["commit", "--allow-empty", "-m", "local develop only"],
    );
    git(&fixture.repo, &["checkout", "feature"]);

    let after = runtime.sidebar_summary(cwd).unwrap().git.unwrap();
    assert_eq!(after.ahead_behind, Some((1, 0)));
    assert_eq!(after.diff_stat.map(|stat| stat.additions), Some(1));
    let status = runtime.status(cwd).unwrap();
    assert_eq!(
        status
            .ahead_behind
            .map(|counts| (counts.ahead, counts.behind)),
        after.ahead_behind
    );
}
