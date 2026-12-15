use super::*;

fn all_compare(base_ref: Option<&str>) -> CheckoutDiffCompare {
    CheckoutDiffCompare {
        mode: CheckoutDiffMode::All,
        base_ref: base_ref.map(str::to_owned),
        ignore_whitespace: false,
    }
}

fn all_diff(runtime: &LocalCheckout, fixture: &Fixture, base_ref: Option<&str>) -> Vec<String> {
    runtime
        .diff(fixture.repo.to_str().unwrap(), &all_compare(base_ref))
        .unwrap()
        .files
        .into_iter()
        .map(|file| format!("{} +{} -{}", file.path, file.additions, file.deletions))
        .collect()
}

/// `feature` checked out, one commit ahead of `main`.
fn feature_branch() -> (Fixture, LocalCheckout) {
    let fixture = Fixture::new();
    git(&fixture.repo, &["checkout", "-b", "feature"]);
    std::fs::write(fixture.repo.join("committed.txt"), "committed\n").unwrap();
    git(&fixture.repo, &["add", "committed.txt"]);
    git(&fixture.repo, &["commit", "-m", "Committed feature"]);
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));
    (fixture, runtime)
}

#[test]
fn all_diff_joins_committed_and_working_tree_changes_against_the_merge_base() {
    let (fixture, runtime) = feature_branch();
    // A base that moved on after the branch point contributes nothing.
    git(&fixture.repo, &["checkout", "main"]);
    std::fs::write(fixture.repo.join("upstream.txt"), "upstream\n").unwrap();
    git(&fixture.repo, &["add", "upstream.txt"]);
    git(&fixture.repo, &["commit", "-m", "Upstream change"]);
    git(&fixture.repo, &["checkout", "feature"]);
    assert_eq!(
        all_diff(&runtime, &fixture, Some("main")),
        ["committed.txt +1 -0"]
    );

    std::fs::write(fixture.repo.join("committed.txt"), "committed\nedited\n").unwrap();
    std::fs::write(fixture.repo.join("tracked.txt"), "two\n").unwrap();
    std::fs::write(fixture.repo.join("staged.txt"), "staged\n").unwrap();
    git(&fixture.repo, &["add", "staged.txt"]);
    std::fs::write(fixture.repo.join("untracked.txt"), "untracked\n").unwrap();

    let expected = [
        "committed.txt +2 -0",
        "staged.txt +1 -0",
        "tracked.txt +1 -1",
        "untracked.txt +1 -0",
    ];
    assert_eq!(all_diff(&runtime, &fixture, Some("main")), expected);
    // Without a requested base the default branch is the base.
    assert_eq!(all_diff(&runtime, &fixture, None), expected);
    // A detached HEAD is still compared against the base branch.
    git(&fixture.repo, &["checkout", "--detach"]);
    assert_eq!(all_diff(&runtime, &fixture, None), expected);
}

#[test]
fn all_diff_hides_whitespace_only_edits_on_request_and_bounds_untracked_files() {
    let (fixture, runtime) = feature_branch();
    std::fs::write(fixture.repo.join("tracked.txt"), "one  \n").unwrap();
    let cwd = fixture.repo.to_str().unwrap();
    let mut compare = all_compare(Some("main"));
    compare.ignore_whitespace = true;
    let paths = |compare: &CheckoutDiffCompare| {
        let diff = runtime.diff(cwd, compare).unwrap();
        diff.files
            .into_iter()
            .map(|file| file.path)
            .collect::<Vec<_>>()
    };
    assert_eq!(paths(&compare), ["committed.txt"]);
    compare.ignore_whitespace = false;
    assert_eq!(paths(&compare), ["committed.txt", "tracked.txt"]);

    for index in 0..=crate::git::local::checkout::UNTRACKED_DIFF_LIMIT {
        std::fs::write(fixture.repo.join(format!("new-{index}.txt")), "new\n").unwrap();
    }
    let oversized = runtime.diff(cwd, &compare).unwrap();
    assert!(oversized.diff_too_large);
    assert!(oversized.files.is_empty());
}

#[test]
fn all_diff_on_the_base_branch_shows_what_origin_does_not_have() {
    let fixture = Fixture::new();
    git(
        &fixture.repo,
        &["update-ref", "refs/remotes/origin/main", "main"],
    );
    std::fs::write(fixture.repo.join("unpushed.txt"), "unpushed\n").unwrap();
    git(&fixture.repo, &["add", "unpushed.txt"]);
    git(&fixture.repo, &["commit", "-m", "Unpushed"]);
    std::fs::write(fixture.repo.join("working.txt"), "working\n").unwrap();
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));
    assert_eq!(
        all_diff(&runtime, &fixture, None),
        ["unpushed.txt +1 -0", "working.txt +1 -0"]
    );
}

#[test]
fn all_diff_compares_against_head_without_a_base_or_a_common_ancestor() {
    let fixture = Fixture::new();
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));
    git(&fixture.repo, &["checkout", "--orphan", "unrelated"]);
    // The root differs from `main`, so a comparison against `main` itself would list it.
    std::fs::write(fixture.repo.join("tracked.txt"), "unrelated\n").unwrap();
    git(&fixture.repo, &["add", "tracked.txt"]);
    git(&fixture.repo, &["commit", "-m", "Unrelated root"]);
    std::fs::write(fixture.repo.join("working.txt"), "working\n").unwrap();
    assert_eq!(
        all_diff(&runtime, &fixture, Some("main")),
        ["working.txt +1 -0"]
    );

    // No default branch resolves once neither `main` nor `master` exists.
    git(&fixture.repo, &["branch", "-D", "main"]);
    assert_eq!(all_diff(&runtime, &fixture, None), ["working.txt +1 -0"]);
}

#[test]
fn all_diff_compares_against_head_when_the_base_branch_is_gone() {
    let fixture = Fixture::new();
    // What a pruned fetch leaves behind after the remote renamed its default branch.
    git(
        &fixture.repo,
        &[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/gone",
        ],
    );
    std::fs::write(fixture.repo.join("tracked.txt"), "two\n").unwrap();
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));
    let cwd = fixture.repo.to_str().unwrap();
    assert_eq!(
        runtime.status(cwd).unwrap().base_ref.as_deref(),
        Some("gone")
    );
    for base_ref in [None, Some("gone")] {
        assert_eq!(
            all_diff(&runtime, &fixture, base_ref),
            ["tracked.txt +1 -1"],
            "{base_ref:?}"
        );
    }
    // The committed comparison has nothing to fall back to.
    let mut committed = all_compare(Some("gone"));
    committed.mode = CheckoutDiffMode::Base;
    assert!(runtime.diff(cwd, &committed).is_err());
}

#[test]
fn all_diff_of_an_unborn_checkout_lists_its_files_as_new() {
    let fixture = Fixture::new();
    git(&fixture.repo, &["checkout", "--orphan", "unborn"]);
    std::fs::write(fixture.repo.join("working.txt"), "working\n").unwrap();
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));
    // The orphan checkout keeps `tracked.txt` staged; `main` is no ancestor of an unborn HEAD.
    assert_eq!(
        all_diff(&runtime, &fixture, Some("main")),
        ["tracked.txt +1 -0", "working.txt +1 -0"]
    );
}
