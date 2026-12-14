//! The Host's `appendSystemPrompt` through the real daemon and an offline native Codex peer.

use std::path::Path;

use serde_json::{Value, json};

use super::native::{NativeFixture, launches};
use super::transport::{Socket, connect, request};
use super::{ready, start_with_path, terminate};

const METHODS: &[&str] = &[
    "daemon.config.set.request",
    "daemon.config.get.request",
    "workspace.open.request",
    "agent.create.request",
    "agent.message.send.request",
    "agent.finish.wait.request",
    "agent.get.request",
    "agent.timeline.get.request",
];
/// Text the Host appends, unique so that any copy outside a launch is found.
const HOST: &str = "host-marker-7c1e: reply in one line";
/// One Agent's own system prompt.
const OWN: &str = "agent-marker-52af: review only";

#[tokio::test]
async fn host_system_prompt_reaches_every_agent_launch_once_and_stays_out_of_agent_state() {
    let NativeFixture { root, cwd, path } = NativeFixture::new();
    let state = root.path().join("state");
    let log = root.path().join("server.log");
    let mut process = start_with_path(&state, &log, Some(&path));
    let address = ready(&mut process, &log).await;
    let mut socket = connect(&address, METHODS).await;
    let configured = request(
        &mut socket,
        "daemon.config.set.request",
        json!({"config":{"appendSystemPrompt":HOST}}),
    )
    .await;
    assert_eq!(
        configured["result"]["config"]["appendSystemPrompt"], HOST,
        "{configured}"
    );
    request(&mut socket, "workspace.open.request", json!({"cwd":cwd})).await;
    let with_own = create(
        &mut socket,
        json!({"provider":"codex","cwd":cwd,"systemPrompt":OWN}),
    )
    .await;
    let host_only = create(&mut socket, json!({"provider":"codex","cwd":cwd})).await;
    let both = format!("{OWN}\n\n{HOST}");

    assert_eq!(instructions(&cwd, &with_own), [json!(both)]);
    assert_eq!(instructions(&cwd, &host_only), [json!(HOST)]);
    turn(&mut socket, &with_own, "first").await;
    assert_agent_state_is_clean(&mut socket, &with_own).await;
    assert_agent_state_is_clean(&mut socket, &host_only).await;
    drop(socket);
    terminate(&mut process).await;
    assert_only_the_host_configuration_holds_the_text(&state);

    // A restarted daemon resumes each saved thread with its stored prompt and one copy of the
    // Host's text.
    let mut process = start_with_path(&state, &log, Some(&path));
    let address = ready(&mut process, &log).await;
    let mut socket = connect(&address, METHODS).await;
    turn(&mut socket, &with_own, "after restart").await;
    turn(&mut socket, &host_only, "after restart").await;
    assert_eq!(instructions(&cwd, &with_own), [json!(both), json!(both)]);
    assert_eq!(instructions(&cwd, &host_only), [json!(HOST), json!(HOST)]);
    assert_agent_state_is_clean(&mut socket, &with_own).await;
    assert_agent_state_is_clean(&mut socket, &host_only).await;
    assert_only_launches_carry_the_text(&cwd, &[&with_own, &host_only]);
    drop(socket);
    terminate(&mut process).await;
    assert_only_the_host_configuration_holds_the_text(&state);
    assert!(
        !std::fs::read_to_string(&log)
            .unwrap()
            .contains("host-marker")
    );
}

async fn create(socket: &mut Socket, config: Value) -> String {
    let created = request(socket, "agent.create.request", json!({"config":config})).await;
    created["result"]["agentId"]
        .as_str()
        .unwrap_or_else(|| panic!("{created}"))
        .to_owned()
}

/// Run one turn of Agent `id` and wait for the offline Codex to echo `text`.
async fn turn(socket: &mut Socket, id: &str, text: &str) {
    let sent = request(
        socket,
        "agent.message.send.request",
        json!({"agentId":id,"text":text}),
    )
    .await;
    assert_eq!(sent["result"]["accepted"], true, "{sent}");
    let outcome = request(
        socket,
        "agent.finish.wait.request",
        json!({"agentId":id,"timeoutMs":10000}),
    )
    .await;
    assert_eq!(
        outcome["result"]["lastMessage"],
        format!("Echo: {text}"),
        "{outcome}"
    );
}

/// The developer instructions of every native launch of Agent `id`, in order.
fn instructions(cwd: &Path, id: &str) -> Vec<Value> {
    launches(cwd, id)
        .iter()
        .map(|launch| launch["params"]["developerInstructions"].clone())
        .collect()
}

/// Neither the snapshot nor the timeline of Agent `id` repeats the Host's text.
async fn assert_agent_state_is_clean(socket: &mut Socket, id: &str) {
    let snapshot = request(socket, "agent.get.request", json!({"agentId":id})).await;
    assert_eq!(snapshot["result"]["agent"]["id"], id, "{snapshot}");
    let timeline = request(
        socket,
        "agent.timeline.get.request",
        json!({"agentId":id,"allowCached":true}),
    )
    .await;
    assert_eq!(timeline["type"], "response", "{timeline}");
    for reply in [snapshot, timeline] {
        assert!(!reply.to_string().contains("host-marker"), "{reply}");
    }
}

/// Every native request that carries the Host's text is a launch of one of `agents`.
fn assert_only_launches_carry_the_text(cwd: &Path, agents: &[&str]) {
    let carried = std::fs::read_to_string(cwd.join("native-requests.jsonl"))
        .unwrap()
        .lines()
        .filter(|line| line.contains("host-marker"))
        .count();
    let launched: usize = agents.iter().map(|id| launches(cwd, id).len()).sum();
    assert_eq!(carried, launched);
}

/// No file of the data directory besides the Host's own configuration holds the text.
fn assert_only_the_host_configuration_holds_the_text(state: &Path) {
    let mut pending = vec![state.to_path_buf()];
    let mut holders = Vec::new();
    while let Some(directory) = pending.pop() {
        for entry in std::fs::read_dir(directory).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                pending.push(path);
            } else if std::fs::read(&path)
                .unwrap()
                .windows(b"host-marker".len())
                .any(|window| window == b"host-marker")
            {
                holders.push(path);
            }
        }
    }
    assert_eq!(holders, [state.join("config.json")]);
}
