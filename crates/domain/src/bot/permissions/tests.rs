use std::collections::{BTreeMap, BTreeSet};

use super::{
    BotPermissions, ChannelAccess, Holder, ManageScope, PermissionError, TOOLS, ToolAccess,
    ToolGroup,
};
use super::{grantable_tools, tool_access, worker_tools};

fn with_modes(modes: BTreeMap<String, Vec<String>>) -> BotPermissions {
    BotPermissions {
        groups: BTreeSet::new(),
        modes,
        agent_configs: None,
        manage_scope: ManageScope::All,
    }
}

#[test]
fn every_tool_has_one_access_class_and_never_tools_are_host_only() {
    let names: BTreeSet<_> = TOOLS.iter().map(|(name, _)| *name).collect();
    assert_eq!(names.len(), TOOLS.len());
    for tool in [
        "permission_respond",
        "workspace_archive",
        "workspace_rename",
        "workspace_list",
        "host_list",
        "unknown",
    ] {
        assert_eq!(tool_access(tool), ToolAccess::HostOnly);
    }
    // Listing the account's other Hosts is for host credentials only, by an explicit entry.
    assert!(TOOLS.contains(&("host_list", ToolAccess::HostOnly)));
    assert!(!grantable_tools().any(|tool| tool == "host_list"));
    assert!(!grantable_tools().any(|tool| tool == "permission_respond"));
    assert_eq!(
        tool_access("workspace_create"),
        ToolAccess::Group(ToolGroup::CreateWorkspaces)
    );
    assert!(grantable_tools().any(|tool| tool == "bot_memory_update"));
    assert!(grantable_tools().any(|tool| tool == "bot_ticket_update"));
    assert_eq!(tool_access("ticket_report"), ToolAccess::Worker);
    assert!(!grantable_tools().any(|tool| tool == "ticket_report"));
    assert!(grantable_tools().any(|tool| tool == "bot_read"));
    assert_eq!(tool_access("ticket_read"), ToolAccess::Worker);
    assert!(!grantable_tools().any(|tool| tool == "ticket_read"));
    assert_eq!(
        worker_tools().collect::<Vec<_>>(),
        ["ticket_report", "ticket_read"]
    );
}

#[test]
fn observe_is_always_granted_and_bot_tools_only_for_bot() {
    let permissions = with_modes(BTreeMap::new()).normalized().unwrap();
    assert!(permissions.allows("agent_list", Holder::Subtree));
    assert!(!permissions.allows("agent_create", Holder::Bot));
    assert!(permissions.allows("bot_overview", Holder::Bot));
    assert!(!permissions.allows("bot_overview", Holder::Subtree));
    assert!(!permissions.allows("bot_ticket_list", Holder::Worker));
    assert!(!BotPermissions::default().allows("terminal_create", Holder::Bot));
    assert!(BotPermissions::default().allows("schedule_create", Holder::Subtree));
    assert!(BotPermissions::default().allows("schedule_create", Holder::Worker));
    assert!(!BotPermissions::default().allows("permission_respond", Holder::Bot));
}

#[test]
fn worker_tools_are_only_for_subtree_agents_on_a_ticket() {
    let permissions = BotPermissions::observe_only();
    assert!(permissions.allows("ticket_report", Holder::Worker));
    assert!(!permissions.allows("ticket_report", Holder::Subtree));
    assert!(!permissions.allows("ticket_report", Holder::Bot));
    assert!(permissions.allows("ticket_read", Holder::Worker));
    assert!(!permissions.allows("ticket_read", Holder::Subtree));
    assert!(!permissions.allows("ticket_read", Holder::Bot));
    assert!(permissions.allows("bot_read", Holder::Bot));
    assert!(!permissions.allows("bot_read", Holder::Worker));
    assert!(!permissions.allows("bot_read", Holder::Subtree));
}

#[test]
fn retired_workspaces_group_is_dropped_and_grants_nothing() {
    let saved: BotPermissions =
        serde_json::from_value(serde_json::json!({"groups":["workspaces"],"modes":{}})).unwrap();
    assert!(!saved.allows("workspace_create", Holder::Bot));
    assert_eq!(
        saved.normalized().unwrap().groups,
        BTreeSet::from([ToolGroup::Observe])
    );
}

#[test]
fn stored_profile_with_several_modes_enforces_only_the_first() {
    let saved = with_modes(BTreeMap::from([(
        "claude".into(),
        vec!["default".into(), "plan".into()],
    )]));
    assert_eq!(
        saved.mode("claude", Some("plan")),
        Err(PermissionError::Mode)
    );
}

#[test]
fn observe_only_profile_grants_only_observe() {
    let permissions = BotPermissions::observe_only();
    assert_eq!(permissions.groups, BTreeSet::from([ToolGroup::Observe]));
    assert!(permissions.modes.is_empty());
}

#[test]
fn mode_cap_resolves_defaults_and_rejects_unlisted() {
    let permissions = BotPermissions {
        groups: BTreeSet::from([ToolGroup::Agents]),
        modes: BTreeMap::from([("claude".into(), vec!["default".into(), "plan".into()])]),
        agent_configs: None,
        manage_scope: ManageScope::All,
    }
    .normalized()
    .unwrap();
    assert_eq!(permissions.modes["claude"], vec!["default".to_owned()]);
    assert_eq!(permissions.mode("claude", None).unwrap(), "default");
    assert_eq!(
        permissions.mode("claude", Some("default")).unwrap(),
        "default"
    );
    assert_eq!(
        permissions.mode("claude", Some("plan")),
        Err(PermissionError::Mode)
    );
    assert_eq!(
        permissions.mode("claude", Some("bypassPermissions")),
        Err(PermissionError::Mode)
    );
    assert_eq!(
        permissions.mode("codex", None),
        Err(PermissionError::Provider)
    );
    assert_eq!(
        BotPermissions::default().mode("claude", None),
        Err(PermissionError::Provider)
    );
}

#[test]
fn invalid_profiles_are_rejected() {
    let long = "x".repeat(129);
    let modes = |provider: &str, list: Vec<String>| {
        with_modes(BTreeMap::from([(provider.to_owned(), list)])).normalized()
    };
    assert_eq!(modes("claude", vec![]), Err(PermissionError::Invalid));
    assert_eq!(
        modes("claude", vec!["a".into(), "a".into()]),
        Err(PermissionError::Invalid)
    );
    let seventeen = (0..17).map(|index| format!("m{index}")).collect();
    assert_eq!(modes("claude", seventeen), Err(PermissionError::Invalid));
    let sixteen: Vec<String> = (0..16).map(|index| format!("m{index}")).collect();
    assert!(modes("claude", sixteen).is_ok());
    let many = (0..33)
        .map(|index| (format!("p{index}"), vec!["default".to_owned()]))
        .collect();
    assert_eq!(with_modes(many).normalized(), Err(PermissionError::Invalid));
    for bad in [long.as_str(), "", "a\nb"] {
        assert_eq!(
            modes(bad, vec!["default".into()]),
            Err(PermissionError::Invalid)
        );
        assert_eq!(
            modes("claude", vec![bad.into()]),
            Err(PermissionError::Invalid)
        );
    }
}

#[test]
fn agent_creation_and_management_are_separate_groups() {
    let mut permissions = BotPermissions::default();
    assert!(permissions.allows("agent_create", Holder::Bot));
    assert!(permissions.allows("agent_prompt", Holder::Bot));
    assert!(!permissions.allows("workspace_create", Holder::Bot));
    permissions.groups.remove(&ToolGroup::CreateAgents);
    assert!(!permissions.allows("agent_create", Holder::Bot));
    assert!(permissions.allows("agent_prompt", Holder::Subtree));
    permissions.groups.insert(ToolGroup::CreateWorkspaces);
    assert!(permissions.allows("workspace_create", Holder::Bot));
}

#[test]
fn retired_agents_group_grants_both_agent_groups() {
    let saved: BotPermissions =
        serde_json::from_value(serde_json::json!({"groups":["agents"],"modes":{}})).unwrap();
    assert!(saved.allows("agent_create", Holder::Bot));
    assert!(saved.allows("agent_mode_set", Holder::Bot));
    assert_eq!(
        saved.normalized().unwrap().groups,
        BTreeSet::from([
            ToolGroup::Observe,
            ToolGroup::CreateAgents,
            ToolGroup::ManageAgents
        ])
    );
}

#[test]
fn manage_scope_defaults_to_bot_for_new_bots_and_all_for_saved_profiles() {
    assert_eq!(BotPermissions::default().manage_scope, ManageScope::Bot);
    let saved: BotPermissions =
        serde_json::from_str(r#"{"groups":["observe"],"modes":{}}"#).unwrap();
    assert_eq!(saved.manage_scope, ManageScope::All);
    // `all` is not written, so hosts and clients without the field keep reading the profile.
    assert_eq!(
        serde_json::to_value(&saved).unwrap(),
        serde_json::json!({"groups":["observe"],"modes":{}})
    );
    let limited: BotPermissions =
        serde_json::from_str(r#"{"groups":["observe"],"modes":{},"manageScope":"bot"}"#).unwrap();
    assert_eq!(limited.manage_scope, ManageScope::Bot);
    assert_eq!(
        serde_json::to_value(&limited).unwrap()["manageScope"],
        serde_json::json!("bot")
    );
    assert!(
        serde_json::from_str::<BotPermissions>(r#"{"groups":[],"modes":{},"manageScope":"x"}"#)
            .is_err()
    );
}

#[test]
fn channel_access_narrows_to_reads_or_to_nothing() {
    for (tool, _) in TOOLS {
        assert!(ChannelAccess::Same.allows(tool), "{tool}");
        assert!(!ChannelAccess::Chat.allows(tool), "{tool}");
    }
    for tool in [
        "agent_list",
        "agent_activity_read",
        "schedule_list",
        "notepad_read",
    ] {
        assert!(ChannelAccess::Observe.allows(tool), "{tool}");
    }
    for tool in ["bot_overview", "bot_ticket_list"] {
        assert!(ChannelAccess::Observe.allows(tool), "{tool}");
    }
    for tool in [
        "agent_create",
        "agent_prompt",
        "agent_cancel",
        "schedule_create",
        "script_start",
        "terminal_create",
        "workspace_create",
        "notepad_write",
        "bot_memory_read",
        "bot_memory_update",
        "bot_ticket_update",
        "bot_read",
        "ticket_report",
        "permission_respond",
    ] {
        assert!(!ChannelAccess::Observe.allows(tool), "{tool}");
    }
}

#[test]
fn channels_saved_without_access_read_as_same_and_same_is_not_written() {
    let stored = serde_json::json!({
        "id": "00000000-0000-4000-8000-000000000001",
        "botId": "00000000-0000-4000-8000-000000000002",
        "config": {"kind": "builtin"},
        "enabled": true,
        "cursor": null,
    });
    let channel: crate::bot::Channel = serde_json::from_value(stored).unwrap();
    assert_eq!(channel.access, ChannelAccess::Same);
    assert!(
        serde_json::to_value(&channel)
            .unwrap()
            .get("access")
            .is_none()
    );
    let observe = crate::bot::Channel {
        access: ChannelAccess::Observe,
        ..channel
    };
    let written = serde_json::to_value(&observe).unwrap();
    assert_eq!(written["access"], "observe");
    let read: crate::bot::Channel = serde_json::from_value(written).unwrap();
    assert_eq!(read.access, ChannelAccess::Observe);
}

#[test]
fn exact_launch_lists_are_bounded_distinct_and_exclude_legacy_grants() {
    use serde_json::{Value, json};

    let config = json!({"provider":"codex","model":"vendor/model","modeId":"auto",
        "thinkingOptionId":"high","featureValues":{"fast_mode":false,"service_tier":"standard"}});
    let profile = |configs: Value| json!({"groups":[],"modes":{},"agentConfigs":configs});
    let valid = |profile| {
        serde_json::from_value::<BotPermissions>(profile)
            .is_ok_and(|permissions| permissions.normalized().is_ok())
    };

    assert_eq!(BotPermissions::default().agent_configs, Some(Vec::new()));
    assert!(valid(profile(json!([config]))));
    assert!(!valid(profile(json!([config, config]))));
    let mut mixed = profile(json!([]));
    mixed["modes"] = json!({"codex":["auto"]});
    assert!(!valid(mixed));
    for key in [
        "provider",
        "model",
        "modeId",
        "thinkingOptionId",
        "featureValues",
    ] {
        let mut missing = config.clone();
        missing.as_object_mut().unwrap().remove(key);
        assert!(!valid(profile(json!([missing]))), "{key}");
    }
    for (key, value) in [
        ("provider", json!("foo/bar")),
        ("model", json!(" ")),
        ("modeId", json!(" auto")),
        ("thinkingOptionId", json!("")),
        ("featureValues", json!({"x":{}})),
        ("cwd", json!("/")),
    ] {
        let mut invalid = config.clone();
        invalid[key] = value;
        assert!(!valid(profile(json!([invalid]))), "{key}");
    }
    let mut many = Vec::new();
    for id in 0..=64 {
        let mut item = config.clone();
        item["model"] = json!(format!("model-{id}"));
        many.push(item);
    }
    assert!(!valid(profile(json!(many))));
    many.pop();
    assert!(valid(profile(json!(many))));
}

#[test]
fn schedules_require_all_the_pinned_values_even_when_a_mode_matches() {
    use serde_json::json;

    let config = json!({"provider":"codex","model":"vendor/model","modeId":"auto",
        "thinkingOptionId":"high","featureValues":{"fast_mode":false}});
    let permissions: BotPermissions = serde_json::from_value(json!({
        "groups":[],"modes":{},"agentConfigs":[config]
    }))
    .unwrap();
    assert_eq!(permissions.schedule_mode(&config).unwrap(), "auto");
    for field in [
        "provider",
        "model",
        "modeId",
        "thinkingOptionId",
        "featureValues",
    ] {
        let mut partial = config.clone();
        partial.as_object_mut().unwrap().remove(field);
        assert!(permissions.schedule_mode(&partial).is_err(), "{field}");
    }
    for field in [
        "providerOptions",
        "systemPrompt",
        "mcpServers",
        "featureValues",
    ] {
        let mut changed = config.clone();
        changed[field] = json!({"other":true});
        assert!(permissions.schedule_mode(&changed).is_err(), "{field}");
    }
}
