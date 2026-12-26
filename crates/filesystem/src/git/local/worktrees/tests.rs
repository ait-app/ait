use std::process::Command;

use super::*;

mod base;
#[cfg(unix)]
mod change_request;
mod directory;
mod failures;
mod include;
mod paseo;
mod super_workspace;

struct Fixture {
    root: tempfile::TempDir,
    repository: PathBuf,
    managed_root: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().expect("temp directory");
        let repository = root.path().join("repository");
        let managed_root = root.path().join("managed");
        std::fs::create_dir(&repository).expect("repository directory");
        run(&repository, &["init", "--quiet", "--initial-branch=main"]);
        std::fs::write(repository.join("README.md"), "baseline\n").expect("write baseline");
        run(&repository, &["add", "README.md"]);
        run(
            &repository,
            &[
                "-c",
                "user.name=Server Test",
                "-c",
                "user.email=server@example.invalid",
                "commit",
                "--quiet",
                "-m",
                "baseline",
            ],
        );
        Self {
            root,
            repository,
            managed_root,
        }
    }

    fn adapter(&self) -> LocalManagedWorktrees {
        managed(self.managed_root.clone())
    }
}

fn managed(root: PathBuf) -> LocalManagedWorktrees {
    LocalManagedWorktrees::new(
        root,
        Arc::new(crate::forge::local::forge::LocalForge::new()),
    )
}

#[cfg(unix)]
#[test]
fn worktree_subcommand_preserves_arguments_through_create_remove_and_restore() {
    use persistence::storage::daemon_config::FileDaemonConfigStore;
    use serde_json::json;

    let fixture = Fixture::new();
    let root = fixture.root.path().canonicalize().unwrap();
    let managed_root = root.join("managed with spaces");
    let config = Arc::new(FileDaemonConfigStore::with_defaults(
        root.join("config.json"),
    ));
    let adapter = managed(managed_root.clone()).with_daemon_config(config.clone());
    run(
        &fixture.repository,
        &[
            "config",
            "alias.ait-test-cow",
            r#"!f() { printf '%s\n' "$@" >>.git/calls; git worktree "$@"; }; f"#,
        ],
    );
    config
        .patch(&json!({"gitWorktreeSubcommand":"ait-test-cow"}))
        .unwrap();
    let created = adapter
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: "topic".to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: Some("main".to_owned()),
                branch_name: "topic".to_owned(),
            },
        })
        .unwrap();
    let target = &created.worktree_path;
    assert_eq!(adapter.list(&created.repo_root).unwrap().len(), 1);
    // Force the in-place removal path so both remove and prune are exercised.
    std::fs::write(managed_root.join(".trash"), "").unwrap();
    adapter.remove(&adapter.owned(target).unwrap()).unwrap();
    adapter
        .restore_worktree(&ArchivedWorktreeRestore {
            source_repo_root: created.repo_root,
            previous_worktree_root: target.clone(),
            workspace_cwd: target.clone(),
            branch: created.branch_name,
            base_ref: created.comparison_base_ref,
        })
        .unwrap();
    let calls = std::fs::read_to_string(fixture.repository.join(".git/calls")).unwrap();
    assert_eq!(
        calls.lines().collect::<Vec<_>>(),
        [
            "add",
            target,
            "-b",
            "topic",
            "--no-track",
            "refs/heads/main",
            "list",
            "--porcelain",
            "remove",
            target,
            "--force",
            "prune",
            "prune",
            "list",
            "--porcelain",
            "add",
            target,
            "topic",
        ],
    );
}

#[cfg(unix)]
#[test]
fn custom_subcommand_remove_failure_stops_without_deleting_worktree() {
    use persistence::storage::daemon_config::FileDaemonConfigStore;
    use serde_json::json;

    let fixture = Fixture::new();
    let root = fixture.root.path().canonicalize().unwrap();
    let managed_root = root.join("managed");
    let config = Arc::new(FileDaemonConfigStore::with_defaults(
        root.join("config.json"),
    ));
    let adapter = managed(managed_root.clone()).with_daemon_config(config.clone());
    run(
        &fixture.repository,
        &[
            "config",
            "alias.ait-busy-sub",
            r#"!f() { if [ "$1" = "remove" ]; then echo "busy" >&2; exit 1; fi; git worktree "$@"; }; f"#,
        ],
    );
    config
        .patch(&json!({"gitWorktreeSubcommand":"ait-busy-sub"}))
        .unwrap();
    let created = adapter
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: "busy-topic".to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: Some("main".to_owned()),
                branch_name: "busy-topic".to_owned(),
            },
        })
        .unwrap();
    let target = Path::new(&created.worktree_path);
    std::fs::write(target.join("precious.txt"), "keep me\n").unwrap();
    // Force in-place removal path (as when rename fails with EBUSY on a live mount).
    std::fs::write(managed_root.join(".trash"), "").unwrap();

    let error = adapter
        .remove(&adapter.owned(&created.worktree_path).unwrap())
        .unwrap_err();
    assert!(matches!(error, WorktreeError::Io(_)), "{error:?}");
    assert_eq!(
        std::fs::read_to_string(target.join("precious.txt")).unwrap(),
        "keep me\n"
    );
}

#[test]
fn creates_from_nested_cwd_maps_directory_and_seeds_untracked_config() {
    let fixture = Fixture::new();
    let nested = fixture.repository.join("packages/app");
    std::fs::create_dir_all(&nested).expect("nested source");
    std::fs::write(nested.join("tracked.txt"), "tracked\n").expect("tracked source");
    run(&fixture.repository, &["add", "."]);
    run(
        &fixture.repository,
        &[
            "-c",
            "user.name=Server Test",
            "-c",
            "user.email=server@example.invalid",
            "commit",
            "--quiet",
            "-m",
            "nested",
        ],
    );
    std::fs::write(nested.join("ait.json"), "{\"scripts\":{}}\n").expect("untracked config");

    let adapter = fixture.adapter();
    let created = adapter
        .create(&ManagedWorktreeCreate {
            cwd: path(&nested),
            slug: "feature-review".to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: Some("main".to_owned()),
                branch_name: "feature-review".to_owned(),
            },
        })
        .expect("create worktree");

    assert_eq!(created.branch_name, "feature-review");
    assert_eq!(
        Path::new(&created.workspace_cwd)
            .strip_prefix(&created.worktree_path)
            .expect("mapped cwd"),
        Path::new("packages/app")
    );
    assert_eq!(
        std::fs::read_to_string(Path::new(&created.workspace_cwd).join("ait.json"))
            .expect("seeded config"),
        "{\"scripts\":{}}\n"
    );
    assert_eq!(branch(Path::new(&created.worktree_path)), "feature-review");
    assert_eq!(
        created.comparison_base_ref.as_deref(),
        Some("refs/heads/main")
    );
}

#[test]
fn creates_from_repository_root_with_workspace_directory_equal_to_worktree_path() {
    let fixture = Fixture::new();
    let created = fixture
        .adapter()
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: "root-workspace".to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: Some("main".to_owned()),
                branch_name: "root-workspace".to_owned(),
            },
        })
        .expect("create worktree");

    // Clients key checkout status by this text, so it must not end with a separator.
    assert_eq!(created.workspace_cwd, created.worktree_path);
    assert!(!created.workspace_cwd.ends_with('/'));
}

#[test]
fn lists_only_managed_worktrees_with_branch_and_head() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let created = adapter
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: "managed".to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: None,
                branch_name: "managed".to_owned(),
            },
        })
        .expect("managed worktree");
    let external = fixture.root.path().join("external");
    run(
        &fixture.repository,
        &[
            "worktree",
            "add",
            "--quiet",
            "--detach",
            external.to_str().expect("external path"),
        ],
    );

    let listed = adapter
        .list(fixture.repository.to_str().expect("repository path"))
        .expect("list managed worktrees");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].path, created.worktree_path);
    assert_eq!(listed[0].branch_name.as_deref(), Some("managed"));
    assert!(listed[0].head.as_ref().is_some_and(|head| head.len() == 40));
    assert_ne!(listed[0].created_at, "1970-01-01T00:00:00.000Z");
}

#[test]
fn branch_and_path_collisions_receive_paseo_suffixes() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let first = adapter
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: "feature".to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: Some("main".to_owned()),
                branch_name: "feature".to_owned(),
            },
        })
        .expect("first worktree");
    let second = adapter
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: "feature".to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: Some("main".to_owned()),
                branch_name: "feature".to_owned(),
            },
        })
        .expect("second worktree");
    assert_eq!(first.branch_name, "feature");
    assert_eq!(second.branch_name, "feature-1");
    assert!(second.worktree_path.ends_with("feature-1"));
}

#[test]
fn checkout_unknown_branch_has_stable_error_and_checked_out_branch_is_copied() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let unknown = adapter.create(&ManagedWorktreeCreate {
        cwd: path(&fixture.repository),
        slug: "missing".to_owned(),
        mode: WorktreeCreateMode::Checkout {
            branch_name: "missing-branch".to_owned(),
        },
    });
    assert_eq!(
        unknown,
        Err(WorktreeError::UnknownBranch("missing-branch".to_owned()))
    );

    let copied = adapter
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: "main-copy".to_owned(),
            mode: WorktreeCreateMode::Checkout {
                branch_name: "main".to_owned(),
            },
        })
        .expect("copy checked-out branch");
    assert_eq!(copied.branch_name, "main-1");
    assert_eq!(copied.comparison_base_ref.as_deref(), Some("main"));
}

#[test]
fn ownership_accepts_descendants_and_removal_rejects_external_paths() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let created = adapter
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: "archive".to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: None,
                branch_name: "archive".to_owned(),
            },
        })
        .expect("create archive target");
    let descendant = Path::new(&created.worktree_path).join("child");
    std::fs::create_dir(&descendant).expect("descendant");
    let owned = adapter
        .owned(descendant.to_str().expect("descendant path"))
        .expect("ownership");
    assert_eq!(owned.path, created.worktree_path);
    adapter.remove(&owned).expect("remove managed worktree");
    assert!(!Path::new(&created.worktree_path).exists());
    assert_eq!(
        adapter.owned(fixture.repository.to_str().expect("repository path")),
        Err(WorktreeError::NotAllowed)
    );
}

#[test]
fn removal_unregisters_the_checkout_and_frees_its_branch_at_once() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let created = adapter
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: "large".to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: None,
                branch_name: "large".to_owned(),
            },
        })
        .expect("create removal target");
    let dependencies = Path::new(&created.worktree_path).join("node_modules/package");
    std::fs::create_dir_all(&dependencies).expect("dependency directory");
    std::fs::write(dependencies.join("index.js"), "module.exports = 1;\n").expect("dependency");

    adapter
        .remove(&OwnedWorktree {
            path: created.worktree_path.clone(),
            repo_root: Some(created.repo_root.clone()),
        })
        .expect("remove managed worktree");

    assert!(!Path::new(&created.worktree_path).exists());
    assert!(
        adapter
            .list(&path(&fixture.repository))
            .expect("list worktrees")
            .is_empty()
    );
    run(&fixture.repository, &["switch", "--quiet", "large"]);
}

#[test]
fn repositories_receive_distinct_hashed_roots() {
    let first = Fixture::new();
    let second = Fixture::new();
    let shared_root = first.root.path().join("shared");
    let adapter = managed(shared_root);
    let first_path = adapter
        .path_for_slug(
            first.repository.to_str().expect("first repository"),
            "topic",
        )
        .expect("first path");
    let second_path = adapter
        .path_for_slug(
            second.repository.to_str().expect("second repository"),
            "topic",
        )
        .expect("second path");
    assert_ne!(
        Path::new(&first_path).parent(),
        Path::new(&second_path).parent()
    );
}

#[test]
fn repository_root_is_shared_by_nested_directories_and_linked_worktrees() {
    let fixture = Fixture::new();
    let nested = fixture.repository.join("packages");
    std::fs::create_dir(&nested).expect("nested directory");
    let adapter = fixture.adapter();
    let created = adapter
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: "topic".to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: None,
                branch_name: "topic".to_owned(),
            },
        })
        .expect("linked worktree");
    let other = Fixture::new();
    let plain = fixture.root.path().join("plain");
    std::fs::create_dir(&plain).expect("plain directory");

    let root = adapter
        .repository_root(&path(&fixture.repository))
        .expect("main checkout");

    assert_eq!(root, created.repo_root);
    assert_eq!(adapter.repository_root(&path(&nested)), Ok(root.clone()));
    assert_eq!(
        adapter.repository_root(&created.worktree_path),
        Ok(root.clone())
    );
    assert_ne!(adapter.repository_root(&path(&other.repository)), Ok(root));
    assert_eq!(
        adapter.repository_root(&path(&plain)),
        Err(WorktreeError::NotGitRepository)
    );
    assert_eq!(
        adapter.repository_root(&path(&fixture.root.path().join("absent"))),
        Err(WorktreeError::NotGitRepository)
    );
}

#[test]
fn restores_the_exact_saved_branch_and_nested_workspace_directory() {
    let fixture = Fixture::new();
    let nested = fixture.repository.join("packages/app");
    std::fs::create_dir_all(&nested).expect("nested directory");
    std::fs::write(nested.join("README.md"), "app\n").expect("nested file");
    run(&fixture.repository, &["add", "."]);
    run(
        &fixture.repository,
        &[
            "-c",
            "user.name=Server Test",
            "-c",
            "user.email=server@example.invalid",
            "commit",
            "--quiet",
            "-m",
            "nested",
        ],
    );
    let adapter = fixture.adapter();
    let created = adapter
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: "restore-feature".to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: Some("main".to_owned()),
                branch_name: "restore-feature".to_owned(),
            },
        })
        .expect("create restore fixture");
    let workspace_cwd = Path::new(&created.worktree_path).join("packages/app");
    adapter
        .remove(&OwnedWorktree {
            path: created.worktree_path.clone(),
            repo_root: Some(created.repo_root.clone()),
        })
        .expect("archive worktree");

    adapter
        .restore_worktree(&ArchivedWorktreeRestore {
            source_repo_root: created.repo_root,
            previous_worktree_root: created.worktree_path.clone(),
            workspace_cwd: path(&workspace_cwd),
            branch: "restore-feature".to_owned(),
            base_ref: Some("refs/heads/main".to_owned()),
        })
        .expect("restore worktree");

    assert!(workspace_cwd.is_dir());
    assert_eq!(branch(Path::new(&created.worktree_path)), "restore-feature");
}

#[test]
fn restore_rejects_a_branch_checked_out_elsewhere_without_inventing_a_suffix() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let created = adapter
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: "restore-conflict".to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: Some("main".to_owned()),
                branch_name: "restore-conflict".to_owned(),
            },
        })
        .expect("create restore fixture");
    adapter
        .remove(&OwnedWorktree {
            path: created.worktree_path.clone(),
            repo_root: Some(created.repo_root.clone()),
        })
        .expect("archive worktree");
    run(
        &fixture.repository,
        &["switch", "--quiet", "restore-conflict"],
    );

    let restored = adapter.restore_worktree(&ArchivedWorktreeRestore {
        source_repo_root: created.repo_root,
        previous_worktree_root: created.worktree_path.clone(),
        workspace_cwd: created.worktree_path.clone(),
        branch: "restore-conflict".to_owned(),
        base_ref: Some("main".to_owned()),
    });

    assert_eq!(
        restored,
        Err(WorkspaceRecoveryRuntimeError::BranchAlreadyCheckedOut(
            "restore-conflict".to_owned()
        ))
    );
    assert!(!Path::new(&created.worktree_path).exists());
    assert_eq!(branch(&fixture.repository), "restore-conflict");
}

fn run(root: &Path, arguments: &[&str]) {
    let output = Command::new("git")
        .args(arguments)
        .current_dir(root)
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {arguments:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn branch(root: &Path) -> String {
    let output = Command::new("git")
        .args(["branch", "--show-current"])
        .current_dir(root)
        .output()
        .expect("read branch");
    assert!(output.status.success());
    String::from_utf8(output.stdout)
        .expect("UTF-8 branch")
        .trim()
        .to_owned()
}

/// Base branch recorded for the checkout at `checkout`.
fn recorded_base(checkout: &Path) -> Option<String> {
    let git_dir = git_path(checkout, &["rev-parse", "--absolute-git-dir"]).expect("git dir");
    checkout_base::read(&git_dir).expect("read recorded base")
}

fn path(path: &Path) -> String {
    path.to_str().expect("UTF-8 path").to_owned()
}

#[test]
fn seeds_legacy_config_under_ait_name_and_prefers_existing_ait_config() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    std::fs::write(
        source.path().join(LEGACY_PROJECT_CONFIG_FILE_NAME),
        "legacy",
    )
    .unwrap();
    seed_config(source.path(), target.path()).unwrap();
    assert_eq!(
        std::fs::read_to_string(target.path().join(PROJECT_CONFIG_FILE_NAME)).unwrap(),
        "legacy"
    );
    assert!(!target.path().join(LEGACY_PROJECT_CONFIG_FILE_NAME).exists());
    std::fs::write(source.path().join(PROJECT_CONFIG_FILE_NAME), "ait").unwrap();
    let next = tempfile::tempdir().unwrap();
    seed_config(source.path(), next.path()).unwrap();
    assert_eq!(
        std::fs::read_to_string(next.path().join(PROJECT_CONFIG_FILE_NAME)).unwrap(),
        "ait"
    );
}

#[test]
fn legacy_config_checked_out_at_target_is_not_shadowed_by_uncommitted_source() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    std::fs::write(
        source.path().join(LEGACY_PROJECT_CONFIG_FILE_NAME),
        "local edit",
    )
    .unwrap();
    std::fs::write(
        target.path().join(LEGACY_PROJECT_CONFIG_FILE_NAME),
        "committed",
    )
    .unwrap();
    seed_config(source.path(), target.path()).unwrap();
    assert!(!target.path().join(PROJECT_CONFIG_FILE_NAME).exists());
    assert_eq!(
        std::fs::read_to_string(target.path().join(LEGACY_PROJECT_CONFIG_FILE_NAME)).unwrap(),
        "committed"
    );
}
