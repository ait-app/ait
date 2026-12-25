//! Lifecycle/stream contracts adapted from Paseo's `AgentManager` regression suites.

use crate::storage::timeline;
use crate::storage::timeline::Timeline;
use provider_core::protocol::timeline::NativeItem;

use super::*;

async fn running() -> (AgentManager, MemoryRegistry, FakeClient) {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.send("agent-1", "start").await.unwrap();
    manager.poll().await.unwrap();
    (manager, registry, client)
}

fn progress(observation: &str, text: &str) -> AgentTurnEvent {
    AgentTurnEvent::Progress {
        observation: observation.to_owned(),
        entry: NativeItem {
            key: "native:native-turn:message".to_owned(),
            turn_id: Some("native-turn".to_owned()),
            timestamp: "2026-09-26T00:00:00Z".to_owned(),
            item: json!({"type":"assistant_message","messageId":"message","text":text}),
        },
    }
}

#[tokio::test]
async fn steering_rejection_keeps_the_current_turn_and_does_not_start_another() {
    let (mut manager, registry, client) = running().await;
    let original = registry.get("agent-1").unwrap().unwrap();
    assert_eq!(
        manager.send_steering("agent-1", "continue").await,
        Err(AgentManagerError::Busy)
    );
    assert_eq!(manager.active_turn("agent-1"), Some("native-turn"));
    assert_eq!(registry.get("agent-1").unwrap().unwrap(), original);
    let state = client.0.lock().unwrap();
    assert_eq!(state.start_calls, 1);
    assert_eq!(state.close_calls, 0);
    assert_eq!(
        state.steer_calls,
        [("native-turn".to_owned(), "continue".to_owned())]
    );
}

#[tokio::test]
async fn accepted_steer_does_not_become_rejected_when_activity_persistence_fails() {
    let (mut manager, registry, client) = running().await;
    client.0.lock().unwrap().steer_result = Ok(());
    registry.0.lock().unwrap().fail_update = true;
    manager.send_steering("agent-1", "continue").await.unwrap();
    let accepted_at = manager.live["agent-1"].pending_input_at.clone().unwrap();
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::Completed(Some("answer".to_owned())));
    assert_eq!(manager.poll().await, Err(AgentManagerError::Registry));
    assert_eq!(manager.active_turn("agent-1"), Some("native-turn"));
    assert_eq!(client.0.lock().unwrap().events.len(), 1);
    registry.0.lock().unwrap().fail_update = false;
    registry
        .update("agent-1", &|record| {
            let mut updated = record.clone();
            updated.title = Some("Concurrent title".to_owned());
            updated.labels.insert("keep".to_owned(), "yes".to_owned());
            updated
        })
        .unwrap();
    manager.poll().await.unwrap();
    let latest = registry.get("agent-1").unwrap().unwrap();
    assert_eq!(
        latest.last_user_message_at.as_deref(),
        Some(accepted_at.as_str())
    );
    assert_eq!(latest.title.as_deref(), Some("Concurrent title"));
    assert_eq!(latest.labels["keep"], "yes");
    assert_eq!(manager.last_message("agent-1"), Some("answer"));
    assert!(manager.live["agent-1"].pending_input_at.is_none());
    assert_eq!(client.0.lock().unwrap().steer_calls.len(), 1);
}

#[tokio::test]
async fn ambiguous_steer_failure_closes_the_writer_and_preserves_native_identity() {
    let (mut manager, registry, client) = running().await;
    let persistence = registry.get("agent-1").unwrap().unwrap().persistence;
    client.0.lock().unwrap().steer_result = Err(AgentSessionError::Failed);
    assert_eq!(
        manager.send_steering("agent-1", "continue").await,
        Err(AgentManagerError::Session)
    );
    assert!(manager.live_snapshot("agent-1").is_none());
    let record = registry.get("agent-1").unwrap().unwrap();
    assert_eq!(record.last_status, AgentRuntimeStatus::Error);
    assert_eq!(record.persistence, persistence);
    assert_eq!(
        record.last_error.as_deref(),
        Some("Provider execution failed")
    );
    assert_eq!(client.0.lock().unwrap().start_calls, 1);
    assert_eq!(client.0.lock().unwrap().close_calls, 1);
}

#[tokio::test]
async fn unavailable_steer_fails_closed_without_replacing_the_native_turn() {
    let (mut manager, registry, client) = running().await;
    client.0.lock().unwrap().steer_result = Err(AgentSessionError::Unavailable);
    assert_eq!(
        manager.send_steering("agent-1", "continue").await,
        Err(AgentManagerError::Session)
    );
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Error
    );
    assert_eq!(client.0.lock().unwrap().start_calls, 1);
    assert_eq!(client.0.lock().unwrap().close_calls, 1);
}

#[tokio::test]
async fn idle_steering_uses_normal_turn_admission() {
    let (mut manager, _, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.send_steering("agent-1", "first").await.unwrap();
    assert_eq!(manager.active_turn("agent-1"), Some("native-turn"));
    assert_eq!(client.0.lock().unwrap().start_calls, 1);
    assert_eq!(
        client.0.lock().unwrap().steer_calls,
        [] as [(String, String); 0]
    );
}

#[tokio::test]
async fn archived_agent_does_not_admit_steering_to_its_still_live_writer() {
    let (mut manager, registry, client) = running().await;
    registry
        .update("agent-1", &|record| {
            let mut archived = record.clone();
            archived.archived_at = Some("2026-09-26T00:00:00Z".to_owned());
            archived
        })
        .unwrap();
    assert_eq!(
        manager.send_steering("agent-1", "continue").await,
        Err(AgentManagerError::Busy)
    );
    assert_eq!(
        client.0.lock().unwrap().steer_calls,
        [] as [(String, String); 0]
    );
    manager.reconcile().await.unwrap();
    assert!(manager.live_snapshot("agent-1").is_none());
}

#[tokio::test]
async fn deleted_agent_cannot_be_recreated_by_a_late_steer() {
    let (mut manager, registry, client) = running().await;
    registry.remove("agent-1").unwrap();
    assert_eq!(
        manager.send_steering("agent-1", "continue").await,
        Err(AgentManagerError::NotFound("agent-1".to_owned()))
    );
    assert_eq!(
        client.0.lock().unwrap().steer_calls,
        [] as [(String, String); 0]
    );
    manager.reconcile().await.unwrap();
    assert!(registry.get("agent-1").unwrap().is_none());
    assert!(manager.live_snapshot("agent-1").is_none());
}

#[tokio::test]
async fn invalid_steer_text_is_rejected_before_native_admission() {
    let (mut manager, registry, client) = running().await;
    let before = registry.get("agent-1").unwrap();
    for text in [
        " \n\t".to_owned(),
        "界".repeat(provider_core::protocol::prompt::PROMPT_TEXT_BYTES / 3 + 1),
    ] {
        assert_eq!(
            manager.send_steering("agent-1", &text).await,
            Err(AgentManagerError::InvalidRequest)
        );
    }
    assert_eq!(
        client.0.lock().unwrap().steer_calls,
        [] as [(String, String); 0]
    );
    assert_eq!(registry.get("agent-1").unwrap(), before);
}

#[tokio::test]
async fn stream_drain_budget_defers_completion_until_every_queued_item_is_committed() {
    let (mut manager, registry, client) = running().await;
    let timeline = Timeline::memory().unwrap();
    manager = manager.with_timeline(timeline.clone());
    {
        let mut state = client.0.lock().unwrap();
        for index in 0..129 {
            state.events.push_back(progress(&index.to_string(), "x"));
        }
        state
            .events
            .push_back(AgentTurnEvent::Completed(Some("done".to_owned())));
    }
    manager.poll().await.unwrap();
    assert_eq!(timeline.read("agent-1").unwrap().1.len(), 128);
    assert_eq!(manager.active_turn("agent-1"), Some("native-turn"));
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Running
    );
    assert_eq!(manager.last_message("agent-1"), None);
    manager.poll().await.unwrap();
    assert_eq!(timeline.read("agent-1").unwrap().1.len(), 129);
    assert_eq!(manager.active_turn("agent-1"), None);
    assert_eq!(manager.last_message("agent-1"), Some("done"));
}

#[tokio::test]
async fn authoritative_history_is_reconciled_before_the_turn_is_completed() {
    let (mut manager, registry, client) = running().await;
    let timeline = Timeline::memory().unwrap();
    manager = manager.with_timeline(timeline.clone());
    let AgentTurnEvent::Progress { entry: answer, .. } = progress("one", "done") else {
        unreachable!();
    };
    let user = NativeItem {
        key: "native:native-turn:user".into(),
        item: json!({"type":"user_message","messageId":"user","text":"start"}),
        ..answer.clone()
    };
    let history = vec![user, answer];
    {
        let mut state = client.0.lock().unwrap();
        state.events.push_back(progress("one", "done"));
        state
            .events
            .push_back(AgentTurnEvent::History(history.clone()));
        state
            .events
            .push_back(AgentTurnEvent::Completed(Some("done".into())));
    }
    manager.poll().await.unwrap();
    assert_eq!(
        timeline
            .read("agent-1")
            .unwrap()
            .1
            .into_iter()
            .map(|row| row.entry)
            .collect::<Vec<_>>(),
        history
    );
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Idle
    );
    assert_eq!(manager.active_turn("agent-1"), None);
    assert_eq!(manager.last_message("agent-1"), Some("done"));
    assert_eq!(client.0.lock().unwrap().close_calls, 0);
}

#[tokio::test]
async fn conflicting_progress_observation_fails_the_turn_without_corrupting_history() {
    let (mut manager, registry, client) = running().await;
    let timeline = Timeline::memory().unwrap();
    manager = manager.with_timeline(timeline.clone());
    {
        let mut state = client.0.lock().unwrap();
        state.failure_message = Some("private provider detail");
        state.fail_close = true;
        state.events.push_back(progress("same", "accepted"));
        state
            .events
            .push_back(progress("same", "private rejected content"));
        state
            .events
            .push_back(AgentTurnEvent::Completed(Some("must not win".to_owned())));
    }
    assert_eq!(manager.poll().await, Err(AgentManagerError::Session));
    client.0.lock().unwrap().fail_close = false;
    manager.poll().await.unwrap();
    let rows = timeline.read("agent-1").unwrap().1;
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].entry.item["text"], "accepted");
    assert_eq!(rows[1].entry.item["type"], "error");
    let expected = "Provider event rejected (progress, IdempotencyConflict)";
    assert_eq!(rows[1].entry.item["message"], expected);
    assert_eq!(
        registry
            .get("agent-1")
            .unwrap()
            .unwrap()
            .last_error
            .as_deref(),
        Some(expected)
    );
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Error
    );
    assert!(manager.live_snapshot("agent-1").is_none());
    assert_eq!(client.0.lock().unwrap().close_calls, 2);
}

#[tokio::test]
async fn authoritative_history_repairs_observation_order_before_turn_completion() {
    let (mut manager, registry, client) = running().await;
    let timeline = Timeline::memory().unwrap();
    manager = manager.with_timeline(timeline.clone());
    let AgentTurnEvent::Progress { entry: answer, .. } = progress("first", "answer") else {
        panic!("expected progress");
    };
    let mut user = answer.clone();
    user.key = "native:native-turn:user".to_owned();
    user.item = json!({"type":"user_message","messageId":"user","text":"Try it"});
    {
        let mut state = client.0.lock().unwrap();
        state.events.push_back(progress("first", "answer"));
        state
            .events
            .push_back(AgentTurnEvent::Timeline(user.clone()));
        state
            .events
            .push_back(AgentTurnEvent::Timeline(answer.clone()));
        state
            .events
            .push_back(AgentTurnEvent::History(vec![user, answer]));
        state
            .events
            .push_back(AgentTurnEvent::Completed(Some("answer".to_owned())));
    }
    manager.poll().await.unwrap();
    let rows = timeline.read("agent-1").unwrap().1;
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].entry.item["type"], "user_message");
    assert_eq!(rows[1].entry.item["text"], "answer");
    assert_eq!(manager.active_turn("agent-1"), None);
    assert_eq!(manager.last_message("agent-1"), Some("answer"));
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Idle
    );
}

#[tokio::test]
async fn retracted_native_output_leaves_the_timeline_before_the_retry_lands() {
    let (mut manager, _registry, client) = running().await;
    let timeline = Timeline::memory().unwrap();
    manager = manager.with_timeline(timeline.clone());
    let AgentTurnEvent::Progress {
        entry: discarded, ..
    } = progress("draft", "fabricated")
    else {
        panic!("expected progress");
    };
    let mut retry = discarded.clone();
    retry.key = "native:native-turn:retry".to_owned();
    retry.item = json!({"type":"assistant_message","messageId":"retry","text":"retried"});
    {
        let mut state = client.0.lock().unwrap();
        state.events.push_back(progress("draft", "fabricated"));
        state
            .events
            .push_back(AgentTurnEvent::Timeline(discarded.clone()));
        state
            .events
            .push_back(AgentTurnEvent::Retracted(vec![discarded.key]));
        state.events.push_back(AgentTurnEvent::Timeline(retry));
        state
            .events
            .push_back(AgentTurnEvent::Completed(Some("retried".to_owned())));
    }
    manager.poll().await.unwrap();
    let rows = timeline.read("agent-1").unwrap().1;
    assert_eq!(
        rows.iter()
            .map(|row| row.entry.key.as_str())
            .collect::<Vec<_>>(),
        ["native:native-turn:retry"]
    );
    assert_eq!(manager.active_turn("agent-1"), None);
}

#[tokio::test]
async fn oversized_progress_closes_the_turn_before_any_partial_publication() {
    let (mut manager, registry, client) = running().await;
    let timeline = Timeline::memory().unwrap();
    manager = manager.with_timeline(timeline.clone());
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(progress("large", &"x".repeat(timeline::MAX_ENTRY_BYTES)));
    manager.poll().await.unwrap();
    let rows = timeline.read("agent-1").unwrap().1;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].entry.item["type"], "error");
    assert_eq!(
        rows[0].entry.item["message"],
        "Provider event rejected (progress, ResourceExhausted)"
    );
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Error
    );
    assert_eq!(client.0.lock().unwrap().close_calls, 1);
}

#[tokio::test]
async fn large_completed_tool_result_is_saved_without_closing_the_native_session() {
    let (mut manager, registry, client) = running().await;
    let timeline = Timeline::memory().unwrap();
    manager = manager.with_timeline(timeline.clone());
    let output = "x".repeat(350 * 1024);
    {
        let mut state = client.0.lock().unwrap();
        state.events.push_back(AgentTurnEvent::Timeline(NativeItem {
            key: "native:native-turn:tool".to_owned(),
            turn_id: Some("native-turn".to_owned()),
            timestamp: "2026-10-06T00:00:00Z".to_owned(),
            item: json!({"type":"tool_call","callId":"tool",
                "name":"codex_apps.github.fetch_workflow_job_logs","status":"completed",
                "error":null,"detail":{"type":"unknown","input":{},"output":output}}),
        }));
        state.events.push_back(AgentTurnEvent::Completed(None));
    }
    manager.poll().await.unwrap();
    assert_eq!(
        timeline.read("agent-1").unwrap().1[0].entry.item["detail"]["output"],
        output
    );
    let record = registry.get("agent-1").unwrap().unwrap();
    assert_eq!(record.last_status, AgentRuntimeStatus::Idle);
    assert!(record.last_error.is_none());
    assert_eq!(client.0.lock().unwrap().close_calls, 0);
    manager.send("agent-1", "continue").await.unwrap();
    assert_eq!(client.0.lock().unwrap().start_calls, 2);
}

#[tokio::test]
async fn oversized_codex_mcp_result_preserves_the_session_history_and_next_turn() {
    use provider_core::ports::agent_session::AgentClient;

    let fixture = provider_codex::testing::Fixture::new();
    let client = fixture.client();
    let registry = MemoryRegistry::default();
    let timeline = Timeline::memory().unwrap();
    let mut manager = AgentManager::new(Box::new(registry.clone())).with_timeline(timeline.clone());
    manager.register_client(Box::new(client.clone())).unwrap();
    manager
        .create("agent", &fixture.spec(), AgentRegistration::default())
        .await
        .unwrap();
    let handle = registry.get("agent").unwrap().unwrap().persistence.unwrap();

    for prompt in ["large-mcp-result", "continue"] {
        manager.send("agent", prompt).await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(3), async {
            loop {
                manager.poll().await.unwrap();
                if manager.active_turn("agent").is_none() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        let record = registry.get("agent").unwrap().unwrap();
        assert_eq!(record.last_status, AgentRuntimeStatus::Idle);
        assert!(record.last_error.is_none());
        // Codex marks the handle of a thread unsaved until its first turn.
        let persisted = record.persistence.as_ref().unwrap();
        assert_eq!(persisted.session_id, handle.session_id);
        assert!(manager.live_snapshot("agent").is_some());
    }

    let rows = timeline.read("agent").unwrap().1;
    let tool = rows
        .iter()
        .find(|row| {
            row.entry.item["type"] == "tool_call" && row.entry.item["status"] == "completed"
        })
        .unwrap();
    assert_eq!(tool.entry.item["status"], "completed");
    assert!(
        tool.entry.item["detail"]["output"]
            .as_str()
            .unwrap()
            .contains("Output truncated")
    );
    let history = client.history(&handle, &fixture.spec().cwd).await.unwrap();
    let restored = history
        .iter()
        .find(|entry| entry.key == tool.entry.key)
        .unwrap();
    assert_eq!(restored.item, tool.entry.item);
    timeline.reconcile("agent", "codex", &history).unwrap();
    assert_eq!(manager.last_message("agent"), Some("Echo: continue"));

    let starts: Vec<_> = fixture
        .requests()
        .into_iter()
        .filter(|request| request["method"] == "turn/start")
        .collect();
    assert_eq!(starts.len(), 2);
    assert_eq!(starts[0]["pid"], starts[1]["pid"]);
    let raw: Value = serde_json::from_str(
        &std::fs::read_to_string(
            fixture
                .cwd
                .join(format!("native-history-{}.json", handle.session_id)),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(
        raw[0]["items"][1]["result"]["structuredContent"]["diff"]
            .as_str()
            .unwrap()
            .len(),
        1024 * 1024
    );
    manager.close("agent").await.unwrap();
}

#[tokio::test]
async fn provider_poll_failure_is_terminal_and_keeps_safe_error_metadata() {
    let (mut manager, registry, client) = running().await;
    client.0.lock().unwrap().poll_error = Some(AgentSessionError::Failed);
    manager.poll().await.unwrap();
    assert!(manager.live_snapshot("agent-1").is_none());
    let record = registry.get("agent-1").unwrap().unwrap();
    assert_eq!(record.last_status, AgentRuntimeStatus::Error);
    assert!(record.requires_attention);
    assert_eq!(
        record.last_error.as_deref(),
        Some("Provider execution failed")
    );
}

#[tokio::test]
async fn classified_failures_are_durable_visible_and_not_duplicated_on_cleanup_retry() {
    use provider_core::ports::diagnostics::{Category, Diagnostic};
    let (mut manager, registry, client) = running().await;
    let timeline = Timeline::memory().unwrap();
    manager = manager.with_timeline(timeline.clone());
    {
        let mut state = client.0.lock().unwrap();
        state.failure_diagnostic = Some(Diagnostic::new(Category::Quota, "result"));
        state.events.push_back(AgentTurnEvent::Failed);
        state.fail_close = true;
    }
    assert_eq!(manager.poll().await, Err(AgentManagerError::Session));
    assert_eq!(
        timeline.read("agent-1").unwrap().1,
        [] as [timeline::Row; 0]
    );
    client.0.lock().unwrap().fail_close = false;
    manager.poll().await.unwrap();
    manager.poll().await.unwrap();
    let rows = timeline.read("agent-1").unwrap().1;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].entry.item["type"], "error");
    assert_eq!(rows[0].entry.item["message"], Category::Quota.message());
    assert_eq!(rows[0].entry.turn_id.as_deref(), Some("native-turn"));
    assert_eq!(
        registry
            .get("agent-1")
            .unwrap()
            .unwrap()
            .last_error
            .as_deref(),
        Some(Category::Quota.message())
    );
    timeline.reconcile("agent-1", "codex", &[]).unwrap();
    assert_eq!(timeline.read("agent-1").unwrap().1[0].entry, rows[0].entry);
}

#[tokio::test]
async fn successful_and_cancelled_turns_do_not_publish_failure_notices() {
    for terminal in [AgentTurnEvent::Completed(None), AgentTurnEvent::Cancelled] {
        let (mut manager, registry, client) = running().await;
        let timeline = Timeline::memory().unwrap();
        manager = manager.with_timeline(timeline.clone());
        client.0.lock().unwrap().events.push_back(terminal);
        manager.poll().await.unwrap();
        assert_eq!(
            timeline.read("agent-1").unwrap().1,
            [] as [timeline::Row; 0]
        );
        assert!(
            registry
                .get("agent-1")
                .unwrap()
                .unwrap()
                .last_error
                .is_none()
        );
    }
}

#[tokio::test]
async fn uses_adapter_failure_explanations_and_rejects_invalid_display_messages() {
    for (message, expected) in [
        (
            "AGY denied a tool requiring approval.",
            "AGY denied a tool requiring approval.",
        ),
        ("  ", "Provider execution failed"),
        ("invalid\0message", "Provider execution failed"),
    ] {
        let (mut manager, registry, client) = running().await;
        {
            let mut state = client.0.lock().unwrap();
            state.failure_message = Some(message);
            state.events.push_back(AgentTurnEvent::Failed);
        }
        manager.poll().await.unwrap();
        assert_eq!(
            registry
                .get("agent-1")
                .unwrap()
                .unwrap()
                .last_error
                .as_deref(),
            Some(expected)
        );
    }
}

#[tokio::test]
async fn failed_terminal_cleanup_retains_pending_failure_and_blocks_new_writer() {
    let (mut manager, registry, client) = running().await;
    {
        let mut state = client.0.lock().unwrap();
        state.events.push_back(AgentTurnEvent::Failed);
        state.fail_close = true;
    }
    assert_eq!(manager.poll().await, Err(AgentManagerError::Session));
    assert_eq!(manager.active_turn("agent-1"), Some("native-turn"));
    assert_eq!(
        manager.send("agent-1", "new").await,
        Err(AgentManagerError::Busy)
    );
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Running
    );
    client.0.lock().unwrap().fail_close = false;
    manager.poll().await.unwrap();
    assert!(manager.live_snapshot("agent-1").is_none());
    assert_eq!(
        registry.get("agent-1").unwrap().unwrap().last_status,
        AgentRuntimeStatus::Error
    );
}

#[tokio::test]
async fn explicit_close_during_turn_preserves_persistence_for_later_resume() {
    let (mut manager, registry, client) = running().await;
    let identity = registry.get("agent-1").unwrap().unwrap().persistence;
    manager.close("agent-1").await.unwrap();
    let closed = registry.get("agent-1").unwrap().unwrap();
    assert_eq!(closed.persistence, identity);
    assert_eq!(closed.last_status, AgentRuntimeStatus::Closed);
    assert!(manager.live_snapshot("agent-1").is_none());
    manager.resume("agent-1").await.unwrap();
    assert_eq!(
        client.0.lock().unwrap().resume_purposes,
        [AgentResumePurpose::Interactive]
    );
}

#[tokio::test]
async fn idle_poll_and_idempotent_cancel_do_not_evict_the_session() {
    let (mut manager, _, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.poll().await.unwrap();
    manager.cancel("agent-1").await.unwrap();
    manager.cancel("unknown").await.unwrap();
    manager.poll().await.unwrap();
    assert!(manager.live_snapshot("agent-1").is_some());
    assert_eq!(client.0.lock().unwrap().close_calls, 0);
    assert!(client.0.lock().unwrap().events.is_empty());
}

#[tokio::test]
async fn only_events_beyond_streamed_progress_leave_the_observation_stale() {
    let (mut manager, _, client) = running().await;
    manager = manager.with_timeline(Timeline::memory().unwrap());
    let push = |event| client.0.lock().unwrap().events.push_back(event);
    manager.take_unobserved();
    push(progress("one", "text"));
    manager.poll().await.unwrap();
    assert!(!manager.take_unobserved());
    push(AgentTurnEvent::CommandsChanged);
    push(progress("two", "text"));
    manager.poll().await.unwrap();
    assert!(manager.take_unobserved());
    assert!(!manager.take_unobserved());
}
