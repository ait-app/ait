use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use metadata::worktrees::rpc::worktrees::METHODS as WORKTREE_METHODS;
use serde_json::{Value, json};

use super::super::transport::{Socket, connect, method_names, receive, request};
use super::super::{ready, start, terminate};
use super::{create_repository, run};

fn base_is_warm(repository: &Path) -> bool {
    let Ok(bytes) = std::fs::read(repository.join(".git/layerfs/base.json")) else {
        return false;
    };
    serde_json::from_slice::<Value>(&bytes)
        .ok()
        .and_then(|value| value["warm"].as_bool())
        .unwrap_or(false)
}

fn prepare_build_repo(root: &Path) -> (PathBuf, PathBuf, PathBuf) {
    let repository = root.join("repository");
    create_repository(&repository);
    let gate = root.join("release-build-script");
    let started_marker = root.join("build-script-started");
    let script_command = format!(
        "mkdir -p target/debug/deps && printf 'partial' > target/debug/deps/libdaemon_cached.rlib \
         && printf 'started' > '{}' && while [ ! -e '{}' ]; do sleep 0.05; done \
         && printf 'daemon-precompiled' > target/debug/deps/libdaemon_cached.rlib",
        started_marker.display(),
        gate.display()
    );
    std::fs::write(repository.join(".gitignore"), "target/\n").expect("write .gitignore");
    std::fs::write(
        repository.join("ait.json"),
        json!({"scripts": {"build": {"command": script_command}}}).to_string(),
    )
    .expect("write ait.json");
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
            "add build script and gitignore",
        ],
    );
    (repository, gate, started_marker)
}

async fn create_layerfs_worktree(
    client: &mut Socket,
    repository: &Path,
    slug: &str,
) -> (String, PathBuf) {
    let created = request(
        client,
        "workspace.worktree.create.request",
        json!({
            "cwd": repository,
            "worktreeSlug": slug,
            "action": "branch-off",
            "refName": "main"
        }),
    )
    .await;
    assert_eq!(created["type"], "response", "{created}");
    assert!(created["result"]["error"].is_null(), "{created}");
    let event = receive(client).await;
    assert_eq!(event["method"], "workspace.update", "{event}");
    let id = created["result"]["workspace"]["id"]
        .as_str()
        .expect("workspace id")
        .to_owned();
    let dir = PathBuf::from(
        created["result"]["workspace"]["workspaceDirectory"]
            .as_str()
            .expect("workspace dir"),
    );
    (id, dir)
}

async fn run_gated_build_script(
    client: &mut Socket,
    workspace_id: &str,
    first_dir: &Path,
    repository: &Path,
    started_marker: &Path,
    gate: &Path,
) {
    let started = request(
        client,
        "workspace.script.start.request",
        json!({"workspaceId": workspace_id, "scriptName": "build"}),
    )
    .await;
    assert_eq!(started["type"], "response", "{started}");
    assert!(started["result"]["error"].is_null(), "{started}");
    let run_id = started["result"]["script"]["runId"]
        .as_str()
        .unwrap_or_else(|| panic!("missing script runId in {started}"))
        .to_owned();

    let mut poll = tokio::time::interval(Duration::from_millis(50));
    let start_deadline = Instant::now() + Duration::from_secs(10);
    while !started_marker.exists() {
        assert!(
            Instant::now() < start_deadline,
            "build script did not start"
        );
        poll.tick().await;
    }
    assert!(
        !base_is_warm(repository),
        "base must remain cold while build script is still running"
    );

    std::fs::write(first_dir.join("README.md"), "local uncommitted edit\n").expect("dirty edit");
    std::fs::write(gate, "go").expect("release gate");

    let waited = request(
        client,
        "workspace.script.run.wait.request",
        json!({"workspaceId": workspace_id, "runId": run_id, "timeoutMs": 10_000}),
    )
    .await;
    assert_eq!(waited["result"]["timedOut"], false, "{waited}");
    assert_eq!(waited["result"]["run"]["outcome"], "succeeded", "{waited}");
}

#[tokio::test]
#[ignore = "requires official layerfs 2.0.1+ binary via AIT_LAYERFS_PROGRAM (or PATH)"]
async fn official_layerfs_daemon_auto_warms_after_script_finishes_and_shares_cache() {
    let root = tempfile::tempdir().expect("tempdir");
    let canonical_root = root.path().canonicalize().expect("canonical tempdir");
    let (repository, gate, started_marker) = prepare_build_repo(&canonical_root);

    let state = canonical_root.join("server");
    let log = canonical_root.join("server.log");
    let mut process = start(&state, &log);
    let address = ready(&mut process, &log).await;

    let mut methods = method_names(WORKTREE_METHODS);
    methods.extend(method_names(metadata::automation::rpc::METHODS));
    methods.push("daemon.config.set.request");
    let mut client = connect(&address, &methods).await;

    let configured = request(
        &mut client,
        "daemon.config.set.request",
        json!({"config": {"gitWorktreeSubcommand": "layerfs"}}),
    )
    .await;
    assert_eq!(
        configured["result"]["config"]["gitWorktreeSubcommand"],
        "layerfs"
    );

    let (first_id, first_dir) =
        create_layerfs_worktree(&mut client, &repository, "auto-warm-first").await;
    assert!(!base_is_warm(&repository), "initial base must start cold");

    run_gated_build_script(
        &mut client,
        &first_id,
        &first_dir,
        &repository,
        &started_marker,
        &gate,
    )
    .await;

    // Wait for the daemon's automatic background idle checkpoint + quiet confirmation cycle
    // (5s debounce + 15s quiet confirm + LayerFS warm) to promote the shared warm base.
    let warm_deadline = Instant::now() + Duration::from_secs(45);
    let mut warm_poll = tokio::time::interval(Duration::from_millis(200));
    while !base_is_warm(&repository) {
        assert!(
            Instant::now() < warm_deadline,
            "daemon did not automatically promote LayerFS warm base after workspace became idle"
        );
        warm_poll.tick().await;
    }

    let (second_id, second_dir) =
        create_layerfs_worktree(&mut client, &repository, "auto-warm-second").await;
    assert_eq!(
        std::fs::read_to_string(second_dir.join("target/debug/deps/libdaemon_cached.rlib"))
            .expect("inherited build cache artifact"),
        "daemon-precompiled"
    );
    assert_eq!(
        std::fs::read_to_string(second_dir.join("README.md")).expect("clean source"),
        "baseline\n"
    );

    for (workspace_id, worktree_path) in [(first_id, first_dir), (second_id, second_dir)] {
        let archived = request(
            &mut client,
            "workspace.worktree.archive.request",
            json!({
                "worktreePath": worktree_path,
                "workspaceId": workspace_id,
                "scope": "workspace"
            }),
        )
        .await;
        assert_eq!(archived["result"]["success"], true, "{archived}");
    }

    terminate(&mut process).await;
}
