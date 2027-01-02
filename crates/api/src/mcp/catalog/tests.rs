use std::collections::BTreeSet;

use serde_json::json;

use super::{all, resolve};

#[test]
fn permission_response_optionally_names_the_child_requester() {
    let tool = resolve("permission_respond").unwrap();
    let schema = tool.schema(None);
    let mut arguments = json!({"agentId":"owner","requestId":"approval","response":{}});
    assert!(crate::mcp::validation::matches(&schema, &arguments));
    arguments["requestingAgentId"] = json!("child");
    assert!(crate::mcp::validation::matches(&schema, &arguments));
    arguments["requestingAgentId"] = json!("");
    assert!(!crate::mcp::validation::matches(&schema, &arguments));
}

#[test]
fn usage_query_is_read_only_local_and_does_not_accept_account_identity() {
    let tool = resolve("provider_usage_get").unwrap();
    assert!(!tool.peer);
    assert_eq!(tool.methods, ["provider.usage.get.request"]);
    let descriptor = tool.descriptor(None);
    assert_eq!(descriptor["annotations"]["readOnlyHint"], true);
    assert_eq!(descriptor["annotations"]["destructiveHint"], false);
    let schema = tool.schema(None);
    for arguments in [
        json!({"provider":"codex"}),
        json!({"provider":"codex","model":"vendor/exact-model","cwd":"/repo"}),
    ] {
        assert!(crate::mcp::validation::matches(&schema, &arguments));
    }
    for arguments in [
        json!({"provider":"codex","agentId":"another-agent"}),
        json!({"provider":"codex","hostId":"another-host"}),
        json!({"provider":"codex","model":""}),
        json!({"provider":"codex","cwd":""}),
        json!({"provider":""}),
    ] {
        assert!(!crate::mcp::validation::matches(&schema, &arguments));
    }
}

#[test]
fn exactly_the_thirteen_tools_are_marked_for_peers() {
    let marked: BTreeSet<_> = all()
        .iter()
        .filter(|tool| tool.peer)
        .map(|tool| tool.name.as_str())
        .collect();
    assert_eq!(
        marked,
        BTreeSet::from([
            "agent_create",
            "agent_prompt",
            "agent_get",
            "agent_activity_read",
            "agent_list",
            "agent_wait",
            "agent_cancel",
            "agent_archive",
            "workspace_create",
            "workspace_list",
            "provider_list",
            "provider_model_list",
            "profile_list",
        ])
    );
}

#[test]
fn catalog_describes_notification_instead_of_polling() {
    for name in ["agent_create", "agent_prompt", "agent_wait"] {
        let tool = resolve(name).unwrap();
        let description = &tool.description;
        for phrase in ["notifies", "agent_notice", "do not poll"] {
            assert!(description.contains(phrase), "{name}: {description}");
        }
        assert!(
            !description.contains("poll status"),
            "{name}: {description}"
        );
    }
    let wait = resolve("agent_wait").unwrap();
    assert!(
        wait.description
            .contains("After status waiting, do not call agent_wait again for that agent"),
        "{}",
        wait.description
    );
    let instructions = crate::mcp::INSTRUCTIONS;
    for phrase in ["notifies", "agent_notice", "do not call agent_wait again"] {
        assert!(instructions.contains(phrase), "{instructions}");
    }
    assert!(!instructions.contains("poll agent_get"), "{instructions}");
}
