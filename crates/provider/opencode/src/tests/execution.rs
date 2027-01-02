//! Native `OpenCode` discovery, durable import and worker restart contracts.

use std::path::Path;

use serde_json::{Value, json};

use super::super::client::OpenCodeClient;
use provider::service::agent_execution::AgentExecution;
use provider::testing::{Workbench, request};

fn fixture() -> Workbench {
    let fixture = Workbench::new();
    let program = fixture.root.path().join("opencode");
    std::os::unix::fs::symlink(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/opencode_acp.py"),
        &program,
    )
    .unwrap();
    fixture
}

fn worker(fixture: &Workbench) -> AgentExecution {
    start(
        fixture,
        OpenCodeClient::new(fixture.root.path().join("opencode")),
    )
}

fn start(fixture: &Workbench, client: OpenCodeClient) -> AgentExecution {
    provider::testing::worker(
        fixture,
        model::creation::Creations::default(),
        Box::new(client),
    )
    .0
}

#[tokio::test]
async fn external_session_import_survives_worker_restart_and_continues() {
    let fixture = fixture();
    let cwd = fixture.cwd.canonicalize().unwrap();
    let native_path = fixture.root.path().join("native-fixture.json");
    let native = json!({
        "seq":1,
        "info":{"id":"ses_one","title":"External session","location":{"directory":cwd},
            "model":{"providerID":"local","id":"model","variant":"default"},
            "time":{"created":10,"updated":12},"permissions":[],"outcome":"succeeded"},
        "history":[
            {"id":"user1","type":"user","text":"external prompt","time":{"created":10}},
            {"id":"answer1","type":"assistant",
                "content":[{"type":"text","text":"external answer"}],
                "time":{"created":11,"completed":12}}
        ]
    });
    std::fs::write(&native_path, native.to_string()).unwrap();
    let execution = worker(&fixture);
    let listed = request(
        &execution,
        "provider.sessions.recent.list.request",
        json!({"providers":["opencode"],"cwd":cwd}),
    )
    .await;
    assert_eq!(
        listed["entries"][0]["providerHandleId"], "ses_one",
        "{listed}"
    );
    let imported = request(
        &execution,
        "agent.import.request",
        json!({"providerId":"opencode","providerHandleId":"ses_one","cwd":cwd}),
    )
    .await;
    let id = imported["agentId"].as_str().unwrap();
    let timeline = request(
        &execution,
        "agent.timeline.get.request",
        json!({"agentId":id}),
    )
    .await;
    assert!(
        timeline.to_string().contains("external answer"),
        "{timeline}"
    );
    let listed = request(
        &execution,
        "provider.sessions.recent.list.request",
        json!({"providers":["opencode"],"cwd":cwd}),
    )
    .await;
    assert_eq!(listed["entries"], json!([]), "{listed}");
    assert_eq!(
        std::fs::read_to_string(&native_path).unwrap(),
        native.to_string()
    );
    execution.shutdown().await.unwrap();
    assert_helpers_stopped(fixture.root.path()).await;

    let execution = worker(&fixture);
    send_and_finish(&execution, id, "continue imported session", None).await;
    execution.shutdown().await.unwrap();
    let native: Value = serde_json::from_slice(&std::fs::read(native_path).unwrap()).unwrap();
    assert_eq!(native["info"]["id"], "ses_one");
    assert_eq!(native["seq"], 2);
    assert_helpers_stopped(fixture.root.path()).await;
}

#[tokio::test]
async fn discovery_execution_and_restore_preserve_native_history_and_string_handles() {
    let fixture = fixture();
    let execution = worker(&fixture);
    let models = request(
        &execution,
        "provider.models.list.request",
        json!({"provider":"opencode","cwd":fixture.cwd}),
    )
    .await;
    assert_eq!(models["models"][0]["id"], "local/model", "{models}");
    assert_eq!(models["models"][0]["provider"], "opencode", "{models}");
    let snapshot = request(
        &execution,
        "provider.snapshot.get.request",
        json!({"cwd":fixture.cwd}),
    )
    .await;
    let entry = snapshot["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["provider"] == "opencode")
        .unwrap();
    assert_eq!(entry["status"], "ready", "{snapshot}");
    assert_eq!(entry["models"][0]["provider"], "opencode", "{snapshot}");
    let available = request(&execution, "provider.available.list.request", json!({})).await;
    assert!(available.to_string().contains("opencode"), "{available}");
    let created = request(
        &execution,
        "agent.create.request",
        json!({"config":{
            "provider":"opencode","cwd":fixture.cwd,"model":"local/model","modeId":"build"
        }}),
    )
    .await;
    let id = created["agentId"].as_str().unwrap();
    let handle = &created["agent"]["persistence"];
    assert_eq!(handle["provider"], "opencode");
    let native = handle["nativeHandle"]
        .as_str()
        .expect("frontend requires a string handle");
    assert_eq!(native, handle["sessionId"]);
    assert_eq!(handle["metadata"]["opencode"]["model"], "local/model");
    for index in 0..2 {
        send_and_finish(
            &execution,
            id,
            &format!("hello {index}"),
            Some(format!("client-{index}")),
        )
        .await;
    }
    execution.shutdown().await.unwrap();
    assert_helpers_stopped(fixture.root.path()).await;

    let execution = worker(&fixture);
    let resumed = request(&execution, "agent.resume.request", json!({"handle":handle})).await;
    assert_eq!(resumed["agentId"], id, "{resumed}");
    send_and_finish(&execution, id, "after restart", None).await;
    let timeline = request(
        &execution,
        "agent.timeline.get.request",
        json!({"agentId":id}),
    )
    .await
    .to_string();
    for text in [
        "hello 0",
        "hello 1",
        "after restart",
        "authoritative answer",
    ] {
        assert!(timeline.contains(text), "{timeline}");
    }
    execution.shutdown().await.unwrap();
    let native: Value = serde_json::from_slice(
        &std::fs::read(fixture.root.path().join("native-fixture.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(native["seq"], 3);
    assert_eq!(native["history"].as_array().unwrap().len(), 6);
    assert_helpers_stopped(fixture.root.path()).await;
}

#[tokio::test]
async fn conversation_rewind_forks_before_a_live_message_and_continues_on_the_fork() {
    let fixture = fixture();
    let mut client = OpenCodeClient::new(fixture.root.path().join("opencode"));
    client
        .environment
        .insert("AIT_ACP_VERSION".into(), "2.4.4".into());
    let execution = start(&fixture, client);
    let created = request(
        &execution,
        "agent.create.request",
        json!({"config":{
            "provider":"opencode","cwd":fixture.cwd,"model":"local/model","modeId":"build"
        }}),
    )
    .await;
    let id = created["agentId"].as_str().unwrap().to_owned();
    let source = created["agent"]["persistence"]["sessionId"].clone();
    for text in ["first", "second"] {
        send_and_finish(&execution, &id, text, Some(text.to_owned())).await;
    }
    let page = request(
        &execution,
        "agent.timeline.get.request",
        json!({"agentId":id}),
    )
    .await;
    let target = page["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["item"]["clientMessageId"] == "second")
        .unwrap()["item"]["messageId"]
        .clone();
    assert_eq!(target, "user2", "{page}");

    let rewound = request(
        &execution,
        "agent.rewind.request",
        json!({"agentId":id,"messageId":target,"mode":"conversation"}),
    )
    .await;

    assert_eq!(rewound["ok"], true, "{rewound}");
    let snapshot = request(&execution, "agent.get.request", json!({"agentId":id})).await;
    assert_eq!(
        snapshot["agent"]["runtimeInfo"]["sessionId"], "ses_fork1",
        "{snapshot}"
    );
    let timeline = request(
        &execution,
        "agent.timeline.get.request",
        json!({"agentId":id}),
    )
    .await
    .to_string();
    assert!(timeline.contains("\"first\""), "{timeline}");
    assert!(!timeline.contains("\"second\""), "{timeline}");
    send_and_finish(&execution, &id, "after rewind", None).await;
    execution.shutdown().await.unwrap();
    let read = |name: &str| -> Value {
        serde_json::from_slice(&std::fs::read(fixture.root.path().join(name)).unwrap()).unwrap()
    };
    let texts = |native: &Value| -> Vec<String> {
        native["history"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|row| row["text"].as_str().map(str::to_owned))
            .collect()
    };
    assert_eq!(source, "ses_one");
    assert_eq!(texts(&read("native-fixture.json")), ["first", "second"]);
    assert_eq!(texts(&read("ses_fork1.json")), ["first", "after rewind"]);
    assert_helpers_stopped(fixture.root.path()).await;
}

async fn send_and_finish(
    execution: &AgentExecution,
    id: &str,
    text: &str,
    message_id: Option<String>,
) {
    let sent = request(
        execution,
        "agent.message.send.request",
        json!({"agentId":id,"text":text,"messageId":message_id}),
    )
    .await;
    assert_eq!(sent["accepted"], true, "{sent}");
    let finished = request(
        execution,
        "agent.finish.wait.request",
        json!({"agentId":id}),
    )
    .await;
    assert_eq!(
        finished["lastMessage"], "authoritative answer",
        "{finished}"
    );
}

async fn assert_helpers_stopped(root: &Path) {
    for pid in std::fs::read_to_string(root.join("pids.txt"))
        .unwrap()
        .lines()
    {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
        loop {
            let output = std::process::Command::new("ps")
                .args(["-o", "stat=", "-p", pid])
                .output()
                .unwrap();
            assert!(output.status.success() || output.status.code() == Some(1));
            let state = String::from_utf8(output.stdout).unwrap();
            // kill -0 also succeeds for a dead orphan awaiting its Linux parent's reap.
            // A zombie cannot execute work; any runnable helper must stop within the deadline.
            if state.trim().is_empty() || state.trim().starts_with('Z') {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "OpenCode helper {pid} survived shutdown with process state {state:?}"
            );
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    }
}

#[tokio::test]
async fn native_process_exit_finishes_the_turn_and_allows_explicit_continue() {
    let fixture = fixture();
    let cwd = fixture.cwd.canonicalize().unwrap();
    std::fs::write(fixture.root.path().join("scenario"), "waiting").unwrap();
    let execution = worker(&fixture);
    let created = request(
        &execution,
        "agent.create.request",
        json!({"config":{"provider":"opencode","cwd":cwd,"model":"local/model"}}),
    )
    .await;
    let id = created["agentId"].as_str().unwrap().to_owned();
    let sent = request(
        &execution,
        "agent.message.send.request",
        json!({"agentId":id,"text":"interrupted work","messageId":"native-exit"}),
    )
    .await;
    assert_eq!(sent["accepted"], true, "{sent}");
    let pid = waiting_writer(fixture.root.path()).await;
    assert!(
        std::process::Command::new("kill")
            .args(["-KILL", &pid.to_string()])
            .status()
            .unwrap()
            .success()
    );
    let finished = request(
        &execution,
        "agent.finish.wait.request",
        json!({"agentId":id}),
    )
    .await;
    assert_eq!(finished["status"], "error", "{finished}");
    let snapshot = request(&execution, "agent.get.request", json!({"agentId":id})).await;
    assert_eq!(snapshot["agent"]["status"], "error", "{snapshot}");
    assert!(snapshot["agent"]["activeTurn"].is_null());
    assert!(snapshot["agent"]["lastError"].is_string());
    let cached = request(
        &execution,
        "agent.timeline.get.request",
        json!({"agentId":id,"allowCached":true}),
    )
    .await;
    assert!(
        cached.to_string().contains("\"type\":\"error\""),
        "{cached}"
    );
    std::fs::write(fixture.root.path().join("scenario"), "normal").unwrap();
    continue_to_completion(&execution, &id, "after-native-exit").await;
    execution.shutdown().await.unwrap();
    assert_helpers_stopped(fixture.root.path()).await;
}

async fn continue_to_completion(execution: &AgentExecution, id: &str, message_id: &str) {
    let sent = request(
        execution,
        "agent.message.send.request",
        json!({"agentId":id,"text":"Continue","messageId":message_id}),
    )
    .await;
    assert_eq!(sent["accepted"], true, "{sent}");
    let finished = request(
        execution,
        "agent.finish.wait.request",
        json!({"agentId":id}),
    )
    .await;
    assert_eq!(finished["status"], "idle", "{finished}");
    assert_eq!(finished["lastMessage"], "authoritative answer");
}

async fn waiting_writer(root: &Path) -> u32 {
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            if let Some(pid) = std::fs::read_to_string(root.join("waiting-pid"))
                .ok()
                .and_then(|pid| pid.parse().ok())
            {
                return pid;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("OpenCode fixture must accept the native turn before the crash")
}

#[tokio::test]
async fn long_session_accepts_input_before_the_first_timeline_read() {
    let fixture = fixture();
    let execution = worker(&fixture);
    let created = request(
        &execution,
        "agent.create.request",
        json!({"config":{
            "provider":"opencode","cwd":fixture.cwd,"model":"local/model","modeId":"build"
        }}),
    )
    .await;
    let id = created["agentId"].as_str().unwrap();
    execution.shutdown().await.unwrap();

    let path = fixture.root.path().join("native-fixture.json");
    let mut saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    saved["history"] = Value::Array((1..=120).map(|index|
        json!({"id":format!("user{index}"),"type":"user","text":format!("prompt {index}")})
    ).collect());
    saved["seq"] = json!(120);
    std::fs::write(&path, saved.to_string()).unwrap();
    let restarted = worker(&fixture);
    send_and_finish(&restarted, id, "next", Some("after-restart".into())).await;
    let page = request(
        &restarted,
        "agent.timeline.get.request",
        json!({"agentId":id,"limit":100}),
    )
    .await;
    assert_eq!(page["hasOlder"], true, "{page}");
    let entries = page["entries"].as_array().unwrap();
    assert_eq!(
        entries
            .iter()
            .filter(|entry| entry["item"]["text"] == "next")
            .count(),
        1
    );
    assert_eq!(entries[entries.len() - 2]["item"]["text"], "next");
    assert_eq!(
        entries.last().unwrap()["item"]["text"],
        "authoritative answer"
    );
    assert!(
        entries
            .iter()
            .any(|entry| entry["item"]["text"] == "prompt 120")
    );
    restarted.shutdown().await.unwrap();
}

#[tokio::test]
async fn execution_worker_releases_acp_process_on_idle_and_reconnects_on_followup() {
    let fixture = fixture();
    let execution = worker(&fixture);
    let created = request(
        &execution,
        "agent.create.request",
        json!({"config":{
            "provider":"opencode","cwd":fixture.cwd,"model":"local/model","modeId":"build"
        }}),
    )
    .await;
    let id = created["agentId"].as_str().unwrap();

    send_and_finish(&execution, id, "first turn", Some("idle-1".into())).await;
    // Before shutdown, the ACP process spawned for the first turn must already have exited.
    let pids_after_first: Vec<String> =
        std::fs::read_to_string(fixture.root.path().join("pids.txt"))
            .unwrap()
            .lines()
            .map(str::to_owned)
            .collect();
    assert!(!pids_after_first.is_empty());
    assert_helpers_stopped(fixture.root.path()).await;

    send_and_finish(&execution, id, "second turn", Some("idle-2".into())).await;
    let pids_after_second: Vec<String> =
        std::fs::read_to_string(fixture.root.path().join("pids.txt"))
            .unwrap()
            .lines()
            .map(str::to_owned)
            .collect();
    assert!(pids_after_second.len() > pids_after_first.len());
    assert_helpers_stopped(fixture.root.path()).await;

    let frames: Vec<Value> = std::fs::read_to_string(fixture.root.path().join("requests.jsonl"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert!(
        frames
            .iter()
            .any(|frame| frame["method"] == "session/resume"),
        "expected session/resume reconnect: {frames:?}"
    );
    assert!(
        !frames
            .iter()
            .any(|frame| frame["method"] == "session/close"),
        "idle release must keep the native session resumable: {frames:?}"
    );
    execution.shutdown().await.unwrap();
}
