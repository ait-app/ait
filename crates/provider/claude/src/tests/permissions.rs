use super::*;
use crate::permissions;

#[cfg(unix)]
#[tokio::test]
async fn bot_denies_native_tools_and_questions() {
    use domain::agent_runtime::registry::AgentRuntimeRegistry;
    use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;
    use provider::service::agent_manager::AgentManager;
    use provider::testing::Manager;

    for prompt in ["permission", "question"] {
        let (root, client, spec) = fixture();
        let registry = FileBackedAgentRuntimeRegistry::new(root.path().join("agents.json"));
        registry.initialize().unwrap();
        let mut manager = Manager::new(AgentManager::new(Box::new(registry.clone())));
        manager.register(Box::new(client)).unwrap();
        manager
            .create_internal(
                "bot-agent",
                &spec,
                json!(domain::bot::AgentOwner {
                    bot_id: domain::BotId::generate(),
                    conversation_id: domain::ConversationId::generate(),
                    workspace_id: "workspace-1".into(),
                }),
            )
            .await
            .unwrap();
        for (input, expected) in [(prompt, "Denied"), ("next", "Claude: next")] {
            manager.send("bot-agent", input).await.unwrap();
            tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    manager.poll().await.unwrap();
                    let record = registry.get("bot-agent").unwrap().unwrap();
                    assert_ne!(
                        record.attention_reason,
                        Some(domain::agent_runtime::AgentAttentionReason::Permission)
                    );
                    if manager.active_turn("bot-agent").is_none() {
                        assert_eq!(
                            record.last_status,
                            domain::agent_runtime::AgentRuntimeStatus::Idle
                        );
                        assert_eq!(manager.last_message("bot-agent"), Some(expected));
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
        }
        manager.close_all().await.unwrap();
    }
}

fn request(name: &str, input: &Value) -> permissions::Pending {
    permissions::capture(
        &json!({"type":"control_request","request_id":"native",
        "request":{"subtype":"can_use_tool","tool_name":name,"input":input}}),
        false,
    )
    .unwrap()
}

#[test]
fn approvals_do_not_expand_permissions_without_explicit_valid_updates() {
    let pending = request("Bash", &json!({"command":"pwd"}));
    let response = permissions::resolve(&pending, &json!({"behavior":"allow"})).unwrap();
    assert_eq!(response["response"]["request_id"], "native");
    assert_eq!(
        response["response"]["response"]["updatedInput"],
        json!({"command":"pwd"})
    );
    let denial = permissions::resolve(
        &pending,
        &json!({"behavior":"deny","message":"No","interrupt":true}),
    )
    .unwrap();
    assert_eq!(denial["response"]["response"]["interrupt"], true);
    for invalid in [
        json!({"behavior":"allow","updatedPermissions":[{}]}),
        json!({"behavior":"allow","updatedInput":[]}),
        json!({"behavior":"allow","selectedActionId":"deny"}),
        json!({"behavior":"deny","interrupt":"yes"}),
        json!({}),
    ] {
        assert_eq!(
            permissions::resolve(&pending, &invalid),
            Err(AgentSessionError::Rejected)
        );
    }
    assert!(
        permissions::capture(
            &json!({"request_id":"native","request":{"subtype":"unknown"}}),
            false
        )
        .is_err()
    );
}

#[test]
fn questions_normalize_header_answers_without_leaking_ui_metadata() {
    let input = json!({"questions":[{"header":"Color","question":"Which color?","options":[],"multiSelect":false}]});
    let pending = request("AskUserQuestion", &input);
    assert_eq!(pending.request["kind"], "question");
    assert_eq!(pending.request["input"]["questions"][0]["allowOther"], true);
    let mut input = pending.request["input"].clone();
    input["answers"] = json!({"Color":"Blue"});
    assert!(
        permissions::resolve(&pending, &json!({"behavior":"allow","updatedInput":input})).is_ok()
    );
    input["questions"][0]["question"] = json!("Altered question");
    assert!(
        permissions::resolve(&pending, &json!({"behavior":"allow","updatedInput":input})).is_err()
    );
    for key in ["Color", "Which color?"] {
        let result = permissions::resolve(
            &pending,
            &json!({"behavior":"allow","updatedInput":{"answers":{(key):"Blue"}}}),
        )
        .unwrap();
        assert_eq!(
            result["response"]["response"]["updatedInput"]["answers"],
            json!({"Which color?":"Blue"})
        );
        assert!(
            result["response"]["response"]["updatedInput"]["questions"][0]
                .get("allowOther")
                .is_none()
        );
    }
    assert!(
        permissions::resolve(
            &pending,
            &json!({"behavior":"allow","updatedInput":{"answers":{"wrong":"Blue"}}})
        )
        .is_err()
    );
}

#[test]
fn explicit_native_rule_selection_preserves_destination_and_exact_rule() {
    let update = json!({"type":"addRules","behavior":"allow","destination":"session",
        "rules":[{"toolName":"Bash","ruleContent":"git status"}]});
    let pending = permissions::capture(
        &json!({"request_id":"native","request":{
        "subtype":"can_use_tool","tool_name":"Bash","input":{"command":"git status"},
        "permission_suggestions":[update, {"type":"unknown"}]}}),
        false,
    )
    .unwrap();
    assert_eq!(pending.request["suggestions"], json!([update]));
    let response = permissions::resolve(
        &pending,
        &json!({"behavior":"allow","selectedActionId":"allow-update-0"}),
    )
    .unwrap();
    assert_eq!(
        response["response"]["response"]["updatedPermissions"],
        json!([update])
    );
    for destination in [
        "userSettings",
        "projectSettings",
        "localSettings",
        "session",
    ] {
        let mut update = update.clone();
        update["destination"] = json!(destination);
        let result = permissions::resolve(&pending, &json!({"behavior":"allow","updatedPermissions":[update],"updatedInput":{"command":"git status --short"}})).unwrap();
        assert_eq!(
            result["response"]["response"]["updatedPermissions"][0]["destination"],
            destination
        );
        assert_eq!(
            result["response"]["response"]["updatedInput"]["command"],
            "git status --short"
        );
    }
    assert!(
        permissions::resolve(
            &pending,
            &json!({"behavior":"allow","selectedActionId":"allow-update-9"})
        )
        .is_err()
    );
    assert!(
        permissions::resolve(
            &pending,
            &json!({"behavior":"allow","selectedActionId":"allow-update-0","updatedPermissions":[]})
        )
        .is_err()
    );
    let plan = request("ExitPlanMode", &json!({"plan":"Implement"}));
    assert_eq!(plan.request["kind"], "plan");
}

#[test]
fn large_tool_inputs_show_bounded_previews_and_approve_the_complete_native_input() {
    let input = json!({"file_path":"/tmp/large.rs","content":"x".repeat(1024 * 1024)});
    let pending = request("Write", &input);
    let shown = &pending.request["input"];
    assert_eq!(shown["file_path"], "/tmp/large.rs");
    assert!(
        shown["content"]
            .as_str()
            .unwrap()
            .contains("Output truncated")
    );
    assert!(pending.request.to_string().len() < 192 * 1024);
    for response in [
        json!({"behavior":"allow"}),
        // A host that echoes the displayed preview still approves the native input unchanged.
        json!({"behavior":"allow","updatedInput":shown}),
        json!({"behavior":"allow","updatedInput":input}),
    ] {
        let reply = permissions::resolve(&pending, &response).unwrap();
        assert_eq!(reply["response"]["response"]["updatedInput"], input);
    }
    // Edits of a truncated preview would write the truncation marker instead of the content.
    let mut retargeted = shown.clone();
    retargeted["file_path"] = json!("/tmp/other.rs");
    for edited in [
        json!({"file_path":"/tmp/large.rs","content":"edited"}),
        retargeted,
    ] {
        assert_eq!(
            permissions::resolve(&pending, &json!({"behavior":"allow","updatedInput":edited})),
            Err(AgentSessionError::Rejected)
        );
    }
    let small = request("Write", &json!({"file_path":"/tmp/small.rs","content":"x"}));
    let edited = json!({"file_path":"/tmp/small.rs","content":"edited"});
    let reply =
        permissions::resolve(&small, &json!({"behavior":"allow","updatedInput":edited})).unwrap();
    assert_eq!(reply["response"]["response"]["updatedInput"], edited);
}

#[test]
fn tool_requests_explain_why_claude_code_asked() {
    let reason = "This shell -c script runs rm and could not be checked";
    let capture = |name: &str, reason: Value, kind: &str, bypass| {
        permissions::capture(
            &json!({"request_id":"native","request":{"subtype":"can_use_tool","tool_name":name,
                "input":{},"decision_reason":reason,"decision_reason_type":kind}}),
            bypass,
        )
        .unwrap()
        .request
    };

    assert_eq!(
        capture("Bash", json!(reason), "safetyCheck", true)["metadata"],
        json!({"decisionReason":reason,"bypassSafetyCheck":true})
    );
    for (kind, bypass) in [("safetyCheck", false), ("rule", true)] {
        let request = capture("Bash", json!(reason), kind, bypass);
        assert_eq!(request["metadata"], json!({"decisionReason":reason}));
        // Clients show a description in place of the input where space is short.
        assert!(request.get("description").is_none());
    }
    for (name, reason) in [
        ("Bash", Value::Null),
        ("Bash", json!(" \n")),
        ("ExitPlanMode", json!(reason)),
    ] {
        assert!(
            capture(name, reason, "other", true)
                .get("metadata")
                .is_none()
        );
    }

    let long = capture("Bash", json!("é".repeat(4096)), "other", false);
    let shown = long["metadata"]["decisionReason"].as_str().unwrap();
    assert!(shown.ends_with('…') && shown.len() <= 2 * 1024);
}
