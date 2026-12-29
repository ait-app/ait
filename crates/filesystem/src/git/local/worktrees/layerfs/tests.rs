use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use std::time::{Duration, Instant};

use domain::workspace::worktrees::{
    ManagedWorktreeCreate, OwnedSuperWorkspace, OwnedWorktree, SuperWorkspaceSlot,
    WorktreeCreateMode, WorktreeError,
};
use model::storage::daemon_config::DaemonConfigStore;
use model::workspace::worktrees::{ChangeRequestResolver, ManagedWorktrees};
use persistence::storage::daemon_config::FileDaemonConfigStore;
use serde_json::json;

use super::cli::parse_cli_output;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use super::cli::{LayerFsCli, TIMED_OUT};
use super::mounts::{
    MountEntry, export_port, may_hold_mount, parse_linux_mountinfo, parse_macos_mount,
    path_has_mount,
};
use crate::git::local::worktrees::LocalManagedWorktrees;

#[derive(Debug)]
struct NoChangeRequests;

impl ChangeRequestResolver for NoChangeRequests {
    fn resolve_change_request(
        &self,
        _cwd: &str,
        _source: &domain::workspace::worktrees::WorktreeChangeRequest,
        _head_ref: Option<&str>,
    ) -> Result<domain::workspace::worktrees::ChangeRequestCheckout, WorktreeError> {
        Err(WorktreeError::ForgeUnavailable)
    }
}

fn run_git(cwd: &Path, arguments: &[&str]) -> String {
    let output = Command::new("git")
        .args(arguments)
        .current_dir(cwd)
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {arguments:?} failed:\nstdout: {}\nstderr: {}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).expect("utf-8 git stdout")
}

fn init_repository(dir: &Path) -> PathBuf {
    let repo = dir.join("repo");
    std::fs::create_dir_all(&repo).expect("create repo dir");
    run_git(&repo, &["init", "--initial-branch=main", "--quiet"]);
    std::fs::write(repo.join("README.md"), "hello layerfs\n").expect("write readme");
    std::fs::create_dir_all(repo.join("src")).expect("create src");
    std::fs::write(repo.join("src/lib.rs"), "pub fn answer() -> u32 { 42 }\n").expect("write lib");
    run_git(&repo, &["add", "."]);
    run_git(
        &repo,
        &[
            "-c",
            "user.name=Ait Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--quiet",
            "-m",
            "initial",
        ],
    );
    repo.canonicalize().expect("canonical repo")
}

#[cfg(unix)]
fn write_mock_layerfs(
    dir: &Path,
    log_path: &Path,
    fail_mount: &Path,
    busy_unmount: &Path,
) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;

    let script = dir.join("mock-layerfs");
    let body = format!(
        r#"#!/bin/sh
set -eu
LOG="{log}"
FAIL_MOUNT="{fail_mount}"
BUSY_UNMOUNT="{busy_unmount}"
printf '%s\n' "$*" >>"$LOG"
# A named pipe here holds every command until the test closes its writing end.
if [ -p "{hang}" ]; then cat "{hang}" >/dev/null; fi
STATE="${{LAYERFS_ROOT}}/mock-state"
mkdir -p "$STATE/workspaces"

cmd="${{1:-}}"
sub="${{2:-}}"

case "$cmd $sub" in
  "home init"|"machine update"|"store create"|"project init"|"branch fork")
    printf '{{}}\n'
    ;;
  "workspace mount")
    if [ -e "$FAIL_MOUNT" ]; then
      printf '{{"error":"Failed","message":"simulated mount failure"}}\n' >&2
      exit 1
    fi
    name=""
    path=""
    shift 2
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --name) name="$2"; shift 2 ;;
        --path) path="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    printf '%s\n' "$path" >"$STATE/workspaces/$name"
    printf '{{"workspace":"host:%s"}}\n' "$name"
    ;;
  "workspace commit")
    printf '{{"unchanged":false}}\n'
    ;;
  "workspace status")
    printf '{{"changes":[],"partial":false}}\n'
    ;;
  "workspace list")
    items=""
    for file in "$STATE/workspaces"/*; do
      [ -f "$file" ] || continue
      ws="$(basename "$file")"
      entry="{{\"workspace\":\"host:$ws\"}}"
      if [ -z "$items" ]; then
        items="$entry"
      else
        items="$items,$entry"
      fi
    done
    printf '{{"items":[%s],"kept":[]}}\n' "$items"
    ;;
  "workspace unmount")
    if [ -e "$BUSY_UNMOUNT" ]; then
      printf '{{"error":"Busy","message":"simulated busy workspace"}}\n' >&2
      exit 1
    fi
    handle="${{3:-}}"
    name="${{handle#host:}}"
    rm -f "$STATE/workspaces/$name"
    printf '{{}}\n'
    ;;
  "branch remove")
    printf '{{}}\n'
    ;;
  "store compact")
    printf '{{"freed_bytes":4096}}\n'
    ;;
  *)
    printf '{{"error":"Unsupported","message":"unexpected command: %s"}}\n' "$*" >&2
    exit 1
    ;;
esac
"#,
        log = log_path.display(),
        hang = dir.join("hang").display(),
        fail_mount = fail_mount.display(),
        busy_unmount = busy_unmount.display(),
    );
    std::fs::write(&script, body).expect("write mock layerfs");
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
        .expect("chmod mock layerfs");
    script
}

#[test]
fn linux_mountinfo_parser_classifies_layerfs_and_unescapes_paths() {
    let sample =
        b"55 95 0:56 / /worktrees/super/repo\\040a rw,noatime shared:170 - fuse layerfs rw\n\
                   56 95 0:57 / /worktrees/a\\134b rw - fuse.layerfs layerfs rw\n\
                   57 95 0:58 / /worktrees/other rw - fuse sshfs rw\n\
                   58 95 8:1 / / rw - ext4 /dev/sda1 rw\n";
    let entries = parse_linux_mountinfo(sample);
    assert_eq!(
        entries,
        vec![
            MountEntry {
                device: "0:56".to_owned(),
                path: PathBuf::from("/worktrees/super/repo a"),
                layerfs: true,
            },
            MountEntry {
                device: "0:57".to_owned(),
                path: PathBuf::from(r"/worktrees/a\b"),
                layerfs: true,
            },
            MountEntry {
                device: "0:58".to_owned(),
                path: PathBuf::from("/worktrees/other"),
                layerfs: false,
            },
            MountEntry {
                device: "8:1".to_owned(),
                path: PathBuf::from("/"),
                layerfs: false,
            },
        ]
    );
    assert!(path_has_mount(Path::new("/worktrees/super"), &entries[..2]));
    assert!(path_has_mount(
        Path::new("/worktrees/super/repo a"),
        &entries[..2]
    ));
    assert!(!path_has_mount(Path::new("/worktrees/sup"), &entries[..2]));
    assert!(!path_has_mount(
        Path::new("/worktrees/super/repo b"),
        &entries[..2]
    ));
}

#[test]
fn macos_mount_parser_identifies_loopback_nfs_layerfs_mounts() {
    let sample = "\
/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)
127.0.0.1:/ on /Users/dev/worktrees/hash/feat (nfs, nodev, nosuid, mounted by dev)
127.0.0.1:/ on /Users/dev/my worktrees/a (nfs, nodev, nosuid, mounted by dev)
10.0.0.5:/export on /Volumes/nas (nfs, nodev, nosuid)
127.0.0.1:/tunnel on /Volumes/other (nfs, nodev, nosuid)
";
    let entries = parse_macos_mount(sample);
    assert_eq!(
        entries,
        vec![
            MountEntry {
                device: "/dev/disk3s1s1".to_owned(),
                path: PathBuf::from("/"),
                layerfs: false,
            },
            MountEntry {
                device: "127.0.0.1:/".to_owned(),
                path: PathBuf::from("/Users/dev/worktrees/hash/feat"),
                layerfs: true,
            },
            MountEntry {
                device: "127.0.0.1:/".to_owned(),
                path: PathBuf::from("/Users/dev/my worktrees/a"),
                layerfs: true,
            },
            MountEntry {
                device: "10.0.0.5:/export".to_owned(),
                path: PathBuf::from("/Volumes/nas"),
                layerfs: false,
            },
            MountEntry {
                device: "127.0.0.1:/tunnel".to_owned(),
                path: PathBuf::from("/Volumes/other"),
                layerfs: false,
            },
        ]
    );
    assert!(path_has_mount(
        Path::new("/Users/dev/worktrees/hash"),
        &entries[1..3]
    ));
    assert!(!path_has_mount(
        Path::new("/Users/dev/worktrees/ha"),
        &entries[1..3]
    ));
}

#[test]
fn an_unreadable_mount_table_counts_as_a_mount() {
    let path = Path::new("/worktrees/hash/feat");
    let unreadable = Err(WorktreeError::Io("no mount table".to_owned()));

    assert!(may_hold_mount(path, unreadable));
    assert!(!may_hold_mount(path, Ok(Vec::new())));
}

#[test]
fn macos_export_port_is_the_one_of_the_last_mount_at_the_path() {
    let text = b"/a from 127.0.0.1:/\n  -- Original mount options:\n     NFS parameters: \
          vers=3,port=1,mountport=2\n/a b from 127.0.0.1:/\n     mountport=4,port=3,soft\n\
          /c from 127.0.0.1:/\n     port=5\n/c from 127.0.0.1:/\n     port=6\n";

    assert_eq!(export_port(b"/a", text), Some(1));
    assert_eq!(export_port(b"/a b", text), Some(3));
    assert_eq!(export_port(b"/b", text), None);
    assert_eq!(export_port(b"/c", text), Some(6));
}

#[test]
fn parse_cli_output_handles_success_structured_refusal_and_plain_stderr() {
    let ok = parse_cli_output(&["home", "init"], true, br#"{"ok":true}"#, b"").unwrap();
    assert_eq!(ok["ok"], json!(true));

    let bad = parse_cli_output(&["home", "init"], true, b"not json", b"").unwrap_err();
    assert_eq!(bad.kind, "BadAnswer");

    let refusal = parse_cli_output(
        &["workspace", "unmount"],
        false,
        b"",
        b"warning line\n{\"error\":\"Busy\",\"message\":\"mount in use\"}\n",
    )
    .unwrap_err();
    assert_eq!(refusal.kind, "Busy");
    assert_eq!(refusal.message, "mount in use");

    let plain = parse_cli_output(&["store", "compact"], false, b"", b"boom\n").unwrap_err();
    assert_eq!(plain.kind, "");
    assert_eq!(plain.message, "boom");
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn missing_layerfs_binary_returns_install_hint() {
    let temp = tempfile::tempdir().expect("tempdir");
    let repo = init_repository(temp.path());
    let managed_root = temp.path().join("worktrees");
    let config = Arc::new(FileDaemonConfigStore::with_defaults(
        temp.path().join("config.json"),
    ));
    config
        .patch(&json!({"gitWorktreeSubcommand": "layerfs"}))
        .expect("configure layerfs");
    let adapter = LocalManagedWorktrees::new(managed_root, Arc::new(NoChangeRequests))
        .with_daemon_config(config)
        .with_layerfs_program(temp.path().join("definitely-missing-layerfs"));

    let error = adapter
        .create(&ManagedWorktreeCreate {
            cwd: repo.to_string_lossy().into_owned(),
            slug: "missing-bin".to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: Some("main".to_owned()),
                branch_name: "missing-bin".to_owned(),
            },
        })
        .unwrap_err();
    let message = error.to_string();
    assert!(
        message.contains("install official LayerFS"),
        "expected install hint, got: {message}"
    );
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn branch_off_input(repo: &Path, slug: &str) -> ManagedWorktreeCreate {
    ManagedWorktreeCreate {
        cwd: repo.to_string_lossy().into_owned(),
        slug: slug.to_owned(),
        mode: WorktreeCreateMode::BranchOff {
            base_ref: Some("main".to_owned()),
            branch_name: slug.to_owned(),
        },
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn assert_mock_layerfs_log(log: &str) {
    let expected_machine = if cfg!(target_os = "macos") {
        "macos-host"
    } else {
        "linux-host"
    };
    assert!(
        log.contains(&format!(
            "machine update {expected_machine} --workspaces 256"
        )),
        "unexpected machine update log:\n{log}"
    );
    if cfg!(target_os = "linux") {
        assert!(
            log.contains("--writeback"),
            "expected --writeback on Linux:\n{log}"
        );
    } else {
        assert!(
            !log.contains("--writeback"),
            "macOS must never pass --writeback:\n{log}"
        );
    }
    assert!(
        log.lines()
            .any(|line| line.starts_with("branch fork ") && line.contains(" base-")),
        "expected second worktree to fork from shared base:\n{log}"
    );
    assert!(
        log.contains("store compact "),
        "expected idle store compact:\n{log}"
    );
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn mock_layerfs_full_lifecycle_shares_base_switches_config_and_compacts_when_idle() {
    let temp = tempfile::tempdir().expect("tempdir");
    let repo = init_repository(temp.path());
    let managed_root = temp.path().join("worktrees");
    let log_path = temp.path().join("layerfs.log");
    let fail_mount = temp.path().join("fail-mount");
    let busy_unmount = temp.path().join("busy-unmount");
    let mock = write_mock_layerfs(temp.path(), &log_path, &fail_mount, &busy_unmount);

    let config = Arc::new(FileDaemonConfigStore::with_defaults(
        temp.path().join("config.json"),
    ));
    config
        .patch(&json!({"gitWorktreeSubcommand": "layerfs"}))
        .expect("configure layerfs");
    let adapter = LocalManagedWorktrees::new(managed_root, Arc::new(NoChangeRequests))
        .with_daemon_config(config.clone())
        .with_layerfs_program(mock);

    let first = adapter
        .create(&branch_off_input(&repo, "first"))
        .expect("create first layerfs worktree");
    let first_path = PathBuf::from(&first.worktree_path);
    assert_eq!(
        std::fs::read_to_string(first_path.join("README.md")).expect("read checked out file"),
        "hello layerfs\n"
    );
    assert!(repo.join(".git/layerfs/base.json").is_file());
    assert_eq!(
        adapter
            .list(&first.repo_root)
            .expect("list worktrees")
            .len(),
        1
    );

    let second = adapter
        .create(&branch_off_input(&repo, "second"))
        .expect("create second layerfs worktree");
    assert_eq!(adapter.list(&second.repo_root).expect("list both").len(), 2);

    // Switch Host config back to standard `worktree`: existing LayerFS worktrees must still
    // be recognized and removed cleanly through the LayerFS backend.
    config
        .patch(&json!({"gitWorktreeSubcommand": "worktree"}))
        .expect("switch back to worktree");

    std::fs::write(&busy_unmount, "").expect("enable busy unmount");
    std::fs::write(first_path.join("keep.txt"), "important\n").expect("write precious file");
    let busy_err = adapter
        .remove(&adapter.owned(&first.worktree_path).expect("owned first"))
        .unwrap_err();
    assert!(matches!(busy_err, WorktreeError::Io(_)), "{busy_err:?}");
    assert_eq!(
        std::fs::read_to_string(first_path.join("keep.txt")).expect("file preserved"),
        "important\n"
    );

    std::fs::remove_file(&busy_unmount).expect("disable busy unmount");
    adapter
        .remove(&adapter.owned(&first.worktree_path).expect("owned first"))
        .expect("remove first");
    adapter
        .remove(&adapter.owned(&second.worktree_path).expect("owned second"))
        .expect("remove second");
    assert!(!first_path.exists());
    assert!(!Path::new(&second.worktree_path).exists());
    assert!(repo.join(".git/layerfs/needs-compact").is_file());

    adapter.sync_worktrees();
    assert!(!repo.join(".git/layerfs/needs-compact").exists());

    let log = std::fs::read_to_string(&log_path).expect("read mock log");
    assert_mock_layerfs_log(&log);
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn mock_layerfs_mount_failure_rolls_back_branch_and_registration() {
    let temp = tempfile::tempdir().expect("tempdir");
    let repo = init_repository(temp.path());
    let managed_root = temp.path().join("worktrees");
    let log_path = temp.path().join("layerfs.log");
    let fail_mount = temp.path().join("fail-mount");
    let busy_unmount = temp.path().join("busy-unmount");
    std::fs::write(&fail_mount, "").expect("enable mount failure");
    let mock = write_mock_layerfs(temp.path(), &log_path, &fail_mount, &busy_unmount);

    let config = Arc::new(FileDaemonConfigStore::with_defaults(
        temp.path().join("config.json"),
    ));
    config
        .patch(&json!({"gitWorktreeSubcommand": "layerfs"}))
        .expect("configure layerfs");
    let adapter = LocalManagedWorktrees::new(managed_root, Arc::new(NoChangeRequests))
        .with_daemon_config(config)
        .with_layerfs_program(mock);

    let error = adapter
        .create(&ManagedWorktreeCreate {
            cwd: repo.to_string_lossy().into_owned(),
            slug: "rollback-me".to_owned(),
            mode: WorktreeCreateMode::BranchOff {
                base_ref: Some("main".to_owned()),
                branch_name: "rollback-me".to_owned(),
            },
        })
        .unwrap_err();
    assert!(matches!(error, WorktreeError::Io(_)), "{error:?}");
    assert!(
        adapter
            .list(&repo.to_string_lossy())
            .expect("list")
            .is_empty(),
        "failed add must unregister worktree"
    );
    assert!(
        !adapter.has_local_branch(&repo.to_string_lossy(), "rollback-me"),
        "failed add must delete newly created branch"
    );
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn unmount_real_workspace_directly(managed_root: &Path, wt_path: &Path) {
    let git_dir = super::super::linked_git_dir(wt_path).expect("linked git dir");
    let record_bytes = std::fs::read(git_dir.join("layerfs.json")).expect("read layerfs.json");
    let record: serde_json::Value = serde_json::from_slice(&record_bytes).expect("parse record");
    let branch = record["branch"].as_str().expect("branch name");
    let program = std::env::var_os("AIT_LAYERFS_PROGRAM")
        .map_or_else(|| PathBuf::from("layerfs"), PathBuf::from);
    let mut unmount = Command::new(&program);
    unmount
        .env("LAYERFS_ROOT", managed_root.join(".layerfs/layerfs"))
        .env("LAYERFS_CALLER", "ait-test")
        .args([
            "workspace",
            "unmount",
            &format!("host:{branch}"),
            "--discard",
            "--json",
        ]);
    if let Some(build) = std::env::var_os("AIT_LAYERFS_BUILD") {
        unmount.env("LAYERFS_BUILD", build);
    }
    let output = unmount.output().expect("unmount real workspace");
    assert!(
        output.status.success(),
        "direct unmount failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
#[ignore = "requires official layerfs 2.0.1+ binary via AIT_LAYERFS_PROGRAM (or PATH)"]
fn official_layerfs_end_to_end_lifecycle_checkpoint_remount_and_super_workspace() {
    let temp = tempfile::tempdir().expect("tempdir");
    let repo = init_repository(temp.path());
    let managed_root = temp.path().join("worktrees");
    let config = Arc::new(FileDaemonConfigStore::with_defaults(
        temp.path().join("config.json"),
    ));
    config
        .patch(&json!({"gitWorktreeSubcommand": "layerfs"}))
        .expect("configure layerfs");
    let adapter = LocalManagedWorktrees::new(managed_root.clone(), Arc::new(NoChangeRequests))
        .with_daemon_config(config);

    let created = adapter
        .create(&branch_off_input(&repo, "real-e2e"))
        .expect("create real layerfs worktree");
    let wt_path = PathBuf::from(&created.worktree_path);
    assert!(
        super::contains_mount(&wt_path),
        "expected real kernel mount"
    );
    assert_eq!(
        std::fs::read_to_string(wt_path.join("README.md")).expect("read README"),
        "hello layerfs\n"
    );

    std::fs::write(wt_path.join("checkpointed.txt"), "survives remount\n")
        .expect("write uncommitted work");
    adapter.sync_worktrees();

    unmount_real_workspace_directly(&managed_root, &wt_path);
    assert!(!super::contains_mount(&wt_path), "expected unmounted");

    adapter.remount_worktrees();
    assert!(super::contains_mount(&wt_path), "expected remounted");
    assert_eq!(
        std::fs::read_to_string(wt_path.join("checkpointed.txt")).expect("read checkpointed file"),
        "survives remount\n"
    );

    adapter
        .remove(&adapter.owned(&created.worktree_path).expect("owned"))
        .expect("remove real layerfs worktree");
    assert!(!wt_path.exists());
    assert!(!super::contains_mount(&wt_path));

    let super_dir = adapter
        .create_super_directory("steady-fox", &[repo.to_string_lossy().into_owned()])
        .expect("create super dir");
    let member = adapter
        .create_member(
            &branch_off_input(&repo, "steady-fox"),
            &SuperWorkspaceSlot {
                directory: super_dir.clone(),
                name: "repo".to_owned(),
            },
        )
        .expect("create super member");
    assert!(super::contains_mount(Path::new(&member.worktree_path)));
    adapter
        .remove_super_directory(&OwnedSuperWorkspace {
            directory: super_dir.clone(),
            repo_roots: vec![member.repo_root],
        })
        .expect("remove super workspace");
    assert!(!Path::new(&super_dir).exists());
    assert!(!super::contains_mount(Path::new(&super_dir)));
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn layerfs_adapter(directory: &Path) -> LocalManagedWorktrees {
    let config = Arc::new(FileDaemonConfigStore::with_defaults(
        directory.join("config.json"),
    ));
    config
        .patch(&json!({"gitWorktreeSubcommand": "layerfs"}))
        .expect("configure layerfs");
    LocalManagedWorktrees::new(directory.join("worktrees"), Arc::new(NoChangeRequests))
        .with_daemon_config(config)
}

/// Makes every mock command hang until it is dropped.
#[cfg(any(target_os = "linux", target_os = "macos"))]
struct HangingMock(PathBuf);

#[cfg(any(target_os = "linux", target_os = "macos"))]
impl HangingMock {
    fn start(directory: &Path) -> Self {
        let pipe = directory.join("hang");
        let made = Command::new("mkfifo").arg(&pipe).status().expect("mkfifo");
        assert!(made.success());
        Self(pipe)
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
impl Drop for HangingMock {
    fn drop(&mut self) {
        // Opened for both, the pipe needs no reader; closing it ends the read of a waiting one.
        let pipe = std::fs::File::options()
            .read(true)
            .write(true)
            .open(&self.0);
        let _ = std::fs::remove_file(&self.0);
        drop(pipe);
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn a_hanging_layerfs_command_is_stopped_at_its_limit() {
    let temp = tempfile::tempdir().expect("tempdir");
    let absent = temp.path().join("absent");
    let mock = write_mock_layerfs(temp.path(), &temp.path().join("log"), &absent, &absent);
    let _hanging = HangingMock::start(temp.path());
    let cli = LayerFsCli::for_worktrees_root(&temp.path().join("worktrees"), Some(&mock))
        .expect("layerfs runner")
        .with_limit(Duration::from_millis(100));

    let refusal = cli
        .unmount_discard("w-1")
        .expect_err("must not wait forever");

    assert_eq!(refusal.kind, TIMED_OUT, "{refusal:?}");
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn startup_goes_on_while_a_hanging_layerfs_remounts() {
    let temp = tempfile::tempdir().expect("tempdir");
    let repo = init_repository(temp.path());
    let absent = temp.path().join("absent");
    let mock = write_mock_layerfs(temp.path(), &temp.path().join("log"), &absent, &absent);
    let adapter = layerfs_adapter(temp.path()).with_layerfs_program(mock);
    let created = adapter
        .create(&branch_off_input(&repo, "slow-start"))
        .expect("create worktree");
    let checkout = PathBuf::from(&created.worktree_path);
    // As after a reboot: nothing is mounted, and LayerFS knows no Workspace.
    std::fs::remove_dir_all(&checkout).expect("empty the folder");
    std::fs::create_dir(&checkout).expect("empty folder");
    let workspaces = temp
        .path()
        .join("worktrees/.layerfs/layerfs/mock-state/workspaces");
    std::fs::remove_dir_all(workspaces).expect("forget workspaces");
    let is_read_only = || {
        let folder = std::fs::metadata(&checkout).expect("folder");
        folder.permissions().readonly()
    };

    let hanging = HangingMock::start(temp.path());
    assert!(!adapter.remount_worktrees_within(Duration::from_millis(100)));
    assert!(is_read_only(), "files written now would be lost");

    drop(hanging);
    // It waits for the lock of the one in the background.
    assert!(adapter.remount_worktrees_within(Duration::from_secs(60)));
    assert!(!is_read_only());
    assert_eq!(
        std::fs::read_to_string(checkout.join("README.md")).expect("restored file"),
        "hello layerfs\n"
    );
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn removal_stops_while_a_remount_holds_the_repository() {
    let temp = tempfile::tempdir().expect("tempdir");
    let repo = init_repository(temp.path());
    let absent = temp.path().join("absent");
    let mock = write_mock_layerfs(temp.path(), &temp.path().join("log"), &absent, &absent);
    let layerfs = layerfs_adapter(temp.path()).with_layerfs_program(mock.clone());
    let created = layerfs
        .create(&branch_off_input(&repo, "being-mounted"))
        .expect("create worktree");
    let checkout = PathBuf::from(&created.worktree_path);
    std::fs::remove_file(checkout.join(".git")).expect("not mounted yet");
    let plain =
        LocalManagedWorktrees::new(temp.path().join("worktrees"), Arc::new(NoChangeRequests))
            .with_layerfs_program(mock);
    let _held = super::repo::Repo::open(repo.join(".git")).expect("hold the repository");

    for repo_root in [Some(created.repo_root.clone()), None] {
        let removed = plain.remove_worktree(
            &OwnedWorktree {
                path: created.worktree_path.clone(),
                repo_root,
            },
            "worktree",
        );

        assert!(removed.is_err(), "{removed:?}");
        assert!(checkout.join("README.md").is_file());
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn prune_keeps_a_checkpoint_whose_folder_is_missing() {
    let temp = tempfile::tempdir().expect("tempdir");
    let repo = init_repository(temp.path());
    let absent = temp.path().join("absent");
    let mock = write_mock_layerfs(temp.path(), &temp.path().join("log"), &absent, &absent);
    let adapter = layerfs_adapter(temp.path()).with_layerfs_program(mock);
    let created = adapter
        .create(&branch_off_input(&repo, "checkpointed"))
        .expect("create worktree");
    let checkout = PathBuf::from(&created.worktree_path);
    let git_dir = super::super::linked_git_dir(&checkout).expect("linked git dir");
    let record = git_dir.join("layerfs.json");
    let mut value: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&record).expect("read record")).expect("record");
    value["stamp"] = json!({"secs_since_epoch": 1, "nanos_since_epoch": 0});
    std::fs::write(&record, value.to_string()).expect("record a checkpoint");
    // As after a reboot: LayerFS knows no Workspace, and something removed the empty folder.
    std::fs::remove_dir_all(&checkout).expect("remove folder");
    let workspaces = temp
        .path()
        .join("worktrees/.layerfs/layerfs/mock-state/workspaces");
    std::fs::remove_dir_all(workspaces).expect("forget workspaces");

    adapter.prune_worktrees(&repo, "layerfs");

    assert!(
        record.is_file(),
        "the Branch has the only copy of the files"
    );
}

/// Process ids of the real `LayerFS` daemons that serve `managed_root`.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn real_daemons(managed_root: &Path) -> Vec<String> {
    let found = Command::new("pgrep")
        .arg("-f")
        .arg(format!("layerfs-daemon.*{}", managed_root.display()))
        .output()
        .expect("pgrep");
    let ids = String::from_utf8(found.stdout).expect("process ids");
    ids.lines().map(str::to_owned).collect()
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn kill_real_daemons(managed_root: &Path) {
    let ids = real_daemons(managed_root);
    assert!(!ids.is_empty(), "no LayerFS daemon found");
    let sent = Command::new("kill").arg("-KILL").args(ids).status();
    assert!(sent.expect("kill").success());
    let deadline = Instant::now() + Duration::from_secs(30);
    while !real_daemons(managed_root).is_empty() {
        assert!(Instant::now() < deadline, "LayerFS daemon did not end");
    }
}

/// Real `LayerFS` daemons that do not answer until this is dropped.
#[cfg(target_os = "macos")]
struct StoppedDaemons(Vec<String>);

#[cfg(target_os = "macos")]
impl StoppedDaemons {
    fn stop(managed_root: &Path) -> Self {
        let ids = real_daemons(managed_root);
        assert!(!ids.is_empty(), "no LayerFS daemon found");
        let sent = Command::new("kill").arg("-STOP").args(&ids).status();
        assert!(sent.expect("kill").success());
        Self(ids)
    }
}

#[cfg(target_os = "macos")]
impl Drop for StoppedDaemons {
    fn drop(&mut self) {
        let _ = Command::new("kill").arg("-CONT").args(&self.0).status();
    }
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "requires official layerfs 2.0.1+ binary via AIT_LAYERFS_PROGRAM (or PATH)"]
fn official_layerfs_keeps_unsaved_files_while_its_daemon_is_only_slow() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().canonicalize().expect("canonical tempdir");
    let repo = init_repository(&root);
    let adapter = layerfs_adapter(&root);
    let created = adapter
        .create(&branch_off_input(&repo, "slow-daemon"))
        .expect("create worktree");
    let checkout = PathBuf::from(&created.worktree_path);
    std::fs::write(checkout.join("unsaved.txt"), "keep me\n").expect("write unsaved file");

    let stopped = StoppedDaemons::stop(&root.join("worktrees"));
    adapter.remount_worktrees();
    let removed = adapter.remove(&adapter.owned(&created.worktree_path).expect("owned"));
    drop(stopped);

    assert!(removed.is_err(), "removal must stop at a silent daemon");
    assert!(super::contains_mount(&checkout), "mount must stay");
    assert_eq!(
        std::fs::read_to_string(checkout.join("unsaved.txt")).expect("read unsaved file"),
        "keep me\n"
    );
    adapter
        .remove(&adapter.owned(&created.worktree_path).expect("owned"))
        .expect("remove worktree");
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
#[ignore = "requires official layerfs 2.0.1+ binary via AIT_LAYERFS_PROGRAM (or PATH)"]
fn official_layerfs_remounts_the_last_checkpoint_after_its_daemon_was_killed() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().canonicalize().expect("canonical tempdir");
    let repo = init_repository(&root);
    let adapter = layerfs_adapter(&root);
    let created = adapter
        .create(&branch_off_input(&repo, "killed-daemon"))
        .expect("create worktree");
    let checkout = PathBuf::from(&created.worktree_path);
    std::fs::write(checkout.join("saved.txt"), "keep me\n").expect("write file");
    std::fs::write(checkout.join("README.md"), "edited\n").expect("edit tracked file");
    adapter.sync_worktrees();

    kill_real_daemons(&root.join("worktrees"));
    adapter.remount_worktrees();

    // The system can answer a read from its cache; only a write proves that a daemon runs.
    std::fs::write(checkout.join("after.txt"), "works\n").expect("write after remount");
    assert_eq!(
        std::fs::read_to_string(checkout.join("saved.txt")).expect("read saved file"),
        "keep me\n"
    );
    assert_eq!(
        std::fs::read_to_string(checkout.join("README.md")).expect("read edited file"),
        "edited\n"
    );
    adapter
        .remove(&adapter.owned(&created.worktree_path).expect("owned"))
        .expect("remove worktree");
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
#[ignore = "requires official layerfs 2.0.1+ binary via AIT_LAYERFS_PROGRAM (or PATH)"]
fn official_layerfs_does_not_show_old_files_under_a_newer_commit() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().canonicalize().expect("canonical tempdir");
    let repo = init_repository(&root);
    let adapter = layerfs_adapter(&root);
    let created = adapter
        .create(&branch_off_input(&repo, "commit-after-checkpoint"))
        .expect("create worktree");
    let checkout = PathBuf::from(&created.worktree_path);
    std::fs::write(checkout.join("README.md"), "edited\n").expect("edit");
    adapter.sync_worktrees();
    std::fs::write(checkout.join("README.md"), "committed\n").expect("edit again");
    run_git(
        &checkout,
        &[
            "-c",
            "user.name=Ait Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--quiet",
            "--all",
            "--message=after the checkpoint",
        ],
    );

    kill_real_daemons(&root.join("worktrees"));
    adapter.remount_worktrees();

    assert_eq!(run_git(&checkout, &["status", "--porcelain"]), "");
    assert_eq!(
        std::fs::read_to_string(checkout.join("README.md")).expect("read file"),
        "committed\n"
    );
    // The edit of the checkpoint exists nowhere in Git.
    let saved = std::fs::read_dir(repo.join(".git/layerfs/saved")).expect("saved files");
    let saved: Vec<_> = saved.flatten().map(|entry| entry.path()).collect();
    assert_eq!(saved.len(), 1, "{saved:?}");
    assert_eq!(
        std::fs::read_to_string(saved[0].join("README.md")).expect("read saved edit"),
        "edited\n"
    );
    adapter
        .remove(&adapter.owned(&created.worktree_path).expect("owned"))
        .expect("remove worktree");
}
