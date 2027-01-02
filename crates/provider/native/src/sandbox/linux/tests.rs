use std::fs;
use std::os::unix::process::ExitStatusExt;
use std::path::Path;
use std::process::{Command as StdCommand, Stdio};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Child;

use super::*;

mod attacks;

// Wait for bubblewrap to arm its parent-death signal before the requesting thread exits.
// Otherwise the test could pass simply because the thread exited before the monitor was ready.
fn from_short_lived_thread(spawn: impl FnOnce(&mut Command) -> io::Result<Child> + Send) -> Child {
    let runtime = tokio::runtime::Handle::current();
    std::thread::scope(|scope| {
        let request = scope.spawn(move || {
            runtime.block_on(async {
                let mut process = command(OsStr::new("/bin/sh"), &WritePolicy::default()).unwrap();
                process
                    .args(["-c", "printf ready; exec cat"])
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .kill_on_drop(true)
                    .process_group(0);
                let mut child = spawn(&mut process).expect("spawn probe");
                let output = child.stdout.as_mut().unwrap();
                let mut ready = [0; 5];
                output.read_exact(&mut ready).await.expect("sandbox ready");
                assert_eq!(&ready, b"ready");
                child
            })
        });
        request.join().expect("request thread exited")
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn linux_sandbox_outlives_the_request_thread_and_closes_on_eof() {
    let mut child = from_short_lived_thread(crate::sandbox::spawn);
    let input = child.stdin.as_mut().unwrap();
    let output = child.stdout.as_mut().unwrap();
    input.write_all(b"ping").await.unwrap();
    let mut echo = [0; 4];
    output.read_exact(&mut echo).await.unwrap();
    assert_eq!(&echo, b"ping");
    let status = child.wait().await.unwrap();
    assert!(status.success(), "sandbox exited with {status}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn linux_sandbox_dies_with_the_launcher_while_stdin_is_still_open() {
    let launcher = launcher::Launcher::new();
    let mut child = from_short_lived_thread(|process| launcher.spawn(process));
    // Child::wait closes any attached stdin. Keep it open to rule out a normal exit on EOF.
    let _input = child.stdin.take().unwrap();
    drop(launcher);
    let status = tokio::time::timeout(Duration::from_secs(5), child.wait())
        .await
        .expect("parent-death signal")
        .expect("reap child");
    assert_eq!(status.signal(), Some(nix::libc::SIGKILL));
}

#[tokio::test]
async fn launcher_preserves_the_command_and_recovers_from_exec_failure() {
    let launcher = launcher::Launcher::new();
    let mut missing = Command::new("/ait-missing-sandbox-program");
    let error = launcher.spawn(&mut missing).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::NotFound);
    assert_eq!(
        missing.as_std().get_program(),
        "/ait-missing-sandbox-program"
    );
    let mut command = Command::new("/bin/true");
    for _ in 0..2 {
        let mut child = launcher.spawn(&mut command).unwrap();
        assert!(child.wait().await.unwrap().success());
    }
}

fn scratch() -> tempfile::TempDir {
    tempfile::Builder::new()
        .prefix(".linux-sandbox-test-")
        .tempdir_in(std::env::current_dir().expect("cwd"))
        .expect("scratch")
}

fn git(directory: &Path, args: &[&str]) {
    let output = StdCommand::new("git")
        .arg("-C")
        .arg(directory)
        .args(args)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .output()
        .expect("git");
    assert!(output.status.success(), "{output:?}");
}

#[test]
fn missing_protected_entries_are_initialized_without_overwriting_existing_content() {
    let root = tempfile::tempdir().expect("root");
    let config = root.path().join("settings.json");
    protect(&config).expect("guard");
    assert_eq!(fs::read_to_string(&config).expect("json"), "{}\n");
    fs::write(&config, "{\"existing\":true}").expect("existing config");
    protect(&config).expect("existing guard");
    assert_eq!(
        fs::read_to_string(&config).expect("json"),
        "{\"existing\":true}"
    );
    let hooks = root.path().join("hooks");
    protect(&hooks).expect("directory guard");
    assert!(hooks.is_dir());
    // OMP rejects an empty models.yml, and its protected entries sit below `agent`.
    let models = root.path().join("agent/models.yml");
    protect(&models).expect("nested yaml guard");
    assert_eq!(fs::read_to_string(&models).expect("yaml"), "{}\n");
    for directory in [
        "extensions",
        "tools",
        "natives",
        "python-env",
        "profiles",
        "builtin",
    ] {
        let code = root.path().join("agent").join(directory);
        protect(&code).expect("code directory guard");
        assert!(code.is_dir(), "{directory}");
    }
    let toml = root.path().join("config.toml");
    protect(&toml).expect("toml guard");
    assert!(fs::read(&toml).expect("toml").is_empty());
    let dangling = root.path().join("dangling");
    std::os::unix::fs::symlink(root.path().join("missing"), &dangling).expect("symlink");
    assert!(protect(&dangling).is_err());
    assert!(!root.path().join("missing").exists());
    let alias = root.path().join("alias");
    std::os::unix::fs::symlink(&config, &alias).expect("existing symlink");
    assert!(protect(&alias).is_err());
}

#[test]
fn unsupported_prefixes_fail_before_modifying_the_filesystem() {
    let root = tempfile::tempdir().expect("root");
    let mut policy = WritePolicy::default();
    policy.allow_tree(root.path().join("state"));
    policy.allow_prefix(root.path().join(".claude.json"));
    assert_eq!(
        prepare(&policy).expect_err("prefix rejected").kind(),
        io::ErrorKind::Unsupported
    );
    assert!(!root.path().join("state").exists());
}

#[test]
fn sandbox_missing_commondir_keeps_the_original_git_directory() {
    let root = scratch();
    git(root.path(), &["init", "-q"]);
    let git_dir = root.path().join(".git");
    let pointer = git_dir.join("commondir");
    assert!(!pointer.exists());
    protect(&pointer).expect("protect absent pointer");
    assert_eq!(fs::read_to_string(&pointer).expect("pointer"), ".\n");
    let output = StdCommand::new("git")
        .arg("-C")
        .arg(root.path())
        .args(["rev-parse", "--path-format=absolute", "--git-common-dir"])
        .output()
        .expect("resolve Git common directory");
    assert!(output.status.success(), "{output:?}");
    let resolved = String::from_utf8(output.stdout).expect("utf-8 path");
    assert_eq!(
        Path::new(resolved.trim()).canonicalize().expect("common"),
        git_dir.canonicalize().expect("private")
    );
}

#[test]
fn claude_keeps_credentials_in_place_and_seeds_global_state_only_once() {
    let home = tempfile::tempdir().expect("home");
    let lookup = |name: &str| (name == "HOME").then(|| home.path().display().to_string());
    fs::write(home.path().join(".claude.json"), "{\"fixture\":true}").expect("state");
    let directory = claude_config_dir(&lookup).expect("config dir");
    assert_eq!(directory, home.path().join(".claude"));
    let state = directory.join(".claude.json");
    assert_eq!(
        fs::read_to_string(&state).expect("seeded"),
        "{\"fixture\":true}"
    );
    fs::write(&state, "{\"updated\":true}").expect("update");
    claude_config_dir(&lookup).expect("reuse");
    assert_eq!(
        fs::read_to_string(&state).expect("preserved"),
        "{\"updated\":true}"
    );
    let explicit = |name: &str| (name == "CLAUDE_CONFIG_DIR").then(|| "/custom/claude".to_owned());
    assert_eq!(
        claude_config_dir(&explicit).expect("explicit"),
        Path::new("/custom/claude")
    );
    assert!(claude_config_dir(&|_| None).is_err());
    let empty = tempfile::tempdir().expect("empty home");
    assert!(
        claude_config_dir(&|name| (name == "HOME").then(|| empty.path().display().to_string()))
            .is_ok()
    );
}

/// Create a repository below `root` with the linked worktrees `wt` and `other`; return `wt`.
fn linked_worktrees(root: &Path) -> PathBuf {
    let repo = root.join("repo");
    let worktree = root.join("wt");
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
    git(
        &repo,
        &[
            "worktree",
            "add",
            "-qb",
            "sandbox",
            worktree.to_str().expect("worktree path"),
        ],
    );
    git(
        &repo,
        &[
            "worktree",
            "add",
            "-qb",
            "other",
            root.join("other").to_str().expect("worktree path"),
        ],
    );
    worktree
}

#[tokio::test]
async fn linux_sandbox_masks_a_state_file_and_launches_the_requested_program() {
    let root = scratch();
    let token = root.path().join("local-api.token");
    let visible = root.path().join("upload.txt");
    fs::write(&token, "fixture-token").expect("state file");
    fs::write(&visible, "fixture-upload").expect("visible file");
    let mut policy = WritePolicy::default();
    policy.hide(root.path().to_path_buf());
    policy.reveal_file(visible.clone());

    let mut process = command(OsStr::new("/bin/sh"), &policy).expect("sandbox command");
    let expected = [
        "--die-with-parent",
        "--new-session",
        "--unshare-user",
        "--unshare-pid",
        "--unshare-ipc",
        "--disable-userns",
        "--cap-drop",
        "ALL",
        "--ro-bind",
        "/",
        "/",
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--bind",
        "/tmp",
        "/tmp",
        "--bind",
        "/var/tmp",
        "/var/tmp",
        "--ro-bind",
        "/dev/null",
    ]
    .map(OsStr::new)
    .into_iter()
    .chain([token.as_os_str(), OsStr::new("--"), OsStr::new("/bin/sh")]);
    assert_eq!(
        process.as_std().get_args().collect::<Vec<_>>(),
        expected.collect::<Vec<_>>()
    );

    // A nodev mount may deny reads from the device instead of returning EOF.
    // Require a device at the masked path and no leaked bytes in either case.
    let output = process
        .arg("-c")
        .arg(r#"test -c "$1" && test -z "$(cat "$1" 2>/dev/null)" && cat "$2""#)
        .arg("check-mask")
        .arg(&token)
        .arg(visible)
        .output()
        .await
        .expect("bubblewrap launched");
    assert!(output.status.success(), "{output:?}");
    assert_eq!(output.stdout, b"fixture-upload");
    assert_eq!(fs::read(token).expect("host token"), b"fixture-token");
}

#[tokio::test]
async fn linux_sandbox_enforces_writes_preserves_auth_and_allows_git_commit() {
    let root = scratch();
    let worktree = linked_worktrees(root.path());
    let home = root.path().join("home");
    fs::create_dir_all(home.join(".codex")).expect("state");
    let auth = home.join(".codex/auth.json");
    fs::write(&auth, "fixture-auth").expect("auth fixture");
    std::os::unix::fs::symlink(&home, worktree.join("outside")).expect("escape symlink");
    let confinement = super::super::tests::confinement(&worktree);
    let lookup = |name: &str| (name == "HOME").then(|| home.display().to_string());
    let mut process = super::super::command(
        Path::new("/bin/sh"),
        Some(&confinement),
        super::super::CODEX_STATE,
        &lookup,
    )
    .expect("command");
    let output = process
        .current_dir(&worktree)
        .env("HOME", &home)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("SANDBOX_FIXTURE_KEY", "inherited-fixture")
        .arg("-c")
        .arg(
            r#"
set -eu
[ "$SANDBOX_FIXTURE_KEY" = inherited-fixture ]
[ "$(cat "$HOME/.codex/auth.json")" = fixture-auth ]
printf refreshed > "$HOME/.codex/auth.json.tmp"
mv "$HOME/.codex/auth.json.tmp" "$HOME/.codex/auth.json"
printf ok > allowed
if (printf no > "$HOME/forbidden"); then exit 10; fi
if (printf no > outside/forbidden); then exit 11; fi
if (printf no > ../forbidden); then exit 12; fi
if (printf no > "$HOME/.codex/config.toml"); then exit 13; fi
if rm "$HOME/.codex/config.toml"; then exit 14; fi
if git config forbidden.key value; then exit 15; fi
if (printf no > .git); then exit 16; fi
private_git=$(git rev-parse --absolute-git-dir)
if (printf no > "$private_git/config.worktree"); then exit 17; fi
if mv "$private_git" "$private_git-moved"; then exit 18; fi
if mv "$(dirname "$private_git")" "$(dirname "$private_git")-moved"; then exit 19; fi
common_git=$(git rev-parse --path-format=absolute --git-common-dir)
if (printf no > "$common_git/worktrees/other/commondir"); then exit 20; fi
if mkdir "$common_git/modules/sub"; then exit 21; fi
if (printf no > "$common_git/config.worktree"); then exit 22; fi
git add allowed
git -c user.name='Sandbox Test' -c user.email=sandbox@example.invalid commit -qm sandbox
printf ok > /dev/null
scratch=$(mktemp)
printf ok > "$scratch"
rm "$scratch"
"#,
        )
        .output()
        .await
        .expect("bubblewrap launched");
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        fs::read_to_string(auth).expect("refreshed auth"),
        "refreshed"
    );
    assert_eq!(
        fs::read_to_string(worktree.join("allowed")).expect("write"),
        "ok"
    );
    assert!(!home.join("forbidden").exists());
    assert!(!root.path().join("forbidden").exists());
}

#[tokio::test]
async fn claude_global_settings_can_be_replaced_atomically_without_home_writes() {
    let root = scratch();
    let worktree = root.path().join("wt");
    let home = root.path().join("home");
    fs::create_dir_all(worktree.join(".git")).expect("checkout");
    fs::create_dir_all(&home).expect("home");
    fs::write(home.join(".claude.json"), "{\"fixture\":true}").expect("global state");
    let lookup = |name: &str| (name == "HOME").then(|| home.display().to_string());
    let config = claude_config_dir(&lookup).expect("config");
    let lookup = |name: &str| match name {
        "HOME" => Some(home.display().to_string()),
        "CLAUDE_CONFIG_DIR" => Some(config.display().to_string()),
        _ => None,
    };
    let confinement = super::super::tests::confinement(&worktree);
    let output = super::super::command(
        Path::new("/bin/sh"),
        Some(&confinement),
        super::super::CLAUDE_STATE,
        &lookup,
    )
    .expect("sandbox")
    .env("CLAUDE_CONFIG_DIR", &config)
    .env("HOME", &home)
    .arg("-c")
    .arg(
        r#"
set -eu
printf '{}' > "$CLAUDE_CONFIG_DIR/.claude.json.tmp.fixture"
mv "$CLAUDE_CONFIG_DIR/.claude.json.tmp.fixture" "$CLAUDE_CONFIG_DIR/.claude.json"
if (printf no > "$HOME/.claude.json"); then exit 20; fi
if (printf no > "$CLAUDE_CONFIG_DIR/settings.json"); then exit 21; fi
if (printf no > "$CLAUDE_CONFIG_DIR/plugins/forbidden"); then exit 22; fi
"#,
    )
    .output()
    .await
    .expect("shell");
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        fs::read_to_string(config.join(".claude.json")).expect("state"),
        "{}"
    );
    assert_eq!(
        fs::read_to_string(home.join(".claude.json")).expect("original"),
        "{\"fixture\":true}"
    );
}

#[tokio::test]
async fn linux_sandbox_keeps_host_loopback_network_access() {
    use tokio::io::AsyncWriteExt as _;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("listener");
    let address = listener.local_addr().expect("address");
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.expect("connection");
        stream.write_all(b"ok").await.expect("reply");
    });
    let output = command(OsStr::new("python3"), &WritePolicy::default())
        .expect("sandbox")
        .args([
            "-c",
            "import socket, sys
s = socket.create_connection(('127.0.0.1', int(sys.argv[1])), timeout=3)
assert s.recv(2) == b'ok'",
            &address.port().to_string(),
        ])
        .output()
        .await
        .expect("network probe");
    server.abort();
    assert!(output.status.success(), "{output:?}");
}

#[test]
fn sandbox_rejects_protected_hardlinks_without_modifying_either_name() {
    let root = tempfile::tempdir().expect("root");
    let config = root.path().join("config.toml");
    let alias = root.path().join("alias");
    fs::write(&config, "original").expect("config");
    fs::hard_link(&config, &alias).expect("hardlink");
    assert!(protect(&config).is_err());
    assert_eq!(fs::read_to_string(alias).expect("alias"), "original");
}

#[test]
fn sandbox_seeding_publishes_complete_content_under_concurrent_launches() {
    let root = tempfile::tempdir().expect("root");
    let path = root.path().join(".claude.json");
    let payload = vec![b'x'; 1024 * 1024];
    let barrier = std::sync::Barrier::new(8);
    std::thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| {
                barrier.wait();
                seed(&path, &payload).expect("publish");
                assert_eq!(fs::read(&path).expect("complete settings"), payload);
            });
        }
    });
    assert_eq!(fs::read_dir(root.path()).expect("entries").count(), 1);
}

#[test]
fn sandbox_termination_does_not_signal_an_unavailable_process() {
    assert!(process::terminate_native(u32::MAX).is_err());
}

#[tokio::test]
async fn linux_read_only_workspace_writes_only_state_and_temporary_files() {
    let root = scratch();
    let project = root.path().join("project");
    let home = root.path().join("home");
    fs::create_dir_all(&project).expect("project");
    git(&project, &["init", "-q"]);
    fs::write(project.join("tracked.txt"), "original").expect("tracked file");
    fs::create_dir_all(home.join(".codex")).expect("state");
    let confinement = super::super::tests::read_only(&project);
    let lookup = |name: &str| (name == "HOME").then(|| home.display().to_string());
    let output = super::super::command(
        Path::new("/bin/sh"),
        Some(&confinement),
        super::super::CODEX_STATE,
        &lookup,
    )
    .expect("command")
    .current_dir(&project)
    .env("HOME", &home)
    .env("GIT_CONFIG_NOSYSTEM", "1")
    .env("GIT_CONFIG_GLOBAL", "/dev/null")
    .arg("-c")
    .arg(
        r#"
set -eu
[ "$(cat tracked.txt)" = original ]
git status --short > /dev/null
if (printf no > created); then exit 10; fi
if (printf no >> tracked.txt); then exit 11; fi
if rm tracked.txt; then exit 12; fi
if mkdir sub; then exit 13; fi
if git config forbidden.key value; then exit 14; fi
if (printf no > ../forbidden); then exit 15; fi
if (printf no > "$HOME/forbidden"); then exit 16; fi
if (printf no > "$HOME/.codex/config.toml"); then exit 17; fi
if mv "$PWD" "$PWD-moved"; then exit 18; fi
printf ok > "$HOME/.codex/session.jsonl"
scratch=$(mktemp)
printf ok > "$scratch"
rm "$scratch"
"#,
    )
    .output()
    .await
    .expect("bubblewrap launched");
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        fs::read_to_string(project.join("tracked.txt")).expect("tracked file"),
        "original"
    );
    assert!(!project.join("created").exists());
    assert!(!root.path().join("forbidden").exists());
    assert!(!home.join("forbidden").exists());
    assert_eq!(
        fs::read_to_string(home.join(".codex/session.jsonl")).expect("state write"),
        "ok"
    );
}

#[tokio::test]
async fn linux_read_only_project_inside_the_shared_temporary_root_stays_sealed() {
    let root = tempfile::Builder::new()
        .prefix("ait-linux-sandbox-test-")
        .tempdir_in("/tmp")
        .expect("scratch in the shared temporary root");
    let project = root.path().join("parent/project");
    let home = root.path().join("home");
    fs::create_dir_all(&project).expect("project");
    fs::write(project.join("tracked.txt"), "original").expect("tracked file");
    fs::create_dir_all(home.join(".codex")).expect("state");
    let confinement = super::super::tests::read_only(&project);
    let lookup = |name: &str| (name == "HOME").then(|| home.display().to_string());
    let output = super::super::command(
        Path::new("/bin/sh"),
        Some(&confinement),
        super::super::CODEX_STATE,
        &lookup,
    )
    .expect("command")
    .current_dir(&project)
    .env("HOME", &home)
    .arg("-c")
    .arg(
        r#"
set -eu
parent=$(dirname "$PWD")
if (printf no > created); then exit 10; fi
if (printf no >> tracked.txt); then exit 11; fi
if mv "$parent" "$parent-moved"; then exit 12; fi
if mv "$PWD" "$parent/moved"; then exit 13; fi
printf ok > "$parent/beside"
"#,
    )
    .output()
    .await
    .expect("bubblewrap launched");
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        fs::read_to_string(project.join("tracked.txt")).expect("tracked file"),
        "original"
    );
    assert!(!project.join("created").exists());
    assert_eq!(
        fs::read_to_string(root.path().join("parent/beside")).expect("write beside the project"),
        "ok"
    );
}

#[tokio::test]
async fn linux_read_only_home_reopens_state_and_keeps_its_configuration_pinned() {
    let root = scratch();
    let home = root.path().join("home");
    fs::create_dir_all(home.join(".omp/agent")).expect("nested state");
    let confinement = super::super::tests::read_only(&home);
    let state = [super::super::StateLocation::tree(
        None,
        "",
        ".omp",
        &["agent/config.yml"],
    )];
    let lookup = |name: &str| (name == "HOME").then(|| home.display().to_string());
    let output = super::super::command(Path::new("/bin/sh"), Some(&confinement), &state, &lookup)
        .expect("command")
        .current_dir(&home)
        .env("HOME", &home)
        .arg("-c")
        .arg(
            r#"
set -eu
printf ok > "$HOME/.omp/session.jsonl"
if (printf no > "$HOME/notes.txt"); then exit 10; fi
if (printf no > "$HOME/.omp/agent/config.yml"); then exit 11; fi
if mv "$HOME/.omp/agent" "$HOME/.omp/moved"; then exit 12; fi
"#,
        )
        .output()
        .await
        .expect("bubblewrap launched");
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        fs::read_to_string(home.join(".omp/session.jsonl")).expect("state write"),
        "ok"
    );
    assert!(!home.join("notes.txt").exists());
    assert_eq!(
        fs::read_to_string(home.join(".omp/agent/config.yml")).expect("seeded configuration"),
        "{}\n"
    );
}

#[tokio::test]
async fn sandbox_on_an_isolated_directory_closes_the_original_and_git_metadata() {
    let root = scratch();
    let base = root.path().canonicalize().expect("real scratch");
    let (copy, source) = (base.join("copy"), base.join("source"));
    for directory in [&copy, &source] {
        fs::create_dir(directory).expect("directory");
    }
    let policy = WritePolicy::isolated_directory(&copy);
    let script = "echo new > \"$1/new\" || exit 1
        if echo no > \"$2/new\"; then exit 2; fi
        if echo no > \"$1/.git/config\"; then exit 3; fi
        if mv \"$1/.git\" \"$1/moved\"; then exit 4; fi";

    let status = command(OsStr::new("/bin/sh"), &policy)
        .expect("sandboxed command")
        .args(["-c", script, "sh"])
        .args([&copy, &source])
        .status()
        .await
        .expect("run sandbox");

    assert!(status.success(), "{status}");
    assert!(copy.join("new").is_file());
    assert!(!source.join("new").exists());
    // Git must still see a directory outside any repository of its own.
    assert_eq!(
        fs::read_dir(copy.join(".git"))
            .expect("placeholder")
            .count(),
        0
    );
}
