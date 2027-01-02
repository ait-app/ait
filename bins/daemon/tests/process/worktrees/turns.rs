//! The checkpoints of turns in a real `LayerFS` worktree, from the Agent to the client.

use serde_json::Value;

use super::*;
use crate::unix::native::NativeFixture;

const METHODS: &[&str] = &[
    "daemon.config.set.request",
    "workspace.worktree.create.request",
    "workspace.worktree.archive.request",
    "workspace.turn.rewind.request",
    "workspace.turn.fork.request",
    "agent.create.request",
    "agent.message.send.request",
    "agent.cancel.request",
    "agent.finish.wait.request",
    "agent.get.request",
    "agent.timeline.get.request",
];

async fn call(client: &mut Socket, method: &str, params: Value) -> Value {
    let mut reply = request(client, method, params).await;
    while reply["type"] == "event" {
        reply = receive(client).await;
    }
    assert_eq!(reply["type"], "response", "{reply}");
    reply["result"].clone()
}

/// Start a turn that runs a command and then goes on until it is cancelled.
async fn start_turn(client: &mut Socket, agent: &Value) {
    let params = json!({"agentId":agent,"text":"stream"});
    let sent = call(client, "agent.message.send.request", params).await;
    assert_eq!(sent["accepted"], true, "{sent}");
}

/// End the turn and return the checkpoint its last Timeline entry names.
async fn end_turn(client: &mut Socket, agent: &Value) -> Value {
    let params = json!({"agentId":agent});
    call(client, "agent.cancel.request", params.clone()).await;
    call(client, "agent.finish.wait.request", params).await;
    let page = call(
        client,
        "agent.timeline.get.request",
        json!({"agentId":agent,"limit":0}),
    )
    .await;
    let entries = page["entries"].as_array().expect("entries");
    let last = entries
        .iter()
        .rev()
        .find(|entry| entry["item"]["kind"] == "turn-changes")
        .unwrap_or_else(|| panic!("no file changes: {page}"));
    let data = &last["item"]["data"];
    assert_eq!(data["checkpoint"]["backend"], "layerfs", "{last}");
    let files = data["files"].as_array().expect("files");
    assert!(
        files.iter().any(|file| file["path"] == "README.md"),
        "{last}"
    );
    data["checkpoint"]["commit"].clone()
}

#[tokio::test]
#[ignore = "requires official layerfs 2.0.1+ binary on PATH"]
async fn a_client_rewinds_and_forks_the_turns_of_a_layerfs_workspace() {
    let NativeFixture { root, path, .. } = NativeFixture::new();
    let repository = root.path().join("repository");
    create_repository(&repository);
    let log = root.path().join("server.log");
    let mut process = super::super::start_with_path(&root.path().join("state"), &log, Some(&path));
    let address = ready(&mut process, &log).await;
    let mut client = connect(&address, METHODS).await;
    let config = json!({"config":{"gitWorktreeSubcommand":"layerfs"}});
    call(&mut client, "daemon.config.set.request", config).await;
    let created = call(
        &mut client,
        "workspace.worktree.create.request",
        json!({"cwd":repository,"worktreeSlug":"turns","action":"branch-off","refName":"main"}),
    )
    .await;
    assert!(created["error"].is_null(), "{created}");
    let workspace = created["workspace"]["id"].clone();
    let directory = created["workspace"]["workspaceDirectory"].clone();
    let checkout = PathBuf::from(directory.as_str().expect("directory"));
    let readme = checkout.join("README.md");
    let agent = call(
        &mut client,
        "agent.create.request",
        json!({"config":{"provider":"codex","cwd":directory},"workspaceId":workspace}),
    )
    .await["agentId"]
        .clone();

    start_turn(&mut client, &agent).await;
    std::fs::write(&readme, "first turn\n").expect("edit");
    let first = end_turn(&mut client, &agent).await;
    start_turn(&mut client, &agent).await;
    std::fs::write(&readme, "second turn\n").expect("edit");
    let rewind = json!({"workspaceId":workspace,"commit":first});
    let busy = call(&mut client, "workspace.turn.rewind.request", rewind.clone()).await;
    assert_eq!(busy["errorCode"], "workspace_busy", "{busy}");
    let second = end_turn(&mut client, &agent).await;
    assert_ne!(first, second);

    // The idle Agent process works in the checkout and must not keep it in use.
    let rewound = call(&mut client, "workspace.turn.rewind.request", rewind).await;
    assert!(rewound["error"].is_null(), "{rewound}");
    assert_eq!(rewound["commit"], first);
    let read = |path: &Path| std::fs::read_to_string(path).expect("read file");
    assert_eq!(read(&readme), "first turn\n");
    let get = json!({"agentId":agent});
    let view = call(&mut client, "agent.get.request", get.clone()).await;
    assert_eq!(view["agent"]["status"], "closed", "{view}");
    let hello = json!({"agentId":agent,"text":"hello"});
    call(&mut client, "agent.message.send.request", hello).await;
    let finished = call(&mut client, "agent.finish.wait.request", get).await;
    assert_eq!(finished["lastMessage"], "Echo: hello", "{finished}");

    let forked = call(
        &mut client,
        "workspace.turn.fork.request",
        json!({"sourceWorkspaceId":workspace,"commit":second,"title":"Second try"}),
    )
    .await;
    assert!(forked["error"].is_null(), "{forked}");
    assert_eq!(forked["workspace"]["title"], "Second try");
    let copy = forked["workspace"]["workspaceDirectory"]
        .as_str()
        .expect("directory");
    assert_eq!(read(&Path::new(copy).join("README.md")), "second turn\n");
    assert_eq!(read(&readme), "first turn\n");

    for path in [copy, checkout.to_str().expect("UTF-8 path")] {
        let archived = call(
            &mut client,
            "workspace.worktree.archive.request",
            json!({"worktreePath":path,"scope":"worktree"}),
        )
        .await;
        assert_eq!(archived["success"], true, "{archived}");
        assert!(!Path::new(path).exists());
    }
    terminate(&mut process).await;
}
