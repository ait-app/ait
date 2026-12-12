use super::*;
use crate::git::ports::checkout::CheckoutRuntimeError;

const UNCOMMITTED: &str = "Working directory has uncommitted changes.";

#[test]
fn switch_reports_a_missing_branch_before_a_dirty_tree() {
    let fixture = Fixture::new();
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));
    std::fs::write(fixture.repo.join("tracked.txt"), "dirty\n").unwrap();

    let error = runtime
        .switch_branch(fixture.repo.to_str().unwrap(), "missing")
        .unwrap_err();

    assert_eq!(error.message, "Branch not found: missing");
}

#[test]
fn switch_refuses_a_branch_held_by_another_worktree_whether_or_not_the_tree_is_dirty() {
    let fixture = Fixture::new();
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));
    let holder = fixture.temp.path().join("holder-worktree");
    git(
        &fixture.repo,
        &["worktree", "add", "-b", "feature", holder.to_str().unwrap()],
    );
    let cwd = fixture.repo.to_str().unwrap();

    let clean = runtime.switch_branch(cwd, "feature").unwrap_err();
    std::fs::write(fixture.repo.join("tracked.txt"), "dirty\n").unwrap();
    let dirty = runtime.switch_branch(cwd, "feature").unwrap_err();

    for error in [clean, dirty] {
        assert_eq!(error.kind, CheckoutFailureKind::NotAllowed);
        assert!(
            error
                .message
                .starts_with("Branch feature is checked out in another worktree at ")
        );
        assert!(
            error.message.contains("holder-worktree"),
            "{}",
            error.message
        );
        assert!(!error.message.contains("uncommitted"));
    }
    assert_eq!(
        git_output(&fixture.repo, &["symbolic-ref", "--short", "HEAD"]),
        "main"
    );
    assert_eq!(
        runtime
            .switch_branch(holder.to_str().unwrap(), "feature")
            .unwrap(),
        CheckoutBranchSource::Local
    );
}

#[test]
fn switch_refuses_unmerged_paths_without_offering_a_stash() {
    let fixture = Fixture::new();
    let runtime = LocalCheckout::new(fixture.temp.path().join("managed"));
    git(&fixture.repo, &["checkout", "-b", "other"]);
    std::fs::write(fixture.repo.join("tracked.txt"), "other\n").unwrap();
    git(&fixture.repo, &["commit", "-am", "other side"]);
    git(&fixture.repo, &["checkout", "main"]);
    std::fs::write(fixture.repo.join("tracked.txt"), "main\n").unwrap();
    git(&fixture.repo, &["commit", "-am", "main side"]);
    let merge = Command::new("git")
        .args(["merge", "other"])
        .current_dir(&fixture.repo)
        .output()
        .unwrap();
    assert!(!merge.status.success(), "the merge must stop on a conflict");

    let error = runtime
        .switch_branch(fixture.repo.to_str().unwrap(), "other")
        .unwrap_err();

    assert_eq!(error.kind, CheckoutFailureKind::MergeConflict);
    assert_eq!(
        error.message,
        "Resolve the conflicted files or abort the operation in progress before switching branches."
    );
}

const SUBMODULE_REFUSAL: &str =
    "A submodule was moved, added or removed. Commit or restore it before switching branches.";

#[test]
fn switch_ignores_dirty_content_inside_a_submodule() {
    let fixture = SubmoduleFixture::new();
    std::fs::write(fixture.submodule.join("untracked.txt"), "untracked\n").unwrap();
    std::fs::write(fixture.submodule.join("inner.txt"), "edited\n").unwrap();

    let switched = fixture.switch_to_other().unwrap();

    assert_eq!(switched, CheckoutBranchSource::Local);
    assert_eq!(
        git_output(&fixture.base.repo, &["symbolic-ref", "--short", "HEAD"]),
        "other"
    );
}

#[test]
fn switch_reports_a_dirty_tracked_file_as_uncommitted_beside_a_clean_submodule() {
    let fixture = SubmoduleFixture::new();
    std::fs::write(fixture.base.repo.join("tracked.txt"), "dirty\n").unwrap();

    let error = fixture.switch_to_other().unwrap_err();

    assert_eq!(error.kind, CheckoutFailureKind::Unknown);
    assert_eq!(error.message, UNCOMMITTED);
}

#[test]
fn switch_refuses_a_moved_submodule_without_offering_a_stash() {
    let fixture = SubmoduleFixture::new();
    commit_as_tester(&fixture.submodule, "moved");

    let error = fixture.switch_to_other().unwrap_err();

    assert_eq!(error.kind, CheckoutFailureKind::NotAllowed);
    assert_eq!(error.message, SUBMODULE_REFUSAL);
}

#[test]
fn switch_refuses_a_staged_submodule_move_without_offering_a_stash() {
    let fixture = SubmoduleFixture::new();
    commit_as_tester(&fixture.submodule, "moved");
    git(&fixture.base.repo, &["add", "sub"]);

    let error = fixture.switch_to_other().unwrap_err();

    assert_eq!(error.kind, CheckoutFailureKind::NotAllowed);
    assert_eq!(error.message, SUBMODULE_REFUSAL);
}

#[test]
fn switch_reports_a_moved_submodule_before_a_dirty_tracked_file() {
    let fixture = SubmoduleFixture::new();
    commit_as_tester(&fixture.submodule, "moved");
    std::fs::write(fixture.base.repo.join("tracked.txt"), "dirty\n").unwrap();

    let error = fixture.switch_to_other().unwrap_err();

    assert_eq!(error.kind, CheckoutFailureKind::NotAllowed);
    assert_eq!(error.message, SUBMODULE_REFUSAL);
}

#[test]
fn switch_follows_a_submodule_ignore_setting_of_the_repository() {
    let fixture = SubmoduleFixture::new();
    git(
        &fixture.base.repo,
        &["config", "submodule.sub.ignore", "all"],
    );
    commit_as_tester(&fixture.submodule, "moved");

    let switched = fixture.switch_to_other().unwrap();

    assert_eq!(switched, CheckoutBranchSource::Local);
}

#[test]
fn switch_refuses_a_newly_added_submodule_without_offering_a_stash() {
    let fixture = SubmoduleFixture::new();
    git(
        &fixture.base.repo,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            fixture.submodule.to_str().unwrap(),
            "second",
        ],
    );

    let error = fixture.switch_to_other().unwrap_err();

    assert_eq!(error.kind, CheckoutFailureKind::NotAllowed);
    assert_eq!(error.message, SUBMODULE_REFUSAL);
}

/// Repository on `main` with a committed submodule at `sub` and a second branch `other`.
struct SubmoduleFixture {
    base: Fixture,
    submodule: std::path::PathBuf,
    runtime: LocalCheckout,
}

impl SubmoduleFixture {
    fn new() -> Self {
        let base = Fixture::new();
        let source = base.temp.path().join("submodule-source");
        std::fs::create_dir(&source).unwrap();
        git(&source, &["init", "-b", "main"]);
        std::fs::write(source.join("inner.txt"), "inner\n").unwrap();
        git(&source, &["add", "inner.txt"]);
        commit_as_tester(&source, "inner");
        git(
            &base.repo,
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                source.to_str().unwrap(),
                "sub",
            ],
        );
        git(&base.repo, &["commit", "-m", "add submodule"]);
        git(&base.repo, &["branch", "other"]);
        let submodule = base.repo.join("sub");
        let runtime = LocalCheckout::new(base.temp.path().join("managed"));
        Self {
            base,
            submodule,
            runtime,
        }
    }

    fn switch_to_other(&self) -> Result<CheckoutBranchSource, CheckoutRuntimeError> {
        self.runtime
            .switch_branch(self.base.repo.to_str().unwrap(), "other")
    }
}

/// Commit everything already staged or tracked in `cwd` under a fixed test identity.
fn commit_as_tester(cwd: &Path, message: &str) {
    git(
        cwd,
        &[
            "-c",
            "user.email=server@example.test",
            "-c",
            "user.name=Server Test",
            "commit",
            "--allow-empty",
            "-am",
            message,
        ],
    );
}
