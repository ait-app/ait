//! Reads that must not run commands or follow layouts named by repository configuration.

use super::{CheckoutRuntime, Fixture, LocalCheckout, git, git_output};
use crate::git::ports::checkout::{
    CheckoutDiffCompare, CheckoutDiffMode, DiffLineKind, ParsedDiffFile,
};

fn added_lines(file: &ParsedDiffFile) -> Vec<&str> {
    file.hunks
        .iter()
        .flat_map(|hunk| &hunk.lines)
        .filter(|line| line.kind == DiffLineKind::Add)
        .map(|line| line.content.as_str())
        .collect()
}

#[test]
fn diffs_show_file_content_without_running_textconv_drivers() {
    let fixture = Fixture::new();
    let repo = &fixture.repo;
    let cwd = repo.to_str().expect("UTF-8 repository path");
    std::fs::write(repo.join(".gitattributes"), "*.txt diff=upper\n").expect("write attributes");
    git(repo, &["config", "diff.upper.textconv", "tr a-z A-Z <"]);
    git(repo, &["add", ".gitattributes"]);
    git(repo, &["commit", "-m", "attributes"]);
    std::fs::write(repo.join("tracked.txt"), "one\ntwo\n").expect("write tracked change");
    std::fs::write(repo.join("new.txt"), "fresh\n").expect("write untracked file");
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));

    let uncommitted = runtime
        .diff(
            cwd,
            &CheckoutDiffCompare {
                mode: CheckoutDiffMode::Uncommitted,
                base_ref: None,
                ignore_whitespace: false,
            },
        )
        .expect("uncommitted diff");
    git(repo, &["add", "-A"]);
    git(repo, &["commit", "-m", "changes"]);
    let sha = git_output(repo, &["rev-parse", "HEAD"]);
    let committed = runtime
        .commit_file_diff(cwd, &sha, "tracked.txt")
        .expect("commit file diff")
        .expect("tracked.txt changed");

    let untracked = &uncommitted.files[0];
    let tracked = &uncommitted.files[1];
    assert_eq!(untracked.path, "new.txt");
    assert_eq!(added_lines(untracked), ["fresh"]);
    assert_eq!(tracked.path, "tracked.txt");
    assert_eq!(added_lines(tracked), ["two"]);
    assert_eq!(added_lines(&committed), ["two"]);
}

#[test]
fn a_git_directory_found_without_a_work_tree_is_not_read_as_a_checkout() {
    let fixture = Fixture::new();
    let embedded = fixture.repo.join("embedded.git");
    let embedded_path = embedded.to_str().expect("UTF-8 embedded path");
    git(&fixture.repo, &["init", "--bare", embedded_path]);
    // Its configuration would otherwise point Git, and every driver it names, at any directory.
    git(&embedded, &["config", "core.bare", "false"]);
    git(
        &embedded,
        &[
            "config",
            "core.worktree",
            fixture.repo.to_str().expect("UTF-8 repository path"),
        ],
    );
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));

    let status = runtime.status(embedded_path).expect("status");

    assert!(!status.is_git);
}
