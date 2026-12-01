//! Sanitized native field shapes; no prompts, reasoning, account data, or usage fixtures.

use super::*;

const PLANNER: &str = "MODEL_PLACEHOLDER_M537";
const EXECUTOR: &str = "MODEL_PLACEHOLDER_M669";

fn pair(planner: &str) -> Value {
    json!({"planModel":planner,"modelName":"gemini-pro-orchestrator-neon",
        "planExecuteConfig":{"executionModel":EXECUTOR}})
}

fn step(execution: &str, model: Option<&str>) -> Value {
    let mut metadata = json!({"executionId":execution});
    if let Some(model) = model {
        metadata["generatorModel"] = json!(model);
    }
    json!({"type":"CORTEX_STEP_TYPE_PLANNER_RESPONSE",
        "status":"CORTEX_STEP_STATUS_GENERATING","metadata":metadata})
}

fn generation(execution: &str, index: u64, model: &str) -> Value {
    let (name, label) = if model == EXECUTOR {
        (
            "gemini-flash-worker-agy",
            "Gemini 4 Hydrogen (Orchestrator)",
        )
    } else {
        ("gemini-pro-orchestrator-neon", "Orchestrator (Neon)")
    };
    json!({"executionId":execution,"stepIndices":[index],"chatModel":{
        "model":model,"responseModel":name,"modelDisplayName":label}})
}

fn update(kind: &str, index: u64, value: Value) -> Value {
    let key = match kind {
        "steps" => "stepsUpdate",
        "generatorMetadatas" => "generatorMetadatasUpdate",
        "executorMetadatas" => "executorMetadatasUpdate",
        _ => panic!("unknown fixture kind"),
    };
    let mut change = json!({"indices":[index],"totalLength":index + 1});
    change[kind] = Value::Array(vec![value]);
    let mut update = json!({"conversationId":"root","trajectoryId":"trajectory",
        "mainTrajectoryUpdate":{}});
    update["mainTrajectoryUpdate"][key] = change;
    json!({"update":update})
}

fn configured() -> Observation {
    let mut observation = Observation::default();
    observation.update(&update("steps", 1, step("planner-run", Some(PLANNER))));
    let mut metadata = generation("planner-run", 1, PLANNER);
    metadata["plannerConfig"] = pair(PLANNER);
    observation.update(&update("generatorMetadatas", 0, metadata));
    observation
}

#[test]
fn native_step_is_observed_before_late_generator_names_and_configuration() {
    let mut observation = Observation::default();
    let generating = update("steps", 1, step("planner-run", Some(PLANNER)));
    let early = observation
        .update(&generating)
        .expect("native model observed");
    assert_eq!(early["execution"]["model"], json!({"id":PLANNER}));
    assert_eq!(early["execution"]["role"], Value::Null);
    assert!(early.get("configuration").is_none());
    assert!(
        chrono::DateTime::parse_from_rfc3339(
            early["execution"]["observedAt"]
                .as_str()
                .expect("timestamp")
        )
        .is_ok()
    );

    let mut metadata = generation("planner-run", 1, PLANNER);
    metadata["plannerConfig"] = pair(PLANNER);
    metadata["chatModel"]["systemPrompt"] = json!("must never be retained");
    let named = observation
        .update(&update("generatorMetadatas", 0, metadata))
        .expect("late metadata enriches the same execution");
    assert_eq!(named["execution"]["role"], "planner");
    assert_eq!(named["execution"]["model"]["label"], "Orchestrator (Neon)");
    assert_eq!(named["configuration"]["executor"], json!({"id":EXECUTOR}));
    assert_eq!(named["configuration"]["access"], "readonly");
    assert!(!format!("{observation:?}").contains("must never be retained"));
    assert!(observation.update(&generating).is_none());
}

#[test]
fn worker_plan_model_replacement_and_planner_response_type_do_not_change_roles() {
    let mut observation = configured();
    let executing = observation
        .update(&update("steps", 2, step("worker-run", Some(EXECUTOR))))
        .expect("worker execution begins");
    assert_eq!(executing["execution"]["role"], "executor");

    let mut metadata = generation("worker-run", 2, EXECUTOR);
    metadata["plannerConfig"] = pair(EXECUTOR);
    let named = observation
        .update(&update("generatorMetadatas", 1, metadata))
        .expect("worker model name arrives");
    assert_eq!(named["execution"]["role"], "executor");
    assert_eq!(
        named["configuration"]["planner"]["id"],
        "gemini-pro-orchestrator-neon"
    );
    assert_eq!(
        named["configuration"]["executor"]["id"],
        "gemini-flash-worker-agy"
    );
    assert_eq!(named["execution"]["id"], "worker-run");

    let replacement =
        json!({"executionId":"worker-run","cascadeConfig":{"plannerConfig":pair(EXECUTOR)}});
    assert!(
        observation
            .update(&update("executorMetadatas", 1, replacement))
            .is_none()
    );
}

#[test]
fn late_metadata_cannot_roll_back_or_rename_a_later_execution() {
    let mut observation = configured();
    observation.update(&update("steps", 2, step("worker-run", Some(EXECUTOR))));
    observation.update(&update(
        "generatorMetadatas",
        1,
        generation("worker-run", 2, EXECUTOR),
    ));
    assert!(
        observation
            .update(&update(
                "generatorMetadatas",
                0,
                generation("planner-run", 1, PLANNER)
            ))
            .is_none()
    );
    assert!(
        observation
            .update(&update(
                "generatorMetadatas",
                2,
                generation("wrong-run", 2, PLANNER)
            ))
            .is_none()
    );
    assert_eq!(
        observation.published.as_ref().expect("state")["execution"]["role"],
        "executor"
    );
}

#[test]
fn future_generator_metadata_waits_for_the_corresponding_step() {
    let mut observation = configured();
    assert!(
        observation
            .update(&update(
                "generatorMetadatas",
                2,
                generation("worker-run", 8, EXECUTOR)
            ))
            .is_none()
    );
    let current = observation
        .update(&update("steps", 8, step("worker-run", Some(EXECUTOR))))
        .expect("future evidence becomes aligned");
    assert_eq!(
        current["execution"]["model"]["id"],
        "gemini-flash-worker-agy"
    );
    assert_eq!(current["execution"]["role"], "executor");
}

#[test]
fn a_known_native_model_keeps_its_verified_name_while_the_next_step_is_generating() {
    let mut observation = configured();
    assert!(
        observation
            .update(&update("steps", 2, step("planner-run", Some(PLANNER))))
            .is_none()
    );
    assert_eq!(
        observation.published.as_ref().expect("state")["execution"]["model"]["label"],
        "Orchestrator (Neon)"
    );
}

#[test]
fn a_new_execution_without_a_generator_model_does_not_reuse_the_previous_model() {
    let mut observation = configured();
    let waiting = observation
        .update(&update("steps", 2, step("worker-run", None)))
        .expect("execution identity changed");
    assert_eq!(waiting["execution"]["state"], "unknown");
    assert_eq!(waiting["execution"]["role"], Value::Null);
    assert!(waiting["execution"].get("model").is_none());
}

#[test]
fn conflicting_actual_model_sources_fail_closed() {
    let mut observation = configured();
    let unknown = observation
        .update(&update(
            "generatorMetadatas",
            0,
            generation("planner-run", 1, EXECUTOR),
        ))
        .expect("contradictory native facts invalidate the model");
    assert_eq!(unknown["execution"]["state"], "unknown");
    assert!(unknown["execution"].get("model").is_none());
}

#[test]
fn contradictory_step_revisions_do_not_change_a_verified_step_identity() {
    let mut observation = configured();
    let unknown = observation
        .update(&update("steps", 1, step("planner-run", Some(EXECUTOR))))
        .expect("contradictory step metadata invalidates current facts");
    assert_eq!(unknown["execution"]["state"], "unknown");
    assert!(unknown["execution"].get("model").is_none());
    assert!(
        observation
            .update(&update("steps", 1, step("planner-run", Some(PLANNER))))
            .is_none()
    );
}

#[test]
fn explicit_plain_model_configuration_does_not_inherit_an_old_role_pair() {
    let mut observation = configured();
    observation.update(&update("steps", 2, step("plain-run", Some("MODEL_PLAIN"))));
    let ordinary = json!({"executionId":"plain-run","cascadeConfig":{"plannerConfig":{
        "planModel":"MODEL_PLAIN","modelName":"plain-model"}}});
    let current = observation
        .update(&update("executorMetadatas", 2, ordinary))
        .expect("ordinary execution clears obsolete configuration");
    assert!(current.get("configuration").is_none());
    assert_eq!(current["execution"]["role"], Value::Null);
}

#[test]
fn unknown_requires_fresh_current_evidence_and_is_idempotent() {
    let mut observation = configured();
    observation.update(&update("steps", 2, step("worker-run", Some(EXECUTOR))));
    let unknown = observation.unknown().expect("observation lost");
    assert_eq!(unknown["execution"]["state"], "unknown");
    assert!(unknown["execution"].get("model").is_none());
    assert!(unknown.get("configuration").is_some());
    assert!(observation.unknown().is_none());
    assert!(
        observation
            .update(&json!({"update":{"fullyIdle":true}}))
            .is_none()
    );
    assert!(
        observation
            .update(&update("steps", 1, step("planner-run", Some(PLANNER))))
            .is_none()
    );
    let restored = observation
        .update(&update("steps", 2, step("worker-run", Some(EXECUTOR))))
        .expect("fresh current evidence restores observation");
    assert_eq!(restored["execution"]["role"], "executor");
}

#[test]
fn snapshot_restores_original_pair_and_does_not_double_publish() {
    let mut original = generation("planner-run", 0, PLANNER);
    original["plannerConfig"] = pair(PLANNER);
    let snapshot = json!({"trajectory":{"cascadeId":"root","trajectoryId":"trajectory",
        "steps":[step("planner-run", Some(PLANNER)),step("worker-run", Some(EXECUTOR))],
        "generatorMetadata":[original,generation("worker-run", 1, EXECUTOR)],
        "executorMetadatas":[{"executionId":"worker-run","cascadeConfig":{"plannerConfig":pair(EXECUTOR)}}]}});
    let mut observation = Observation::default();
    let restored = observation.update(&snapshot).expect("snapshot observed");
    assert_eq!(restored["execution"]["role"], "executor");
    assert_eq!(
        restored["execution"]["model"]["id"],
        "gemini-flash-worker-agy"
    );
    assert!(observation.update(&snapshot).is_none());
}

#[test]
fn unrelated_conversations_cannot_modify_observation() {
    let mut observation = configured();
    let mut foreign = update("steps", 2, step("foreign-run", Some(EXECUTOR)));
    foreign["update"]["conversationId"] = json!("different-root");
    assert!(observation.update(&foreign).is_none());
    assert_eq!(observation.steps.len(), 1);
}

#[test]
fn a_new_trajectory_discards_old_configuration_and_execution() {
    let mut observation = configured();
    let changed = observation
        .update(&json!({"update":{"conversationId":"root","trajectoryId":"replacement"}}))
        .expect("old trajectory invalidated");
    assert_eq!(changed["execution"]["state"], "unknown");
    assert!(changed.get("configuration").is_none());
    assert!(observation.steps.is_empty());
}

#[test]
fn equal_models_do_not_establish_a_role_pair() {
    let mut observation = Observation::default();
    observation.update(&update("steps", 1, step("worker-run", Some(EXECUTOR))));
    let mut metadata = generation("worker-run", 1, EXECUTOR);
    metadata["plannerConfig"] = pair(EXECUTOR);
    let current = observation
        .update(&update("generatorMetadatas", 0, metadata))
        .expect("actual model named");
    assert_eq!(current["execution"]["role"], Value::Null);
    assert!(current.get("configuration").is_none());
}

#[test]
fn malformed_indices_and_unspecified_models_are_not_model_facts() {
    let mut observation = Observation::default();
    let mut malformed = update("steps", 1, step("planner-run", Some(PLANNER)));
    malformed["update"]["mainTrajectoryUpdate"]["stepsUpdate"]["indices"] = json!([1, 2]);
    assert!(observation.update(&malformed).is_none());
    let unknown = observation
        .update(&update(
            "steps",
            1,
            step("planner-run", Some("MODEL_UNSPECIFIED")),
        ))
        .expect("execution identity is still available");
    assert_eq!(unknown["execution"]["state"], "unknown");
    assert_eq!(model_key(&json!(1537)), Some("1537".to_owned()));
    for invalid in [
        Value::Null,
        json!(true),
        json!(0),
        json!(-1),
        json!([]),
        json!({}),
        json!(""),
    ] {
        assert_eq!(model_key(&invalid), None);
    }
}

#[test]
fn recorded_native_handoff_and_return_keep_configuration_and_execution_separate() {
    let snapshot: Value = serde_json::from_str(include_str!(
        "../../tests/fixtures/orchestration-native.json"
    ))
    .unwrap();
    let mut observation = Observation::default();
    let facts = observation.update(&snapshot).unwrap();
    assert_eq!(facts["execution"]["role"], "planner");
    assert_eq!(
        facts["configuration"]["planner"]["id"],
        "gemini-pro-orchestrator-neon"
    );
    assert_eq!(
        facts["configuration"]["executor"]["id"],
        "gemini-flash-worker-agy"
    );
    let handoffs = observation.handoffs();
    assert_eq!(handoffs.len(), 2);
    assert_eq!(handoffs[0].item["metadata"]["role"], "executor");
    assert_eq!(handoffs[1].item["metadata"]["role"], "planner");
    assert!(observation.update(&snapshot).is_none());
    assert_eq!(observation.handoffs(), Vec::new());
}

#[test]
fn step_budget_exhaustion_preserves_configuration_but_never_restores_current_facts() {
    let mut observation = configured();
    let configuration = observation.published.as_ref().unwrap()["configuration"].clone();
    for index in 0..MAX_STEPS {
        observation.update(&update("steps", index, step("planner-run", Some(PLANNER))));
    }
    assert_eq!(u64::try_from(observation.steps.len()).unwrap(), MAX_STEPS);
    assert_eq!(observation.availability, Availability::Observing);

    let unknown = observation
        .update(&update(
            "steps",
            MAX_STEPS,
            step("worker-run", Some(EXECUTOR)),
        ))
        .unwrap();
    assert_eq!(unknown["execution"]["id"], "planner-run");
    assert_eq!(unknown["execution"]["state"], "unknown");
    assert_eq!(unknown["execution"]["role"], Value::Null);
    assert!(unknown["execution"].get("model").is_none());
    assert_eq!(unknown["configuration"], configuration);
    assert_eq!(observation.availability, Availability::Exhausted);
    assert!(observation.steps.len() <= 1);
    assert!(observation.generations.is_empty());
    assert!(observation.pairs.is_empty());
    assert!(observation.executions.is_empty());
    assert_eq!(observation.handoffs(), Vec::new());
    assert!(observation.unknown().is_none());
    assert!(
        observation
            .update(&update("steps", 1, step("planner-run", Some(PLANNER))))
            .is_none()
    );
    assert!(
        observation
            .update(&json!({"update":{"conversationId":"root","trajectoryId":"new"}}))
            .is_none()
    );
    assert!(
        Observation::default()
            .update(&update("steps", 1, step("planner-run", Some(PLANNER))))
            .is_some()
    );
}

#[test]
fn future_generations_and_executor_only_records_share_finite_budgets() {
    let mut future = configured();
    assert!(
        future
            .update(&update(
                "generatorMetadatas",
                1,
                generation("future", MAX_STEPS - 1, EXECUTOR)
            ))
            .is_none()
    );
    let unknown = future
        .update(&update(
            "generatorMetadatas",
            2,
            generation("future", MAX_STEPS, EXECUTOR),
        ))
        .unwrap();
    assert_eq!(unknown["execution"]["state"], "unknown");
    assert!(future.generations.is_empty());

    let mut executions = configured();
    for index in 1..MAX_EXECUTIONS {
        assert!(
            executions
                .update(&json!({"update":{"executorMetadata":{
            "executionId":format!("execution-{index}"),
            "cascadeConfig":{"plannerConfig":pair(PLANNER)}}}}))
                .is_none()
        );
    }
    assert_eq!(executions.executions.len(), MAX_EXECUTIONS);
    let unknown = executions
        .update(&json!({"update":{"executorMetadata":{
        "executionId":"overflow","cascadeConfig":{"plannerConfig":pair(PLANNER)}}}}))
        .unwrap();
    assert_eq!(unknown["execution"]["state"], "unknown");
    assert!(executions.executions.is_empty());
    assert_eq!(executions.handoffs(), Vec::new());
}

#[test]
fn oversized_retained_metadata_stops_observation_without_retaining_its_payload() {
    let oversized = "x".repeat(MAX_FIELD_BYTES + 1);
    for location in [
        "executionId",
        "responseModel",
        "modelDisplayName",
        "model",
        "modelName",
    ] {
        let mut observation = configured();
        let mut metadata = generation("planner-run", 1, PLANNER);
        if location == "executionId" {
            metadata[location] = json!(oversized);
        } else if location == "modelName" {
            metadata["plannerConfig"] = pair(PLANNER);
            metadata["plannerConfig"][location] = json!(oversized);
        } else {
            metadata["chatModel"][location] = json!(oversized);
        }
        let unknown = observation
            .update(&update("generatorMetadatas", 0, metadata))
            .unwrap();
        assert_eq!(unknown["execution"]["state"], "unknown");
        assert_eq!(observation.availability, Availability::Exhausted);
        assert!(!format!("{observation:?}").contains(&oversized));
    }
}

#[test]
fn oversized_initial_snapshot_publishes_only_unknown_and_ignores_later_updates() {
    let mut observation = Observation::default();
    let steps = (0..=MAX_STEPS)
        .map(|_| step("planner-run", Some(PLANNER)))
        .collect::<Vec<_>>();
    let unknown = observation
        .update(&json!({"trajectory":{
        "cascadeId":"root","trajectoryId":"trajectory","steps":steps}}))
        .unwrap();
    assert_eq!(unknown["execution"]["id"], "planner-run");
    assert_eq!(unknown["execution"]["state"], "unknown");
    assert!(unknown.get("configuration").is_none());
    assert_eq!(observation.handoffs(), Vec::new());
    assert!(
        observation
            .update(&update("steps", 0, step("planner-run", Some(PLANNER))))
            .is_none()
    );
}
