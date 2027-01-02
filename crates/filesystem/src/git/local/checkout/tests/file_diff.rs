use super::*;
use crate::git::ports::checkout::DiffLineKind;

#[test]
fn committed_renames_and_subdirectory_reads_keep_repository_paths() {
    let fixture = Fixture::new();
    std::fs::create_dir(fixture.repo.join("nested")).unwrap();
    let content = "stable original line\n".repeat(30);
    std::fs::write(fixture.repo.join("old.txt"), &content).unwrap();
    git(&fixture.repo, &["add", "-A"]);
    git(&fixture.repo, &["commit", "-m", "original"]);
    git(&fixture.repo, &["mv", "old.txt", "new.txt"]);
    std::fs::write(
        fixture.repo.join("new.txt"),
        format!("{content}last line\n"),
    )
    .unwrap();
    git(&fixture.repo, &["commit", "-am", "rename and edit"]);
    let sha = git_output(&fixture.repo, &["rev-parse", "HEAD"]);
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));
    let file = runtime
        .commit_file_diff(
            fixture.repo.join("nested").to_str().unwrap(),
            &sha,
            "new.txt",
        )
        .unwrap()
        .unwrap();
    assert_eq!(file.old_path.as_deref(), Some("old.txt"));
    assert_eq!(file.additions, 1);
    assert!(!file.is_new);
    std::fs::write(fixture.repo.join("new.txt"), "temporary edit\n").unwrap();
    runtime
        .discard_changes(
            fixture.repo.join("nested").to_str().unwrap(),
            &["new.txt".to_owned()],
        )
        .unwrap();
    assert_eq!(
        std::fs::read_to_string(fixture.repo.join("new.txt")).unwrap(),
        format!("{content}last line\n")
    );
}

#[test]
#[cfg(unix)]
fn quoted_filenames_remain_addressable_in_commit_lists_and_patches() {
    let fixture = Fixture::new();
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));
    for path in [
        "quote\"file.txt",
        "tab\tfile.txt",
        "new\nline.txt",
        "slash\\file.txt",
    ] {
        std::fs::write(fixture.repo.join(path), "quoted file\n").unwrap();
    }
    git(&fixture.repo, &["add", "-A"]);
    git(&fixture.repo, &["commit", "-m", "quoted paths"]);
    let sha = git_output(&fixture.repo, &["rev-parse", "HEAD"]);
    let commits = runtime.commits(fixture.repo.to_str().unwrap()).unwrap();
    for path in [
        "quote\"file.txt",
        "tab\tfile.txt",
        "new\nline.txt",
        "slash\\file.txt",
    ] {
        let file = runtime
            .commit_file_diff(fixture.repo.to_str().unwrap(), &sha, path)
            .unwrap()
            .unwrap();
        assert_eq!(file.path, path);
        assert_eq!(file.additions, 1);
        assert!(
            commits
                .commits
                .iter()
                .any(|commit| commit.files.iter().any(|file| file.path == path))
        );
    }
}

#[test]
#[cfg(unix)]
fn commit_file_diff_treats_metacharacters_as_literal_file_names() {
    let fixture = Fixture::new();
    for path in [
        "[page].txt",
        "p.txt",
        ":(literal)literal.txt",
        "literal.txt",
    ] {
        std::fs::write(fixture.repo.join(path), "literal file\n").unwrap();
    }
    git(&fixture.repo, &["add", "-A"]);
    git(&fixture.repo, &["commit", "-m", "special file names"]);
    let sha = git_output(&fixture.repo, &["rev-parse", "HEAD"]);
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));

    for path in ["[page].txt", ":(literal)literal.txt"] {
        let file = runtime
            .commit_file_diff(fixture.repo.to_str().unwrap(), &sha, path)
            .unwrap()
            .expect("literal file should have a diff");
        assert_eq!(file.path, path);
        assert_eq!(file.additions, 1);
    }
}

#[test]
fn binary_marker_in_text_does_not_hide_a_commit_diff() {
    let fixture = Fixture::new();
    std::fs::write(
        fixture.repo.join("tracked.txt"),
        "Binary files are documented here\n",
    )
    .unwrap();
    git(&fixture.repo, &["add", "tracked.txt"]);
    git(&fixture.repo, &["commit", "-m", "document binary files"]);
    let sha = git_output(&fixture.repo, &["rev-parse", "HEAD"]);
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));

    let file = runtime
        .commit_file_diff(fixture.repo.to_str().unwrap(), &sha, "tracked.txt")
        .unwrap()
        .expect("text mentioning binary files should remain visible");
    assert_eq!(file.additions, 1);
    assert_eq!(file.deletions, 1);
    assert!(file.status.is_none());
}

#[test]
fn blank_context_lines_survive_suppress_blank_empty() {
    let fixture = Fixture::new();
    git(
        &fixture.repo,
        &["config", "diff.suppressBlankEmpty", "true"],
    );
    std::fs::write(fixture.repo.join("tracked.txt"), "one\n\nthree\n").unwrap();
    git(&fixture.repo, &["commit", "-am", "blank line"]);
    std::fs::write(fixture.repo.join("tracked.txt"), "one\n\nchanged\n").unwrap();
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));
    let diff = runtime
        .diff(
            fixture.repo.to_str().unwrap(),
            &CheckoutDiffCompare {
                mode: CheckoutDiffMode::Uncommitted,
                base_ref: None,
                ignore_whitespace: false,
            },
        )
        .unwrap();
    let lines = diff.files[0].hunks[0]
        .lines
        .iter()
        .map(|line| (line.kind, line.content.as_str()))
        .collect::<Vec<_>>();
    assert_eq!(
        lines[1..],
        [
            (DiffLineKind::Context, "one"),
            (DiffLineKind::Context, ""),
            (DiffLineKind::Remove, "three"),
            (DiffLineKind::Add, "changed"),
        ]
    );
}

#[test]
fn discard_removes_untracked_files_hidden_by_show_untracked_files() {
    let fixture = Fixture::new();
    git(
        &fixture.repo,
        &["config", "status.showUntrackedFiles", "no"],
    );
    std::fs::create_dir(fixture.repo.join("scratch")).unwrap();
    std::fs::write(fixture.repo.join("scratch/note.txt"), "remove me\n").unwrap();
    std::fs::write(fixture.repo.join("untracked.txt"), "remove me\n").unwrap();
    std::fs::write(fixture.repo.join("kept.txt"), "keep me\n").unwrap();
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));
    runtime
        .discard_changes(
            fixture.repo.to_str().unwrap(),
            &["untracked.txt".to_owned(), "scratch".to_owned()],
        )
        .unwrap();
    assert!(!fixture.repo.join("untracked.txt").exists());
    assert!(!fixture.repo.join("scratch").exists());
    assert!(fixture.repo.join("kept.txt").exists());
}

#[test]
fn root_commit_lists_its_files_when_show_root_is_off() {
    let fixture = Fixture::new();
    git(&fixture.repo, &["config", "log.showRoot", "false"]);
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));
    let cwd = fixture.repo.to_str().unwrap();
    let commits = runtime.commits(cwd).unwrap();
    let root = commits.commits.last().unwrap();
    assert_eq!(root.subject, "base subject");
    assert_eq!(root.files.len(), 1);
    assert_eq!(root.files[0].path, "tracked.txt");
    assert_eq!(root.files[0].status, Some(CheckoutCommitFileStatus::Added));
    let file = runtime
        .commit_file_diff(cwd, &root.sha, "tracked.txt")
        .unwrap()
        .unwrap();
    assert!(file.is_new);
    assert_eq!(file.additions, 1);
}

#[test]
fn commit_history_read_in_a_subdirectory_keeps_repository_paths_under_diff_relative() {
    let fixture = Fixture::new();
    let nested = fixture.repo.join("nested");
    std::fs::create_dir(&nested).unwrap();
    std::fs::write(nested.join("inner.txt"), "inner\n").unwrap();
    std::fs::write(fixture.repo.join("outer.txt"), "outer\n").unwrap();
    git(&fixture.repo, &["add", "-A"]);
    git(&fixture.repo, &["commit", "-m", "inner and outer"]);
    git(&fixture.repo, &["config", "diff.relative", "true"]);
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));

    let commits = runtime.commits(nested.to_str().unwrap()).unwrap();

    assert_eq!(commits.commits[0].subject, "inner and outer");
    assert_eq!(
        commits.commits[0]
            .files
            .iter()
            .map(|file| file.path.as_str())
            .collect::<Vec<_>>(),
        ["nested/inner.txt", "outer.txt"]
    );
}
