use super::*;
use serde_json::json;

#[test]
fn answer_updates_replace_steps_and_wait_for_native_termination() {
    let mut projection = Projection::default();
    let mut panel = Panel::default();
    assert_eq!(
        projection
            .update(&json!({"update":{"fullyIdle":true}}), &mut panel)
            .unwrap(),
        None
    );
    for answer in ["partial", "complete"] {
        assert_eq!(projection.update(&json!({"update":{"mainTrajectoryUpdate":{"stepsUpdate":{
            "indices":[2],"steps":[{"type":"CORTEX_STEP_TYPE_PLANNER_RESPONSE","plannerResponse":{"response":answer}}]
        }}}}), &mut panel).unwrap(), None);
    }
    assert_eq!(projection.answers.len(), 1);
    assert_eq!(projection.answers[&2], "complete");
    assert_eq!(
        projection
            .update(
                &json!({"update":{"fullyIdle":true,"executorMetadata":{
        "terminationReason":"EXECUTOR_TERMINATION_REASON_NO_TOOL_CALL"}}}),
                &mut panel
            )
            .unwrap(),
        Some(SideTurnStatus::Complete)
    );
}

#[test]
fn any_native_tool_attempt_error_or_oversized_answer_fails_closed() {
    for step in [
        json!({"metadata":{"toolCall":{"name":"read_file"}}}),
        json!({"type":"CORTEX_STEP_TYPE_PLANNER_RESPONSE","plannerResponse":{"toolCalls":[{"name":"run_command"}]}}),
        json!({"type":"CORTEX_STEP_TYPE_ERROR_MESSAGE"}),
        json!({"status":"CORTEX_STEP_STATUS_ERROR"}),
        json!({"type":"CORTEX_STEP_TYPE_PLANNER_RESPONSE","plannerResponse":{"response":"x".repeat(MAX_ANSWER_BYTES + 1)}}),
    ] {
        let update = json!({"update":{"mainTrajectoryUpdate":{"stepsUpdate":{"indices":[1],"steps":[step]}}}});
        assert!(
            Projection::default()
                .update(&update, &mut Panel::default())
                .is_err()
        );
    }
    assert!(Projection::default().update(&json!({"update":{"mainTrajectoryUpdate":{"stepsUpdate":{"indices":[1,2],"steps":[{}]}}}}), &mut Panel::default()).is_err());
}
