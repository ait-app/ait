use super::*;
use serde_json::json;

fn preset() -> ProviderPreset {
    ProviderPreset {
        name: "Team".to_owned(),
        model: "model".to_owned(),
        thinking_option_id: None,
        feature_values: BTreeMap::new(),
    }
}

#[test]
fn native_routes_and_dynamic_role_ids_fit_the_existing_adapter_bounds() {
    let mut value = preset();
    value.model = json!(["p".repeat(1024), "m".repeat(1024)]).to_string();
    value.feature_values = (0..128)
        .map(|index| {
            (
                format!("modelRole.{index:03}{}", "r".repeat(125)),
                json!("unset"),
            )
        })
        .collect();

    assert!(value.validate().is_ok());

    value
        .feature_values
        .insert("modelRole.extra".to_owned(), json!("native"));
    assert_eq!(value.validate(), Err(PresetViolation::TooManyFeatures));
}

#[test]
fn invalid_roles_null_features_and_excessive_data_are_rejected() {
    for key in ["modelRole.", "modelRole.task\n", "1feature"] {
        let mut value = preset();
        value.feature_values.insert(key.to_owned(), json!("native"));
        assert_eq!(
            value.validate(),
            Err(PresetViolation::FeatureKey(key.to_owned())),
            "{key:?}"
        );
    }
    for (assignment, violation) in [
        (
            Value::Null,
            PresetViolation::NullFeature("modelRole.task".to_owned()),
        ),
        (
            json!("x".repeat(MAX_PRESET_BYTES)),
            PresetViolation::FeatureBudget,
        ),
    ] {
        let mut value = preset();
        value
            .feature_values
            .insert("modelRole.task".to_owned(), assignment);
        assert_eq!(value.validate(), Err(violation));
    }
}

#[test]
fn explicit_unassignment_and_inheritance_remain_distinct_values() {
    let mut value = preset();
    value.feature_values = BTreeMap::from([
        ("modelRole.task".to_owned(), json!("unset")),
        ("modelRole.advisor".to_owned(), json!("native")),
    ]);

    let reopened: ProviderPreset =
        serde_json::from_value(serde_json::to_value(&value).unwrap()).unwrap();

    assert!(reopened.validate().is_ok());
    assert_eq!(reopened, value);
}

#[test]
fn fallback_chains_accept_native_and_bounded_selector_arrays_only() {
    let mut value = preset();
    value.feature_values = BTreeMap::from([
        (
            "modelFallback.default".to_owned(),
            json!(["openai/gpt-5:high", "anthropic/*"]),
        ),
        ("modelFallback.smol".to_owned(), json!("native")),
        ("modelFallback.custom".to_owned(), json!([])),
    ]);
    assert!(value.validate().is_ok());

    for invalid in [
        json!("openai/gpt-5"),
        json!([""]),
        json!(["bad\nselector"]),
        json!([123]),
        json!(
            (0..33)
                .map(|index| format!("p/m{index}"))
                .collect::<Vec<_>>()
        ),
    ] {
        let mut rejected = preset();
        rejected
            .feature_values
            .insert("modelFallback.default".to_owned(), invalid);
        assert_eq!(
            rejected.validate(),
            Err(PresetViolation::FallbackChain(
                "modelFallback.default".to_owned()
            ))
        );
    }
}

#[test]
fn stored_lists_reject_duplicate_names_and_too_many_presets() {
    assert!(validate_presets(&[]).is_ok());
    assert_eq!(
        validate_presets(&[preset(), preset()]),
        Err(PresetViolation::Duplicate("Team".to_owned()))
    );
    let values: Vec<_> = (0..=MAX_PRESETS)
        .map(|index| ProviderPreset {
            name: format!("Team{index}"),
            ..preset()
        })
        .collect();
    assert_eq!(
        validate_presets(&values),
        Err(PresetViolation::TooManyPresets)
    );
}

#[test]
fn violations_keep_their_client_readable_messages() {
    assert_eq!(
        PresetViolation::Duplicate("Team".to_owned()).to_string(),
        "Preset \"Team\" is defined twice"
    );
    assert_eq!(
        PresetViolation::FallbackChain("modelFallback.default".to_owned()).to_string(),
        "Preset fallback chain \"modelFallback.default\" must be \"native\" or up to 32 model selectors"
    );
}
