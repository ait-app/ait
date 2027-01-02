//! AGY may keep an explicitly daemonized shell alive across prompt responses.

use provider_core::protocol::timeline::NativeItem;
use provider_native::images::ImageStore;

use super::*;

fn request_count(directory: &TempDir, method: &str) -> usize {
    logs(directory)
        .iter()
        .filter(|frame| frame["rpc"]["method"] == method)
        .count()
}

fn server_card(events: &[AgentTurnEvent]) -> &NativeItem {
    events
        .iter()
        .find_map(|event| match event {
            AgentTurnEvent::Timeline(entry) if entry.item["callId"] == "server" => Some(entry),
            _ => None,
        })
        .expect("server tool card")
}

#[tokio::test]
async fn daemon_launch_finishes_the_prompt_and_exit_belongs_to_the_original_turn() {
    let (directory, mut client, spec) = fixture("");
    recovery::set_version(&mut client, "1.5.30");
    let mut session = open(&client, &spec, None).await.unwrap();

    let turn = session.start_turn("daemon", &spec.config).await.unwrap();
    let events = finish(&mut session).await;
    assert_eq!(
        events.last(),
        Some(&AgentTurnEvent::Completed(Some("ready".into())))
    );
    assert!(session.failure_diagnostic().is_none());
    let launch = server_card(&events);
    assert_eq!(launch.item["status"], "completed");
    assert_eq!(launch.item["detail"]["command"], "serve");
    assert!(
        launch.item["detail"]["output"]
            .as_str()
            .unwrap()
            .contains("background")
    );
    assert!(launch.item["detail"].get("exitCode").is_none());

    session
        .start_turn("daemon-exit", &spec.config)
        .await
        .unwrap();
    let next = finish(&mut session).await;
    assert_eq!(
        next.last(),
        Some(&AgentTurnEvent::Completed(Some("next reply".into())))
    );
    let exit = server_card(&next);
    assert_eq!(exit.turn_id.as_deref(), Some(turn.as_str()));
    assert_ne!(exit.key, launch.key);
    assert_eq!(exit.item["detail"]["command"], "serve");
    assert_eq!(exit.item["detail"]["output"], "server stopped");
    assert_eq!(exit.item["detail"]["exitCode"], 3);
    for batch in [&events, &next] {
        assert_eq!(
            batch.iter().filter(|event| turn::terminal(event)).count(),
            1
        );
        assert_eq!(
            batch
                .iter()
                .filter(|event| matches!(event, AgentTurnEvent::RequestUsage(_)))
                .count(),
            1
        );
    }
    session.close().await.unwrap();
    assert_eq!(request_count(&directory, "initialize"), 1);
    assert_eq!(request_count(&directory, "session/prompt"), 2);
}

#[tokio::test]
async fn idle_exit_updates_the_launch_without_another_prompt_or_terminal() {
    let (directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    let turn = session
        .start_turn("daemon-idle", &spec.config)
        .await
        .unwrap();
    let events = finish(&mut session).await;
    assert!(matches!(events.last(), Some(AgentTurnEvent::Completed(_))));

    let mut saw_context = false;
    let exit = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            session.service_realtime().await.unwrap();
            match session.poll_turn().unwrap() {
                Some(AgentTurnEvent::Usage(usage)) => {
                    assert_eq!(usage.context_window_used_tokens, Some(7));
                    assert_eq!(usage.input_tokens, Some(10));
                    saw_context = true;
                }
                Some(event) => break event,
                None => tokio::task::yield_now().await,
            }
        }
    })
    .await
    .unwrap();
    let AgentTurnEvent::Timeline(exit) = exit else {
        panic!("expected a daemon exit")
    };
    assert!(saw_context);
    assert_eq!(exit.turn_id.as_deref(), Some(turn.as_str()));
    assert_eq!(exit.item["detail"]["exitCode"], 3);
    assert!(session.poll_turn().unwrap().is_none());
    session.close().await.unwrap();
    assert_eq!(request_count(&directory, "session/prompt"), 1);
}

#[tokio::test]
async fn reconnect_discards_daemon_ids_owned_by_the_closed_connection() {
    let (directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    session.start_turn("daemon", &spec.config).await.unwrap();
    assert!(matches!(
        finish(&mut session).await.last(),
        Some(AgentTurnEvent::Completed(_))
    ));
    session.reap().await.unwrap();
    session.transport.as_mut().unwrap().close().await.unwrap();
    session.service_realtime().await.unwrap();
    assert!(session.transport.is_none());
    assert!(session.poll_turn().unwrap().is_none());

    let next = session.start_turn("daemon", &spec.config).await.unwrap();
    let events = finish(&mut session).await;
    assert!(matches!(events.last(), Some(AgentTurnEvent::Completed(_))));
    assert_eq!(server_card(&events).turn_id.as_deref(), Some(next.as_str()));
    session.close().await.unwrap();
    assert_eq!(request_count(&directory, "session/resume"), 1);
    assert_eq!(request_count(&directory, "session/prompt"), 2);
}

#[tokio::test]
async fn stored_daemon_exit_merges_into_one_shell_card_without_a_turn_error() {
    use provider::{
        storage::timeline::Timeline,
        testing::{projected_timeline_items, request, worker_at},
    };

    let (directory, client, spec) = fixture("");
    let (worker, _) = worker_at(
        directory.path(),
        Path::new(&spec.cwd),
        model::creation::Creations::default(),
        Box::new(client),
    );
    let created = request(
        &worker,
        "agent.create.request",
        json!({"config":{"provider":PROVIDER,"cwd":spec.cwd},"initialPrompt":"daemon"}),
    )
    .await;
    let id = created["agentId"].as_str().unwrap();
    let first = request(&worker, "agent.finish.wait.request", json!({"agentId":id})).await;
    assert_eq!(first["status"], "idle");
    assert_eq!(first["lastMessage"], "ready");
    let sent = request(
        &worker,
        "agent.message.send.request",
        json!({"agentId":id,"text":"daemon-exit"}),
    )
    .await;
    assert_eq!(sent["accepted"], true);
    let next = request(&worker, "agent.finish.wait.request", json!({"agentId":id})).await;
    assert_eq!(next["status"], "idle");
    assert_eq!(next["lastMessage"], "next reply");
    worker.shutdown().await.unwrap();

    let timeline = Timeline::open(&directory.path().join("timeline.sqlite")).unwrap();
    let items = projected_timeline_items(&timeline, id).unwrap();
    assert!(items.iter().all(|item| item["type"] != "error"));
    let mut shells = items.iter().filter(|item| item["callId"] == "server");
    let shell = shells.next().unwrap();
    assert_eq!(shell["detail"]["command"], "serve");
    assert_eq!(shell["detail"]["exitCode"], 3);
    assert_eq!(shell["detail"]["output"], "server stopped");
    assert!(shells.next().is_none());
}

#[tokio::test]
async fn unfinished_foreground_work_and_pending_daemons_still_fail() {
    for prompt in [
        "ordinary-shell",
        "daemon-pending",
        "daemon-mixed",
        "daemon-limit",
        "daemon-approval",
    ] {
        let (_directory, client, spec) = fixture("");
        let mut session = open(&client, &spec, None).await.unwrap();
        session.start_turn(prompt, &spec.config).await.unwrap();
        let events = finish(&mut session).await;
        assert_eq!(events.last(), Some(&AgentTurnEvent::Failed), "{prompt}");
        assert_eq!(server_card(&events).item["status"], "failed", "{prompt}");
        assert_eq!(
            session.failure_diagnostic().unwrap().source,
            "unfinished_tools"
        );
        assert!(!session.failure_message().unwrap().contains("1.5.15"));
        assert!(session.pending_permissions().is_empty());
        session.close().await.unwrap();
    }
}

#[tokio::test]
async fn cancelled_prompt_does_not_confirm_a_daemon_launch() {
    let (_directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    session
        .start_turn("daemon-cancelled", &spec.config)
        .await
        .unwrap();
    let events = finish(&mut session).await;
    assert_eq!(events.last(), Some(&AgentTurnEvent::Cancelled));
    assert_eq!(server_card(&events).item["status"], "canceled");
    assert!(session.failure_diagnostic().is_none());
    session.close().await.unwrap();
}

fn daemon_call() -> Value {
    json!({"sessionUpdate":"tool_call","toolCallId":"server","name":"run_command",
        "status":"in_progress","rawInput":{"IsDaemon":true,"CommandLine":"serve"}})
}

#[test]
fn only_an_explicit_native_daemon_can_outlive_its_prompt() {
    for (key, value) in [
        ("name", json!("write_file")),
        ("rawInput", json!({"CommandLine":"serve","IsDaemon":"true"})),
        (
            "rawInput",
            json!({"CommandLine":"serve","WaitMsBeforeAsync":500}),
        ),
        ("rawInput", json!({"IsDaemon":true})),
        ("sessionUpdate", json!("tool_call_update")),
        ("status", json!("pending")),
    ] {
        let mut projection = projection::Projection::new("turn", ImageStore::default());
        let mut update = daemon_call();
        update[key] = value;
        projection.update(&update).unwrap();
        projection.detach_daemons();
        assert!(projection.has_running_tools(), "{update}");
    }
}

#[test]
fn denial_and_revised_command_inputs_clear_the_daemon_flag() {
    for denied in [false, true] {
        let mut projection = projection::Projection::new("turn", ImageStore::default());
        projection.update(&daemon_call()).unwrap();
        if denied {
            projection.permission_denied(&json!({"id":"deny","metadata":{"toolCallId":"server"}}));
        } else {
            let revised = json!({
                "sessionUpdate":"tool_call_update","toolCallId":"server",
                "rawInput":{"CommandLine":"serve","IsDaemon":false}
            });
            projection.update(&revised).unwrap();
        }
        projection.detach_daemons();
        assert!(projection.has_running_tools());
    }
}

#[test]
fn a_late_failure_is_bounded_and_does_not_open_a_foreground_tool() {
    let mut projection = projection::Projection::new("turn", ImageStore::default());
    projection.update(&daemon_call()).unwrap();
    projection.detach_daemons();
    projection.stream.events.clear();
    for update in [
        json!({"sessionUpdate":"tool_call_update","toolCallId":"server",
            "status":"in_progress","rawOutput":{"output":"x".repeat(100_000)}}),
        json!({"sessionUpdate":"tool_call_update","toolCallId":"server","status":"failed"}),
    ] {
        projection.update(&update).unwrap();
    }
    assert!(!projection.has_running_tools());
    assert_eq!(projection.stream.events.len(), 1);
    let AgentTurnEvent::Timeline(entry) = projection.stream.events.pop_front().unwrap() else {
        panic!("daemon exit");
    };
    assert_eq!(entry.item["status"], "failed");
    assert!(entry.item["error"]["message"].is_string());
    let output = entry.item["detail"]["output"].as_str().unwrap();
    assert!(output.len() <= 32 * 1024);
    assert!(output.ends_with(provider_native::tool_detail::MARKER));
}

#[test]
fn a_running_daemon_cannot_be_replaced_by_another_call_with_the_same_id() {
    let mut projection = projection::Projection::new("turn", ImageStore::default());
    projection.update(&daemon_call()).unwrap();
    projection.detach_daemons();
    let duplicate = json!({"sessionUpdate":"tool_call","toolCallId":"server",
        "name":"write_file","status":"in_progress"});
    assert_eq!(
        projection.update(&duplicate),
        Err(AgentSessionError::Failed)
    );
}

#[test]
fn daemon_capacity_is_bounded_across_turns_and_released_on_exit() {
    let mut first = projection::Projection::new("first", ImageStore::default());
    let mut launch = daemon_call();
    for index in 0..first.daemons.remaining_capacity() {
        launch["toolCallId"] = json!(format!("task-{index}"));
        first.update(&launch).unwrap();
    }
    first.detach_daemons();
    assert_eq!(first.daemons.remaining_capacity(), 0);

    let mut next = projection::Projection::new("next", ImageStore::default());
    next.daemons = first.daemons;
    next.update(&daemon_call()).unwrap();
    next.detach_daemons();
    assert!(next.has_running_tools());
    let exit = json!({
        "sessionUpdate":"tool_call_update","toolCallId":"task-0","status":"completed"
    });
    next.update(&exit).unwrap();
    assert_eq!(next.daemons.remaining_capacity(), 1);
    next.detach_daemons();
    assert!(!next.has_running_tools());
}

#[tokio::test]
async fn legacy_unfinished_tool_keeps_the_upgrade_hint_without_retry() {
    let (directory, mut client, spec) = fixture("");
    recovery::set_version(&mut client, "1.5.13");
    let mut session = open(&client, &spec, None).await.unwrap();
    session
        .start_turn("ordinary-shell", &spec.config)
        .await
        .unwrap();
    assert_eq!(
        finish(&mut session).await.last(),
        Some(&AgentTurnEvent::Failed)
    );
    assert!(session.failure_message().unwrap().contains("1.5.15"));
    session.close().await.unwrap();
    assert_eq!(request_count(&directory, "session/prompt"), 1);
}

#[tokio::test]
async fn daemon_schedule_detaches_cleanly_and_merges_late_completion() {
    let (directory, mut client, spec) = fixture("");
    recovery::set_version(&mut client, "1.6.4");
    let mut session = open(&client, &spec, None).await.unwrap();

    let turn = session
        .start_turn("daemon-schedule", &spec.config)
        .await
        .unwrap();
    let events = finish(&mut session).await;
    assert_eq!(
        events.last(),
        Some(&AgentTurnEvent::Completed(Some("cron armed".into())))
    );
    assert!(session.failure_diagnostic().is_none());
    let launch = events
        .iter()
        .find_map(|event| match event {
            AgentTurnEvent::Timeline(entry) if entry.item["callId"] == "cron-1" => Some(entry),
            _ => None,
        })
        .expect("daemon schedule card");
    assert_eq!(launch.item["status"], "completed");
    assert!(
        launch.item["detail"]["output"]
            .as_str()
            .unwrap()
            .contains("schedule")
    );

    session
        .start_turn("daemon-schedule-exit", &spec.config)
        .await
        .unwrap();
    let next = finish(&mut session).await;
    assert_eq!(
        next.last(),
        Some(&AgentTurnEvent::Completed(Some("cron done ok".into())))
    );
    let exit = next
        .iter()
        .find_map(|event| match event {
            AgentTurnEvent::Timeline(entry) if entry.item["callId"] == "cron-1" => Some(entry),
            _ => None,
        })
        .expect("daemon schedule exit");
    assert_eq!(exit.turn_id.as_deref(), Some(turn.as_str()));
    assert_eq!(exit.item["status"], "completed");
    assert_eq!(exit.item["detail"]["output"], "schedule finished");
    session.close().await.unwrap();
    assert_eq!(request_count(&directory, "initialize"), 1);
}

#[test]
fn non_daemon_or_one_shot_schedules_never_detach() {
    for input in [
        json!({"DurationSeconds": 3600, "Prompt": "check"}),
        json!({"DurationSeconds": 3600, "IsDaemon": true, "Prompt": "check"}),
        json!({"CronExpression": "*/5 * * * *", "IsDaemon": false, "Prompt": "check"}),
        json!({"CronExpression": "   ", "IsDaemon": true, "Prompt": "check"}),
    ] {
        let mut projection = projection::Projection::new("turn", ImageStore::default());
        projection
            .update(&json!({
                "sessionUpdate": "tool_call",
                "toolCallId": "sched-1",
                "name": "schedule",
                "status": "in_progress",
                "rawInput": input,
            }))
            .unwrap();
        projection.detach_daemons();
        assert!(projection.has_running_tools(), "{input}");
    }
}

#[tokio::test]
async fn clean_cancel_reuses_transport_marks_tool_canceled_and_absorbs_late_updates() {
    let (directory, mut client, spec) = fixture("");
    recovery::set_version(&mut client, "1.6.4");
    let mut session = open(&client, &spec, None).await.unwrap();

    let turn = session
        .start_turn("wait-late-cancel", &spec.config)
        .await
        .unwrap();
    loop {
        if matches!(next(&mut session).await, AgentTurnEvent::Progress { entry, .. } if entry.item["callId"] == "timer-1")
        {
            break;
        }
    }
    session.cancel_turn(&turn).await.unwrap();
    let cancelled_events = finish(&mut session).await;
    assert_eq!(cancelled_events.last(), Some(&AgentTurnEvent::Cancelled));
    let cancelled_tool = cancelled_events
        .iter()
        .find_map(|event| match event {
            AgentTurnEvent::Timeline(entry) if entry.item["callId"] == "timer-1" => Some(entry),
            _ => None,
        })
        .expect("cancelled schedule timeline entry");
    assert_eq!(cancelled_tool.item["status"], "canceled");
    assert!(cancelled_tool.item["error"].is_null());

    // Transport stays open and reusable; the late `completed` update for `timer-1` must NOT leak
    // as a phantom tool card in the next turn.
    session
        .start_turn("after-cancel", &spec.config)
        .await
        .unwrap();
    let next_events = finish(&mut session).await;
    assert_eq!(
        next_events.last(),
        Some(&AgentTurnEvent::Completed(Some("after-cancel".into())))
    );
    assert!(
        next_events.iter().all(|event| {
            !matches!(event, AgentTurnEvent::Timeline(entry) | AgentTurnEvent::Progress { entry, .. } if entry.item["callId"] == "timer-1")
        }),
        "late update from cancelled tool leaked into next turn: {next_events:?}"
    );
    session.close().await.unwrap();
    assert_eq!(request_count(&directory, "initialize"), 1);
    assert_eq!(request_count(&directory, "session/resume"), 0);
}

#[test]
fn cancelling_schedule_with_null_completed_output_projects_to_canceled() {
    let mut projection = projection::Projection::new("turn-1", ImageStore::default());
    projection
        .update(&json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "sched-1",
            "name": "schedule",
            "status": "in_progress",
            "rawInput": {"DurationSeconds": 60, "Prompt": "ping"}
        }))
        .unwrap();
    projection.stream.events.clear();
    projection.cancelling = true;
    projection
        .update(&json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "sched-1",
            "name": "schedule",
            "status": "completed",
            "rawOutput": null
        }))
        .unwrap();
    let card = projection
        .stream
        .events
        .iter()
        .find_map(|event| match event {
            AgentTurnEvent::Timeline(entry) if entry.item["callId"] == "sched-1" => Some(entry),
            _ => None,
        })
        .expect("canceled schedule card");
    assert_eq!(card.item["status"], "canceled");
    assert_eq!(card.item["error"], Value::Null);
}
