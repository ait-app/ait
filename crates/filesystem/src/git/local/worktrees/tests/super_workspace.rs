use super::*;

/// A repository with one commit beside the fixture's own.
fn second_repository(fixture: &Fixture) -> PathBuf {
    let repository = fixture.root.path().join("second");
    std::fs::create_dir_all(repository.join("packages/app")).expect("repository directory");
    run(&repository, &["init", "--quiet", "--initial-branch=trunk"]);
    std::fs::write(repository.join("packages/app/main.txt"), "app\n").expect("write app");
    run(&repository, &["add", "."]);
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
    repository
}

fn member_input(cwd: &Path) -> ManagedWorktreeCreate {
    ManagedWorktreeCreate {
        cwd: path(cwd),
        slug: "brave-otter".to_owned(),
        mode: WorktreeCreateMode::BranchOff {
            base_ref: None,
            branch_name: "brave-otter".to_owned(),
        },
    }
}

fn slot(directory: &str, name: &str) -> SuperWorkspaceSlot {
    SuperWorkspaceSlot {
        directory: directory.to_owned(),
        name: name.to_owned(),
    }
}

/// Paths of every worktree Git has registered for `repository`.
fn registered(repository: &Path) -> Vec<PathBuf> {
    let output = Command::new("git")
        .args(["worktree", "list", "--porcelain"])
        .current_dir(repository)
        .output()
        .expect("list worktrees");
    assert!(output.status.success());
    String::from_utf8(output.stdout)
        .expect("UTF-8 worktree list")
        .lines()
        .filter_map(|line| line.strip_prefix("worktree "))
        .map(PathBuf::from)
        .collect()
}

#[test]
fn a_directory_name_is_claimed_once_and_needs_a_hyphen() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let first = adapter
        .create_super_directory("brave-otter", &[])
        .expect("first directory");
    let managed_root = fixture.managed_root.canonicalize().expect("managed root");
    assert_eq!(Path::new(&first), managed_root.join("brave-otter"));
    assert!(Path::new(&first).is_dir());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&first).expect("metadata").permissions();
        assert_eq!(mode.mode() & 0o777, 0o700);
    }
    let second = adapter
        .create_super_directory("brave-otter", &[])
        .expect("second directory");
    assert_eq!(Path::new(&second), managed_root.join("brave-otter-1"));

    // A name without a hyphen could be a repository directory; the others leave the root.
    for name in [
        "feature",
        "",
        ".hidden-name",
        "nested/brave-otter",
        "Brave-Otter",
    ] {
        assert!(
            matches!(
                adapter.create_super_directory(name, &[]),
                Err(WorktreeError::Invalid(_))
            ),
            "{name}"
        );
    }
    let entries = std::fs::read_dir(&managed_root)
        .expect("managed root")
        .count();
    assert_eq!(entries, 2);
}

#[test]
fn the_super_project_root_is_one_empty_directory_apart_from_every_checkout() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let root = adapter.super_project_root().expect("project root");
    assert_eq!(adapter.super_project_root().expect("project root"), root);
    let managed_root = fixture.managed_root.canonicalize().expect("managed root");
    assert_eq!(Path::new(&root), managed_root.join(".super-workspaces"));
    assert_eq!(std::fs::read_dir(&root).expect("project root").count(), 0);
    // It can be neither a super workspace directory nor a slot for a member.
    assert_eq!(
        adapter.remove_super_directory(&OwnedSuperWorkspace {
            directory: root.clone(),
            repo_roots: Vec::new(),
        }),
        Err(WorktreeError::NotAllowed)
    );
    assert_eq!(
        adapter
            .create_member(
                &member_input(&fixture.repository),
                &slot(&root, "repository")
            )
            .unwrap_err(),
        WorktreeError::NotAllowed
    );
    assert!(Path::new(&root).is_dir());
}

#[test]
fn members_are_checked_out_by_name_inside_the_directory() {
    let fixture = Fixture::new();
    let second = second_repository(&fixture);
    let adapter = fixture.adapter();
    let directory = adapter
        .create_super_directory("brave-otter", &[])
        .expect("directory");

    let first = adapter
        .create_member(
            &member_input(&fixture.repository),
            &slot(&directory, "repository"),
        )
        .expect("first member");
    assert_eq!(
        Path::new(&first.worktree_path),
        Path::new(&directory).join("repository")
    );
    assert_eq!(
        Path::new(&first.workspace_cwd),
        Path::new(&first.worktree_path)
    );
    assert_eq!(first.branch_name, "brave-otter");
    assert_eq!(branch(Path::new(&first.worktree_path)), "brave-otter");
    assert_eq!(
        Path::new(&first.repo_root),
        fixture.repository.canonicalize().expect("repository")
    );

    // A project below its repository root keeps that place inside the member checkout.
    let nested = adapter
        .create_member(
            &member_input(&second.join("packages/app")),
            &slot(&directory, "second"),
        )
        .expect("second member");
    assert_eq!(
        Path::new(&nested.workspace_cwd),
        Path::new(&directory).join("second/packages/app")
    );
    assert_eq!(branch(Path::new(&nested.worktree_path)), "brave-otter");
    assert_eq!(
        nested.comparison_base_ref.as_deref(),
        Some("refs/heads/trunk")
    );
    assert!(registered(&second).contains(&PathBuf::from(&nested.worktree_path)));

    // Ownership stops at the member, as it does at any second-level directory.
    let inside = Path::new(&nested.workspace_cwd).join("main.txt");
    assert_eq!(
        adapter.owned(&path(&inside)).expect("ownership").path,
        nested.worktree_path
    );
}

#[test]
fn a_member_stays_inside_a_super_workspace_directory() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let directory = adapter
        .create_super_directory("brave-otter", &[])
        .expect("directory");
    let input = member_input(&fixture.repository);
    for name in ["", ".", "..", "nested/name", "../escape", "back\\slash"] {
        assert!(
            matches!(
                adapter.create_member(&input, &slot(&directory, name)),
                Err(WorktreeError::Invalid(_))
            ),
            "{name}"
        );
    }
    let managed_root = fixture.managed_root.canonicalize().expect("managed root");
    for outside in [
        managed_root.clone(),
        managed_root.join("abcd1234"),
        Path::new(&directory).join("deeper"),
        fixture.root.path().join("brave-otter"),
    ] {
        assert_eq!(
            adapter
                .create_member(&input, &slot(&path(&outside), "repository"))
                .unwrap_err(),
            WorktreeError::NotAllowed,
            "{}",
            outside.display()
        );
    }
    adapter
        .create_member(&input, &slot(&directory, "repository"))
        .expect("member");
    assert!(matches!(
        adapter.create_member(&input, &slot(&directory, "repository")),
        Err(WorktreeError::Invalid(message)) if message.contains("already holds")
    ));
    assert_eq!(registered(&fixture.repository).len(), 2);
}

#[test]
fn a_member_that_cannot_be_finished_leaves_no_checkout_behind() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let directory = adapter
        .create_super_directory("brave-otter", &[])
        .expect("directory");
    // The directory exists in the source checkout only, so the new branch does not hold it.
    let uncommitted = fixture.repository.join("uncommitted");
    std::fs::create_dir(&uncommitted).expect("uncommitted directory");
    assert!(matches!(
        adapter.create_member(&member_input(&uncommitted), &slot(&directory, "repository")),
        Err(WorktreeError::Invalid(message)) if message.contains("missing from the worktree")
    ));
    assert!(!Path::new(&directory).join("repository").exists());
    assert_eq!(registered(&fixture.repository).len(), 1);
    // Git made the branch before the checkout failed; it goes with the checkout.
    assert_eq!(branches(&fixture.repository), ["main"]);

    let plain = fixture.root.path().join("plain");
    std::fs::create_dir(&plain).expect("plain directory");
    assert_eq!(
        adapter
            .create_member(&member_input(&plain), &slot(&directory, "plain"))
            .unwrap_err(),
        WorktreeError::NotGitRepository
    );
    assert_eq!(std::fs::read_dir(&directory).expect("directory").count(), 0);
}

#[test]
fn removing_the_directory_unregisters_every_member_and_frees_its_branch() {
    let fixture = Fixture::new();
    let second = second_repository(&fixture);
    let adapter = fixture.adapter();
    let directory = adapter
        .create_super_directory("brave-otter", &[])
        .expect("directory");
    let members =
        [(&fixture.repository, "repository"), (&second, "second")].map(|(repository, name)| {
            adapter
                .create_member(&member_input(repository), &slot(&directory, name))
                .expect("member")
        });
    std::fs::write(Path::new(&directory).join("notes.md"), "shared\n").expect("loose file");
    let owned = OwnedSuperWorkspace {
        directory: directory.clone(),
        repo_roots: members
            .iter()
            .map(|member| member.repo_root.clone())
            .collect(),
    };

    adapter.remove_super_directory(&owned).expect("remove");

    assert!(!Path::new(&directory).exists());
    for repository in [&fixture.repository, &second] {
        assert_eq!(registered(repository).len(), 1, "{}", repository.display());
        run(repository, &["switch", "--quiet", "brave-otter"]);
    }
    // A retry after the directory is gone has nothing left to do.
    adapter.remove_super_directory(&owned).expect("retry");
}

#[test]
fn removal_refuses_everything_but_a_super_workspace_directory() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let created = adapter
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: "single-worktree".to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: None,
                branch_name: "single-worktree".to_owned(),
            },
        })
        .expect("single worktree");
    let worktree = PathBuf::from(&created.worktree_path);
    let managed_root = fixture.managed_root.canonicalize().expect("managed root");
    for target in [
        worktree.clone(),
        worktree
            .parent()
            .expect("repository directory")
            .to_path_buf(),
        managed_root.clone(),
        managed_root.join(".trash"),
        managed_root.join("brave-otter").join(".."),
        fixture.repository.clone(),
        fixture.root.path().join("brave-otter"),
    ] {
        assert_eq!(
            adapter.remove_super_directory(&OwnedSuperWorkspace {
                directory: path(&target),
                repo_roots: vec![created.repo_root.clone()],
            }),
            Err(WorktreeError::NotAllowed),
            "{}",
            target.display()
        );
    }
    assert!(worktree.is_dir() && fixture.repository.is_dir());
}

#[cfg(unix)]
#[test]
fn members_are_added_and_unregistered_with_the_host_worktree_subcommand() {
    use persistence::storage::daemon_config::FileDaemonConfigStore;
    use serde_json::json;

    let fixture = Fixture::new();
    let config = Arc::new(FileDaemonConfigStore::with_defaults(
        fixture.root.path().join("config.json"),
    ));
    let adapter = fixture.adapter().with_daemon_config(config.clone());
    run(
        &fixture.repository,
        &[
            "config",
            "alias.ait-test-cow",
            r#"!f() { printf '%s\n' "$1" >>.git/calls; git worktree "$@"; }; f"#,
        ],
    );
    config
        .patch(&json!({"gitWorktreeSubcommand":"ait-test-cow"}))
        .unwrap();
    let directory = adapter.create_super_directory("brave-otter", &[]).unwrap();
    let created = adapter
        .create_member(
            &member_input(&fixture.repository),
            &slot(&directory, "repository"),
        )
        .unwrap();
    adapter
        .remove_super_directory(&OwnedSuperWorkspace {
            directory,
            repo_roots: vec![created.repo_root],
        })
        .unwrap();
    let calls = std::fs::read_to_string(fixture.repository.join(".git/calls")).unwrap();
    assert_eq!(calls.lines().collect::<Vec<_>>(), ["add", "prune"]);
    assert_eq!(registered(&fixture.repository).len(), 1);
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn layerfs_super_workspace_removes_members_individually_and_stops_on_failure() {
    use std::os::unix::fs::PermissionsExt;

    use persistence::storage::daemon_config::FileDaemonConfigStore;
    use serde_json::json;

    let fixture = Fixture::new();
    let config = Arc::new(FileDaemonConfigStore::with_defaults(
        fixture.root.path().join("config.json"),
    ));
    let log_path = fixture.root.path().join("layerfs.log");
    let fail_flag = fixture.root.path().join("refuse-unmount");
    let mock = fixture.root.path().join("mock-layerfs");
    std::fs::write(
        &mock,
        format!(
            r#"#!/bin/sh
set -eu
LOG="{log}"
FAIL="{fail}"
printf '%s\n' "$*" >>"$LOG"
STATE="${{LAYERFS_ROOT}}/mock-state"
mkdir -p "$STATE/workspaces"
case "${{1:-}} ${{2:-}}" in
  "home init"|"machine update"|"store create"|"project init"|"branch fork"|"branch remove"|"workspace commit")
    printf '{{}}\n'
    ;;
  "workspace mount")
    name=""
    shift 2
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --name) name="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    : >"$STATE/workspaces/$name"
    printf '{{}}\n'
    ;;
  "workspace list")
    items=""
    for file in "$STATE/workspaces"/*; do
      [ -f "$file" ] || continue
      ws="$(basename "$file")"
      entry="{{\"workspace\":\"host:$ws\"}}"
      items="${{items:+$items,}}$entry"
    done
    printf '{{"items":[%s],"kept":[]}}\n' "$items"
    ;;
  "workspace unmount")
    if [ -e "$FAIL" ]; then
      printf '{{"error":"Busy","message":"busy"}}\n' >&2
      exit 1
    fi
    handle="${{3:-}}"
    rm -f "$STATE/workspaces/${{handle#host:}}"
    printf '{{}}\n'
    ;;
  *)
    printf '{{"error":"Unsupported","message":"%s"}}\n' "$*" >&2
    exit 1
    ;;
esac
"#,
            log = log_path.display(),
            fail = fail_flag.display(),
        ),
    )
    .unwrap();
    std::fs::set_permissions(&mock, std::fs::Permissions::from_mode(0o755)).unwrap();

    let adapter = fixture
        .adapter()
        .with_daemon_config(config.clone())
        .with_layerfs_program(mock);
    config
        .patch(&json!({"gitWorktreeSubcommand":"layerfs"}))
        .unwrap();
    let directory = adapter.create_super_directory("brave-otter", &[]).unwrap();
    let created = adapter
        .create_member(
            &member_input(&fixture.repository),
            &slot(&directory, "repository"),
        )
        .unwrap();
    let member_path = PathBuf::from(&created.worktree_path);
    std::fs::write(member_path.join("precious.txt"), "keep\n").unwrap();
    std::fs::write(&fail_flag, "").unwrap();

    let owned = OwnedSuperWorkspace {
        directory: directory.clone(),
        repo_roots: vec![created.repo_root.clone()],
    };
    let error = adapter.remove_super_directory(&owned).unwrap_err();
    assert!(matches!(error, WorktreeError::Io(_)), "{error:?}");
    assert_eq!(
        std::fs::read_to_string(member_path.join("precious.txt")).unwrap(),
        "keep\n"
    );

    // Once the member is no longer busy, removal succeeds cleanly via unmount + branch remove.
    std::fs::remove_file(&fail_flag).unwrap();
    adapter.remove_super_directory(&owned).unwrap();
    assert!(!Path::new(&directory).exists());
    let log = std::fs::read_to_string(&log_path).unwrap();
    assert!(
        log.contains("workspace unmount "),
        "expected per-member layerfs unmount:\n{log}"
    );
    assert!(
        log.contains("branch remove "),
        "expected per-member branch removal:\n{log}"
    );
    assert_eq!(registered(&fixture.repository).len(), 1);
}

/// Commit one file on the branch checked out at `checkout`.
fn commit(checkout: &Path, file: &str) {
    std::fs::write(checkout.join(file), "work\n").expect("write work");
    run(checkout, &["add", "."]);
    run(
        checkout,
        &[
            "-c",
            "user.name=Server Test",
            "-c",
            "user.email=server@example.invalid",
            "commit",
            "--quiet",
            "-m",
            "work",
        ],
    );
}

fn branches(repository: &Path) -> Vec<String> {
    let output = Command::new("git")
        .args(["branch", "--format=%(refname:short)"])
        .current_dir(repository)
        .output()
        .expect("list branches");
    assert!(output.status.success());
    String::from_utf8(output.stdout)
        .expect("UTF-8 branch list")
        .lines()
        .map(str::to_owned)
        .collect()
}

#[test]
fn a_reused_name_starts_every_member_from_its_base_on_one_new_branch() {
    let fixture = Fixture::new();
    let second = second_repository(&fixture);
    let adapter = fixture.adapter();
    let repo_roots = [path(&fixture.repository), path(&second)];
    let directory = adapter
        .create_super_directory("brave-otter", &repo_roots)
        .expect("directory");
    let first = adapter
        .create_member(
            &member_input(&fixture.repository),
            &slot(&directory, "repository"),
        )
        .expect("member");
    commit(Path::new(&first.worktree_path), "old-work.txt");
    // Archiving removes the directory and keeps the branch with its commit.
    adapter
        .remove_super_directory(&OwnedSuperWorkspace {
            directory,
            repo_roots: vec![first.repo_root],
        })
        .expect("remove");

    let directory = adapter
        .create_super_directory("brave-otter", &repo_roots)
        .expect("directory");
    assert!(directory.ends_with("/brave-otter-1"), "{directory}");
    let renamed = |cwd: &Path| ManagedWorktreeCreate {
        slug: "brave-otter-1".to_owned(),
        mode: WorktreeCreateMode::BranchOff {
            base_ref: None,
            branch_name: "brave-otter-1".to_owned(),
        },
        ..member_input(cwd)
    };
    let again =
        [(&fixture.repository, "repository"), (&second, "second")].map(|(repository, name)| {
            adapter
                .create_member(&renamed(repository), &slot(&directory, name))
                .expect("member")
        });
    assert!(
        again
            .iter()
            .all(|member| member.branch_name == "brave-otter-1")
    );
    assert!(
        !Path::new(&again[0].worktree_path)
            .join("old-work.txt")
            .exists()
    );

    // A member is never put on top of a branch that exists, under any name.
    let refused = adapter
        .create_member(
            &member_input(&fixture.repository),
            &slot(&directory, "stale"),
        )
        .expect_err("existing branch");
    assert!(
        matches!(&refused, WorktreeError::Invalid(text) if text.contains("is taken")),
        "{refused}"
    );
    assert!(!Path::new(&directory).join("stale").exists());
    assert_eq!(registered(&fixture.repository).len(), 2);
}

#[cfg(unix)]
#[test]
fn a_checkout_that_git_cannot_finish_leaves_neither_directory_nor_branch() {
    use std::os::unix::fs::PermissionsExt;
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let directory = adapter
        .create_super_directory("brave-otter", &[path(&fixture.repository)])
        .expect("directory");
    // `git worktree add` creates the branch and the directory, then fails in the hook.
    let hook = fixture.repository.join(".git/hooks/post-checkout");
    std::fs::create_dir_all(hook.parent().expect("hooks directory")).expect("hooks directory");
    std::fs::write(&hook, "#!/bin/sh\nexit 1\n").expect("write hook");
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).expect("hook mode");

    adapter
        .create_member(
            &member_input(&fixture.repository),
            &slot(&directory, "repository"),
        )
        .expect_err("the hook fails the checkout");

    assert_eq!(std::fs::read_dir(&directory).expect("directory").count(), 0);
    assert_eq!(registered(&fixture.repository).len(), 1);
    assert_eq!(branches(&fixture.repository), ["main"]);
}

#[test]
fn a_branch_below_the_name_takes_the_name_too() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    // Git cannot hold `brave-otter` beside `brave-otter/api`.
    run(&fixture.repository, &["branch", "brave-otter/api"]);

    let directory = adapter
        .create_super_directory("brave-otter", &[path(&fixture.repository)])
        .expect("directory");
    assert!(directory.ends_with("/brave-otter-1"), "{directory}");
    assert!(matches!(
        adapter.create_member(
            &member_input(&fixture.repository),
            &slot(&directory, "repository"),
        ),
        Err(WorktreeError::Invalid(message)) if message.contains("is taken")
    ));
    assert_eq!(std::fs::read_dir(&directory).expect("directory").count(), 0);
    assert_eq!(branches(&fixture.repository), ["brave-otter/api", "main"]);
}

#[test]
fn a_discarded_branch_goes_only_when_it_holds_no_commit_of_its_own() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let repo_root = path(&fixture.repository);
    let directory = adapter
        .create_super_directory("brave-otter", &[])
        .expect("directory");
    let member = adapter
        .create_member(
            &member_input(&fixture.repository),
            &slot(&directory, "repository"),
        )
        .expect("member");
    let owned = OwnedSuperWorkspace {
        directory: directory.clone(),
        repo_roots: vec![member.repo_root.clone()],
    };

    // Git refuses to delete a branch that is still checked out.
    assert!(adapter.discard_branch(&repo_root, "brave-otter").is_err());
    adapter.remove_super_directory(&owned).expect("remove");
    adapter
        .discard_branch(&repo_root, "brave-otter")
        .expect("discard");
    assert_eq!(branches(&fixture.repository), ["main"]);
    adapter
        .discard_branch(&repo_root, "brave-otter")
        .expect("already gone");

    // The same name is free again, and work committed on it survives a discard.
    let directory = adapter
        .create_super_directory("brave-otter", std::slice::from_ref(&repo_root))
        .expect("directory");
    assert!(directory.ends_with("/brave-otter"), "{directory}");
    let member = adapter
        .create_member(
            &member_input(&fixture.repository),
            &slot(&directory, "repository"),
        )
        .expect("member");
    commit(Path::new(&member.worktree_path), "work.txt");
    adapter
        .remove_super_directory(&OwnedSuperWorkspace { directory, ..owned })
        .expect("remove");
    let kept = adapter
        .discard_branch(&repo_root, "brave-otter")
        .expect_err("unreachable commits");
    assert!(matches!(kept, WorktreeError::Invalid(_)), "{kept}");
    assert_eq!(branches(&fixture.repository), ["brave-otter", "main"]);
}

#[cfg(unix)]
#[test]
fn a_link_in_the_place_of_a_super_workspace_directory_is_not_followed() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let other = adapter
        .create_super_directory("other-otter", &[])
        .expect("directory");
    let link = fixture
        .managed_root
        .canonicalize()
        .expect("managed root")
        .join("brave-otter");
    std::os::unix::fs::symlink(&other, &link).expect("link");

    assert_eq!(
        adapter.remove_super_directory(&OwnedSuperWorkspace {
            directory: path(&link),
            repo_roots: Vec::new(),
        }),
        Err(WorktreeError::NotAllowed)
    );
    assert_eq!(
        adapter
            .create_member(
                &member_input(&fixture.repository),
                &slot(&path(&link), "repository")
            )
            .expect_err("linked directory"),
        WorktreeError::NotAllowed
    );
    assert!(Path::new(&other).is_dir());
    assert_eq!(std::fs::read_dir(&other).expect("directory").count(), 0);
}

fn continue_input(cwd: &Path) -> ManagedWorktreeCreate {
    ManagedWorktreeCreate {
        mode: WorktreeCreateMode::Continue {
            branch_name: "brave-otter".to_owned(),
        },
        ..member_input(cwd)
    }
}

#[test]
fn a_removed_member_keeps_its_branch_and_can_continue_on_it() {
    let fixture = Fixture::new();
    let second = second_repository(&fixture);
    let adapter = fixture.adapter();
    let repo_root = path(&fixture.repository);
    let directory = adapter
        .create_super_directory("brave-otter", &[])
        .expect("directory");
    let member = slot(&directory, "repository");
    assert!(!adapter.has_local_branch(&repo_root, "brave-otter"));
    let created = adapter
        .create_member(&member_input(&fixture.repository), &member)
        .expect("member");
    let other = adapter
        .create_member(&member_input(&second), &slot(&directory, "second"))
        .expect("other member");
    let checkout = PathBuf::from(&created.worktree_path);
    commit(&checkout, "work.txt");
    std::fs::write(checkout.join("uncommitted.txt"), "lost\n").expect("uncommitted change");

    adapter.remove_member(&member, &repo_root).expect("remove");

    assert!(!checkout.exists());
    assert_eq!(registered(&fixture.repository).len(), 1);
    assert!(adapter.has_local_branch(&repo_root, "brave-otter"));
    assert!(Path::new(&other.worktree_path).is_dir());
    assert_eq!(registered(&second).len(), 2);
    // Nothing is left to remove the second time.
    adapter.remove_member(&member, &repo_root).expect("retry");

    let again = adapter
        .create_member(&continue_input(&fixture.repository), &member)
        .expect("continued member");
    assert_eq!(again.worktree_path, created.worktree_path);
    assert_eq!(again.branch_name, "brave-otter");
    assert_eq!(again.base_branch, created.base_branch);
    assert_eq!(again.comparison_base_ref, created.comparison_base_ref);
    assert_eq!(branch(&checkout), "brave-otter");
    assert!(checkout.join("work.txt").exists());
    assert!(!checkout.join("uncommitted.txt").exists());
}

#[test]
fn a_member_deleted_by_hand_is_unregistered_and_does_not_hold_its_branch() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let repo_root = path(&fixture.repository);
    let directory = adapter
        .create_super_directory("brave-otter", &[])
        .expect("directory");
    let member = slot(&directory, "repository");
    let created = adapter
        .create_member(&member_input(&fixture.repository), &member)
        .expect("member");
    std::fs::remove_dir_all(&created.worktree_path).expect("delete by hand");
    assert_eq!(registered(&fixture.repository).len(), 2);
    adapter.remove_member(&member, &repo_root).expect("remove");
    assert_eq!(registered(&fixture.repository).len(), 1);

    adapter
        .create_member(&continue_input(&fixture.repository), &member)
        .expect("continued member");
    std::fs::remove_dir_all(&directory).expect("delete by hand");
    // Git still records the checkout, yet the branch is free to continue.
    adapter
        .create_member(&continue_input(&fixture.repository), &member)
        .expect("continued again");
    assert_eq!(registered(&fixture.repository).len(), 2);
}

#[test]
fn a_failed_continuation_leaves_the_branch_alone() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let directory = adapter
        .create_super_directory("brave-otter", &[])
        .expect("directory");
    let member = slot(&directory, "repository");
    assert_eq!(
        adapter
            .create_member(&continue_input(&fixture.repository), &member)
            .unwrap_err(),
        WorktreeError::UnknownBranch("brave-otter".to_owned())
    );

    // The branch holds no commit of its own, so only its origin protects it from the rollback.
    run(&fixture.repository, &["branch", "brave-otter"]);
    let uncommitted = fixture.repository.join("uncommitted");
    std::fs::create_dir(&uncommitted).expect("uncommitted directory");
    assert!(matches!(
        adapter.create_member(&continue_input(&uncommitted), &member),
        Err(WorktreeError::Invalid(message)) if message.contains("missing from the worktree")
    ));
    assert_eq!(std::fs::read_dir(&directory).expect("directory").count(), 0);
    assert_eq!(registered(&fixture.repository).len(), 1);
    assert_eq!(branches(&fixture.repository), ["brave-otter", "main"]);

    run(&fixture.repository, &["switch", "--quiet", "brave-otter"]);
    assert_eq!(
        adapter
            .create_member(&continue_input(&fixture.repository), &member)
            .unwrap_err(),
        WorktreeError::BranchAlreadyCheckedOut("brave-otter".to_owned())
    );
    assert_eq!(branches(&fixture.repository), ["brave-otter", "main"]);

    // The other modes could check a member out on a branch of another name.
    let checkout = ManagedWorktreeCreate {
        mode: WorktreeCreateMode::Checkout {
            branch_name: "main".to_owned(),
        },
        ..member_input(&fixture.repository)
    };
    assert!(matches!(
        adapter.create_member(&checkout, &member),
        Err(WorktreeError::Invalid(_))
    ));
}

#[test]
fn member_removal_refuses_everything_but_a_member_slot() {
    let fixture = Fixture::new();
    let adapter = fixture.adapter();
    let repo_root = path(&fixture.repository);
    let directory = adapter
        .create_super_directory("brave-otter", &[])
        .expect("directory");
    let created = adapter
        .create_member(
            &member_input(&fixture.repository),
            &slot(&directory, "repository"),
        )
        .expect("member");
    for name in ["", ".", "..", "nested/name", "../brave-otter"] {
        assert!(
            matches!(
                adapter.remove_member(&slot(&directory, name), &repo_root),
                Err(WorktreeError::Invalid(_))
            ),
            "{name}"
        );
    }
    let managed_root = fixture.managed_root.canonicalize().expect("managed root");
    for outside in [
        managed_root.join("abcd1234"),
        managed_root,
        fixture.root.path().to_path_buf(),
    ] {
        assert_eq!(
            adapter.remove_member(&slot(&path(&outside), "repository"), &repo_root),
            Err(WorktreeError::NotAllowed),
            "{}",
            outside.display()
        );
    }
    #[cfg(unix)]
    {
        let link = Path::new(&directory).join("link");
        std::os::unix::fs::symlink(&created.worktree_path, &link).expect("link");
        assert_eq!(
            adapter.remove_member(&slot(&directory, "link"), &repo_root),
            Err(WorktreeError::NotAllowed)
        );
    }
    assert!(Path::new(&created.worktree_path).is_dir());
    assert!(fixture.repository.is_dir());
}
