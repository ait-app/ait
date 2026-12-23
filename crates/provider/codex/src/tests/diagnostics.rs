use std::time::Duration;

use domain::agent_runtime::{AgentRuntimeStatus, registry::AgentRuntimeRegistry};
use model::outbound::{Frame, Outbound};
use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;
use serde_json::{Value, json};

use super::terminal;
use crate::testing::Fixture;
use provider::service::agent_manager::AgentManager;
use provider::storage::timeline::Timeline;
use provider::testing::{Manager, timeline_entries, timeline_events};
use provider_core::ports::agent_session::{AgentClient, AgentTurnEvent};
use provider_core::ports::diagnostics::Category;

#[tokio::test]
async fn unknown_subagent_activity_and_state_keep_parent_completion_and_next_turn() {
    let fixture = Fixture::new();
    let spec = fixture.spec();
    let mut session = fixture.client().create_session(&spec).await.unwrap();
    session
        .start_turn("unknown-subagent-activity", &spec.config)
        .await
        .unwrap();

    let completed = tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            match session.poll_turn().unwrap() {
                Some(AgentTurnEvent::Completed(text)) => break text,
                Some(AgentTurnEvent::Failed | AgentTurnEvent::Cancelled) => {
                    panic!("unknown sub-agent activity or state interrupted its parent");
                }
                _ => tokio::task::yield_now().await,
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(completed.as_deref(), Some("Echo: Parent only"));
    assert_eq!(session.failure_diagnostic(), None);
    assert_eq!(session.failure_message(), None);
    let children = session.subagents();
    assert_eq!(children.len(), 1);
    assert_eq!(children[0].descriptor["status"], "completed");

    session
        .start_turn("after-unknown-subagent-activity", &spec.config)
        .await
        .unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: after-unknown-subagent-activity".into()))
    );
    session.close().await.unwrap();
    assert_eq!(session.failure_diagnostic(), None);
    assert_eq!(session.failure_message(), None);
}

#[tokio::test]
async fn a_prompt_a_hook_refuses_fails_the_turn_with_the_hook_reason() {
    let fixture = Fixture::new();
    let spec = fixture.spec();
    let mut session = fixture.client().create_session(&spec).await.unwrap();
    for (prompt, reason) in [
        (
            "hook-blocked",
            "A Codex UserPromptSubmit hook blocked this prompt before it reached the model: \
             prompt refused by policy",
        ),
        (
            "hook-stopped",
            "A Codex UserPromptSubmit hook stopped this prompt before it reached the model: \
             halted by policy",
        ),
    ] {
        session.start_turn(prompt, &spec.config).await.unwrap();

        assert_eq!(
            terminal(session.as_mut()).await.unwrap(),
            AgentTurnEvent::Failed,
            "{prompt}"
        );
        assert_eq!(session.failure_message().as_deref(), Some(reason));
    }

    // A hook that only adds context leaves the turn to the model, and the reason is gone.
    session
        .start_turn("hook-context", &spec.config)
        .await
        .unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: hook-context".into()))
    );
    assert_eq!(session.failure_message(), None);
    session.close().await.unwrap();
}

#[tokio::test]
async fn invalid_subagent_events_preserve_protocol_failure_context_after_close() {
    let fixture = Fixture::new();
    let spec = fixture.spec();
    let mut session = fixture.client().create_session(&spec).await.unwrap();
    session
        .start_turn("invalid-subagent-activity", &spec.config)
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            match session.poll_turn() {
                Err(_) => break,
                Ok(Some(AgentTurnEvent::Completed(_) | AgentTurnEvent::Failed)) => {
                    panic!("expected a sub-agent protocol error");
                }
                _ => tokio::task::yield_now().await,
            }
        }
    })
    .await
    .unwrap();
    let diagnostic = session
        .failure_diagnostic()
        .expect("sub-agent protocol diagnostic");
    assert_eq!(diagnostic.category, Category::Protocol);
    assert_eq!(diagnostic.source, "subagent_event");
    let message = session
        .failure_message()
        .expect("sub-agent failure explanation")
        .into_owned();
    assert!(message.contains("Codex sub-agent event could not be processed"));
    session.close().await.unwrap();
    assert_eq!(session.failure_message().as_deref(), Some(message.as_str()));
}

#[tokio::test]
async fn upstream_failures_keep_their_cause_without_resending_input() {
    for (error, expected) in [
        (
            json!({"message":"unexpected status 403 Forbidden: insufficient balance token=secret",
                "codexErrorInfo":{"httpConnectionFailed":{"httpStatusCode":403}}}),
            Category::Quota,
        ),
        (
            json!({"message":"Access blocked by Cloudflare token=secret",
                "codexErrorInfo":{"httpConnectionFailed":{"httpStatusCode":403}}}),
            Category::Permission,
        ),
        (
            json!({"message":"stream disconnected before completion: stream closed before response.completed token=secret",
                "codexErrorInfo":"other"}),
            Category::IncompleteResponse,
        ),
    ] {
        for text in ["upstream-error", "upstream-error-result"] {
            let fixture = Fixture::new();
            std::fs::write(fixture.cwd.join("native-error.json"), error.to_string()).unwrap();
            let client = fixture.client();
            let spec = fixture.spec();
            let mut session = client.create_session(&spec).await.unwrap();

            session.start_turn(text, &spec.config).await.unwrap();
            assert_eq!(
                terminal(session.as_mut()).await.unwrap(),
                AgentTurnEvent::Failed
            );
            let diagnostic = session.failure_diagnostic().unwrap();
            assert_eq!(diagnostic.category, expected);
            assert!(!format!("{diagnostic:?}").contains("secret"));
            let message = session
                .failure_message()
                .expect("native failure explanation");
            let reason = match expected {
                Category::Quota => "insufficient balance",
                Category::Permission => "Access blocked by Cloudflare",
                Category::IncompleteResponse => "stream closed before response.completed",
                _ => panic!("unexpected fixture category"),
            };
            assert!(message.contains(reason));
            assert!(!message.contains("secret"));
            if text == "upstream-error" {
                assert!(message.contains("Codex retries did not recover the request."));
            }
            assert_eq!(session.poll_turn().unwrap(), None);
            assert_eq!(
                fixture
                    .requests()
                    .iter()
                    .filter(|request| request["method"] == "turn/start")
                    .count(),
                1
            );

            session
                .start_turn("after-error", &spec.config)
                .await
                .unwrap();
            assert!(matches!(
                terminal(session.as_mut()).await.unwrap(),
                AgentTurnEvent::Completed(_)
            ));
            assert_eq!(session.failure_diagnostic(), None);
            assert_eq!(session.failure_message().as_deref(), None);
            session.close().await.unwrap();
        }
    }
}

#[tokio::test]
async fn native_failure_explanation_survives_closing_its_transport() {
    let fixture = Fixture::new();
    std::fs::write(
        fixture.cwd.join("native-error.json"),
        json!({
            "message":"stream closed before response.completed token=private-value",
            "codexErrorInfo":"other"
        })
        .to_string(),
    )
    .unwrap();
    let spec = fixture.spec();
    let mut session = fixture.client().create_session(&spec).await.unwrap();
    session
        .start_turn("upstream-error-result", &spec.config)
        .await
        .unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Failed
    );
    let message = session.failure_message().unwrap().into_owned();

    session.close().await.unwrap();
    session.close().await.unwrap();

    assert_eq!(session.failure_message().as_deref(), Some(message.as_str()));
    assert!(message.contains("stream closed before response.completed"));
    assert!(!message.contains("private-value"));
}

#[tokio::test]
async fn native_error_details_reach_chat_terminal_event_and_durable_snapshot() {
    let fixture = Fixture::new();
    std::fs::write(
        fixture.cwd.join("native-error.json"),
        json!({
            "message":"unexpected status 403 Forbidden: insufficient balance token=private-value",
            "codexErrorInfo":{"httpConnectionFailed":{"httpStatusCode":403}},
            "additionalDetails":"private diagnostic payload"
        })
        .to_string(),
    )
    .unwrap();
    let registry_path = fixture.root.path().join("agents.json");
    let registry = FileBackedAgentRuntimeRegistry::new(registry_path.clone());
    registry.initialize().unwrap();
    let timeline_path = fixture.root.path().join("timeline.sqlite3");
    let timeline = Timeline::open(&timeline_path).unwrap();
    let mut manager =
        Manager::new(AgentManager::new(Box::new(registry.clone())).with_timeline(timeline.clone()));
    manager.register(Box::new(fixture.client())).unwrap();
    manager.create("agent", &fixture.spec()).await.unwrap();
    let (outbound, mut output) = Outbound::new();
    let subscription = timeline_events(&timeline).observe(
        "test".to_owned(),
        std::collections::BTreeSet::from(["agent".to_owned()]),
        outbound,
    );
    subscription.activate().unwrap();

    manager.send("agent", "upstream-error").await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while manager.active_turn("agent").is_some() {
            manager.poll().await.unwrap();
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    let record = registry.get("agent").unwrap().unwrap();
    assert_eq!(record.last_status, AgentRuntimeStatus::Error);
    let message = record.last_error.as_ref().unwrap();
    assert!(message.contains("HTTP 403"));
    assert!(message.contains("insufficient balance"));
    assert!(message.contains("Codex retries did not recover the request."));
    assert!(!message.contains("private"));
    let mut terminal = Vec::new();
    while let Ok(frame) = output.try_recv() {
        if let Frame::Text(bytes) = frame.message {
            let event: Value = serde_json::from_str(&bytes).unwrap();
            if event["params"]["event"]["type"] == "turn_failed" {
                terminal.push(event["params"]["event"]["error"].clone());
            }
        }
    }
    assert_eq!(terminal, vec![json!(message)]);
    manager.load_timeline("agent").await.unwrap();
    let reopened = Timeline::open(&timeline_path).unwrap();
    let (_, rows) = timeline_entries(&reopened, "agent").unwrap();
    let errors: Vec<_> = rows
        .iter()
        .filter(|row| row.item["type"] == "error")
        .collect();
    assert_eq!(errors.len(), 2);
    let retrying = errors[0].item["message"].as_str().unwrap();
    assert!(retrying.contains("insufficient balance"));
    assert!(retrying.ends_with("Codex is retrying automatically."));
    assert!(!retrying.contains("private"));
    assert_eq!(errors[1].item["message"], *message);
    let reopened_registry = FileBackedAgentRuntimeRegistry::new(registry_path);
    assert_eq!(
        reopened_registry.get("agent").unwrap().unwrap().last_error,
        record.last_error
    );
    manager.close_all().await.unwrap();
}

#[tokio::test]
async fn retrying_errors_reach_chat_and_survive_the_recovered_turn() {
    let fixture = Fixture::new();
    let registry = FileBackedAgentRuntimeRegistry::new(fixture.root.path().join("agents.json"));
    registry.initialize().unwrap();
    let timeline = Timeline::open(&fixture.root.path().join("timeline.sqlite3")).unwrap();
    let mut manager =
        Manager::new(AgentManager::new(Box::new(registry.clone())).with_timeline(timeline.clone()));
    manager.register(Box::new(fixture.client())).unwrap();
    manager.create("agent", &fixture.spec()).await.unwrap();

    manager.send("agent", "capacity-retry").await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while manager.active_turn("agent").is_some() {
            manager.poll().await.unwrap();
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();

    let record = registry.get("agent").unwrap().unwrap();
    assert_eq!(record.last_status, AgentRuntimeStatus::Idle);
    assert_eq!(record.last_error, None);
    manager.load_timeline("agent").await.unwrap();
    let (_, rows) = timeline_entries(&timeline, "agent").unwrap();
    let kinds: Vec<_> = rows
        .iter()
        .map(|row| row.item["type"].as_str().unwrap())
        .collect();
    assert_eq!(
        kinds,
        ["user_message", "error", "error", "assistant_message"]
    );
    for (row, attempt) in rows[1..3].iter().zip(1..) {
        assert!(row.key.starts_with("host:provider-failure:retry:"));
        assert_eq!(row.turn_id, rows[3].turn_id);
        assert_eq!(
            row.item["message"],
            format!(
                "Codex: Reconnecting... {attempt}/5\n{}\nCodex is retrying automatically.",
                Category::Capacity.message()
            )
        );
    }
    assert_ne!(rows[1].key, rows[2].key);
    manager.close_all().await.unwrap();
}
