use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use domain::workspace::worktrees::{
    ManagedWorktreeCreate, OwnedSuperWorkspace, SuperWorkspaceSlot, WorktreeCreateMode,
    WorktreeError,
};
use model::storage::daemon_config::DaemonConfigStore;
use model::workspace::worktrees::{ChangeRequestResolver, ManagedWorktrees};
use persistence::storage::daemon_config::FileDaemonConfigStore;
use serde_json::json;

use crate::git::local::worktrees::LocalManagedWorktrees;

mod directory;
mod turns;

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
  "commit diff")
    cat "{diff}"
    ;;
  "branch remove")
    printf '{{}}\n'
    ;;
  "store compact")
    printf '{{"freed_bytes":4096}}\n'
    ;;
  "project stats")
    printf '{{"size":1048576,"file_count":42}}\n'
    ;;
  "store get")
    printf '{{"stats":{{"size":262144,"logical_bytes":1048576,"stored_bytes":131072,"reusable_bytes":4096}}}}\n'
    ;;
  "store doctor")
    printf '{{"ok":true}}\n'
    ;;
  *)
    printf '{{"error":"Unsupported","message":"unexpected command: %s"}}\n' "$*" >&2
    exit 1
    ;;
esac
"#,
        log = log_path.display(),
        hang = dir.join("hang").display(),
        diff = dir.join("commit-diff.json").display(),
        fail_mount = fail_mount.display(),
        busy_unmount = busy_unmount.display(),
    );
    std::fs::write(&script, body).expect("write mock layerfs");
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
        .expect("chmod mock layerfs");
    script
}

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

#[test]
fn mock_layerfs_storage_usage_stores_compact_and_doctor_delegate_through_port() {
    use model::workspace::worktrees::SharedWorkspaceStorage as _;

    let temp = tempfile::tempdir().expect("tempdir");
    let repo = init_repository(temp.path());
    let managed_root = temp.path().join("worktrees");
    let log_path = temp.path().join("layerfs.log");
    let absent = temp.path().join("absent");
    let mock = write_mock_layerfs(temp.path(), &log_path, &absent, &absent);

    let config = Arc::new(FileDaemonConfigStore::with_defaults(
        temp.path().join("config.json"),
    ));
    config
        .patch(&json!({"gitWorktreeSubcommand": "layerfs"}))
        .expect("configure layerfs");
    let adapter = LocalManagedWorktrees::new(managed_root, Arc::new(NoChangeRequests))
        .with_daemon_config(config)
        .with_layerfs_program(mock);

    let created = adapter
        .create(&branch_off_input(&repo, "metrics"))
        .expect("create layerfs worktree");
    let usage = adapter
        .workspace_usage(Path::new(&created.worktree_path))
        .expect("workspace usage")
        .expect("layerfs usage present");
    assert_eq!(usage.logical_bytes, 1_048_576);
    assert_eq!(usage.file_count, 42);
    assert_ne!(usage.pool, "");

    assert_eq!(
        adapter
            .workspace_usage(&repo)
            .expect("plain repo returns None"),
        None
    );

    let pools = adapter.pools().expect("store summaries");
    assert_eq!(pools.len(), 1);
    assert_eq!(pools[0].pool, usage.pool);
    assert_eq!(pools[0].physical_bytes, 262_144);
    assert_eq!(pools[0].logical_bytes, 1_048_576);
    assert_eq!(pools[0].stored_bytes, 131_072);
    assert_eq!(pools[0].reusable_bytes, 4_096);
    assert!(pools[0].needs_compact);

    let doctor = adapter.doctor(Some(&usage.pool)).expect("doctor store");
    assert_eq!(doctor.len(), 1);
    assert_eq!(doctor[0].pool, usage.pool);
    assert!(doctor[0].ok);
    assert_eq!(doctor[0].message, None);

    // Without a real FUSE mount the non-empty mock directory reports busy_workspaces = 1 and
    // skips compaction safely; once removed, compacting the idle Store frees 4096 bytes.
    let busy = adapter
        .compact(Some(&usage.pool))
        .expect("compact while busy");
    assert_eq!(busy.len(), 1);
    assert_eq!(busy[0].pool, usage.pool);
    assert_eq!(busy[0].busy_workspaces, 1);
    assert_eq!(busy[0].freed_bytes, 0);

    adapter
        .remove(&adapter.owned(&created.worktree_path).expect("owned"))
        .expect("remove layerfs worktree");

    let compacted = adapter
        .compact(Some(&usage.pool))
        .expect("compact idle store");
    assert_eq!(compacted.len(), 1);
    assert_eq!(compacted[0].pool, usage.pool);
    assert_eq!(compacted[0].busy_workspaces, 0);
    assert_eq!(compacted[0].freed_bytes, 4_096);
}

#[test]
fn unused_layerfs_storage_short_circuits_without_invoking_layerfs() {
    use model::workspace::worktrees::SharedWorkspaceStorage as _;

    let temp = tempfile::tempdir().expect("tempdir");
    let repo = init_repository(temp.path());
    let managed_root = temp.path().join("worktrees");
    let log_path = temp.path().join("layerfs.log");
    let absent = temp.path().join("absent");
    let mock = write_mock_layerfs(temp.path(), &log_path, &absent, &absent);

    let adapter = LocalManagedWorktrees::new(managed_root.clone(), Arc::new(NoChangeRequests))
        .with_layerfs_program(mock);

    assert_eq!(
        adapter.workspace_usage(&repo).expect("unused repo usage"),
        None
    );
    assert_eq!(
        adapter
            .workspace_usage(&managed_root.join("hash/wt"))
            .expect("unused managed path usage"),
        None
    );
    assert_eq!(adapter.pools().expect("unused stores"), Vec::new());
    assert_eq!(adapter.compact(None).expect("unused compact"), Vec::new());
    assert_eq!(adapter.doctor(None).expect("unused doctor"), Vec::new());
    assert!(
        !log_path.exists(),
        "unused LayerFS must not invoke the layerfs program"
    );
}

#[test]
fn used_layerfs_skips_outside_paths_and_resolves_symlinks_into_managed_root() {
    use model::workspace::worktrees::SharedWorkspaceStorage as _;

    let temp = tempfile::tempdir().expect("tempdir");
    let repo = init_repository(temp.path());
    let managed_root = temp.path().join("worktrees");
    let log_path = temp.path().join("layerfs.log");
    let absent = temp.path().join("absent");
    let mock = write_mock_layerfs(temp.path(), &log_path, &absent, &absent);

    let config = Arc::new(FileDaemonConfigStore::with_defaults(
        temp.path().join("config.json"),
    ));
    config
        .patch(&json!({"gitWorktreeSubcommand": "layerfs"}))
        .expect("configure layerfs");
    let adapter = LocalManagedWorktrees::new(managed_root.clone(), Arc::new(NoChangeRequests))
        .with_daemon_config(config)
        .with_layerfs_program(mock);

    let created = adapter
        .create(&branch_off_input(&repo, "inside-wt"))
        .expect("create layerfs worktree");
    std::fs::write(&log_path, "").expect("reset mock log");

    // Paths outside the managed root (or the managed root itself) short-circuit immediately.
    assert_eq!(
        adapter.workspace_usage(&repo).expect("outside repo usage"),
        None
    );
    assert_eq!(
        adapter
            .workspace_usage(&managed_root)
            .expect("managed root usage"),
        None
    );
    assert_eq!(
        std::fs::read_to_string(&log_path).expect("read log"),
        "",
        "outside paths must not invoke layerfs"
    );

    // Symlinks targeting a managed LayerFS worktree still resolve inside the managed root.
    let symlink = temp.path().join("wt-link");
    std::os::unix::fs::symlink(&created.worktree_path, &symlink).expect("create symlink");
    let usage = adapter
        .workspace_usage(&symlink)
        .expect("symlinked usage")
        .expect("layerfs usage via symlink");
    assert_eq!(usage.logical_bytes, 1_048_576);
    assert_ne!(usage.pool, "");
}

#[test]
fn maintenance_messages_do_not_name_the_backend() {
    use super::backend::user_message;

    let shown = |message| user_message(message, Some("r-019a"));
    assert_eq!(
        shown("layerfs refused (Corrupt): pack checksum mismatch").as_deref(),
        Some("pack checksum mismatch")
    );
    assert_eq!(shown("disk is full").as_deref(), Some("disk is full"));
    assert_eq!(
        shown("restored and stored files differ").as_deref(),
        Some("restored and stored files differ")
    );
    for withheld in [
        "",
        "layerfs refused (Failed): ",
        "layerfs refused (Failed): Store is locked",
        "layerfs refused (Failed): StoreNotFound",
        "layerfs refused (Failed): r-019a.sqlite is malformed",
        "layerfs refused (TimedOut): `layerfs store doctor r-019a`: no answer within 120 seconds",
        "cannot run `layerfs` (not found); install official LayerFS so that it is on `PATH`",
        "LayerFS still has the Store open after a recent removal; try again in a minute (busy)",
        "/home/user/.ait/worktrees/.layerfs/layerfs: permission denied",
    ] {
        assert_eq!(shown(withheld), None, "{withheld}");
    }
}

/// Wrap `mock` so that `layerfs store <command>` fails with `message`.
fn failing_store_command(directory: &Path, mock: &Path, command: &str, message: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;

    let script = directory.join(format!("failing-{command}"));
    let body = format!(
        r#"#!/bin/sh
if [ "${{1:-}} ${{2:-}}" = "store {command}" ]; then
  printf '{{"error":"Failed","message":"{message}"}}\n' >&2
  exit 1
fi
exec "{mock}" "$@"
"#,
        mock = mock.display()
    );
    std::fs::write(&script, body).expect("write failing mock");
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
        .expect("make failing mock executable");
    script
}

#[test]
fn failed_doctor_and_compact_report_no_backend_details_through_port() {
    use model::workspace::worktrees::SharedWorkspaceStorage as _;

    let temp = tempfile::tempdir().expect("tempdir");
    let repo = init_repository(temp.path());
    let absent = temp.path().join("absent");
    let mock = write_mock_layerfs(temp.path(), &temp.path().join("log"), &absent, &absent);
    let adapter = |program: PathBuf| layerfs_adapter(temp.path()).with_layerfs_program(program);
    let failing =
        |command, message| adapter(failing_store_command(temp.path(), &mock, command, message));
    let created = adapter(mock.clone())
        .create(&branch_off_input(&repo, "unhealthy"))
        .expect("create worktree");

    for (message, shown) in [
        ("pack checksum mismatch", Some("pack checksum mismatch")),
        ("the Store is damaged", None),
    ] {
        let checked = failing("doctor", message).doctor(None).expect("doctor");
        assert_eq!(checked.len(), 1);
        assert!(!checked[0].ok);
        assert_eq!(checked[0].message.as_deref(), shown);
    }

    // An idle pool is compacted; the mock's folder of a worktree counts as busy.
    let owned = adapter(mock.clone())
        .owned(&created.worktree_path)
        .expect("owned");
    adapter(mock.clone()).remove(&owned).expect("remove");
    for (message, shown) in [
        ("disk is full", "disk is full"),
        (
            "the Store is damaged",
            "the storage backend failed; see the daemon log",
        ),
    ] {
        assert_eq!(
            failing("compact", message).compact(None),
            Err(WorktreeError::Io(shown.to_owned()))
        );
    }
}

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
struct HangingMock(PathBuf);

impl HangingMock {
    fn start(directory: &Path) -> Self {
        let pipe = directory.join("hang");
        let made = Command::new("mkfifo").arg(&pipe).status().expect("mkfifo");
        assert!(made.success());
        Self(pipe)
    }
}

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
fn real_daemons(managed_root: &Path) -> Vec<String> {
    let found = Command::new("pgrep")
        .arg("-f")
        .arg(format!("layerfs-daemon.*{}", managed_root.display()))
        .output()
        .expect("pgrep");
    let ids = String::from_utf8(found.stdout).expect("process ids");
    ids.lines().map(str::to_owned).collect()
}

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

#[test]
fn sync_worktrees_idle_accepts_busy_roots_when_layerfs_is_unused_or_mocked() {
    let temp = tempfile::tempdir().expect("tempdir");
    let repo = init_repository(temp.path());
    let log_path = temp.path().join("layerfs.log");
    let absent = temp.path().join("absent");
    let mock = write_mock_layerfs(temp.path(), &log_path, &absent, &absent);
    let adapter = layerfs_adapter(temp.path()).with_layerfs_program(mock);

    // Unused home is a quiet no-op even with busy roots supplied.
    assert!(!adapter.is_layerfs_used());
    adapter.sync_worktrees_idle(&[temp.path().join("busy-nowhere")]);

    let first = adapter
        .create(&branch_off_input(&repo, "idle-mock"))
        .expect("create mock worktree");
    assert!(adapter.is_layerfs_used());
    let first_path = PathBuf::from(&first.worktree_path);
    adapter.sync_worktrees_idle(&[first_path]);
    adapter
        .remove(&adapter.owned(&first.worktree_path).expect("owned"))
        .expect("remove mock worktree");
    assert!(repo.join(".git/layerfs/needs-compact").is_file());

    // Compaction still runs when busy roots only name unrelated paths.
    adapter.sync_worktrees_idle(&[temp.path().join("other-busy")]);
    assert!(!repo.join(".git/layerfs/needs-compact").exists());
}

fn read_base_warm(repo: &Path) -> bool {
    let bytes = std::fs::read(repo.join(".git/layerfs/base.json")).expect("read base.json");
    let value: serde_json::Value = serde_json::from_slice(&bytes).expect("parse base.json");
    value["warm"].as_bool().unwrap_or(false)
}

fn seed_fake_build_artifacts(worktree: &Path) {
    std::fs::create_dir_all(worktree.join("target/debug/deps")).expect("deps dir");
    std::fs::create_dir_all(worktree.join("target/debug/.fingerprint/demo-0123456789abcdef"))
        .expect("workspace crate fingerprint dir");
    std::fs::create_dir_all(worktree.join("target/debug/.fingerprint/serde-abcdef0123456789"))
        .expect("registry crate fingerprint dir");
    std::fs::create_dir_all(worktree.join("target/debug/incremental")).expect("incremental dir");
    std::fs::write(
        worktree.join("target/debug/deps/libcached.rlib"),
        "precompiled-dependency",
    )
    .expect("write cached artifact");
    std::fs::write(
        worktree.join("target/debug/.fingerprint/demo-0123456789abcdef/stamp"),
        "ws",
    )
    .expect("write workspace fingerprint");
    std::fs::write(
        worktree.join("target/debug/.fingerprint/serde-abcdef0123456789/stamp"),
        "dep",
    )
    .expect("write registry fingerprint");
    std::fs::write(
        worktree.join("target/debug/incremental/session"),
        "transient",
    )
    .expect("write incremental file");
    std::fs::write(worktree.join("target/.cargo-lock"), "").expect("write cargo lock");
    std::fs::write(worktree.join("README.md"), "dirty edit in builder\n").expect("dirty edit");
    std::fs::write(worktree.join("scratch.txt"), "untracked scratch\n").expect("untracked file");
}

fn assert_inherited_warm_cache(second_path: &Path) {
    assert_eq!(
        std::fs::read_to_string(second_path.join("target/debug/deps/libcached.rlib"))
            .expect("inherited artifact"),
        "precompiled-dependency"
    );
    assert!(
        second_path
            .join("target/debug/.fingerprint/serde-abcdef0123456789/stamp")
            .is_file(),
        "third-party dependency fingerprint stays reusable"
    );
    assert!(
        !second_path
            .join("target/debug/.fingerprint/demo-0123456789abcdef")
            .exists(),
        "workspace crate fingerprint is dropped when tree differs"
    );
    assert!(!second_path.join("target/debug/incremental").exists());
    assert!(!second_path.join("target/.cargo-lock").exists());
    assert_eq!(
        std::fs::read_to_string(second_path.join("README.md")).expect("clean README"),
        "advanced main\n"
    );
    assert!(!second_path.join("scratch.txt").exists());
    assert_eq!(run_git(second_path, &["status", "--porcelain"]), "");
}

#[test]
#[ignore = "requires official layerfs 2.0.1+ binary via AIT_LAYERFS_PROGRAM (or PATH)"]
fn official_layerfs_auto_warms_build_cache_when_idle_and_skips_busy_worktree() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().canonicalize().expect("canonical tempdir");
    let repo = init_repository(&root);
    std::fs::write(repo.join(".gitignore"), "target/\n").expect("write .gitignore");
    std::fs::create_dir_all(repo.join("crates/demo")).expect("create workspace crate dir");
    std::fs::write(
        repo.join("crates/demo/Cargo.toml"),
        "[package]\nname = \"demo\"\nversion = \"0.1.0\"\n",
    )
    .expect("write crate manifest");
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
            "add gitignore and workspace crate",
        ],
    );

    let adapter = layerfs_adapter(&root);
    let first = adapter
        .create(&branch_off_input(&repo, "builder"))
        .expect("create first layerfs worktree");
    let first_path = PathBuf::from(&first.worktree_path);
    assert!(!read_base_warm(&repo), "initial base starts cold");

    seed_fake_build_artifacts(&first_path);

    // While `first_path` is reported busy, repeated maintenance passes checkpoint its files but
    // must never promote its build cache into the shared warm base.
    adapter.sync_worktrees_idle(std::slice::from_ref(&first_path));
    adapter.sync_worktrees_idle(std::slice::from_ref(&first_path));
    assert!(
        !read_base_warm(&repo),
        "busy worktree must not be promoted to a warm base"
    );

    // Once `first_path` is idle (and quiescent since the prior checkpoint), maintenance
    // automatically promotes a clean warm base carrying ignored build artifacts.
    adapter.sync_worktrees_idle(&[]);
    assert!(
        read_base_warm(&repo),
        "quiescent idle worktree with target/ should promote a warm base"
    );

    // Advance main so the next worktree checks out a different tree and exercises automatic
    // workspace-crate Cargo fingerprint invalidation.
    std::fs::write(repo.join("README.md"), "advanced main\n").expect("advance main");
    run_git(&repo, &["add", "README.md"]);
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
            "advance main",
        ],
    );

    let second = adapter
        .create(&branch_off_input(&repo, "consumer"))
        .expect("create second layerfs worktree");
    assert_inherited_warm_cache(Path::new(&second.worktree_path));

    adapter
        .remove(&adapter.owned(&first.worktree_path).expect("owned first"))
        .expect("remove first");
    adapter
        .remove(&adapter.owned(&second.worktree_path).expect("owned second"))
        .expect("remove second");
}
