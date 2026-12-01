use super::*;
use serde_json::Value;

#[test]
fn late_native_metadata_yields_ordered_handoffs_once_without_counting_usage() {
    let mut observer = Observation::default();
    let mut snapshot = json!({"trajectory":{"cascadeId":"conversation","trajectoryId":"trajectory",
        "steps":[
            {"metadata":{"executionId":"planning","generatorModel":"MODEL_PLANNER","createdAt":"2026-12-01T00:00:01Z"}},
            {"metadata":{"executionId":"working","generatorModel":"MODEL_WORKER","createdAt":"2026-12-01T00:00:02Z"}},
            {"metadata":{"executionId":"returning","generatorModel":"MODEL_PLANNER","createdAt":"2026-12-01T00:00:03Z"}}]}});
    observer.update(&snapshot);
    assert_eq!(observer.handoffs(), Vec::<NativeItem>::new());
    snapshot["trajectory"]["executorMetadatas"] = json!([{ "executionId":"planning",
        "cascadeConfig":{"plannerConfig":{"planModel":"MODEL_PLANNER",
            "planExecuteConfig":{"executionModel":"MODEL_WORKER"}}}}]);
    observer.update(&snapshot);
    let events = observer.handoffs();
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].item["metadata"]["role"], "executor");
    assert_eq!(events[0].timestamp, "2026-12-01T00:00:02Z");
    assert_eq!(events[1].item["metadata"]["role"], "planner");
    assert_eq!(
        events[1].item["metadata"]["orchestrationExecutionId"],
        "returning"
    );
    assert_eq!(observer.handoffs(), Vec::<NativeItem>::new());
    observer.update(&snapshot);
    assert_eq!(observer.handoffs(), Vec::<NativeItem>::new());
}

#[test]
fn late_earlier_step_sets_the_execution_boundary_and_token_updates_do_not_repeat_handoffs() {
    let mut observer = Observation::default();
    let mut snapshot = json!({"trajectory":{"cascadeId":"conversation","trajectoryId":"trajectory",
        "steps":[
            {"metadata":{"executionId":"planning","generatorModel":"MODEL_PLANNER","createdAt":"2026-12-01T00:00:01Z"}},
            {},
            {"metadata":{"executionId":"working","generatorModel":"MODEL_WORKER","createdAt":"2026-12-01T00:00:03Z"}}]}});
    observer.update(&snapshot);
    assert_eq!(observer.handoffs(), Vec::new());
    snapshot["trajectory"]["steps"][1] = json!({"metadata":{"executionId":"working",
        "generatorModel":"MODEL_WORKER","createdAt":"2026-12-01T00:00:02Z"}});
    snapshot["trajectory"]["executorMetadatas"] = json!([{"executionId":"planning",
        "cascadeConfig":{"plannerConfig":{"planModel":"MODEL_PLANNER",
            "planExecuteConfig":{"executionModel":"MODEL_WORKER"}}}}]);
    observer.update(&snapshot);
    let handoffs = observer.handoffs();
    assert_eq!(handoffs.len(), 1);
    assert_eq!(handoffs[0].item["metadata"]["orchestrationStepIndex"], 1);
    assert_eq!(handoffs[0].timestamp, "2026-12-01T00:00:02Z");

    for text in ["partial", "partial response", "complete response"] {
        snapshot["trajectory"]["steps"][2]["plannerResponse"] = json!({"response":text});
        assert!(observer.update(&snapshot).is_none());
        assert_eq!(observer.handoffs(), Vec::new());
    }
    assert_eq!(observer.handoffs.len(), 1);
}

#[test]
fn late_configuration_invalidates_cached_roles_of_subsequent_executions() {
    let mut observer = Observation::default();
    let mut snapshot = json!({"trajectory":{"cascadeId":"conversation","trajectoryId":"trajectory",
        "steps":[
            {"metadata":{"executionId":"planning","generatorModel":"MODEL_PLANNER","createdAt":"2026-12-01T00:00:01Z"}},
            {"metadata":{"executionId":"working","generatorModel":"MODEL_WORKER","createdAt":"2026-12-01T00:00:02Z"}},
            {"metadata":{"executionId":"returning","generatorModel":"MODEL_PLANNER","createdAt":"2026-12-01T00:00:03Z"}}],
        "executorMetadatas":[{"executionId":"planning","cascadeConfig":{"plannerConfig":{
            "planModel":"MODEL_PLANNER","planExecuteConfig":{"executionModel":"MODEL_WORKER"}}}}]}});
    observer.update(&snapshot);
    assert_eq!(observer.handoffs().len(), 2);
    snapshot["trajectory"]["executorMetadatas"][0]["cascadeConfig"]["plannerConfig"] = json!({
        "planModel":"MODEL_PLANNER","planExecuteConfig":{"executionModel":"MODEL_CHANGED"}});
    let unknown = observer.update(&snapshot).unwrap();
    assert_eq!(unknown["execution"]["role"], Value::Null);
    assert_eq!(observer.handoffs(), Vec::new());
    assert!(
        observer
            .executions
            .values()
            .all(|execution| execution.role.is_none())
    );
    assert_eq!(observer.handoffs.len(), 2);
}
