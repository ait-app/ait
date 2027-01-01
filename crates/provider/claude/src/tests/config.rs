use super::*;
use crate::config;

#[test]
fn rejects_unsupported_configuration_and_preserves_native_modes() {
    let client = ClaudeClient::new("missing-claude".into());
    assert_eq!(client.provider(), "claude");
    for mode in [
        "default",
        "plan",
        "acceptEdits",
        "auto",
        "bypassPermissions",
    ] {
        assert!(
            client
                .validate_config(&StoredAgentConfig {
                    mode_id: Some(mode.into()),
                    ..StoredAgentConfig::default()
                })
                .is_ok()
        );
    }
    for value in [
        json!({"model":""}),
        json!({"model":"bad\nmodel"}),
        json!({"thinkingOptionId":"bad"}),
        json!({"modeId":"full-access"}),
        json!({"featureValues":{"fast_mode":true}}),
        json!({"providerOptions":{"args":[]}}),
        json!({"toolPolicy":{}}),
        json!({"mcpServers":{"test":{}}}),
    ] {
        assert_eq!(
            client.validate_config(&serde_json::from_value(value).unwrap()),
            Err(AgentSessionError::Rejected)
        );
    }
    let settings = client.settings(&StoredAgentConfig::default());
    let modes = settings["availableModes"].as_array().unwrap();
    assert_eq!(modes.len(), 5);
    assert_eq!(
        modes
            .iter()
            .find(|mode| mode["isDefault"] == true)
            .and_then(|mode| mode["id"].as_str()),
        Some("auto")
    );
    assert_eq!(settings["capabilities"]["supportsStreaming"], true);
    assert_eq!(settings["capabilities"]["supportsSessionListing"], true);
    assert!(config::validate_spec(&spec(std::path::Path::new("relative"))).is_err());
}

#[test]
fn discovery_uses_cli_models_efforts_and_commands() {
    let response = json!({"models":[{"value":"default","displayName":"Default","supportedEffortLevels":["low","max"]},
        {"value":"custom","displayName":"Custom gateway"}],"commands":[{"name":"review","description":"Review"}]});
    let models = config::models(&response).unwrap();
    assert_eq!(models[0]["thinkingOptions"][1]["id"], "max");
    assert_eq!(models[0]["isDefault"], true);
    assert_eq!(models[1]["thinkingOptions"], json!([]));
    assert_eq!(config::commands(&response).unwrap()[0]["name"], "review");
    for bad in [
        json!({}),
        json!({"models":[]}),
        json!({"models":[{"value":"x"}]}),
        json!({"models":[{"value":"x","displayName":"X","supportedEffortLevels":[false]}]}),
    ] {
        assert!(config::models(&bad).is_err());
    }
    assert!(config::commands(&json!({"commands":[{}]})).is_err());
}

#[tokio::test]
async fn missing_executable_reports_safe_availability_and_diagnostic() {
    let mut client = ClaudeClient::new("/does-not-exist/claude".into());
    client.environment = serde_json::from_value(json!({
        "CLAUDE_CODE_OAUTH_TOKEN":"", "ANTHROPIC_API_KEY":"offline-fixture-key"
    }))
    .unwrap();
    assert!(!client.is_available().await.unwrap());
    assert!(client.diagnostic().await.unwrap().contains("unavailable"));
    let usage = client.usage().await.unwrap();
    assert_eq!(usage["status"], "unavailable");
    assert_eq!(usage["problem"]["kind"], "no_quota");
    assert!(!usage.to_string().contains("offline-fixture-key"));
}

#[test]
fn first_party_fast_and_thinking_capabilities_do_not_leak_to_custom_aliases() {
    for model in [
        "claude-opus-5",
        "claude-opus-4-6[1m]",
        "Opus 4.7",
        "claude-opus-4-8-20260101",
    ] {
        let config = serde_json::from_value(
            json!({"model":model,"thinkingOptionId":"off","featureValues":{"fast_mode":true}}),
        )
        .unwrap();
        let capabilities = config::Capabilities::of_model(Some(model));
        config::validate(&config, capabilities).unwrap();
        assert_eq!(
            config::features(&config, capabilities, &[])[0]["value"],
            true
        );
    }
    for model in [
        "claude-sonnet-5",
        "custom-opus",
        "gateway/claude-opus-5",
        "opus",
    ] {
        let config =
            serde_json::from_value(json!({"model":model,"featureValues":{"fast_mode":true}}))
                .unwrap();
        let capabilities = config::Capabilities::of_model(Some(model));
        assert_eq!(
            config::validate(&config, capabilities),
            Err(AgentSessionError::Rejected)
        );
        // Fast mode is withheld on these aliases, but native roles still apply to every model,
        // so the listing keeps the role selects and drops only the gated toggle.
        let features = config::features(&config, capabilities, &[]);
        assert!(!features.iter().any(|feature| feature["id"] == "fast_mode"));
        assert!(
            features
                .iter()
                .any(|feature| feature["id"] == "modelRole.subagent")
        );
    }
    let response = json!({"models":[{"value":"claude-opus-5","displayName":"Opus","supportedEffortLevels":["xhigh"]}]});
    let models = config::models(&response).unwrap();
    assert_eq!(
        models[0]["thinkingOptions"],
        json!([{"id":"off","label":"Off"},{"id":"xhigh","label":"xhigh"},{"id":"ultracode","label":"Ultra Code"}])
    );
}

#[test]
fn native_resolved_aliases_drive_discovery_validation_and_feature_controls() {
    let client = ClaudeClient::new("unused".into());
    let response = json!({"models":[{"value":"default","resolvedModel":"claude-opus-4-6","displayName":"Default","supportedEffortLevels":["high","max"]},
        {"value":"sonnet","resolvedModel":"claude-sonnet-4-6","displayName":"Sonnet","supportedEffortLevels":["high"]}]});
    client.remember_models(&response).unwrap();
    let config: StoredAgentConfig = serde_json::from_value(
        json!({"featureValues":{"fast_mode":true},"thinkingOptionId":"off"}),
    )
    .unwrap();
    client.validate_config(&config).unwrap();
    assert_eq!(client.settings(&config)["features"][0]["value"], true);
    let models = config::models(&response).unwrap();
    assert_eq!(models[0]["supportsFastMode"], true);
    assert_eq!(models[1]["supportsFastMode"], false);
    assert_eq!(models[1]["thinkingOptions"][0]["id"], "off");
    assert!(
        client
            .validate_config(&StoredAgentConfig {
                model: Some("sonnet".into()),
                ..config
            })
            .is_err()
    );
}

/// The model rows Claude Code 2.1.352 and 2.1.357 send, reduced to the fields read here.
#[test]
fn model_controls_follow_what_the_cli_reports() {
    let client = ClaudeClient::new("unused".into());
    let response = json!({"models":[
        {"value":"default","resolvedModel":"claude-opus-5-6","displayName":"Default","supportsThinkingOff":false},
        {"value":"opus","resolvedModel":"claude-opus-5-5","displayName":"Opus","supportsFastMode":true,"supportsThinkingOff":false},
        {"value":"claude-opus-5","resolvedModel":"claude-opus-5","displayName":"Opus 5","supportsFastMode":true,"supportsThinkingOff":true},
        {"value":"claude-opus-4-6","resolvedModel":"claude-opus-4-6","displayName":"Opus 4.6","supportsThinkingOff":true}]});
    client.remember_models(&response).unwrap();
    let models = config::models(&response).unwrap();

    for (index, (model, fast, off)) in [
        (None, false, false),
        (Some("opus"), true, false),
        (Some("claude-opus-5"), true, true),
        // The CLI withdrew fast mode from this model, whatever its id meant to older releases.
        (Some("claude-opus-4-6"), false, true),
        // Not in the list, so the known first-party ids decide.
        (Some("claude-opus-5-5"), true, false),
        (Some("claude-fable-5-2"), true, false),
        (Some("claude-sonnet-5-6"), false, false),
    ]
    .into_iter()
    .enumerate()
    {
        let accepts = |options: Value| {
            let mut config: StoredAgentConfig = serde_json::from_value(options).unwrap();
            config.model = model.map(str::to_owned);
            client.validate_config(&config).is_ok()
        };
        assert_eq!(
            accepts(json!({"featureValues":{"fast_mode":true}})),
            fast,
            "{model:?}"
        );
        assert_eq!(accepts(json!({"thinkingOptionId":"off"})), off, "{model:?}");
        if let Some(listed) = models.get(index) {
            assert_eq!(listed["supportsFastMode"], fast, "{model:?}");
            assert_eq!(
                listed["thinkingOptions"][0]["id"] == "off",
                off,
                "{model:?}"
            );
        }
    }
}

/// The rows Claude Code 2.1.354 sends for its 5.6 models, whose efforts start at medium.
#[test]
fn claude_5_6_models_start_at_medium_and_cannot_turn_thinking_off() {
    let efforts = ["low", "medium", "high", "xhigh", "max"];
    let response = json!({"models":[
        {"value":"default","resolvedModel":"claude-opus-5-6","displayName":"Default (recommended)",
            "supportedEffortLevels":efforts,"supportsThinkingOff":false},
        {"value":"sonnet","resolvedModel":"claude-sonnet-5-6","displayName":"Sonnet",
            "supportedEffortLevels":efforts,"supportsThinkingOff":false}]});

    for mut model in config::models(&response).unwrap() {
        assert!(config::has_efforts(&model));
        assert_eq!(model["thinkingOptions"][0]["id"], "low");

        config::set_default_effort(&mut model, &json!({"applied":{"effort":"medium"}}));
        assert_eq!(model["defaultThinkingOptionId"], "medium");
        // An effort the model does not list, or none at all, changes nothing.
        for settings in [
            json!({"applied":{"effort":"extreme"}}),
            json!({"applied":{"effort":null}}),
            json!({}),
        ] {
            config::set_default_effort(&mut model, &settings);
            assert_eq!(model["defaultThinkingOptionId"], "medium");
        }
    }
}
