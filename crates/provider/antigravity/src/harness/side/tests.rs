use super::*;

/// Local fake harness used by runner lifecycle tests, with no native account or model call.
pub(crate) fn connection(
    origin: String,
    transport: provider_native::acp_transport::Transport,
) -> crate::acp::side::Connection {
    crate::acp::side::Connection {
        transport,
        harness: Client {
            http: reqwest::Client::builder().no_proxy().build().unwrap(),
            origin,
            root: "b9e44267-232e-4fa5-9b98-30e152ef5acb".into(),
            initial_num_steps: None,
            _log: std::sync::Arc::new(tempfile::NamedTempFile::new().unwrap()),
        },
        model: Model("MODEL_PLACEHOLDER_M527".into()),
    }
}

#[test]
fn model_uses_exact_native_catalog_variant_and_never_guesses() {
    let catalog = json!({"response":{"models":{
        "gemini-test-low":{"model":"MODEL_PLACEHOLDER_M527"},
        "gemini-test-high":{"model":"MODEL_PLACEHOLDER_M528"},
        "orchestrator":{"model":"MODEL_PLACEHOLDER_M537"}
    }}});
    assert_eq!(
        Model::select(&catalog, "gemini-test", Some("low"))
            .unwrap()
            .0,
        "MODEL_PLACEHOLDER_M527"
    );
    assert_eq!(
        Model::select(&catalog, "gemini-test", Some("high"))
            .unwrap()
            .0,
        "MODEL_PLACEHOLDER_M528"
    );
    assert_eq!(
        Model::select(&catalog, "orchestrator", None).unwrap().0,
        "MODEL_PLACEHOLDER_M537"
    );
    assert!(Model::select(&catalog, "gemini-test", Some("max")).is_err());
    assert!(Model::select(&catalog, "orchestrator", Some("high")).is_err());
    assert!(Model::select(&json!({"response":{"models":{"base":{"model":"MODEL_PLACEHOLDER_M527","thinkingLevel":1}}}}), "base", Some("high")).is_err());
    assert!(Model::select(&catalog, "unknown", None).is_err());
    assert!(
        Model::select(
            &json!({"response":{"models":{"x":{"model":1537}}}}),
            "x",
            None
        )
        .is_err()
    );
}

#[test]
fn native_side_must_fork_only_the_owned_auxiliary_root() {
    let snapshot = json!({"trajectory":{"cascadeId":"side",
        "trajectoryType":"CORTEX_TRAJECTORY_TYPE_SIDE_QUESTION",
        "parentReferences":[{"conversationId":"root","referenceType":"CORTEX_TRAJECTORY_REFERENCE_TYPE_FORK"}]}});
    assert!(verify_side(&snapshot, "side", "root").is_ok());
    assert!(verify_side(&snapshot, "side", "main").is_err());
    assert!(verify_side(&snapshot, "side", "side").is_err());
    assert!(verify_side(&snapshot, "other", "root").is_err());
    let mut wrong = snapshot.clone();
    wrong["trajectory"]["trajectoryType"] = json!("CORTEX_TRAJECTORY_TYPE_CASCADE");
    assert!(verify_side(&wrong, "side", "root").is_err());
    let mut ambiguous = snapshot;
    ambiguous["trajectory"]["parentReferences"]
        .as_array_mut()
        .unwrap()
        .push(json!({"conversationId":"other"}));
    assert!(verify_side(&ambiguous, "side", "root").is_err());
}
