//! `.worktreeinclude` copies ignored local files into a new worktree.

use super::*;

fn write(root: &Path, relative: &str, contents: &str) {
    let file = root.join(relative);
    std::fs::create_dir_all(file.parent().expect("parent")).expect("parent directory");
    std::fs::write(file, contents).expect("write file");
}

fn branch_off(fixture: &Fixture, slug: &str) -> PathBuf {
    let created = fixture
        .adapter()
        .create(&ManagedWorktreeCreate {
            cwd: path(&fixture.repository),
            slug: slug.to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: None,
                branch_name: slug.to_owned(),
            },
        })
        .expect("create worktree");
    PathBuf::from(created.worktree_path)
}

/// Commit `.gitignore` and `.worktreeinclude` so the new worktree checks them out too.
fn configure(fixture: &Fixture, ignore: &str, include: &str) {
    write(&fixture.repository, ".gitignore", ignore);
    write(&fixture.repository, ".worktreeinclude", include);
    run(
        &fixture.repository,
        &["add", ".gitignore", ".worktreeinclude"],
    );
    paseo::commit(&fixture.repository, "include rules");
}

#[test]
fn copies_only_ignored_files_the_patterns_select() {
    let fixture = Fixture::new();
    configure(
        &fixture,
        ".env*\n*.log\nnode_modules/\n",
        ".env*\n!.env.example\nnode_modules/.cache/token\n",
    );
    write(&fixture.repository, ".env", "SECRET=1\n");
    write(&fixture.repository, ".env.example", "SECRET=\n");
    write(&fixture.repository, "apps/web/.env.local", "LOCAL=1\n");
    write(&fixture.repository, "apps/web/debug.log", "log\n");
    write(&fixture.repository, "untracked.env.txt", "not ignored\n");
    write(&fixture.repository, "node_modules/.cache/token", "token\n");
    write(
        &fixture.repository,
        "node_modules/react/.env",
        "dependency\n",
    );

    let worktree = branch_off(&fixture, "copied");

    assert_eq!(
        std::fs::read_to_string(worktree.join(".env")).expect(".env"),
        "SECRET=1\n"
    );
    assert_eq!(
        std::fs::read_to_string(worktree.join("apps/web/.env.local")).expect("nested env"),
        "LOCAL=1\n"
    );
    assert_eq!(
        std::fs::read_to_string(worktree.join("node_modules/.cache/token")).expect("token"),
        "token\n"
    );
    assert!(!worktree.join(".env.example").exists());
    assert!(!worktree.join("apps/web/debug.log").exists());
    assert!(!worktree.join("untracked.env.txt").exists());
    assert!(!worktree.join("node_modules/react").exists());
}

#[test]
fn a_selected_ignored_directory_is_copied_whole() {
    let fixture = Fixture::new();
    configure(&fixture, "secrets/\n", "secrets/\n");
    write(&fixture.repository, "secrets/a.pem", "a\n");
    write(&fixture.repository, "secrets/deep/b.pem", "b\n");

    let worktree = branch_off(&fixture, "directory");

    assert!(worktree.join("secrets/a.pem").is_file());
    assert!(worktree.join("secrets/deep/b.pem").is_file());
}

#[test]
fn tracked_destination_files_are_kept() {
    let fixture = Fixture::new();
    configure(&fixture, "", "config.toml\n");
    write(&fixture.repository, "config.toml", "tracked\n");
    run(&fixture.repository, &["add", "config.toml"]);
    paseo::commit(&fixture.repository, "tracked config");
    write(&fixture.repository, "config.toml", "local edit\n");

    let worktree = branch_off(&fixture, "tracked");

    assert_eq!(
        std::fs::read_to_string(worktree.join("config.toml")).expect("config"),
        "tracked\n"
    );
}

#[test]
fn no_include_file_copies_nothing() {
    let fixture = Fixture::new();
    write(&fixture.repository, ".gitignore", ".env\n");
    write(&fixture.repository, ".env", "SECRET=1\n");

    let worktree = branch_off(&fixture, "plain");

    assert!(!worktree.join(".env").exists());
}

#[cfg(unix)]
#[test]
fn a_symlinked_destination_directory_aborts_creation() {
    let fixture = Fixture::new();
    configure(&fixture, "/config/.env\n", "config/.env\n");
    let outside = fixture.root.path().join("outside");
    std::fs::create_dir(&outside).expect("outside directory");
    std::os::unix::fs::symlink(&outside, fixture.repository.join("config")).expect("symlink");
    run(&fixture.repository, &["add", "config"]);
    paseo::commit(&fixture.repository, "tracked symlink");
    std::fs::remove_file(fixture.repository.join("config")).expect("remove symlink");
    write(&fixture.repository, "config/.env", "SECRET=1\n");

    let created = fixture.adapter().create(&ManagedWorktreeCreate {
        cwd: path(&fixture.repository),
        slug: "symlink".to_owned(),
        mode: WorktreeCreateMode::BranchOff {
            base_ref: None,
            branch_name: "symlink".to_owned(),
        },
    });

    assert!(matches!(created, Err(WorktreeError::Io(_))), "{created:?}");
    assert!(!outside.join(".env").exists());
    assert!(
        !fixture
            .managed_root
            .join(repository_hash(&fixture.repository))
            .join("symlink")
            .exists()
    );
}

#[test]
fn restored_worktrees_copy_nothing() {
    assert!(!copies_local_files(&WorktreeCreateMode::Restore {
        branch_name: "feature".to_owned(),
        base_ref: None,
    }));
}
