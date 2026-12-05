//! Counting the work that removing a managed checkout would lose.

use super::paseo::commit;
use super::*;

fn create(fixture: &Fixture, slug: &str) -> (OwnedWorktree, PathBuf) {
    let created = fixture
        .adapter()
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: slug.to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: Some("main".to_owned()),
                branch_name: slug.to_owned(),
            },
        })
        .unwrap();
    let root = PathBuf::from(&created.worktree_path);
    let owned = fixture.adapter().owned(&created.worktree_path).unwrap();
    (owned, root)
}

fn unsaved(fixture: &Fixture, owned: &OwnedWorktree) -> UnsavedChanges {
    fixture.adapter().unsaved_changes(owned).unwrap()
}

#[test]
fn a_fresh_checkout_has_nothing_to_lose() {
    let fixture = Fixture::new();
    let (owned, _root) = create(&fixture, "fresh");

    assert_eq!(unsaved(&fixture, &owned), UnsavedChanges::default());
}

#[test]
fn the_seeded_project_configuration_is_not_unsaved_work() {
    let fixture = Fixture::new();
    std::fs::write(fixture.repository.join("ait.json"), "{}\n").unwrap();
    let (owned, root) = create(&fixture, "seeded");

    assert!(root.join("ait.json").is_file());
    assert_eq!(unsaved(&fixture, &owned), UnsavedChanges::default());

    std::fs::write(root.join("notes.txt"), "notes\n").unwrap();

    assert_eq!(unsaved(&fixture, &owned).uncommitted_files, 1);
}

#[test]
fn counts_changed_untracked_and_renamed_paths_but_not_ignored_files() {
    let fixture = Fixture::new();
    std::fs::write(fixture.repository.join(".gitignore"), "build/\n").unwrap();
    std::fs::write(fixture.repository.join("old.txt"), "old\n").unwrap();
    commit(&fixture.repository, "ignore build output");
    let (owned, root) = create(&fixture, "edits");
    std::fs::write(root.join("README.md"), "changed\n").unwrap();
    std::fs::write(root.join("new.txt"), "new\n").unwrap();
    run(&root, &["mv", "old.txt", "renamed.txt"]);
    std::fs::create_dir(root.join("build")).unwrap();
    std::fs::write(root.join("build/output.bin"), "ignored\n").unwrap();

    let changes = unsaved(&fixture, &owned);

    assert_eq!(changes.uncommitted_files, 3);
    assert_eq!(changes.unpushed_commits, 0);
}

#[test]
fn counts_commits_missing_from_every_remote_tracking_branch() {
    let fixture = Fixture::new();
    let remote = fixture.root.path().join("remote.git");
    run(
        fixture.root.path(),
        &["init", "--quiet", "--bare", &path(&remote)],
    );
    run(
        &fixture.repository,
        &["remote", "add", "origin", &path(&remote)],
    );
    run(&fixture.repository, &["push", "--quiet", "origin", "main"]);
    let (owned, root) = create(&fixture, "local-work");
    std::fs::write(root.join("work.txt"), "work\n").unwrap();
    commit(&root, "local work");

    assert_eq!(unsaved(&fixture, &owned).unpushed_commits, 1);

    run(&root, &["push", "--quiet", "origin", "local-work"]);

    assert_eq!(unsaved(&fixture, &owned), UnsavedChanges::default());
}

#[test]
fn without_a_remote_only_commits_on_no_branch_count_as_unpushed() {
    let fixture = Fixture::new();
    let (owned, root) = create(&fixture, "detached");
    std::fs::write(root.join("branch.txt"), "branch\n").unwrap();
    commit(&root, "kept by the branch");

    assert_eq!(unsaved(&fixture, &owned).unpushed_commits, 0);

    run(&root, &["checkout", "--quiet", "--detach"]);
    std::fs::write(root.join("detached.txt"), "detached\n").unwrap();
    commit(&root, "only on HEAD");

    assert_eq!(unsaved(&fixture, &owned).unpushed_commits, 1);
}

#[test]
fn a_missing_checkout_has_nothing_to_lose() {
    let fixture = Fixture::new();
    let (owned, root) = create(&fixture, "gone");
    std::fs::remove_dir_all(&root).unwrap();

    assert_eq!(unsaved(&fixture, &owned), UnsavedChanges::default());
}
