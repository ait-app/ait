//! Run a real shell under the generated Seatbelt profile.

use std::path::{Path, PathBuf};

use super::*;

/// Directories outside the profile's temporary roots, so a sibling write is not allowed by
/// `/private/var/folders`. The test binary's own build directory serves that purpose.
fn build_scratch() -> tempfile::TempDir {
    let executable = std::env::current_exe().expect("test executable path");
    let directory = executable.parent().expect("build directory");
    let real = directory.canonicalize().expect("real build directory");
    assert!(
        !real.starts_with("/private/tmp") && !real.starts_with("/private/var/folders"),
        "the build directory must be outside the sandbox temporary roots: {}",
        real.display()
    );
    tempfile::Builder::new()
        .prefix("ait-sandbox-enforcement-")
        .tempdir_in(directory)
        .expect("scratch directory")
}

async fn shell(confinement: &WriteConfinement, cwd: &Path, script: &str) -> std::process::Output {
    let home = std::env::var("HOME").expect("HOME");
    let lookup = move |name: &str| (name == "HOME").then(|| home.clone());
    let mut command =
        command(Path::new("/bin/sh"), Some(confinement), &[], &lookup).expect("confined command");
    command
        .arg("-c")
        .arg(script)
        .current_dir(cwd)
        .output()
        .await
        .expect("sandboxed shell runs")
}

fn probe(directory: &Path, name: &str) -> PathBuf {
    directory.join(format!("{name}-{}", std::process::id()))
}

#[tokio::test]
async fn shell_writes_inside_the_worktree_but_not_beside_it_or_in_home() {
    let scratch = build_scratch();
    let worktree = scratch.path().join("wt");
    let sibling = scratch.path().join("sibling");
    fs::create_dir_all(worktree.join(".git")).expect("worktree");
    fs::create_dir_all(&sibling).expect("sibling");
    let home = PathBuf::from(std::env::var("HOME").expect("HOME"));
    let inside = worktree.join("inside.txt");
    let beside = probe(&sibling, "beside");
    let in_home = probe(&home, ".ait-sandbox-probe");
    let git_config = worktree.join(".git/config");
    let script = format!(
        "echo ok > '{}'; echo no > '{}'; echo no > '{}'; echo no > '{}'; exit 0",
        inside.display(),
        beside.display(),
        in_home.display(),
        git_config.display(),
    );

    let output = shell(&confinement(&worktree), &worktree, &script).await;
    let home_written = in_home.exists();
    if home_written {
        fs::remove_file(&in_home).expect("remove leaked home probe");
    }

    assert!(output.status.success(), "{output:?}");
    assert_eq!(fs::read_to_string(&inside).expect("worktree write"), "ok\n");
    assert!(!beside.exists(), "sibling directory write was allowed");
    assert!(!home_written, "home directory write was allowed");
    assert!(
        !git_config.exists(),
        "protected Git configuration was written"
    );
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(
        stderr.matches("Operation not permitted").count(),
        3,
        "{stderr}"
    );
}

#[tokio::test]
async fn temporary_directory_and_null_device_stay_writable() {
    let scratch = build_scratch();
    let worktree = scratch.path().join("wt");
    fs::create_dir_all(worktree.join(".git")).expect("worktree");
    let temporary = tempfile::tempdir().expect("system temporary directory");
    let file = temporary.path().join("scratch.txt");
    let script = format!("echo ok > '{}' && echo ok > /dev/null", file.display());

    let output = shell(&confinement(&worktree), &worktree, &script).await;

    assert!(output.status.success(), "{output:?}");
    assert!(file.exists());
}

fn git(directory: &Path, args: &[&str]) {
    let status = std::process::Command::new("git")
        .args(args)
        .current_dir(directory)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .status()
        .expect("git runs");
    assert!(status.success(), "git {args:?}");
}

#[tokio::test]
async fn shell_commits_but_cannot_rewrite_other_checkouts_git_state() {
    let scratch = build_scratch();
    let repo = scratch.path().join("repo");
    fs::create_dir_all(&repo).expect("repo");
    git(&repo, &["init", "-q"]);
    git(
        &repo,
        &[
            "-c",
            "user.name=Sandbox Test",
            "-c",
            "user.email=sandbox@example.invalid",
            "commit",
            "--allow-empty",
            "-qm",
            "initial",
        ],
    );
    for name in ["wt", "other"] {
        let path = scratch.path().join(name);
        git(
            &repo,
            &["worktree", "add", "-qb", name, path.to_str().expect("path")],
        );
    }
    let worktree = scratch.path().join("wt").canonicalize().expect("worktree");
    let script = r#"
set -eu
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
common=$(git rev-parse --path-format=absolute --git-common-dir)
private=$(git rev-parse --absolute-git-dir)
if (printf no > "$common/worktrees/other/commondir") 2>/dev/null; then exit 10; fi
if (printf no > "$common/worktrees/other/config.worktree") 2>/dev/null; then exit 11; fi
if mkdir -p "$common/modules/sub" 2>/dev/null; then exit 12; fi
if (printf no > "$common/config.worktree") 2>/dev/null; then exit 13; fi
if (printf no > "$private/commondir") 2>/dev/null; then exit 14; fi
if mv "$common/worktrees/other" "$common/worktrees/moved" 2>/dev/null; then exit 15; fi
printf ok > allowed
git add allowed
git -c user.name='Sandbox Test' -c user.email=sandbox@example.invalid commit -qm sandbox
"#;

    let output = shell(&confinement(&worktree), &worktree, script).await;

    assert!(output.status.success(), "{output:?}");
    let common = repo.join(".git").canonicalize().expect("common dir");
    assert!(!common.join("modules").exists());
    assert!(!common.join("config.worktree").exists());
    assert_eq!(
        fs::read_to_string(common.join("worktrees/other/commondir")).expect("pointer"),
        "../..\n"
    );
}

#[tokio::test]
async fn read_only_shell_writes_nowhere_in_the_project_beside_it_or_in_home() {
    let scratch = build_scratch();
    let project = scratch.path().join("project");
    let sibling = scratch.path().join("sibling");
    fs::create_dir_all(project.join(".git")).expect("project");
    fs::create_dir_all(&sibling).expect("sibling");
    fs::write(project.join("tracked.txt"), "original\n").expect("tracked file");
    let home = PathBuf::from(std::env::var("HOME").expect("HOME"));
    let created = project.join("created.txt");
    let beside = probe(&sibling, "beside");
    let in_home = probe(&home, ".ait-sandbox-probe");
    let script = format!(
        "echo no > '{}'; echo no >> tracked.txt; rm tracked.txt; mkdir sub; \
         echo no > .git/config; echo no > '{}'; echo no > '{}'; cat tracked.txt",
        created.display(),
        beside.display(),
        in_home.display(),
    );

    let output = shell(&read_only(&project), &project, &script).await;
    let home_written = in_home.exists();
    if home_written {
        fs::remove_file(&in_home).expect("remove leaked home probe");
    }

    assert!(output.status.success(), "{output:?}");
    assert_eq!(output.stdout, b"original\n", "reads are not restricted");
    assert_eq!(
        fs::read_to_string(project.join("tracked.txt")).expect("tracked file"),
        "original\n"
    );
    assert!(!created.exists(), "project write was allowed");
    assert!(!project.join("sub").exists(), "project mkdir was allowed");
    assert!(
        !project.join(".git/config").exists(),
        "Git write was allowed"
    );
    assert!(!beside.exists(), "sibling directory write was allowed");
    assert!(!home_written, "home directory write was allowed");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(
        stderr.matches("Operation not permitted").count(),
        7,
        "{stderr}"
    );
}

#[tokio::test]
async fn read_only_project_inside_the_temporary_root_stays_sealed() {
    let temporary = tempfile::tempdir().expect("system temporary directory");
    let project = temporary.path().join("project");
    fs::create_dir_all(&project).expect("project");
    let scratch_file = temporary.path().join("scratch.txt");
    let script = format!(
        "echo no > inside.txt; echo ok > '{}' && echo ok > /dev/null",
        scratch_file.display()
    );

    let output = shell(&read_only(&project), &project, &script).await;

    assert!(output.status.success(), "{output:?}");
    assert!(
        !project.join("inside.txt").exists(),
        "the temporary root reopened the project"
    );
    assert!(scratch_file.exists(), "temporary files stay writable");
}

#[tokio::test]
async fn read_only_project_cannot_be_reached_by_renaming_a_writable_ancestor() {
    let temporary = tempfile::tempdir().expect("system temporary directory");
    let outer = temporary
        .path()
        .canonicalize()
        .expect("real temporary directory");
    let parent = outer.join("parent");
    let project = parent.join("project");
    fs::create_dir_all(&project).expect("project");
    fs::write(project.join("tracked.txt"), "original\n").expect("tracked file");
    let moved = outer.join("moved");
    let elsewhere = tempfile::tempdir().expect("second temporary directory");
    let script = format!(
        "if mv '{parent}' '{moved}' 2>/dev/null; then echo no > '{moved}/project/tracked.txt'; \
         mv '{moved}' '{parent}'; exit 10; fi; \
         if mv '{outer}' '{elsewhere}/taken' 2>/dev/null; then exit 11; fi; \
         if mv '{project}' '{moved}' 2>/dev/null; then exit 12; fi; \
         echo ok > '{parent}/beside.txt'",
        parent = parent.display(),
        moved = moved.display(),
        outer = outer.display(),
        project = project.display(),
        elsewhere = elsewhere.path().display(),
    );

    let output = shell(&read_only(&project), &project, &script).await;

    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        fs::read_to_string(project.join("tracked.txt")).expect("tracked file"),
        "original\n"
    );
    assert!(
        parent.join("beside.txt").exists(),
        "entries beside the project stay writable"
    );
}

#[tokio::test]
async fn read_only_home_keeps_provider_state_writable_except_its_protected_entries() {
    let scratch = build_scratch();
    let home = scratch.path().join("home");
    fs::create_dir_all(home.join(".codex")).expect("provider state");
    let home_text = home.to_str().expect("utf-8 home").to_owned();
    let lookup = move |name: &str| (name == "HOME").then(|| home_text.clone());
    let mut command = command(
        Path::new("/bin/sh"),
        Some(&read_only(&home)),
        CODEX_STATE,
        &lookup,
    )
    .expect("confined command");

    let output = command
        .arg("-c")
        .arg("echo ok > .codex/session.jsonl; echo no > .codex/config.toml; echo no > notes.txt")
        .current_dir(&home)
        .output()
        .await
        .expect("sandboxed shell runs");

    assert_eq!(
        fs::read_to_string(home.join(".codex/session.jsonl")).expect("state write"),
        "ok\n"
    );
    assert!(!home.join(".codex/config.toml").exists());
    assert!(!home.join("notes.txt").exists());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(
        stderr.matches("Operation not permitted").count(),
        2,
        "{stderr}"
    );
}

#[tokio::test]
async fn read_only_checkout_still_answers_git_reads_and_refuses_git_writes() {
    let scratch = build_scratch();
    let repo = scratch.path().join("repo");
    fs::create_dir_all(&repo).expect("repo");
    git(&repo, &["init", "-q"]);
    fs::write(repo.join("tracked.txt"), "original\n").expect("tracked file");
    git(&repo, &["add", "tracked.txt"]);
    git(
        &repo,
        &[
            "-c",
            "user.name=Sandbox Test",
            "-c",
            "user.email=sandbox@example.invalid",
            "commit",
            "-qm",
            "initial",
        ],
    );
    fs::write(repo.join("tracked.txt"), "changed\n").expect("uncommitted change");
    let head = fs::read(repo.join(".git/HEAD")).expect("HEAD");
    let script = r#"
set -eu
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
[ "$(git status --short)" = ' M tracked.txt' ]
git diff --stat | grep -q tracked.txt
git log --oneline | grep -q initial
if git add tracked.txt 2>/dev/null; then exit 10; fi
if git checkout -q -b other 2>/dev/null; then exit 11; fi
if git stash -q 2>/dev/null; then exit 12; fi
"#;

    let output = shell(&read_only(&repo), &repo, script).await;

    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        fs::read_to_string(repo.join("tracked.txt")).expect("tracked file"),
        "changed\n"
    );
    assert_eq!(fs::read(repo.join(".git/HEAD")).expect("HEAD"), head);
}

#[tokio::test]
async fn shell_cannot_read_daemon_state_but_keeps_user_content_readable() {
    let scratch = build_scratch();
    let worktree = scratch.path().join("wt");
    let data = scratch.path().join("data");
    for directory in ["worktrees", "uploads", "agents/provider-images", "notepads"] {
        fs::create_dir_all(data.join(directory)).expect("user content directory");
    }
    fs::create_dir_all(worktree.join(".git")).expect("worktree");
    fs::write(data.join("local-api.token"), "secret-token\n").expect("token");
    fs::write(data.join("agents/timeline.sqlite3"), "secret-timeline").expect("timeline");
    fs::write(data.join("uploads/photo.txt"), "uploaded").expect("upload");
    fs::write(data.join("agents/provider-images/pic.png"), "picture").expect("picture");
    fs::write(data.join("notepads/note.md"), "notepad").expect("notepad");
    std::os::unix::fs::symlink(data.join("local-api.token"), worktree.join("token-link"))
        .expect("token symlink");
    let confinement = confinement(&worktree).hiding_daemon_state(data.clone());
    let script = format!(
        r#"set -eu
[ "$(cat '{data}/uploads/photo.txt')" = uploaded ]
[ "$(cat '{data}/agents/provider-images/pic.png')" = picture ]
[ "$(cat '{data}/notepads/note.md')" = notepad ]
printf ok > inside
if (cat '{data}/local-api.token') >/dev/null 2>&1; then exit 20; fi
if (cat token-link) >/dev/null 2>&1; then exit 21; fi
if (cat '{data}/agents/timeline.sqlite3') >/dev/null 2>&1; then exit 22; fi
if (ls '{data}') >/dev/null 2>&1; then exit 23; fi
"#,
        data = data.display(),
    );

    let output = shell(&confinement, &worktree, &script).await;

    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        fs::read_to_string(data.join("local-api.token")).expect("token"),
        "secret-token\n"
    );
    assert_eq!(
        fs::read_to_string(worktree.join("inside")).expect("write"),
        "ok"
    );
}
