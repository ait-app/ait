use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};

use model::storage::daemon_config::DaemonConfigStore;
use serde_json::json;

use super::*;

#[test]
fn provider_launch_commands_are_live_and_round_trip_without_shell_expansion() {
    let root = tempfile::tempdir().unwrap();
    let config_file = root.path().join("config.json");
    let store = FileDaemonConfigStore::with_defaults(config_file.clone());
    let reader = store.clone();
    let command = || reader.provider_launch_command("native").unwrap();
    let patch =
        |value: Value| store.patch(&json!({"providers":{"native":{"launchCommand":value}}}));
    assert!(command().is_empty());
    store
        .patch(&json!({"providers":{"native":{"enabled":true}}}))
        .unwrap();
    patch(json!("dsh")).unwrap();
    assert_eq!(command(), ["dsh"]);
    patch(json!("npx @deepseek-ai/dsh")).unwrap();
    assert_eq!(command(), ["npx", "@deepseek-ai/dsh"]);
    assert!(reader.provider_launch_command("other").unwrap().is_empty());
    assert_eq!(
        FileDaemonConfigStore::with_defaults(config_file)
            .provider_launch_command("native")
            .unwrap(),
        command()
    );
    patch(json!(r#""my program" 'a b' $USER ; echo"#)).unwrap();
    assert_eq!(command(), ["my program", "a b", "$USER", ";", "echo"]);
    for invalid in [
        json!(false),
        json!(null),
        json!("''"),
        json!("npx 'unfinished"),
        json!("dsh\nother"),
        json!("dsh\0"),
        json!("./dsh"),
        json!("../bin/dsh"),
        json!("x".repeat(4097)),
    ] {
        assert_eq!(patch(invalid), Err(DaemonConfigStoreError::Invalid));
        assert_eq!(command()[0], "my program");
    }
    let reset = patch(json!("")).unwrap();
    assert!(command().is_empty());
    assert_eq!(reset["providers"]["native"]["enabled"], true);
}

#[test]
fn worktree_subcommand_persists_and_reloads_without_replacing_other_settings() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("config.json");
    let store = store(&root);
    let mut expected = store.get().unwrap();
    expected["gitWorktreeSubcommand"] = json!("cow");
    assert_eq!(
        store
            .patch(&json!({"gitWorktreeSubcommand":"cow"}))
            .unwrap(),
        expected
    );
    let reopened = FileDaemonConfigStore::with_defaults(path.clone());
    assert_eq!(reopened.get().unwrap(), expected);

    expected["gitWorktreeSubcommand"] = json!("worktree");
    fs::write(&path, expected.to_string()).unwrap();
    let reload = reopened.reload().unwrap();
    assert_eq!(reload.applied_paths, ["daemon.gitWorktreeSubcommand"]);
    assert!(reload.restart_required_paths.is_empty());
    assert_eq!(reopened.get().unwrap(), expected);

    expected["gitWorktreeSubcommand"] = json!("--help");
    fs::write(path, expected.to_string()).unwrap();
    assert_eq!(reopened.reload(), Err(DaemonConfigStoreError::Invalid));
    assert_eq!(reopened.get().unwrap()["gitWorktreeSubcommand"], "worktree");
}

#[test]
fn new_daemon_enables_injection_and_preserves_explicit_opt_out() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("config.json");
    let store = FileDaemonConfigStore::with_defaults(path.clone());
    assert_eq!(store.get().unwrap()["mcp"]["injectIntoAgents"], true);
    store
        .patch(&json!({"mcp":{"injectIntoAgents":false}}))
        .unwrap();
    let reopened = FileDaemonConfigStore::with_defaults(path);
    assert_eq!(reopened.get().unwrap()["mcp"]["injectIntoAgents"], false);
}

#[test]
fn accept_peers_defaults_off_and_must_be_boolean() {
    let fresh = tempfile::tempdir().unwrap();
    let defaults = FileDaemonConfigStore::with_defaults(fresh.path().join("config.json"));
    assert_eq!(defaults.get().unwrap()["mcp"]["acceptPeers"], false);

    let root = tempfile::tempdir().unwrap();
    let older = store(&root);
    let file = root.path().join("config.json");
    assert!(older.get().unwrap()["mcp"].get("acceptPeers").is_none());
    older.patch(&json!({"autoArchiveAfterMerge":true})).unwrap();
    let written: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert!(
        written["mcp"].get("acceptPeers").is_none(),
        "an unrelated write does not add the key"
    );

    let before = older.get().unwrap();
    let original = fs::read(&file).unwrap();
    for invalid in [json!("yes"), json!(1), json!(null)] {
        assert_eq!(
            older.patch(&json!({"mcp":{"acceptPeers":invalid}})),
            Err(DaemonConfigStoreError::Invalid),
            "{invalid}"
        );
        assert_eq!(older.get().unwrap(), before);
        assert_eq!(fs::read(&file).unwrap(), original);
    }
    let mut invalid = before.clone();
    invalid["mcp"]["acceptPeers"] = json!("yes");
    fs::write(&file, invalid.to_string()).unwrap();
    assert_eq!(older.reload(), Err(DaemonConfigStoreError::Invalid));
    assert_eq!(older.get().unwrap(), before);

    let accepted = older.patch(&json!({"mcp":{"acceptPeers":true}})).unwrap();
    assert_eq!(accepted["mcp"]["acceptPeers"], true);
    assert_eq!(
        accepted["mcp"]["injectIntoAgents"], false,
        "merged, not replaced"
    );
}

#[test]
fn provider_model_presets_reject_invalid_direct_patches_without_touching_current_config() {
    let root = tempfile::tempdir().unwrap();
    let store = store(&root);
    let before = store
        .patch(&json!({"providers":{"codex":{"modelPresets":[{"name":"Stable","model":"model"}]}}}))
        .unwrap();
    let file = root.path().join("config.json");
    let original = fs::read(&file).unwrap();
    for presets in [
        json!({"wrong":"shape"}),
        json!([{"name":"MissingModel"}]),
        json!([{"name":"Duplicate","model":"one"},{"name":"Duplicate","model":"two"}]),
        json!([{"name":"NullRole","model":"model","featureValues":{"modelRole.task":null}}]),
        json!([{"name":"BadRole","model":"model","featureValues":{"modelRole.":"unset"}}]),
    ] {
        let result = store.patch(&json!({"providers":{"codex":{"modelPresets":presets}}}));
        assert_eq!(result, Err(DaemonConfigStoreError::Invalid));
        assert_eq!(store.get().unwrap(), before);
        assert_eq!(fs::read(&file).unwrap(), original);
    }
}

#[test]
fn provider_model_presets_preserve_dynamic_role_snapshots_after_direct_patch_and_reopen() {
    let root = tempfile::tempdir().unwrap();
    let store = store(&root);
    let roles: Map<String, Value> = (0..128)
        .map(|index| {
            (
                format!("modelRole.{index:03}{}", "r".repeat(125)),
                json!(if index % 2 == 0 { "native" } else { "unset" }),
            )
        })
        .collect();
    let preset = json!({
        "name":"Dynamic","model":json!(["provider", "model".repeat(100)]).to_string(),
        "thinkingOptionId":"high","featureValues":roles,
    });

    store
        .patch(&json!({"providers":{"codex":{"modelPresets":[preset.clone()]}}}))
        .unwrap();

    let reopened = FileDaemonConfigStore::with_defaults(root.path().join("config.json"));
    let config = reopened.get().unwrap();
    assert_eq!(
        config["providers"]["codex"]["modelPresets"],
        json!([preset])
    );
    assert_eq!(config["providers"]["codex"]["enabled"], true);
}

#[test]
fn invalid_known_fields_do_not_change_the_persisted_config() {
    let root = tempfile::tempdir().unwrap();
    let store = store(&root);
    let before = store.patch(&json!({})).unwrap();
    let original = fs::read(root.path().join("config.json")).unwrap();
    for patch in [
        json!({"mcp":{"injectIntoAgents":1}}),
        json!({"browserTools":{"enabled":"yes"}}),
        json!({"providers":{"":{}}}),
        json!({"providers":{"codex":false}}),
        json!({"metadataGeneration":{"providers":[{"provider":""}]}}),
        json!({"appendSystemPrompt":false}),
        json!({"gitWorktreeSubcommand":"cow add"}),
        json!({"relay":{"enabled":1}}),
    ] {
        assert!(
            matches!(store.patch(&patch), Err(DaemonConfigStoreError::Invalid)),
            "{patch}"
        );
        assert_eq!(store.get().unwrap(), before);
        assert_eq!(fs::read(root.path().join("config.json")).unwrap(), original);
    }
    let mut no_optional_mcp = before.clone();
    no_optional_mcp["mcp"]
        .as_object_mut()
        .unwrap()
        .remove("enabled");
    validate_config(&no_optional_mcp).unwrap();
    for (key, value) in [
        (
            "git",
            json!({"maxProcessesPerSecond":0,"maxProcessConcurrency":1}),
        ),
        ("catalogRefreshTimeoutMs", json!(0)),
    ] {
        let mut invalid = before.clone();
        invalid[key] = value;
        fs::write(root.path().join("config.json"), invalid.to_string()).unwrap();
        assert!(matches!(
            store.reload(),
            Err(DaemonConfigStoreError::Invalid)
        ));
        assert_eq!(store.get().unwrap(), before);
    }
    fs::write(root.path().join("config.json"), "[]").unwrap();
    assert!(matches!(
        store.reload(),
        Err(DaemonConfigStoreError::Invalid)
    ));
    assert_eq!(store.get().unwrap(), before);
}

fn store(directory: &tempfile::TempDir) -> FileDaemonConfigStore {
    FileDaemonConfigStore::new(
        directory.path().join("config.json"),
        json!({
            "relay":{"enabled":false},
            "mcp":{"enabled":true,"injectIntoAgents":false},
            "browserTools":{"enabled":false},
            "providers":{"codex":{"enabled":true}},
            "metadataGeneration":{"providers":[{"provider":"codex"}]},
            "autoArchiveAfterMerge":false,
            "enableTerminalAgentHooks":false,
            "appendSystemPrompt":""
        }),
    )
}

#[test]
fn initializes_and_atomically_patches_supported_fields() {
    let directory = tempfile::tempdir().unwrap();
    let store = store(&directory);
    assert!(!directory.path().join("config.json").exists());
    assert_eq!(store.get().unwrap()["relay"]["enabled"], false);
    let next = store
        .patch(&json!({
            "relay":{"enabled":true},
            "providers":{"codex":{"enabled":false,"future":1}},
            "unknown":{"ignored":true}
        }))
        .unwrap();
    assert_eq!(next["relay"]["enabled"], true);
    assert_eq!(next["providers"]["codex"]["enabled"], false);
    assert_eq!(next["providers"]["codex"]["future"], 1);
    assert!(next.get("unknown").is_none());
    let persisted: Value =
        serde_json::from_slice(&fs::read(directory.path().join("config.json")).unwrap()).unwrap();
    assert_eq!(persisted, next);
}

#[test]
fn background_agent_notifications_are_optional_patchable_and_boolean() {
    let directory = tempfile::tempdir().unwrap();
    let store = store(&directory);
    assert!(
        store
            .get()
            .unwrap()
            .get("backgroundAgentNotifications")
            .is_none(),
        "a file written before the setting existed stays valid"
    );
    let next = store
        .patch(&json!({"backgroundAgentNotifications":false}))
        .unwrap();
    assert_eq!(next["backgroundAgentNotifications"], false);
    assert_eq!(
        store.patch(&json!({"backgroundAgentNotifications":"off"})),
        Err(DaemonConfigStoreError::Invalid)
    );
    assert_eq!(store.get().unwrap(), next);

    let mut edited = next;
    edited["backgroundAgentNotifications"] = json!(true);
    fs::write(
        directory.path().join("config.json"),
        serde_json::to_vec_pretty(&edited).unwrap(),
    )
    .unwrap();
    assert_eq!(
        store.reload().unwrap().applied_paths,
        ["daemon.backgroundAgentNotifications"]
    );
}

#[test]
fn prompt_suggestions_are_optional_patchable_and_boolean() {
    let directory = tempfile::tempdir().unwrap();
    let store = store(&directory);
    assert!(
        store.get().unwrap().get("promptSuggestions").is_none(),
        "a file written before the setting existed stays valid"
    );
    let next = store.patch(&json!({"promptSuggestions":false})).unwrap();
    assert_eq!(next["promptSuggestions"], false);
    assert_eq!(
        store.patch(&json!({"promptSuggestions":"off"})),
        Err(DaemonConfigStoreError::Invalid)
    );
    assert_eq!(store.get().unwrap(), next);

    let mut edited = next;
    edited["promptSuggestions"] = json!(true);
    fs::write(
        directory.path().join("config.json"),
        serde_json::to_vec_pretty(&edited).unwrap(),
    )
    .unwrap();
    assert_eq!(
        store.reload().unwrap().applied_paths,
        ["daemon.promptSuggestions"]
    );

    let per_provider = store
        .patch(&json!({"providers":{"codex":{"promptSuggestions":false}}}))
        .unwrap();
    assert_eq!(
        per_provider["providers"]["codex"]["promptSuggestions"],
        false
    );
    assert_eq!(
        store.patch(&json!({"providers":{"codex":{"promptSuggestions":"off"}}})),
        Err(DaemonConfigStoreError::Invalid)
    );
}

#[test]
fn provider_removal_updates_overrides_and_metadata_candidates() {
    let directory = tempfile::tempdir().unwrap();
    let store = store(&directory);
    let next = store.patch(&json!({"removeProviders":["codex"]})).unwrap();
    assert!(next["providers"].as_object().unwrap().is_empty());
    assert!(
        next["metadataGeneration"]["providers"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn reload_classifies_live_and_restart_paths() {
    let directory = tempfile::tempdir().unwrap();
    let store = store(&directory);
    store.get().unwrap();
    fs::write(
        directory.path().join("config.json"),
        serde_json::to_vec_pretty(&json!({
            "relay":{"enabled":true},
            "mcp":{"enabled":true,"injectIntoAgents":false},
            "browserTools":{"enabled":false},
            "providers":{"codex":{"enabled":true}},
            "metadataGeneration":{"providers":[{"provider":"codex"}]},
            "autoArchiveAfterMerge":false,
            "enableTerminalAgentHooks":false,
            "appendSystemPrompt":"",
            "plugins":{"local":{"source":"directory"}},
            "futureRoot":true
        }))
        .unwrap(),
    )
    .unwrap();
    let reloaded = store.reload().unwrap();
    assert_eq!(reloaded.applied_paths, ["daemon.relay.enabled"]);
    assert_eq!(reloaded.restart_required_paths, ["futureRoot", "plugins"]);
    assert!(reloaded.override_controlled_paths.is_empty());
}

#[test]
fn invalid_or_symlink_documents_are_rejected_without_replacing_current() {
    let directory = tempfile::tempdir().unwrap();
    let config_store = store(&directory);
    let current = config_store.get().unwrap();
    fs::write(directory.path().join("config.json"), b"not-json").unwrap();
    assert_eq!(config_store.reload(), Err(DaemonConfigStoreError::Invalid));
    assert_eq!(config_store.get().unwrap(), current);

    #[cfg(unix)]
    {
        let other = directory.path().join("other.json");
        fs::write(&other, b"{}").unwrap();
        fs::remove_file(directory.path().join("config.json")).unwrap();
        std::os::unix::fs::symlink(other, directory.path().join("config.json")).unwrap();
        let fresh = store(&directory);
        assert_eq!(fresh.get(), Err(DaemonConfigStoreError::Io));
    }
}

#[test]
fn a_document_beyond_the_read_limit_is_refused_instead_of_persisted() {
    let directory = tempfile::tempdir().unwrap();
    let config_store = store(&directory);
    config_store.get().unwrap();
    let oversized = "x".repeat(4 * 1024 * 1024 + 1);
    assert!(matches!(
        config_store.patch(&json!({"appendSystemPrompt": oversized})),
        Err(DaemonConfigStoreError::Invalid)
    ));
    // The persisted configuration stays within the limit the read path enforces.
    let reopened = store(&directory);
    assert_eq!(reopened.get().unwrap()["appendSystemPrompt"], "");
}

#[test]
fn concurrent_reload_never_installs_a_config_older_than_a_completed_patch() {
    let directory = tempfile::tempdir().unwrap();
    let store = store(&directory);
    store.get().unwrap();
    let patching = AtomicBool::new(true);
    let stale_reads = std::thread::scope(|scope| {
        scope.spawn(|| {
            while patching.load(Ordering::Relaxed) {
                store.reload().unwrap();
            }
        });
        let stale_reads = (0..200)
            .filter(|revision| {
                let prompt = format!("revision-{revision}");
                store.patch(&json!({"appendSystemPrompt": prompt})).unwrap();
                store.get().unwrap()["appendSystemPrompt"] != prompt
            })
            .count();
        patching.store(false, Ordering::Relaxed);
        stale_reads
    });
    assert_eq!(stale_reads, 0);
}

#[test]
fn github_preferences_are_validated_and_persisted() {
    let root = tempfile::tempdir().unwrap();
    let options = json!({"github":{"prFollow":"autofix","maxAttempts":2,"templates":{"ci":"Check {logTail}"}}});
    store(&root).patch(&options).unwrap();
    let reopened = store(&root);
    assert_eq!(reopened.get().unwrap()["github"], options["github"]);
    for invalid in [
        json!({"prFollow":"push"}),
        json!({"maxAttempts":0}),
        json!({"templates":{"ci":9}}),
    ] {
        assert!(reopened.patch(&json!({"github":invalid})).is_err());
        assert_eq!(reopened.get().unwrap()["github"], options["github"]);
    }
}
