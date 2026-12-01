//! The base branch a new, restored or prepared checkout records for itself.

use domain::workspace::worktrees::DirectoryGit;

use super::*;

/// Repository with `develop` one commit ahead of `main`, and `main` checked out.
fn fixture() -> Fixture {
    let fixture = Fixture::new();
    run(
        &fixture.repository,
        &["checkout", "--quiet", "-b", "develop"],
    );
    std::fs::write(fixture.repository.join("develop.txt"), "develop\n").expect("write develop");
    paseo::commit(&fixture.repository, "develop");
    run(&fixture.repository, &["checkout", "--quiet", "main"]);
    fixture
}

fn create(fixture: &Fixture, slug: &str, mode: WorktreeCreateMode) -> CreatedManagedWorktree {
    fixture
        .adapter()
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: slug.to_owned(),
            mode,
        })
        .expect("create worktree")
}

fn branch_off(fixture: &Fixture, slug: &str, base_ref: Option<&str>) -> CreatedManagedWorktree {
    create(
        fixture,
        slug,
        WorktreeCreateMode::BranchOff {
            base_ref: base_ref.map(str::to_owned),
            branch_name: slug.to_owned(),
        },
    )
}

#[test]
fn a_branched_off_worktree_records_the_branch_it_started_from() {
    let fixture = fixture();
    let head = optional_git(&fixture.repository, &["rev-parse", "develop"]).expect("develop tip");
    run(
        &fixture.repository,
        &["update-ref", "refs/remotes/origin/release", "develop"],
    );
    run(&fixture.repository, &["tag", "v1", "develop"]);

    for (slug, base_ref, recorded) in [
        ("from-develop", Some("develop"), Some("develop")),
        ("from-default", None, Some("main")),
        ("from-origin", Some("origin/release"), Some("release")),
        ("from-remote-name", Some("release"), Some("release")),
        ("from-tag", Some("v1"), None),
        ("from-revision", Some(head.as_str()), None),
    ] {
        let created = branch_off(&fixture, slug, base_ref);
        assert_eq!(
            recorded_base(Path::new(&created.worktree_path)).as_deref(),
            recorded,
            "{slug}"
        );
        assert_eq!(created.base_branch.as_deref(), recorded, "{slug}");
    }
    assert_eq!(recorded_base(&fixture.repository), None);
}

#[test]
fn checking_out_an_existing_branch_records_a_base_only_for_a_copy() {
    let fixture = fixture();
    let existing = create(
        &fixture,
        "existing",
        WorktreeCreateMode::Checkout {
            branch_name: "develop".to_owned(),
        },
    );
    assert_eq!(existing.branch_name, "develop");
    assert_eq!(existing.base_branch, None);
    assert_eq!(recorded_base(Path::new(&existing.worktree_path)), None);

    let copy = create(
        &fixture,
        "copy",
        WorktreeCreateMode::Checkout {
            branch_name: "develop".to_owned(),
        },
    );
    assert_eq!(copy.branch_name, "develop-1");
    assert_eq!(
        recorded_base(Path::new(&copy.worktree_path)).as_deref(),
        Some("develop")
    );
}

/// Archive `created`, restore it with `saved_base` as the registry's saved base, and return
/// the base the restored worktree records.
fn restored_base(
    fixture: &Fixture,
    created: &CreatedManagedWorktree,
    saved_base: Option<&str>,
) -> Option<String> {
    let adapter = fixture.adapter();
    adapter
        .remove(&OwnedWorktree {
            path: created.worktree_path.clone(),
            repo_root: Some(created.repo_root.clone()),
        })
        .expect("archive worktree");
    adapter
        .restore_worktree(&ArchivedWorktreeRestore {
            source_repo_root: created.repo_root.clone(),
            previous_worktree_root: created.worktree_path.clone(),
            workspace_cwd: created.worktree_path.clone(),
            branch: created.branch_name.clone(),
            base_ref: saved_base.map(str::to_owned),
        })
        .expect("restore worktree");
    recorded_base(Path::new(&created.worktree_path))
}

#[test]
fn a_restored_worktree_records_its_saved_base_again() {
    let fixture = fixture();
    let created = branch_off(&fixture, "restored", Some("develop"));
    // The registry saves the recorded branch; records older than that saved the reference.
    for saved in [
        created.base_branch.clone(),
        created.comparison_base_ref.clone(),
    ] {
        assert_eq!(
            restored_base(&fixture, &created, saved.as_deref()).as_deref(),
            Some("develop"),
            "{saved:?}"
        );
    }
}

#[test]
fn a_restored_worktree_records_nothing_without_a_base_branch_of_its_own() {
    let fixture = fixture();
    let existing = create(
        &fixture,
        "existing",
        WorktreeCreateMode::Checkout {
            branch_name: "develop".to_owned(),
        },
    );
    // Checking out an existing branch saved that branch as the comparison base.
    assert_eq!(existing.comparison_base_ref.as_deref(), Some("develop"));
    assert_eq!(
        restored_base(&fixture, &existing, existing.comparison_base_ref.as_deref()),
        None
    );

    let head = optional_git(&fixture.repository, &["rev-parse", "main"]).expect("main tip");
    let from_commit = branch_off(&fixture, "from-commit", Some(&head));
    for saved in [Some(head.as_str()), Some("refs/heads/missing"), None] {
        assert_eq!(
            restored_base(&fixture, &from_commit, saved),
            None,
            "{saved:?}"
        );
    }
}

#[test]
fn a_prepared_directory_takes_the_base_of_the_branch_it_now_holds() {
    let fixture = fixture();
    let adapter = fixture.adapter();
    let cwd = path(&fixture.repository);
    adapter
        .prepare_directory(
            &cwd,
            &DirectoryGit::BranchOff {
                branch: "feature".into(),
                base: Some("develop".into()),
            },
        )
        .expect("branch off develop");
    assert_eq!(
        recorded_base(&fixture.repository).as_deref(),
        Some("develop")
    );

    adapter
        .prepare_directory(
            &cwd,
            &DirectoryGit::Checkout {
                branch: "main".into(),
            },
        )
        .expect("check out main");
    assert_eq!(recorded_base(&fixture.repository), None);

    adapter
        .prepare_directory(
            &cwd,
            &DirectoryGit::BranchOff {
                branch: "second".into(),
                base: None,
            },
        )
        .expect("branch off the default branch");
    assert_eq!(recorded_base(&fixture.repository).as_deref(), Some("main"));
}

/// Registry record of a managed worktree workspace created before bases were recorded.
fn record(worktree_root: &str, saved_base: &str) -> PersistedWorkspaceRecord {
    serde_json::from_value(serde_json::json!({
        "workspaceId": worktree_root,
        "projectId": "project-1",
        "cwd": worktree_root,
        "kind": "worktree",
        "displayName": "initial-name",
        "branch": "renamed",
        "worktreeRoot": worktree_root,
        "baseBranch": saved_base,
        "isPaseoOwnedWorktree": true,
        "createdAt": "2026-10-05T00:00:00Z",
        "updatedAt": "2026-10-05T00:00:00Z",
        "archivedAt": null
    }))
    .expect("workspace record")
}

/// A managed worktree as an older server left it: checked out, with no recorded base.
fn legacy_worktree(fixture: &Fixture, slug: &str) -> String {
    let created = branch_off(fixture, slug, Some("main"));
    let root = Path::new(&created.worktree_path);
    let git_dir = git_path(root, &["rev-parse", "--absolute-git-dir"]).expect("git dir");
    checkout_base::clear(&git_dir).expect("forget the recorded base");
    assert_eq!(recorded_base(root), None);
    created.worktree_path
}

#[test]
fn existing_worktrees_adopt_the_base_saved_in_the_registry() {
    let fixture = fixture();
    let adapter = fixture.adapter();
    let head = optional_git(&fixture.repository, &["rev-parse", "main"]).expect("main tip");
    let short_head = &head[..8];
    run(&fixture.repository, &["tag", "v1", "main"]);
    run(
        &fixture.repository,
        &["update-ref", "refs/remotes/origin/hotfix", "main"],
    );
    run(
        &fixture.repository,
        &["update-ref", "refs/remotes/upstream/topic", "main"],
    );
    let cases = [
        ("local-ref", "refs/heads/develop", Some("develop")),
        ("origin-ref", "refs/remotes/origin/release", Some("release")),
        ("short-name", "develop", Some("develop")),
        ("origin-short-name", "hotfix", Some("hotfix")),
        ("own-initial-name", "initial-name", None),
        ("own-branch", "renamed", None),
        ("commit", head.as_str(), None),
        ("tag-ref", "refs/tags/v1", None),
        // Bare names an older server saved as given: none of these is a branch.
        ("bare-tag", "v1", None),
        ("abbreviated-commit", short_head, None),
        ("other-remote", "upstream/topic", None),
    ];
    let roots: Vec<String> = cases
        .iter()
        .map(|(slug, _, _)| legacy_worktree(&fixture, slug))
        .collect();
    let records: Vec<_> = cases
        .iter()
        .zip(&roots)
        .map(|((_, saved, _), root)| record(root, saved))
        .collect();

    assert_eq!(adapter.adopt_saved_bases(&records), 4);

    for ((slug, _, adopted), root) in cases.iter().zip(&roots) {
        assert_eq!(
            recorded_base(Path::new(root)).as_deref(),
            *adopted,
            "{slug}"
        );
    }
    assert_eq!(
        adapter.adopt_saved_bases(&records),
        0,
        "a worktree with a base is left alone"
    );
}

#[test]
fn adoption_leaves_recorded_archived_unmanaged_and_missing_worktrees_alone() {
    let fixture = fixture();
    let adapter = fixture.adapter();
    let recorded = branch_off(&fixture, "recorded", Some("main")).worktree_path;
    let archived = legacy_worktree(&fixture, "archived");
    let unmanaged = legacy_worktree(&fixture, "unmanaged");
    let outside = fixture.root.path().join("outside");
    run(
        &fixture.repository,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "outside",
            &path(&outside),
        ],
    );

    let mut archived_record = record(&archived, "develop");
    archived_record.archived_at = Some("2026-10-06T00:00:00Z".to_owned());
    let mut unmanaged_record = record(&unmanaged, "develop");
    unmanaged_record.is_paseo_owned_worktree = false;
    let mut rootless_record = record(&unmanaged, "develop");
    rootless_record.worktree_root = None;
    let records = [
        record(&recorded, "develop"),
        archived_record,
        unmanaged_record,
        rootless_record,
        record(&path(&outside), "develop"),
        record(&path(&fixture.managed_root.join("hash/missing")), "develop"),
        record(&path(&fixture.repository), "develop"),
    ];

    assert_eq!(adapter.adopt_saved_bases(&records), 0);

    assert_eq!(recorded_base(Path::new(&recorded)).as_deref(), Some("main"));
    for checkout in [Path::new(&archived), Path::new(&unmanaged), &outside] {
        assert_eq!(recorded_base(checkout), None, "{}", checkout.display());
    }
    assert_eq!(recorded_base(&fixture.repository), None);
}

#[test]
fn adoption_writes_only_into_the_worktrees_own_git_directory() {
    let fixture = fixture();
    let adapter = fixture.adapter();
    let redirected = legacy_worktree(&fixture, "redirected");
    let other = legacy_worktree(&fixture, "other");
    let elsewhere = fixture.root.path().join("elsewhere");
    std::fs::create_dir(&elsewhere).expect("unrelated directory");
    let other_git_dir =
        git_path(Path::new(&other), &["rev-parse", "--absolute-git-dir"]).expect("other git dir");

    // A rewritten pointer names a directory that is not this worktree's Git directory.
    for target in [&elsewhere, &other_git_dir] {
        std::fs::write(
            Path::new(&redirected).join(".git"),
            format!("gitdir: {}\n", target.display()),
        )
        .expect("rewrite pointer");
        assert_eq!(
            adapter.adopt_saved_bases(&[record(&redirected, "refs/heads/develop")]),
            0,
            "{}",
            target.display()
        );
    }

    assert_eq!(std::fs::read_dir(&elsewhere).expect("list").count(), 0);
    assert_eq!(recorded_base(Path::new(&other)), None);
}

#[cfg(unix)]
#[test]
fn adoption_skips_a_worktree_whose_pointer_is_not_a_regular_file() {
    let fixture = fixture();
    let blocked = legacy_worktree(&fixture, "blocked");
    let pointer = Path::new(&blocked).join(".git");
    std::fs::remove_file(&pointer).expect("remove pointer");
    let made = Command::new("mkfifo")
        .arg(&pointer)
        .status()
        .expect("mkfifo");
    assert!(made.success());

    // Opening the FIFO would block the daemon's start until something wrote to it.
    assert_eq!(
        fixture
            .adapter()
            .adopt_saved_bases(&[record(&blocked, "refs/heads/develop")]),
        0
    );
}
