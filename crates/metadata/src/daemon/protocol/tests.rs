use serde_json::json;

use super::*;

#[test]
fn full_configuration_rejects_empty_identifiers_and_zero_limits() {
    for (field, value) in [
        (
            "git",
            json!({"maxProcessesPerSecond":0,"maxProcessConcurrency":1}),
        ),
        (
            "git",
            json!({"maxProcessesPerSecond":1,"maxProcessConcurrency":0}),
        ),
        ("catalogRefreshTimeoutMs", json!(0)),
        ("providers", json!({"":{}})),
        (
            "providers",
            json!({"codex":{"additionalModels":[{"id":"","label":"Model"}]}}),
        ),
        (
            "providers",
            json!({"codex":{"additionalModels":[{"id":"custom","label":""}]}}),
        ),
        ("metadataGeneration", json!({"providers":[{"provider":""}]})),
        (
            "metadataGeneration",
            json!({"providers":[{"provider":"codex","model":""}]}),
        ),
        (
            "metadataGeneration",
            json!({"providers":[{"provider":"codex","thinkingOptionId":""}]}),
        ),
    ] {
        let mut config = serde_json::to_value(DaemonConfig::default()).unwrap();
        config[field] = value;
        let parsed: DaemonConfig = serde_json::from_value(config.clone()).unwrap();
        assert!(parsed.validate().is_err(), "{config}");
    }
    let mut config = serde_json::to_value(DaemonConfig::default()).unwrap();
    config["providers"] = json!({"codex":{"additionalModels":[{"id":"custom","label":"Model"}]}});
    config["metadataGeneration"] =
        json!({"providers":[{"provider":"codex","model":"custom","thinkingOptionId":"high"}]});
    serde_json::from_value::<DaemonConfig>(config)
        .unwrap()
        .validate()
        .unwrap();
}

#[test]
fn partial_configuration_validates_nested_values_without_requiring_a_full_document() {
    for invalid in [
        json!({"relay":[]}),
        json!({"mcp":false}),
        json!({"browserTools":"yes"}),
        json!({"relay":{"enabled":1}}),
        json!({"mcp":{"injectIntoAgents":"yes"}}),
        json!({"browserTools":{"enabled":[]}}),
        json!({"metadataGeneration":{"providers":{}}}),
        json!({"metadataGeneration":{"providers":[false]}}),
        json!({"metadataGeneration":{"providers":[{"provider":""}]}}),
        json!({"providers":{"codex":[]}}),
        json!({"providers":{"codex":{"enabled":1}}}),
        json!({"providers":{"codex":{"additionalModels":{}}}}),
        json!({"providers":{"codex":{"additionalModels":[false]}}}),
        json!({"providers":{"codex":{"additionalModels":[{"id":"custom"}]}}}),
        json!({"providers":{"codex":{"additionalModels":[{"id":"","label":"Model"}]}}}),
        json!({"providers":{"omp":{"shownModels":"magpie/deepseek/deepseek-flash"}}}),
        json!({"providers":{"omp":{"shownModels":[""]}}}),
        json!({"providers":{"omp":{"shownModels":[1]}}}),
        json!({"removeProviders":[""]}),
    ] {
        let patch: DaemonConfigPatch = serde_json::from_value(invalid.clone()).unwrap();
        assert!(patch.validate().is_err(), "{invalid}");
    }
    for valid in [
        json!({}),
        json!({"relay":{},"mcp":{},"browserTools":{}}),
        json!({"metadataGeneration":{"providers":[{"provider":"codex"}]}}),
        json!({"providers":{"codex":{"additionalModels":[{"id":"custom","label":"Model","future":true}]}}}),
        json!({"removeProviders":["codex"]}),
        json!({"providers":{"omp":{"shownModels":[]}}}),
        json!({"providers":{"omp":{"shownModels":["magpie/deepseek/deepseek-flash"]}}}),
    ] {
        serde_json::from_value::<DaemonConfigPatch>(valid.clone())
            .unwrap()
            .validate()
            .unwrap();
    }
}

#[test]
fn status_and_pairing_shapes_match_paseo_payload_fields() {
    let status = DaemonStatus {
        server_id: "srv-1".to_owned(),
        version: Some("1.2.3".to_owned()),
        pid: 42,
        node_path: "/bin/server".to_owned(),
        started_at: None,
        listen: Some("127.0.0.1:6767".to_owned()),
        relay: None,
        providers: vec![ProviderAvailability {
            provider: "codex".to_owned(),
            available: false,
            error: Some("missing".to_owned()),
        }],
    };
    assert_eq!(
        serde_json::to_value(status).unwrap(),
        json!({
            "serverId":"srv-1", "version":"1.2.3", "pid":42,
            "nodePath":"/bin/server", "startedAt":null,
            "listen":"127.0.0.1:6767", "relay":null,
            "providers":[{"provider":"codex","available":false,"error":"missing"}]
        })
    );
}

#[test]
fn config_defaults_and_passthrough_match_paseo_mutable_shape() {
    let config = DaemonConfig::default();
    config.validate().unwrap();
    let value = serde_json::to_value(&config).unwrap();
    assert_eq!(value["relay"]["enabled"], false);
    assert_eq!(value["mcp"]["enabled"], true);
    assert_eq!(value["mcp"]["injectIntoAgents"], true);
    assert_eq!(value["browserTools"]["enabled"], false);
    assert_eq!(value["metadataGeneration"]["providers"], json!([]));

    let parsed: DaemonConfig = serde_json::from_value(json!({
        "relay":{"enabled":false,"future":1},
        "mcp":{"injectIntoAgents":false},
        "browserTools":{"enabled":false},
        "providers":{},
        "metadataGeneration":{"providers":[]},
        "autoArchiveAfterMerge":false,
        "enableTerminalAgentHooks":false,
        "appendSystemPrompt":"",
        "futureRoot":true
    }))
    .unwrap();
    assert_eq!(parsed.relay.unwrap().extra["future"], 1);
    assert_eq!(parsed.git_worktree_subcommand.as_str(), "worktree");
    assert_eq!(parsed.extra["futureRoot"], true);
}

#[test]
fn worktree_subcommand_accepts_one_name_in_snapshots_and_patches() {
    let mut config = serde_json::to_value(DaemonConfig::default()).unwrap();
    assert_eq!(config["gitWorktreeSubcommand"], "worktree");
    let patch = json!({"gitWorktreeSubcommand":"cow"});
    let parsed: DaemonConfigPatch = serde_json::from_value(patch.clone()).unwrap();
    assert_eq!(serde_json::to_value(parsed).unwrap(), patch);
    config["gitWorktreeSubcommand"] = json!("git cow");
    assert!(serde_json::from_value::<DaemonConfig>(config).is_err());
    for invalid in [json!("--help"), json!(null)] {
        let patch = json!({"gitWorktreeSubcommand": invalid});
        assert!(serde_json::from_value::<DaemonConfigPatch>(patch).is_err());
    }
}

#[test]
fn background_agent_notifications_default_on_and_must_be_boolean() {
    let defaults = serde_json::to_value(DaemonConfig::default()).unwrap();
    assert_eq!(defaults["backgroundAgentNotifications"], true);

    let mut older = defaults.clone();
    older
        .as_object_mut()
        .unwrap()
        .remove("backgroundAgentNotifications");
    let parsed: DaemonConfig = serde_json::from_value(older).unwrap();
    assert_eq!(
        serde_json::to_value(&parsed).unwrap(),
        defaults,
        "a configuration without the key reports the setting as on"
    );
    let mut invalid = defaults;
    invalid["backgroundAgentNotifications"] = json!("off");
    assert!(serde_json::from_value::<DaemonConfig>(invalid).is_err());

    let patch = json!({"backgroundAgentNotifications":false});
    let parsed: DaemonConfigPatch = serde_json::from_value(patch.clone()).unwrap();
    parsed.validate().unwrap();
    assert_eq!(serde_json::to_value(&parsed).unwrap(), patch);
    assert!(
        serde_json::from_value::<DaemonConfigPatch>(json!({"backgroundAgentNotifications":1}))
            .is_err()
    );
}

#[test]
fn prompt_suggestions_default_on_and_must_be_boolean() {
    let defaults = serde_json::to_value(DaemonConfig::default()).unwrap();
    assert_eq!(defaults["promptSuggestions"], true);

    let mut older = defaults.clone();
    older.as_object_mut().unwrap().remove("promptSuggestions");
    let parsed: DaemonConfig = serde_json::from_value(older).unwrap();
    assert_eq!(
        serde_json::to_value(&parsed).unwrap(),
        defaults,
        "a configuration without the key reports the setting as on"
    );
    let mut invalid = defaults;
    invalid["promptSuggestions"] = json!("off");
    assert!(serde_json::from_value::<DaemonConfig>(invalid).is_err());

    let patch = json!({"promptSuggestions":false});
    let parsed: DaemonConfigPatch = serde_json::from_value(patch.clone()).unwrap();
    parsed.validate().unwrap();
    assert_eq!(serde_json::to_value(&parsed).unwrap(), patch);
    assert!(serde_json::from_value::<DaemonConfigPatch>(json!({"promptSuggestions":1})).is_err());

    let provider_patch = json!({"providers":{"codex":{"promptSuggestions":false}}});
    let parsed: DaemonConfigPatch = serde_json::from_value(provider_patch).unwrap();
    parsed.validate().unwrap();
    let invalid_provider: DaemonConfigPatch =
        serde_json::from_value(json!({"providers":{"codex":{"promptSuggestions":"off"}}})).unwrap();
    assert!(invalid_provider.validate().is_err());
}

#[test]
fn accept_peers_defaults_off_and_must_be_boolean() {
    let defaults = serde_json::to_value(DaemonConfig::default()).unwrap();
    assert_eq!(defaults["mcp"]["acceptPeers"], false);

    let mut older = defaults.clone();
    older["mcp"].as_object_mut().unwrap().remove("acceptPeers");
    let parsed: DaemonConfig = serde_json::from_value(older.clone()).unwrap();
    parsed.validate().unwrap();
    assert_eq!(
        serde_json::to_value(&parsed).unwrap(),
        older,
        "a configuration without the key is returned without it"
    );
    let mut invalid = defaults;
    invalid["mcp"]["acceptPeers"] = json!("yes");
    assert!(serde_json::from_value::<DaemonConfig>(invalid).is_err());

    for value in [json!("yes"), json!(1), json!(null)] {
        let patch: DaemonConfigPatch =
            serde_json::from_value(json!({"mcp":{"acceptPeers":value}})).unwrap();
        assert!(patch.validate().is_err(), "{value}");
    }
    serde_json::from_value::<DaemonConfigPatch>(json!({"mcp":{"acceptPeers":true}}))
        .unwrap()
        .validate()
        .unwrap();
}

#[test]
fn patch_accepts_unknown_fields_but_rejects_invalid_known_shapes() {
    let patch: DaemonConfigPatch = serde_json::from_value(json!({
        "relay":{"enabled":true},
        "providers":{"codex":{"enabled":false}},
        "futureRoot":{"value":1}
    }))
    .unwrap();
    patch.validate().unwrap();
    assert!(patch.extra.contains_key("futureRoot"));

    let invalid: DaemonConfigPatch = serde_json::from_value(json!({"providers":{"":{}}})).unwrap();
    assert!(invalid.validate().is_err());
    let invalid: DaemonConfigPatch =
        serde_json::from_value(json!({"metadataGeneration":[]})).unwrap();
    assert!(invalid.validate().is_err());
}

#[test]
fn update_reload_and_lifecycle_results_use_canonical_payloads() {
    assert_eq!(
        serde_json::to_value(ConfigReloadResult {
            applied_paths: vec!["daemon.browserTools.enabled".to_owned()],
            restart_required_paths: Vec::new(),
            override_controlled_paths: Vec::new(),
        })
        .unwrap()["appliedPaths"],
        json!(["daemon.browserTools.enabled"])
    );
    assert_eq!(
        serde_json::to_value(DaemonUpdateResult {
            success: false,
            error: Some("unsupported".to_owned()),
            previous_version: Some("0.0.6".to_owned()),
            new_version: None,
        })
        .unwrap(),
        json!({
            "success":false, "error":"unsupported",
            "previousVersion":"0.0.6", "newVersion":null
        })
    );
    assert_eq!(
        serde_json::to_value(LifecycleResult {
            status: "restart_requested".to_owned(),
            reason: Some("settings_changed".to_owned()),
        })
        .unwrap(),
        json!({"status":"restart_requested","reason":"settings_changed"})
    );
}
