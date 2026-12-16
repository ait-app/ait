//! Replayed status of a child whose run ended on a `SubagentHandback` call. Its last assistant
//! record stops on `tool_use`, so only the sidecar says that the run is over.

use super::*;

const LAUNCH: &str = "call-background";
const HANDBACK: &str = "call-handback";

/// The child's last two records: the handback call and its acknowledgement.
fn handback(root: &str, cwd: &str, failed: bool) -> Vec<Value> {
    let mut call = record(
        "assistant",
        json!([{"type":"tool_use","id":HANDBACK,"name":"SubagentHandback",
            "input":{"message":"The report is ready."}}]),
        root,
        cwd,
    );
    call["message"]["stop_reason"] = json!("tool_use");
    let mut result = json!({"type":"tool_result","tool_use_id":HANDBACK,"content":"Delivered"});
    if failed {
        result["is_error"] = json!(true);
    }
    vec![call, record("user", json!([result]), root, cwd)]
}

/// Replay one background child with the given sidecar and transcript tail; return its status
/// and whether its history still counts as active.
fn replay(meta: &Value, tail: Vec<Value>) -> (String, bool) {
    let root_dir = tempfile::tempdir().unwrap();
    let cwd = root_dir.path().to_str().unwrap();
    let mut client = ClaudeClient::new("unused".into());
    client.config_dir = Some(root_dir.path().join("config"));
    let root = Uuid::new_v4().to_string();
    let directory = history::project_dir(&client, cwd).unwrap();
    // The parent ended before Claude Code wrote the child's completion notice.
    write(
        &directory.join(format!("{root}.jsonl")),
        &[
            record("user", json!("parent prompt"), &root, cwd),
            record(
                "assistant",
                json!([{"type":"tool_use","id":LAUNCH,"name":"Agent",
                    "input":{"description":"Write report","run_in_background":true}}]),
                &root,
                cwd,
            ),
        ],
    );
    let subagents = directory.join(&root).join("subagents");
    let mut records = vec![record("user", json!("child prompt"), &root, cwd)];
    records.extend(tail.into_iter().map(|mut record| {
        record["sessionId"] = json!(root);
        record["cwd"] = json!(cwd);
        record
    }));
    for record in &mut records {
        record["isSidechain"] = json!(true);
        record["agentId"] = json!("child");
    }
    write(&subagents.join("agent-child.jsonl"), &records);
    std::fs::write(subagents.join("agent-child.meta.json"), meta.to_string()).unwrap();

    let children = list(&client, cwd).unwrap();

    assert_eq!(children.len(), 1);
    let child = &children[0];
    let history = read(&client, child.persistence.as_ref().unwrap(), &child.cwd).unwrap();
    (
        child.descriptor["status"].as_str().unwrap().to_owned(),
        history.active,
    )
}

#[test]
fn finished_child_that_handed_back_replays_as_completed_without_a_parent_notice() {
    let (status, active) = replay(
        &json!({"toolUseId":LAUNCH,"finished":true}),
        handback("root", "/tmp", false),
    );

    assert_eq!(status, "completed");
    assert!(!active);
}

#[test]
fn handback_child_stays_running_until_the_sidecar_says_it_finished() {
    let (status, active) = replay(
        &json!({"toolUseId":LAUNCH}),
        handback("root", "/tmp", false),
    );

    assert_eq!(status, "running");
    assert!(active);
}

#[test]
fn failed_handback_keeps_a_finished_child_running() {
    let (status, _) = replay(
        &json!({"toolUseId":LAUNCH,"finished":true}),
        handback("root", "/tmp", true),
    );

    assert_eq!(status, "running");
}

#[test]
fn child_that_worked_again_after_its_handback_stays_running() {
    let mut tail = handback("root", "/tmp", false);
    tail.push(record("user", json!("Carry on."), "root", "/tmp"));

    let (status, _) = replay(&json!({"toolUseId":LAUNCH,"finished":true}), tail);

    assert_eq!(status, "running");
}

#[test]
fn finished_child_that_stopped_on_another_tool_call_stays_running() {
    let mut call = record(
        "assistant",
        json!([{"type":"tool_use","id":"call-bash","name":"Bash","input":{"command":"pwd"}}]),
        "root",
        "/tmp",
    );
    call["message"]["stop_reason"] = json!("tool_use");

    let (status, _) = replay(&json!({"toolUseId":LAUNCH,"finished":true}), vec![call]);

    assert_eq!(status, "running");
}
