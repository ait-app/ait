//! Claude discovery, execution, rewind and durable restart contracts.

use serde_json::{Value, json};

use super::super::ClaudeClient;
use provider::service::agent_execution::AgentExecution;
use provider::testing::{Workbench, request};

mod diagnostics;
mod rewind;

fn worker(fixture: &Workbench) -> AgentExecution {
    let program =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/claude_code.py");
    let mut client = ClaudeClient::new(program);
    client.config_dir = Some(fixture.root.path().join("claude-config"));
    provider::testing::worker(
        fixture,
        model::creation::Creations::default(),
        Box::new(client),
    )
    .0
}

#[tokio::test]
async fn discovery_execution_and_restore_preserve_native_history() {
    let fixture = Workbench::new();
    let execution = worker(&fixture);
    let models = request(
        &execution,
        "provider.models.list.request",
        json!({"provider":"claude","cwd":fixture.cwd}),
    )
    .await;
    assert_eq!(models["models"][0]["id"], "sonnet", "{models}");
    let snapshot = request(
        &execution,
        "provider.snapshot.get.request",
        json!({"cwd":fixture.cwd}),
    )
    .await;
    assert!(
        snapshot["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["provider"] == "claude" && entry["status"] == "ready")
    );
    let created = request(
        &execution,
        "agent.create.request",
        json!({"config":{
            "provider":"claude","cwd":fixture.cwd,"model":"sonnet","modeId":"default"
        }}),
    )
    .await;
    let id = created["agentId"]
        .as_str()
        .unwrap_or_else(|| panic!("{created}"))
        .to_owned();
    assert_eq!(created["agent"]["persistence"]["provider"], "claude");
    let sent = request(
        &execution,
        "agent.message.send.request",
        json!({"agentId":id,"text":"first"}),
    )
    .await;
    assert_eq!(sent["accepted"], true, "{sent}");
    let finished = request(
        &execution,
        "agent.finish.wait.request",
        json!({"agentId":id}),
    )
    .await;
    assert_eq!(finished["lastMessage"], "Claude: first", "{finished}");
    let timeline = request(
        &execution,
        "agent.timeline.get.request",
        json!({"agentId":id}),
    )
    .await;
    assert!(timeline.to_string().contains("Claude: first"), "{timeline}");
    execution.shutdown().await.unwrap();
    let execution = worker(&fixture);
    let resumed = request(
        &execution,
        "agent.resume.request",
        json!({"handle":created["agent"]["persistence"]}),
    )
    .await;
    assert_eq!(resumed["agentId"], id, "{resumed}");
    request(
        &execution,
        "agent.message.send.request",
        json!({"agentId":id,"text":"second"}),
    )
    .await;
    let finished = request(
        &execution,
        "agent.finish.wait.request",
        json!({"agentId":id}),
    )
    .await;
    assert_eq!(finished["lastMessage"], "Claude: second", "{finished}");
    let timeline = request(
        &execution,
        "agent.timeline.get.request",
        json!({"agentId":id}),
    )
    .await;
    assert!(
        timeline.to_string().contains("Claude: second"),
        "{timeline}"
    );
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn quota_resume_uses_the_same_claude_session_once_even_after_restart() {
    let fixture = Workbench::new();
    let execution = worker(&fixture);
    let created = request(
        &execution,
        "agent.create.request",
        json!({"config":{"provider":"claude","cwd":fixture.cwd,"model":"sonnet"}}),
    )
    .await;
    let id = created["agentId"].as_str().unwrap();
    let agent = json!({"agentId":id});
    for text in ["start the task", "provider-error:plan"] {
        let sent = request(
            &execution,
            "agent.message.send.request",
            json!({"agentId":id,"text":text}),
        )
        .await;
        assert_eq!(sent["accepted"], true, "{sent}");
        request(&execution, "agent.finish.wait.request", agent.clone()).await;
    }
    let failed = request(&execution, "agent.get.request", agent.clone()).await;
    assert_eq!(failed["agent"]["status"], "error", "{failed}");
    let fact = &failed["agent"]["runtimeInfo"]["extra"]["quotaFailure"];
    assert_eq!(fact["window"], "5h", "{failed}");
    assert_eq!(fact["resetsAt"], "2030-03-17T17:46:40Z");
    let failure = fact["id"].as_str().unwrap();
    assert!(execution.awaits_quota_resume(id, failure).unwrap());
    execution.shutdown().await.unwrap();

    let execution = worker(&fixture);
    assert!(execution.awaits_quota_resume(id, failure).unwrap());
    let prompt = json!({"agentId":id,"text":"continue","quotaFailureId":failure,
        "activeTurnBehavior":"idle"});
    let sent = request(&execution, "agent.message.send.request", prompt.clone()).await;
    assert_eq!(sent["accepted"], true, "{sent}");
    let done = request(&execution, "agent.finish.wait.request", agent.clone()).await;
    assert_eq!(done["lastMessage"], "Claude: continue", "{done}");
    let resumed = request(&execution, "agent.get.request", agent).await;
    assert_eq!(
        resumed["agent"]["runtimeInfo"]["sessionId"],
        created["agent"]["persistence"]["sessionId"]
    );
    assert!(!execution.awaits_quota_resume(id, failure).unwrap());
    let refused = request(&execution, "agent.message.send.request", prompt).await;
    assert_eq!(refused["accepted"], false);
    execution.shutdown().await.unwrap();
}
