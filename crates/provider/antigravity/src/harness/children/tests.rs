use super::*;

const ROOT: &str = "00000000-0000-4000-8000-000000000001";
const CHILD: &str = "00000000-0000-4000-8000-000000000002";
const TIME: &str = "2026-12-01T00:00:00Z";

fn child() -> NativeSubagent {
    descriptor(
        CHILD,
        Parent {
            id: ROOT,
            root: ROOT,
            cwd: "/workspace",
        },
        "test",
        &json!({"metadata":{
        "parentConversationId":ROOT,"rootConversationId":ROOT,"createdAt":TIME}}),
    )
    .unwrap()
}

#[test]
fn shell_and_unstructured_text_do_not_create_children() {
    assert_eq!(
        discover(
            &json!({"trajectory":{"steps":[{"type":"CORTEX_STEP_TYPE_RUN_COMMAND",
        "output":format!("agy -p child {CHILD}")}]}})
        ),
        Vec::<(String, String)>::new()
    );
    let value = json!({"trajectory":{"steps":[{"invokeSubagent":{"subagents":[{"role":"first"},{"role":"second"}],
        "results":[{"conversationId":CHILD},{"conversationId":ROOT}]}}]}});
    assert_eq!(
        discover(&value),
        vec![
            (CHILD.into(), "first".into()),
            (ROOT.into(), "second".into())
        ]
    );
}

#[test]
fn descriptor_requires_both_native_parent_and_root() {
    assert_eq!(child().parent_id, ROOT);
    for metadata in [
        json!({}),
        json!({"parentConversationId":CHILD,"rootConversationId":ROOT}),
        json!({"parentConversationId":ROOT,"rootConversationId":CHILD}),
    ] {
        assert!(
            descriptor(
                CHILD,
                Parent {
                    id: ROOT,
                    root: ROOT,
                    cwd: "/workspace"
                },
                "test",
                &json!({"metadata":metadata})
            )
            .is_err()
        );
    }
}

#[test]
fn child_history_is_independent_deduplicated_and_not_completed_by_spawn() {
    let mut projection = Projection::default();
    projection.insert(child());
    let value = json!({"update":{"mainTrajectoryUpdate":{"stepsUpdate":{"indices":[0],"steps":[{
        "type":"CORTEX_STEP_TYPE_PLANNER_RESPONSE","status":"CORTEX_STEP_STATUS_DONE",
        "metadata":{"createdAt":TIME,"executionId":"execution"},"plannerResponse":{"response":"hello"}
    }]}}}});
    let events = projection.update(CHILD, &value);
    assert!(
        matches!(&events[0], SubagentEvent::Timeline{id,entry} if id==CHILD && entry.item["text"]=="hello")
    );
    assert_eq!(
        projection.update(CHILD, &value),
        Vec::<SubagentEvent>::new()
    );
    assert_eq!(
        projection.update(
            CHILD,
            &json!({"update":{"status":"CASCADE_RUN_STATUS_IDLE","fullyIdle":true}})
        ),
        Vec::<SubagentEvent>::new()
    );
    let events = projection.update(CHILD,&json!({"update":{"fullyIdle":true,"executorMetadata":{"terminationReason":"EXECUTOR_TERMINATION_REASON_NO_TOOL_CALL"}}}));
    assert!(
        matches!(&events[0],SubagentEvent::Upsert(child) if child.descriptor["status"]=="completed")
    );
}

#[test]
fn broken_observation_does_not_invent_terminal_state() {
    let mut projection = Projection::default();
    projection.insert(child());
    let events = projection.disconnect(CHILD);
    assert!(
        matches!(&events[0],SubagentEvent::Upsert(child) if child.descriptor["status"]=="running" && child.descriptor["observationState"]=="unknown")
    );
}

#[test]
fn completed_native_tool_snapshot_survives_late_subscription_and_stale_stream_updates() {
    let mut projection = Projection::default();
    projection.insert(child());
    let completed = json!({
        "type":"CORTEX_STEP_TYPE_VIEW_FILE","status":"CORTEX_STEP_STATUS_DONE",
        "metadata":{"createdAt":TIME,"executionId":"child-execution", "toolCall":{
            "id":"native-read","name":"read_file","argumentsJson":"{\"path\":\"marker.txt\"}"
        }}
    });
    let events = projection.update(CHILD, &json!({"trajectory":{"steps":[completed.clone()]}}));
    assert_eq!(events.len(), 1);
    assert!(matches!(&events[0], SubagentEvent::Timeline { id, entry }
        if id == CHILD && entry.item["name"] == "read_file"
            && entry.item["status"] == "completed" && entry.item["callId"] == "native-read"));
    for status in ["CORTEX_STEP_STATUS_RUNNING", "CORTEX_STEP_STATUS_DONE"] {
        let mut queued = completed.clone();
        queued["status"] = json!(status);
        queued["type"] = json!("CORTEX_STEP_TYPE_GENERIC");
        assert_eq!(
            projection.update(
                CHILD,
                &json!({"update":{"mainTrajectoryUpdate":{
                    "stepsUpdate":{"indices":[0],"steps":[queued]}
                }}})
            ),
            Vec::<SubagentEvent>::new()
        );
    }
    assert_eq!(
        projection.calls(CHILD),
        BTreeSet::from(["native-read".into()])
    );
    let terminal = projection.update(
        CHILD,
        &json!({"update":{"fullyIdle":true,
        "executorMetadata":{"terminationReason":"EXECUTOR_TERMINATION_REASON_NO_TOOL_CALL"}}}),
    );
    assert!(
        matches!(&terminal[0], SubagentEvent::Upsert(child) if child.descriptor["status"]=="completed")
    );
}
