use super::*;

#[test]
fn agent_prompt_steers_unless_the_caller_chooses_otherwise() {
    let defaulted = prompt_arguments(json!({"agentId":"a","prompt":"hi"}), Some("caller")).unwrap();
    assert_eq!(
        defaulted,
        json!({"agentId":"a","text":"hi","activeTurnBehavior":"steer","waiterAgentId":"caller"})
    );
    for behavior in ["interrupt", "queue", "steer"] {
        let chosen = prompt_arguments(
            json!({"agentId":"a","prompt":"hi","activeTurnBehavior":behavior}),
            None,
        )
        .unwrap();
        assert_eq!(chosen["activeTurnBehavior"], behavior);
        assert!(chosen.get("waiterAgentId").is_none());
    }
}

#[test]
fn metadata_update_preserves_the_complete_configuration_receipt() {
    let configuration = json!({"agentId":"child","accepted":true,"error":null,
        "notice":{"type":"warning","message":"Configuration applies next turn"},
        "appliesTo":"next_turn","configuredModeId":"auto","nativeModeId":"read-only",
        "futureNativeReceipt":{"revision":7}});
    for metadata in [
        json!({"agent":{"id":"child","title":"Updated"}}),
        json!({"accepted":false,"error":"Metadata was rejected"}),
    ] {
        let mut expected = metadata.clone();
        expected["configuration"] = configuration.clone();
        let combined = with_configuration(Ok(metadata.clone()), configuration.clone());
        assert_eq!(combined, expected);
        assert_eq!(queries::failed(&combined), queries::failed(&metadata));
    }
}

#[test]
fn failed_metadata_update_retains_the_successful_configuration_receipt() {
    let configuration = json!({"agentId":"child","accepted":true,"error":null,
        "appliesTo":"next_turn","configuredModeId":"auto","nativeModeId":null});
    for (metadata, error) in [
        (Err(ErrorCode::AgentIo), ErrorCode::AgentIo),
        (Ok(Value::Null), ErrorCode::InvalidMessage),
    ] {
        let combined = with_configuration(metadata, configuration.clone());
        assert_eq!(combined["configuration"], configuration);
        assert_eq!(combined["accepted"], false);
        assert_eq!(combined["error"], error.message());
        assert!(queries::failed(&combined));
        let envelope = crate::mcp::tool_result(Ok(combined.clone()));
        assert_eq!(envelope["isError"], true);
        assert_eq!(envelope["structuredContent"], combined);
        let text: Value =
            serde_json::from_str(envelope["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(text, combined);
    }
}

#[test]
fn usage_query_inherits_caller_directory_and_only_reuses_its_own_account() {
    let caller = json!({"id":"canonical-agent","provider":"codex","cwd":"/repo"});
    for (arguments, expected) in [
        (
            json!({"provider":"codex","model":"vendor/exact-model"}),
            json!({"providerId":"codex","model":"vendor/exact-model", "cwd":"/repo",
                "agentId":"canonical-agent"}),
        ),
        (
            json!({"provider":"codex","cwd":"/repo"}),
            json!({"providerId":"codex","cwd":"/repo","agentId":"canonical-agent"}),
        ),
        (
            json!({"provider":"claude","model":"model"}),
            json!({"providerId":"claude","model":"model","cwd":"/repo"}),
        ),
        (
            json!({"provider":"codex","cwd":"/other"}),
            json!({"providerId":"codex","cwd":"/other"}),
        ),
    ] {
        assert_eq!(
            queries::usage_arguments(arguments, Some(&caller)).unwrap(),
            expected
        );
    }
}

#[test]
fn discovery_inherits_the_caller_directory_only_when_none_is_given() {
    let caller = json!({"id":"canonical-agent","provider":"codex","cwd":"/repo"});
    for (caller, arguments, expected) in [
        (
            Some(&caller),
            json!({"provider":"codex"}),
            json!({"provider":"codex","cwd":"/repo"}),
        ),
        (
            Some(&caller),
            json!({"provider":"codex","cwd":"/other"}),
            json!({"provider":"codex","cwd":"/other"}),
        ),
        (
            None,
            json!({"provider":"codex"}),
            json!({"provider":"codex"}),
        ),
        (
            Some(&json!({"id":"detached"})),
            json!({"provider":"codex"}),
            json!({"provider":"codex"}),
        ),
        (Some(&caller), Value::Null, Value::Null),
    ] {
        let mut arguments = arguments;
        queries::inherit_directory(&mut arguments, caller);
        assert_eq!(arguments, expected);
    }
}

#[test]
fn usage_query_preserves_runtime_default_and_explicit_host_directory() {
    for arguments in [
        json!({"provider":"codex"}),
        json!({"provider":"codex","cwd":"/repo"}),
    ] {
        let mut expected = arguments.clone();
        expected.as_object_mut().unwrap().remove("provider");
        expected["providerId"] = json!("codex");
        assert_eq!(queries::usage_arguments(arguments, None).unwrap(), expected);
    }
    assert_eq!(
        queries::usage_arguments(Value::Null, None),
        Err(ErrorCode::InvalidMessage)
    );
}

#[test]
fn creation_preserves_workspace_intent_and_rejects_conflicting_modes() {
    let caller = json!({"cwd":"/repo","workspaceId":"ws"});
    let params =
        creation::workspace(json!({"isolation":"local","title":"Task"}), Some(&caller)).unwrap();
    assert_eq!(
        params,
        json!({"source":{"kind":"directory","path":"/repo"},"title":"Task"})
    );
    for (mode, extra, expected) in [
        (
            "branch-off",
            json!({"branchName":"task"}),
            json!({"branchName":"task","action":"branch-off"}),
        ),
        (
            "checkout-branch",
            json!({"branch":"existing"}),
            json!({"refName":"existing","action":"checkout"}),
        ),
        (
            "checkout-pr",
            json!({"prNumber":12,"forge":"github"}),
            json!({"checkoutSource":{"kind":"change_request","forge":"github","number":12},"action":"checkout"}),
        ),
    ] {
        let mut input =
            json!({"isolation":"worktree","path":"/repo","mode":mode,"projectId":"project"});
        input
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let value = creation::workspace(input, None).unwrap();
        serde_json::from_value::<domain::workspace::protocol::directory::WorkspaceCreateSource>(
            value["source"].clone(),
        )
        .unwrap();
        for (key, expected) in expected.as_object().unwrap() {
            assert_eq!(&value["source"][key], expected);
        }
        assert_eq!(value["source"]["projectId"], "project");
    }
    for input in [
        json!({"isolation":"local"}),
        json!({"isolation":"local","path":"/repo","branch":"bad"}),
        json!({"isolation":"worktree","mode":"checkout-branch"}),
        json!({"isolation":"worktree","mode":"checkout-pr","branch":"bad","prNumber":12}),
    ] {
        assert!(creation::workspace(input, None).is_err());
    }
}

#[test]
fn a_selected_project_supplies_the_worktree_source_instead_of_the_caller_directory() {
    let caller = json!({"cwd":"/other-repo","workspaceId":"ws"});
    for isolation in ["worktree", "sandboxed-worktree"] {
        let selected = creation::workspace(
            json!({"isolation":isolation,"projectId":"project"}),
            Some(&caller),
        )
        .unwrap();
        assert!(selected["source"].get("cwd").is_none(), "{isolation}");
        assert_eq!(selected["source"]["projectId"], "project");

        let explicit = creation::workspace(
            json!({"isolation":isolation,"projectId":"project","path":"/repo"}),
            Some(&caller),
        )
        .unwrap();
        assert_eq!(explicit["source"]["cwd"], "/repo");

        let inherited = creation::workspace(json!({"isolation":isolation}), Some(&caller)).unwrap();
        assert_eq!(inherited["source"]["cwd"], "/other-repo");
    }
    let local = creation::workspace(
        json!({"isolation":"local","projectId":"project"}),
        Some(&caller),
    )
    .unwrap();
    assert_eq!(
        local["source"],
        json!({"kind":"directory","path":"/other-repo","projectId":"project"})
    );
}

#[test]
fn sandboxed_worktree_reuses_worktree_arguments_and_records_confinement() {
    let value = creation::workspace(
        json!({"isolation":"sandboxed-worktree","path":"/repo","mode":"checkout-branch",
            "branch":"existing","worktreeSlug":"task","projectId":"project"}),
        None,
    )
    .unwrap();

    let source = serde_json::from_value::<
        domain::workspace::protocol::directory::WorkspaceCreateSource,
    >(value["source"].clone())
    .unwrap();
    let domain::workspace::protocol::directory::WorkspaceCreateSource::Worktree(worktree) = source
    else {
        panic!("sandboxed isolation must create a worktree source");
    };
    assert_eq!(
        worktree.sandbox,
        Some(domain::workspace::sandbox::WorkspaceSandbox::WorktreeWrites)
    );
    assert_eq!(worktree.ref_name.as_deref(), Some("existing"));
    assert_eq!(worktree.worktree_slug.as_deref(), Some("task"));
    assert_eq!(worktree.project_id.as_deref(), Some("project"));
    assert_eq!(value["source"]["sandbox"], "worktree_writes");
}

#[test]
fn readonly_uses_the_existing_directory_and_records_read_only_confinement() {
    let caller = json!({"cwd":"/caller"});
    let value = creation::workspace(
        json!({"isolation":"readonly","projectId":"project","title":"Review"}),
        Some(&caller),
    )
    .unwrap();

    assert_eq!(
        value["source"],
        json!({"kind":"directory","path":"/caller","projectId":"project","sandbox":"read_only"})
    );
    let source = serde_json::from_value::<
        domain::workspace::protocol::directory::WorkspaceCreateSource,
    >(value["source"].clone())
    .unwrap();
    assert!(matches!(
        source,
        domain::workspace::protocol::directory::WorkspaceCreateSource::Directory {
            sandbox: Some(domain::workspace::sandbox::WorkspaceSandbox::ReadOnly),
            ..
        }
    ));
}

#[test]
fn only_sandboxed_isolation_records_confinement() {
    let caller = json!({"cwd":"/repo"});
    for isolation in ["local", "worktree"] {
        let value = creation::workspace(json!({"isolation":isolation}), Some(&caller)).unwrap();
        assert!(value["source"].get("sandbox").is_none(), "{isolation}");
    }
}

#[test]
fn unknown_or_conflicting_isolation_is_an_invalid_message() {
    for input in [
        json!({"isolation":"sandboxed","path":"/repo"}),
        json!({"isolation":"sandboxed-local","path":"/repo"}),
        json!({"isolation":true,"path":"/repo"}),
        json!({"isolation":"local","path":"/repo","mode":"branch-off"}),
        json!({"isolation":"read-only","path":"/repo"}),
        json!({"isolation":"readonly"}),
        json!({"isolation":"readonly","path":"/repo","mode":"branch-off"}),
        json!({"isolation":"readonly","path":"/repo","branchName":"task"}),
        json!({"isolation":"sandboxed-worktree","mode":"checkout-branch"}),
        json!({"isolation":"sandboxed-worktree","path":"/repo","mode":"checkout-pr",
            "branch":"bad","prNumber":12}),
    ] {
        assert_eq!(
            creation::workspace(input.clone(), None),
            Err(ErrorCode::InvalidMessage),
            "{input}"
        );
    }
}

#[test]
fn provider_pairs_keep_slashes_inside_model_names() {
    assert_eq!(
        creation::provider_model(&json!("codex/openai/model"), true).unwrap(),
        ("codex", Some("openai/model"))
    );
    assert_eq!(
        creation::provider_model(&json!("codex"), false).unwrap(),
        ("codex", None)
    );
    for value in [json!("codex"), json!("/model"), json!("codex/"), json!("")] {
        assert!(creation::provider_model(&value, true).is_err());
    }
}

#[test]
fn key_tokens_translate_special_keys_and_preserve_literal_text() {
    for (token, text) in [
        ("Enter", "\r"),
        ("Tab", "\t"),
        ("Escape", "\u{1b}"),
        ("Space", " "),
        ("BSpace", "\u{7f}"),
        ("C-c", "\u{3}"),
        ("C-d", "\u{4}"),
        ("C-z", "\u{1a}"),
        ("C-l", "\u{c}"),
        ("C-a", "\u{1}"),
        ("C-e", "\u{5}"),
        ("hello", "hello"),
    ] {
        assert_eq!(key_token(token), text);
    }
}

#[test]
fn only_reads_of_a_settled_agent_count_as_observations() {
    let at = "2026-11-12T08:00:00.000Z";
    let snapshot = json!({"id":"agent-1","updatedAt":at});
    let expected = Some((
        "agent-1".to_owned(),
        DateTime::parse_from_rfc3339(at)
            .unwrap()
            .with_timezone(&Utc),
    ));
    for status in SETTLED {
        assert_eq!(
            settled("agent_wait", &json!({"status":status,"final":snapshot})),
            expected
        );
    }
    assert_eq!(
        settled("agent_get", &json!({"status":"idle","snapshot":snapshot})),
        expected
    );
    assert_eq!(
        settled(
            "agent_activity_read",
            &json!({"agentId":"agent-1","status":"error","updatedAt":at})
        ),
        expected
    );
    for (tool, result) in [
        ("agent_wait", json!({"status":"timeout","final":snapshot})),
        ("agent_wait", json!({"status":"running","final":snapshot})),
        (
            "agent_get",
            json!({"status":"initializing","snapshot":snapshot}),
        ),
        (
            "agent_get",
            json!({"status":"idle","snapshot":{"id":"agent-1"}}),
        ),
        ("agent_list", json!({"status":"idle","snapshot":snapshot})),
    ] {
        assert_eq!(settled(tool, &result), None, "{tool} {result}");
    }
}

#[test]
fn a_read_counts_the_attention_its_snapshot_shows() {
    let updated = "2026-11-12T08:00:00.000Z";
    let attention = "2026-11-12T08:05:00.000Z";
    let parsed = |at: &str| {
        DateTime::parse_from_rfc3339(at)
            .unwrap()
            .with_timezone(&Utc)
    };
    // A permission request raises attention without changing `updatedAt`.
    let snapshot = json!({"id":"agent-1","updatedAt":updated,"attentionTimestamp":attention});
    let permission = Some(("agent-1".to_owned(), parsed(attention)));

    assert_eq!(
        settled(
            "agent_wait",
            &json!({"status":"permission","final":snapshot})
        ),
        permission
    );
    assert_eq!(
        settled("agent_get", &json!({"status":"idle","snapshot":snapshot})),
        permission
    );
    // Older attention, absent attention and an activity read that shows none keep `updatedAt`.
    for (tool, result) in [
        (
            "agent_wait",
            json!({"status":"idle","final":{"id":"agent-1","updatedAt":attention,
                "attentionTimestamp":updated}}),
        ),
        (
            "agent_get",
            json!({"status":"idle","snapshot":{"id":"agent-1","updatedAt":attention,
                "attentionTimestamp":null}}),
        ),
        (
            "agent_activity_read",
            json!({"agentId":"agent-1","status":"idle","updatedAt":attention}),
        ),
    ] {
        assert_eq!(
            settled(tool, &result),
            Some(("agent-1".to_owned(), parsed(attention))),
            "{tool} {result}"
        );
    }
}

#[test]
fn listed_models_carry_the_pair_that_selects_them() {
    let mut listed = json!({"provider":"omp","error":null,"models":[
        {"provider":"omp","id":"mafia/MiniMax-M78"},
        {"provider":"codex","id":"gpt-variant"},
        {"id":"unowned"},
    ]});

    queries::pair_models(&mut listed);

    assert_eq!(
        listed["models"],
        json!([
            {"provider":"omp","id":"mafia/MiniMax-M78",
                "providerModel":"omp/mafia/MiniMax-M78"},
            {"provider":"codex","id":"gpt-variant","providerModel":"codex/gpt-variant"},
            {"id":"unowned"},
        ])
    );
    for model in listed["models"].as_array().unwrap().iter().take(2) {
        let (provider, id) = creation::provider_model(&model["providerModel"], true).unwrap();
        assert_eq!(provider, model["provider"]);
        assert_eq!(id, model["id"].as_str());
    }
    let mut failed = json!({"error":"discovery failed","models":null});
    queries::pair_models(&mut failed);
    assert_eq!(failed, json!({"error":"discovery failed","models":null}));
}

#[test]
fn a_waiter_read_reports_terminal_or_the_permission_it_saw() {
    let at = "2026-11-12T08:05:00.000Z";
    let snapshot = json!({"id":"agent-1","updatedAt":"2026-11-12T08:00:00.000Z",
        "attentionTimestamp":at});
    let terminal = Some(("agent-1".to_owned(), Observed::Terminal));
    assert_eq!(
        observation("agent_get", &json!({"status":"idle","snapshot":snapshot})),
        terminal
    );
    assert_eq!(
        observation(
            "agent_activity_read",
            &json!({"agentId":"agent-1","status":"error","updatedAt":at})
        ),
        terminal
    );
    // The permission is reported with the attention timestamp exactly as the read returned it.
    assert_eq!(
        observation(
            "agent_wait",
            &json!({"status":"permission","final":snapshot})
        ),
        Some((
            "agent-1".to_owned(),
            Observed::Permission { at: at.to_owned() }
        ))
    );
    assert_eq!(
        observation(
            "agent_activity_read",
            &json!({"agentId":"agent-1","status":"permission","updatedAt":at,
                "attentionTimestamp":at})
        ),
        Some((
            "agent-1".to_owned(),
            Observed::Permission { at: at.to_owned() }
        ))
    );
    let mut unmarked = snapshot.clone();
    unmarked["attentionTimestamp"] = Value::Null;
    for (tool, result) in [
        (
            "agent_get",
            json!({"status":"permission","snapshot":unmarked}),
        ),
        ("agent_wait", json!({"status":"waiting","final":snapshot})),
        ("agent_get", json!({"status":"running","snapshot":snapshot})),
        ("agent_list", json!({"status":"idle","snapshot":snapshot})),
    ] {
        assert_eq!(observation(tool, &result), None, "{tool} {result}");
    }
}

#[test]
fn agent_wait_keeps_its_bound_and_names_only_a_registrable_caller() {
    // A refused registration blocks like any other wait, so the default bound stays.
    assert_eq!(
        wait_arguments(json!({"agentId":"target"}), None),
        json!({"agentId":"target","timeoutMs":30_000})
    );
    assert_eq!(
        wait_arguments(json!({"agentId":"target"}), Some("caller")),
        json!({"agentId":"target","timeoutMs":30_000,"waiterAgentId":"caller"})
    );
    assert_eq!(
        wait_arguments(json!({"agentId":"target","timeoutMs":5}), Some("caller")),
        json!({"agentId":"target","timeoutMs":5,"waiterAgentId":"caller"})
    );
}
