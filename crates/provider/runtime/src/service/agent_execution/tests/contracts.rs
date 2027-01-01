//! Public execution contracts with a deterministic native adapter and isolated durable storage.

use serde_json::json;

use crate::testing::request;
use provider_core::ports::agent_session::AgentSessionError;
use provider_core::protocol::prompt::AgentPrompt;

mod fixture;
use crate::service::agent_execution::Operation;
use fixture::{ChildOutput, CommandOwnership, Harness, TurnSettlement};

#[tokio::test]
async fn child_control_wait_does_not_block_parent_permission_and_returns_native_outcome() {
    let harness = Harness::new().await;
    harness.state.lock().unwrap().control_test = true;
    harness.send().await;
    let listed = request(
        &harness.execution,
        "agent.subagents.list.request",
        json!({"parentAgentId":harness.id}),
    )
    .await;
    let child = listed["agents"][0]["id"]
        .as_str()
        .expect("observed child")
        .to_owned();
    let revision = listed["agents"][0]["observation"]["revision"]
        .as_u64()
        .expect("revision");
    let executor = harness.execution.clone();
    let parent = harness.id.clone();
    let child_id = child.clone();
    let control_admitted = harness.state.lock().unwrap().control_admitted.clone();
    let control = tokio::spawn(async move {
        executor.execute(Operation::ChildGuide, json!({"parentAgentId":parent,"childAgentId":child_id,"message":"  guide\n","expectedRevision":revision})).await
    });
    tokio::time::timeout(
        std::time::Duration::from_secs(3),
        control_admitted.notified(),
    )
    .await
    .expect("control admitted");
    assert!(!control.is_finished(), "native receipt is still pending");
    tokio::time::timeout(std::time::Duration::from_secs(2), harness.execution.execute(
        Operation::Permission,
        json!({"agentId":harness.id,"requestId":"permission-1","response":{"behavior":"allow"}}),
    )).await.expect("permission must not wait for child control").unwrap();
    assert_eq!(harness.state.lock().unwrap().permission_answers, 1);
    harness.state.lock().unwrap().release_control = true;
    let receipt = tokio::time::timeout(std::time::Duration::from_secs(3), control)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(receipt["disposition"], "accepted");
    assert_eq!(receipt["childAgentId"], child);
    assert_eq!(
        harness.state.lock().unwrap().child_controls,
        [("native-child".to_owned(), "  guide\n".to_owned())]
    );
    harness.execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn unsupported_rewind_preserves_the_turn_writer_and_queued_input() {
    let harness = Harness::new().await;
    harness.send().await;
    let timeline = harness.execution.timeline();
    timeline
        .reserve_input(
            &harness.id,
            "queued",
            &AgentPrompt::text("next"),
            "interrupt",
        )
        .unwrap();
    for mode in ["conversation", "files", "both"] {
        let result = request(
            &harness.execution,
            "agent.rewind.request",
            json!({
                "agentId":harness.id, "messageId":"previous", "mode":mode
            }),
        )
        .await;
        assert_eq!(result["ok"], false);
        assert_eq!(result["error"], "UnsupportedCapability");
    }
    let snapshot = harness.snapshot().await;
    let queued = timeline.has_queued_input(&harness.id).unwrap();
    let (cancelled, closed) = {
        let state = harness.state.lock().unwrap();
        (state.cancellations, state.closes)
    };
    harness.execution.shutdown().await.unwrap();
    assert_eq!(cancelled, 0, "unsupported rewind cancelled the active turn");
    assert_eq!(closed, 0, "unsupported rewind closed the native writer");
    assert!(queued, "unsupported rewind withdrew accepted queued input");
    assert_eq!(snapshot["agent"]["activeTurn"]["turnId"], "native-turn");
}

#[tokio::test]
async fn dynamic_controls_are_consistent_across_creation_get_list_and_configuration() {
    let harness = Harness::new().await;
    let first = harness.snapshot().await;
    let listed = request(&harness.execution, "agent.list.request", json!({})).await;
    let prepared = request(
        &harness.execution,
        "internal.agent.directory.prepare",
        json!({"scope":"active"}),
    )
    .await;
    let configured = request(
        &harness.execution,
        "agent.model.set.request",
        json!({
            "agentId":harness.id, "modelId":"fast"
        }),
    )
    .await;
    let changed = harness.snapshot().await;
    let changed_listed = request(&harness.execution, "agent.list.request", json!({})).await;
    let changed_prepared = request(
        &harness.execution,
        "internal.agent.directory.prepare",
        json!({"scope":"active"}),
    )
    .await;
    harness.execution.shutdown().await.unwrap();
    assert_eq!(configured["accepted"], true);
    for field in ["features", "availableModes", "capabilities"] {
        assert_eq!(
            first["agent"][field], harness.created["agent"][field],
            "get lost {field}"
        );
        assert_eq!(
            listed["entries"][0]["agent"][field], harness.created["agent"][field],
            "list lost {field}"
        );
        assert_eq!(
            prepared["entries"][0]["agent"][field], harness.created["agent"][field],
            "directory.prepare lost {field}"
        );
    }
    for snapshot in [
        &harness.created["agent"],
        &first["agent"],
        &listed["entries"][0]["agent"],
        &prepared["entries"][0]["agent"],
    ] {
        assert_eq!(snapshot["capabilities"]["supportsSteer"], true);
        assert_eq!(snapshot["capabilities"]["supportsChildGuide"], true);
    }
    assert_eq!(changed["agent"]["features"][0]["value"], true);
    for snapshot in [
        &changed["agent"],
        &changed_listed["entries"][0]["agent"],
        &changed_prepared["entries"][0]["agent"],
    ] {
        assert_eq!(snapshot["capabilities"]["supportsSteer"], false);
        assert_eq!(snapshot["capabilities"]["supportsChildGuide"], false);
    }
}

#[tokio::test]
async fn reading_live_child_history_preserves_streamed_rows_and_cursors() {
    let harness = Harness::new().await;
    harness.send().await;
    // A session-scoped request drains all queued native observations before it replies.
    request(
        &harness.execution,
        "agent.model.set.request",
        json!({"agentId":harness.id,"modelId":"fast"}),
    )
    .await;
    let scope = format!("subagent:{}:native-child", harness.id);
    let timeline = harness.execution.timeline();
    let before = timeline.read(&scope).unwrap();
    assert!(!before.1.is_empty());
    let page = request(
        &harness.execution,
        "agent.provider_subagents.timeline.get.request",
        json!({
            "parentAgentId":harness.id, "subagentId":"native-child"
        }),
    )
    .await;
    let continuation = request(
        &harness.execution,
        "agent.provider_subagents.timeline.get.request",
        json!({
            "parentAgentId":harness.id, "subagentId":"native-child", "cursor":page["endCursor"]
        }),
    )
    .await;
    let after = timeline.read(&scope).unwrap();
    let history_reads = harness.state.lock().unwrap().history_reads;
    harness.execution.shutdown().await.unwrap();
    assert_eq!(
        after, before,
        "a read replaced a live child's committed projection"
    );
    assert_eq!(
        history_reads, 0,
        "a live projection must not wait for native disk history"
    );
    assert_eq!(continuation["rows"], json!([]));
    assert_eq!(page["rows"][0]["item"]["text"], "Live child output");
}

#[tokio::test]
async fn attention_clear_accepts_the_documented_agent_id_array() {
    let harness = Harness::new().await;
    let result = harness
        .execution
        .execute(
            Operation::ClearAttention,
            json!({"agentId":[harness.id.clone()]}),
        )
        .await;
    harness.execution.shutdown().await.unwrap();
    assert!(result.is_ok(), "{result:?}");
}

#[tokio::test]
async fn command_ownership_uses_live_session_and_draft_uses_probe() {
    let harness = Harness::new().await;
    {
        let mut state = harness.state.lock().unwrap();
        state.command_ownership = CommandOwnership::Supported;
        state.command_catalog = Some(vec![
            json!({"name":"live", "description":"live", "argumentHint":"", "source":"extension"}),
        ]);
    }
    let live = request(
        &harness.execution,
        "agent.commands.list.v2.request",
        json!({"agentId":harness.id}),
    )
    .await;
    assert_eq!(live["ownershipApplicable"], true);
    assert_eq!(live["ownershipComplete"], true);
    assert_eq!(live["commands"][0]["name"], "live");
    assert_eq!(harness.state.lock().unwrap().command_probes, 0);
    harness.state.lock().unwrap().command_catalog = None;
    let unknown = request(
        &harness.execution,
        "agent.commands.list.v2.request",
        json!({"agentId":harness.id}),
    )
    .await;
    assert_eq!(unknown["ownershipApplicable"], true);
    assert_eq!(unknown["ownershipComplete"], false);
    assert!(unknown["error"].is_string());
    assert_eq!(harness.state.lock().unwrap().command_probes, 0);
    let draft = request(&harness.execution, "agent.commands.list.v2.request", json!({"agentId":"draft", "draftConfig":{"provider":"contract","cwd":harness.created["agent"]["cwd"]}})).await;
    assert_eq!(draft["ownershipApplicable"], true);
    assert_eq!(draft["ownershipComplete"], true);
    assert_eq!(draft["commands"][0]["name"], "probe");
    assert_eq!(harness.state.lock().unwrap().command_probes, 1);
    harness.execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn unsupported_command_catalog_preserves_legacy_gui_routing_without_hiding_real_errors() {
    let harness = Harness::new().await;
    harness.state.lock().unwrap().command_error = Some(AgentSessionError::Unavailable);
    let legacy = request(
        &harness.execution,
        "agent.commands.list.v2.request",
        json!({"agentId":harness.id}),
    )
    .await;
    assert_eq!(legacy["ownershipApplicable"], false);
    assert_eq!(legacy["ownershipComplete"], false);
    assert_eq!(legacy["commands"], json!([]));
    assert!(legacy["error"].is_null());
    harness.state.lock().unwrap().command_error = Some(AgentSessionError::Failed);
    let failure = harness
        .execution
        .execute(Operation::CommandsV2, json!({"agentId":harness.id}))
        .await;
    assert_eq!(failure.unwrap_err(), crate::rpc::ErrorCode::AgentIo);
    harness.execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn opening_live_child_before_first_output_does_not_read_native_history() {
    let harness = Harness::new().await;
    harness.state.lock().expect("state").child_output = ChildOutput::Deferred;
    harness.send().await;
    let page = request(
        &harness.execution,
        "agent.provider_subagents.timeline.get.request",
        json!({"parentAgentId":harness.id, "subagentId":"native-child"}),
    )
    .await;
    let history_reads = harness.state.lock().expect("state").history_reads;
    let snapshot = harness.snapshot().await;
    harness.execution.shutdown().await.expect("shutdown");
    assert_eq!(page["rows"], json!([]));
    assert_eq!(
        history_reads, 0,
        "live ownership also applies before the first event"
    );
    assert_eq!(snapshot["agent"]["activeTurn"]["turnId"], "native-turn");
}

#[tokio::test]
async fn execution_lane_releases_idle_transport_after_completion_and_skips_queued_turns() {
    let harness = Harness::new().await;
    harness.state.lock().unwrap().turn_settlement = TurnSettlement::AutoComplete;

    let sent = request(
        &harness.execution,
        "agent.message.send.request",
        json!({"agentId": harness.id, "text": "first"}),
    )
    .await;
    assert_eq!(sent["accepted"], true);
    let finished = request(
        &harness.execution,
        "agent.finish.wait.request",
        json!({"agentId": harness.id}),
    )
    .await;
    assert_eq!(finished["status"], "idle");
    assert_eq!(finished["lastMessage"], "Echo: first");
    // By the time wait returns idle, the lane has already released the idle transport.
    assert!(
        harness.state.lock().unwrap().release_at_turns.contains(&1),
        "idle release must run after turn 1 completes before committing idle"
    );

    // Start a hanging turn, queue a follow-up, then cancel with keepQueue=true.
    // The transport must stay warm across the transition from turn 2 to queued turn 3.
    let sent = request(
        &harness.execution,
        "agent.message.send.request",
        json!({"agentId": harness.id, "text": "hang", "messageId": "m-hang"}),
    )
    .await;
    assert_eq!(sent["accepted"], true);
    let queued = request(
        &harness.execution,
        "agent.message.send.request",
        json!({
            "agentId": harness.id,
            "text": "queued-followup",
            "messageId": "m-queued",
            "activeTurnBehavior": "queue"
        }),
    )
    .await;
    assert_eq!(queued["placement"], "queued");
    request(
        &harness.execution,
        "agent.cancel.request",
        json!({"agentId": harness.id, "keepQueue": true}),
    )
    .await;
    let finished = request(
        &harness.execution,
        "agent.finish.wait.request",
        json!({"agentId": harness.id}),
    )
    .await;
    assert_eq!(finished["status"], "idle");
    assert_eq!(finished["lastMessage"], "Echo: queued-followup");
    let releases = harness.state.lock().unwrap().release_at_turns.clone();
    assert!(
        !releases.contains(&2),
        "must not release between cancelled turn 2 and queued turn 3: {releases:?}"
    );
    assert!(
        releases.contains(&3),
        "must release after queued turn 3 finishes: {releases:?}"
    );
    harness.execution.shutdown().await.unwrap();
}
