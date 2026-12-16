use std::collections::{BTreeMap, BTreeSet};

use domain::bot::permissions::ToolGroup;
use domain::{BotId, ConversationId};

use super::*;

const ROOT: &str = "wks_root";
/// Conversation of the Bot session built by [`bot`].
const CONVERSATION: &str = "33333333-3333-4333-8333-333333333333";

fn scope(kind: CallerKind, permissions: BotPermissions) -> Scope {
    Scope {
        caller: Caller {
            root: ROOT.to_owned(),
            kind,
        },
        grant: Grant {
            permissions,
            workspaces: BTreeSet::from([ROOT.to_owned()]),
            access: domain::bot::permissions::ChannelAccess::Same,
        },
    }
}

fn bot() -> CallerKind {
    CallerKind::Bot {
        bot_id: BotId::generate(),
        conversation_id: CONVERSATION.parse().unwrap(),
        session_id: "session".to_owned(),
    }
}

fn subtree() -> CallerKind {
    CallerKind::Subtree {
        agent_id: "child".to_owned(),
        ticket: None,
    }
}

fn worker() -> CallerKind {
    CallerKind::Subtree {
        agent_id: "child".to_owned(),
        ticket: Some(domain::TicketId::generate()),
    }
}

fn capped(modes: &[&str]) -> BotPermissions {
    BotPermissions {
        groups: BTreeSet::from([
            ToolGroup::Observe,
            ToolGroup::CreateAgents,
            ToolGroup::ManageAgents,
        ]),
        modes: BTreeMap::from([(
            "codex".to_owned(),
            modes.iter().map(|mode| (*mode).to_owned()).collect(),
        )]),
        agent_configs: None,
        manage_scope: ManageScope::All,
    }
}

#[test]
fn bot_only_tools_are_granted_to_bot_sessions_but_never_to_subtrees() {
    let bot = scope(bot(), BotPermissions::default());
    let subtree = scope(subtree(), BotPermissions::default());
    for granted in [&bot, &subtree] {
        assert!(granted.allows("agent_list"));
        assert!(granted.allows("agent_create"));
        assert!(!granted.allows("terminal_create"));
        assert!(!granted.allows("permission_respond"));
        assert!(!granted.allows("future_tool"));
    }
    assert!(bot.allows("bot_memory_read"));
    assert!(!subtree.allows("bot_memory_read"));
    let worker = scope(worker(), BotPermissions::default());
    assert!(worker.allows("agent_create"));
    assert!(!worker.allows("bot_ticket_list"));
    for tool in ["bot_ticket_list", "bot_ticket_update"] {
        assert!(bot.allows(tool), "{tool}");
        assert!(!subtree.allows(tool), "{tool}");
    }
    assert!(worker.allows("ticket_report"));
    assert!(!subtree.allows("ticket_report"));
    assert!(!bot.allows("ticket_report"));
    for tool in ["bot_ticket_list", "bot_ticket_update", "ticket_report"] {
        assert_eq!(admit(tool, &json!({})), Ok(Rule::Open), "{tool}");
    }
}

#[test]
fn script_run_reads_are_observe_tools_confined_to_scoped_workspaces() {
    let observe_only = BotPermissions {
        groups: BTreeSet::from([ToolGroup::Observe]),
        modes: BTreeMap::new(),
        agent_configs: None,
        manage_scope: ManageScope::All,
    };
    for kind in [bot(), subtree()] {
        let scope = scope(kind, observe_only.clone());
        for tool in ["script_run_get", "script_run_wait"] {
            assert!(scope.allows(tool), "{tool}");
            assert_eq!(
                admit(tool, &json!({"workspaceId":ROOT})),
                Ok(Rule::Workspace)
            );
            assert_eq!(
                admit(tool, &json!({"workspaceId":ROOT,"cwd":"/tmp"})),
                Err(ErrorCode::Forbidden)
            );
        }
        assert!(!scope.allows("script_start"));
        assert_eq!(scope.contains(Some(ROOT)), Ok(()));
        assert_eq!(scope.contains(Some("wks_other")), Err(ErrorCode::Forbidden));
    }
}

#[test]
fn usage_query_is_observe_only_and_confined_to_the_root_directory() {
    let observe_only = BotPermissions {
        groups: BTreeSet::from([ToolGroup::Observe]),
        modes: BTreeMap::new(),
        agent_configs: None,
        manage_scope: ManageScope::All,
    };
    for kind in [bot(), subtree(), worker()] {
        let scope = scope(kind, observe_only.clone());
        assert!(scope.allows("provider_usage_get"));
        assert_eq!(
            admit("provider_usage_get", &json!({"provider":"codex"})),
            Ok(Rule::RootDirectory)
        );
        assert_eq!(
            admit(
                "provider_usage_get",
                &json!({"provider":"codex","cwd":"/other"})
            ),
            Err(ErrorCode::Forbidden)
        );
    }
}

#[test]
fn created_agent_modes_are_capped_and_defaulted() {
    let permissions = capped(&["auto"]);
    let mut omitted = json!({"provider":"codex/model","title":"Task"});
    cap_mode(&permissions, &mut omitted).unwrap();
    assert_eq!(omitted["settings"]["modeId"], "auto");
    let mut explicit = json!({"provider":"codex/model","settings":{"modeId":"auto"}});
    cap_mode(&permissions, &mut explicit).unwrap();
    assert_eq!(explicit["settings"]["modeId"], "auto");
    for (permissions, provider, mode) in [
        (capped(&["auto"]), "codex/model", "full-access"),
        (capped(&["auto"]), "claude/model", "auto"),
        (BotPermissions::default(), "codex/model", "auto"),
    ] {
        let mut arguments = json!({"provider":provider,"settings":{"modeId":mode}});
        assert_eq!(
            cap_mode(&permissions, &mut arguments),
            Err(ErrorCode::Forbidden),
            "{provider} {mode}"
        );
    }
    assert_eq!(
        cap_mode(&permissions, &mut json!({"provider":"codex"})),
        Err(ErrorCode::InvalidMessage)
    );
}

const WORKTREE: &str = "wks_worktree";

fn capped_scope(kind: CallerKind) -> Scope {
    let mut scope = scope(kind, capped(&["auto"]));
    scope.grant.workspaces.insert(WORKTREE.to_owned());
    scope
}

fn codex_agent(id: &str, workspace: &str) -> Value {
    json!({"id":id,"provider":"codex","workspaceId":workspace})
}

fn origin() -> Option<ConversationId> {
    CONVERSATION.parse().ok()
}

#[test]
fn bot_created_agents_are_root_level_and_labeled() {
    let mut arguments = json!({"provider":"codex/gpt","title":"Fix","initialPrompt":"go"});
    rewrite_create_agent(&capped_scope(bot()), None, origin(), &mut arguments).unwrap();
    assert_eq!(arguments["workspaceId"], ROOT);
    assert_eq!(arguments["labels"][BOT_SCOPE_LABEL], ROOT);
    assert_eq!(arguments["labels"][BOT_CONVERSATION_LABEL], CONVERSATION);
    assert_eq!(arguments["settings"]["modeId"], "auto");
    assert!(arguments.get("callerAgentId").is_none());

    let mut inherited = json!({"provider":"codex/gpt","labels":{"topic":"x"}});
    rewrite_create_agent(
        &capped_scope(subtree()),
        Some(WORKTREE),
        None,
        &mut inherited,
    )
    .unwrap();
    assert_eq!(inherited["workspaceId"], WORKTREE);
    assert_eq!(
        inherited["labels"],
        json!({"topic":"x",BOT_SCOPE_LABEL:ROOT})
    );

    let mut explicit = json!({"provider":"codex/gpt","workspaceId":WORKTREE});
    rewrite_create_agent(&capped_scope(bot()), None, origin(), &mut explicit).unwrap();
    assert_eq!(explicit["workspaceId"], WORKTREE);
    let mut outside = json!({"provider":"codex/gpt","workspaceId":"wks_other"});
    assert_eq!(
        rewrite_create_agent(&capped_scope(bot()), None, origin(), &mut outside),
        Err(ErrorCode::Forbidden)
    );
}

#[test]
fn the_origin_conversation_is_the_bot_session_or_the_subtree_callers_label() {
    let bot = capped_scope(bot());
    assert_eq!(bot.origin(None), origin());
    let labelled = json!({"id":"child","labels":{BOT_CONVERSATION_LABEL:CONVERSATION}});
    assert_eq!(bot.origin(Some(&json!({"labels":{}}))), origin());

    let subtree = capped_scope(subtree());
    assert_eq!(subtree.origin(Some(&labelled)), origin());
    for context in [
        json!({"id":"child","labels":{BOT_SCOPE_LABEL:ROOT}}),
        json!({"id":"child","labels":{BOT_CONVERSATION_LABEL:"not-a-conversation"}}),
        json!({"id":"child"}),
    ] {
        assert_eq!(subtree.origin(Some(&context)), None, "{context}");
    }
    assert_eq!(subtree.origin(None), None);

    let mut schedule = json!({"provider":"codex/model"});
    record_origin(subtree.origin(Some(&labelled)), &mut schedule);
    assert_eq!(schedule["botConversation"], CONVERSATION);
    let mut unlabelled = json!({"provider":"codex/model"});
    record_origin(None, &mut unlabelled);
    assert!(unlabelled.get("botConversation").is_none());
}

#[test]
fn mode_cap_covers_every_execution_entry() {
    let bot = capped_scope(bot());
    for arguments in [
        json!({"provider":"codex/gpt","settings":{"modeId":"full-access"}}),
        json!({"provider":"codex/gpt","settings":{"features":{"permissionMode":"bypassPermissions"}}}),
        json!({"provider":"codex/gpt","settings":{"features":{"fast_mode":true,"plan_mode":true}}}),
        json!({"provider":"claude/opus"}),
    ] {
        let mut rewritten = arguments.clone();
        assert_eq!(
            rewrite_create_agent(&bot, None, None, &mut rewritten),
            Err(ErrorCode::Forbidden),
            "{arguments}"
        );
    }
    let mut fast = json!({"provider":"codex/gpt","settings":{"features":{"fast_mode":true}}});
    rewrite_create_agent(&bot, None, None, &mut fast).unwrap();

    let target = codex_agent("agent", ROOT);
    let claude = json!({"id":"agent","provider":"claude","workspaceId":ROOT});
    for (agent, arguments) in [
        (
            &target,
            json!({"agentId":"agent","settings":{"modeId":"full-access"}}),
        ),
        (
            &target,
            json!({"agentId":"agent","settings":{"features":{"plan_mode":true}}}),
        ),
        (
            &claude,
            json!({"agentId":"agent","settings":{"modeId":"auto"}}),
        ),
    ] {
        assert_eq!(
            cap_update_agent(&bot, agent, &arguments),
            Err(ErrorCode::Forbidden),
            "{arguments}"
        );
    }
    let allowed = json!({"agentId":"agent","settings":{"modeId":"auto",
        "features":{"fast_mode":false}},"title":"Renamed"});
    cap_update_agent(&bot, &target, &allowed).unwrap();
    // A pure display change never consults the target's provider cap.
    cap_update_agent(&bot, &claude, &json!({"agentId":"agent","title":"Renamed"})).unwrap();

    assert_eq!(
        cap_agent_mode(
            &bot,
            &target,
            &json!({"agentId":"agent","modeId":"full-access"})
        ),
        Err(ErrorCode::Forbidden)
    );
    assert_eq!(
        cap_agent_mode(&bot, &claude, &json!({"agentId":"agent","modeId":"auto"})),
        Err(ErrorCode::Forbidden)
    );
    cap_agent_mode(&bot, &target, &json!({"agentId":"agent","modeId":"auto"})).unwrap();
}

#[test]
fn unlisted_tools_reserved_labels_and_cwd_are_rejected() {
    for tool in [
        "workspace_rename",
        "workspace_archive",
        "workspace_list",
        "permission_respond",
        "future_tool",
    ] {
        assert_eq!(admit(tool, &json!({})), Err(ErrorCode::Forbidden), "{tool}");
    }
    for tool in [
        "provider_model_list",
        "provider_get",
        "terminal_create",
        "schedule_create",
    ] {
        assert_eq!(
            admit(tool, &json!({"cwd":"/tmp"})),
            Err(ErrorCode::Forbidden),
            "{tool}"
        );
        assert!(admit(tool, &json!({})).is_ok(), "{tool}");
    }
    // Every tool a Bot grant can ever expose is registered explicitly.
    for tool in domain::bot::permissions::grantable_tools() {
        assert!(admit(tool, &json!({})).is_ok(), "{tool}");
    }

    let reserved = json!({"ait.bot.x":"y"});
    assert_eq!(
        reserved_labels(&json!({"labels":reserved})),
        Err(ErrorCode::Forbidden)
    );
    let origin = json!({BOT_CONVERSATION_LABEL:CONVERSATION});
    assert_eq!(
        reserved_labels(&json!({"labels":origin})),
        Err(ErrorCode::Forbidden)
    );
    reserved_labels(&json!({})).unwrap();
    let mut create = json!({"provider":"codex/gpt","labels":reserved});
    assert_eq!(
        rewrite_create_agent(&capped_scope(bot()), None, None, &mut create),
        Err(ErrorCode::Forbidden)
    );
    let update = json!({"agentId":"agent","labels":{BOT_SCOPE_LABEL:"wks_other"}});
    assert_eq!(
        cap_update_agent(
            &capped_scope(subtree()),
            &codex_agent("agent", ROOT),
            &update
        ),
        Err(ErrorCode::Forbidden)
    );
}

#[test]
fn target_ids_are_rewritten_to_canonical_ids() {
    let scope = capped_scope(bot());
    let mut arguments = json!({"agentId":"uuid","prompt":"go"});
    retarget(
        &scope,
        "agentId",
        Some(WORKTREE),
        "uuid-full",
        &mut arguments,
    )
    .unwrap();
    assert_eq!(arguments["agentId"], "uuid-full");
    let mut schedule = json!({"id":"sched"});
    retarget(&scope, "id", Some(ROOT), "sched-full", &mut schedule).unwrap();
    assert_eq!(schedule["id"], "sched-full");
    for workspace in [Some("wks_other"), None] {
        let mut outside = json!({"terminalId":"term"});
        assert_eq!(
            retarget(&scope, "terminalId", workspace, "term", &mut outside),
            Err(ErrorCode::Forbidden)
        );
        assert_eq!(outside["terminalId"], "term");
    }
}

#[test]
fn schedule_listing_keeps_only_scoped_workspaces() {
    let scope = capped_scope(bot());
    let mut result = json!({"schedules":[{"id":"a","workspaceId":ROOT},
        {"id":"b","workspaceId":"wks_other"},{"id":"c","workspaceId":WORKTREE},{"id":"d"}]});
    filter(&scope, "schedule_list", &mut result);
    assert_eq!(
        result,
        json!({"schedules":[{"id":"a","workspaceId":ROOT},{"id":"c","workspaceId":WORKTREE}]})
    );
    let mut untouched = json!({"schedules":[{"id":"b","workspaceId":"wks_other"}]});
    filter(&scope, "agent_list", &mut untouched);
    assert_eq!(untouched["schedules"][0]["id"], "b");
}

#[test]
fn schedule_patches_keep_the_effective_mode_within_the_cap() {
    let permissions = capped(&["auto"]);
    let task = |config: Value| json!({"target":{"type":"new-agent","config":config}});
    let unset = task(json!({"provider":"codex"}));
    let escalated = task(json!({"provider":"codex","modeId":"full-access"}));
    let mut bot_unset = unset.clone();
    bot_unset["botScope"] = json!(ROOT);
    // Only a Bot-created task runs a missing mode at the cap's default.
    assert_eq!(
        cap_schedule(&permissions, &unset),
        Err(Failure::Refused(UNSET_MODE))
    );
    assert_eq!(cap_schedule(&permissions, &bot_unset), Ok(()));
    assert_eq!(
        cap_schedule(&permissions, &task(json!({"provider":"claude"}))),
        Err(Failure::Code(ErrorCode::Forbidden))
    );
    assert_eq!(
        cap_schedule(&permissions, &escalated),
        Err(Failure::Code(ErrorCode::Forbidden))
    );
    let heartbeat = json!({"target":{"type":"agent","agentId":"agent"}});
    assert_eq!(cap_schedule(&permissions, &heartbeat), Ok(()));

    for (patch, checked, mode) in [
        (json!({"modeId":null}), true, json!("auto")),
        (json!({"modeId":"auto"}), true, json!("auto")),
        (json!({"provider":"codex/next"}), true, json!("auto")),
        (json!({"model":"next"}), false, Value::Null),
        (json!({"prompt":"changed"}), false, Value::Null),
    ] {
        let mut patched = patch.clone();
        assert_eq!(
            cap_schedule_update(&permissions, &escalated, &mut patched),
            Ok(checked),
            "{patch}"
        );
        assert_eq!(patched["modeId"], mode, "{patch}");
    }
    for patch in [
        json!({"modeId":"full-access"}),
        json!({"modeId":"read-only"}),
        json!({"provider":"claude"}),
        json!({"provider":"claude/model","modeId":"auto"}),
    ] {
        let mut patched = patch.clone();
        assert_eq!(
            cap_schedule_update(&permissions, &unset, &mut patched),
            Err(ErrorCode::Forbidden),
            "{patch}"
        );
    }
}

#[test]
fn scoped_schedules_record_the_bot_scope_and_heartbeats_need_an_agent_caller() {
    let bot = capped_scope(bot());
    let mut arguments = json!({"provider":"codex/model"});
    rewrite_create_schedule(&bot, None, &mut arguments).unwrap();
    assert_eq!(arguments["modeId"], "auto");
    assert_eq!(arguments["botScope"], ROOT);
    let mut missing = json!({});
    assert_eq!(
        rewrite_create_schedule(&bot, None, &mut missing),
        Err(ErrorCode::InvalidMessage)
    );
    let mut unlisted = json!({"provider":"claude"});
    assert_eq!(
        rewrite_create_schedule(&bot, None, &mut unlisted),
        Err(ErrorCode::Forbidden)
    );

    let child = codex_agent("child", ROOT);
    assert_eq!(
        heartbeat_workspace(&bot, Some(&child)),
        Err(ErrorCode::Forbidden)
    );
    let subtree = capped_scope(subtree());
    assert_eq!(heartbeat_workspace(&subtree, Some(&child)), Ok(ROOT));
    assert_eq!(
        heartbeat_workspace(&subtree, Some(&codex_agent("child", "wks_other"))),
        Err(ErrorCode::Forbidden)
    );
    assert_eq!(
        heartbeat_workspace(&subtree, None),
        Err(ErrorCode::InvalidMessage)
    );
}

#[test]
fn scoped_callers_cannot_write_any_ait_label() {
    for label in [
        "ait.guest.owner",
        "ait.botany",
        "ait.x",
        "paseo.parent-agent-id",
        "paseo.schedule-id",
        "paseo.schedule-run",
        "paseo.schedule-run-ended",
        BOT_CONVERSATION_LABEL,
    ] {
        let labels = json!({ label: "y" });
        let mut create = json!({"provider":"codex/gpt","labels":labels});
        assert_eq!(
            rewrite_create_agent(&capped_scope(bot()), None, origin(), &mut create),
            Err(ErrorCode::Forbidden),
            "{label}"
        );
        let update = json!({"agentId":"agent","labels":labels});
        assert_eq!(
            cap_update_agent(
                &capped_scope(subtree()),
                &codex_agent("agent", ROOT),
                &update
            ),
            Err(ErrorCode::Forbidden),
            "{label}"
        );
    }
    let mut create = json!({"provider":"codex/gpt","labels":{"team":"ait"}});
    rewrite_create_agent(&capped_scope(bot()), None, origin(), &mut create).unwrap();
}

#[test]
fn no_caller_writes_a_label_in_the_ait_or_legacy_namespace() {
    for label in [
        "ait.x",
        "ait.botany",
        "ait.agent.parent-id",
        "ait.agent.waiters",
        "ait.schedule-run",
        "ait.parent.agent-id",
        "ait.guest.share-id",
        BOT_SCOPE_LABEL,
        "paseo.parent-agent-id",
        "paseo.schedule-id",
        "paseo.open-agent-tab.desktop",
        "paseo.x",
    ] {
        assert_eq!(
            reserved_labels(&json!({"labels":{"team":"web", label:"y"}})),
            Err(ErrorCode::Forbidden),
            "{label}"
        );
    }
    // Only the prefix is reserved, as the runtime stores and matches keys exactly.
    for label in ["team", "aitx", "ait", "paseo", "my.ait.label", "Paseo.x"] {
        reserved_labels(&json!({"labels":{ label: "y" }})).unwrap();
    }
    reserved_labels(&json!({"labels":{}})).unwrap();
}

#[test]
fn every_tool_a_scoped_caller_may_hold_has_a_rule() {
    use domain::bot::permissions::{TOOLS, ToolAccess};

    for (tool, access) in TOOLS {
        assert_eq!(
            rule(tool).is_some(),
            *access != ToolAccess::HostOnly,
            "{tool}"
        );
    }
}

fn workspace_creator(recorded: usize) -> Scope {
    let mut permissions = BotPermissions::default();
    permissions.groups.insert(ToolGroup::CreateWorkspaces);
    let mut granted = scope(bot(), permissions);
    granted
        .grant
        .workspaces
        .extend((0..recorded).map(|index| format!("wks_{index}")));
    granted
}

#[test]
fn workspace_creation_needs_its_group() {
    assert!(!scope(bot(), BotPermissions::default()).allows("workspace_create"));
    assert!(workspace_creator(0).allows("workspace_create"));
}

#[test]
fn created_workspaces_are_worktrees_of_the_root_project() {
    let root = json!({"projectId":"prj_root","workspaceDirectory":"/repo"});
    let mut arguments = json!({"isolation":"worktree","mode":"branch-off"});
    rewrite_create_workspace(&workspace_creator(0), &root, &mut arguments).unwrap();
    assert_eq!(
        arguments,
        json!({"isolation":"worktree","mode":"branch-off","projectId":"prj_root"})
    );
    let mut sandboxed = json!({"isolation":"sandboxed-worktree","projectId":"prj_root"});
    assert!(rewrite_create_workspace(&workspace_creator(0), &root, &mut sandboxed).is_ok());
    for refused in [
        json!({"isolation":"local"}),
        json!({"isolation":"readonly"}),
        json!({"isolation":"worktree","path":"/elsewhere"}),
        json!({"isolation":"worktree","projectId":"prj_other"}),
        json!({"isolation":"worktree","idempotencyKey":"replay"}),
    ] {
        let mut arguments = refused.clone();
        assert_eq!(
            rewrite_create_workspace(&workspace_creator(0), &root, &mut arguments),
            Err(ErrorCode::Forbidden),
            "{refused}"
        );
    }
    let mut outside = json!({"isolation":"worktree"});
    assert_eq!(
        rewrite_create_workspace(&workspace_creator(0), &json!({}), &mut outside),
        Err(ErrorCode::Forbidden)
    );
}

#[test]
fn workspace_creation_stops_at_the_recorded_maximum() {
    let root = json!({"projectId":"prj_root"});
    let mut arguments = json!({"isolation":"worktree"});
    assert_eq!(
        rewrite_create_workspace(&workspace_creator(BOT_WORKSPACES), &root, &mut arguments),
        Err(ErrorCode::ResourceExhausted)
    );
    assert!(
        rewrite_create_workspace(
            &workspace_creator(BOT_WORKSPACES - 1),
            &root,
            &mut arguments
        )
        .is_ok()
    );
}

#[test]
fn bot_managed_scope_steers_only_agents_started_in_the_bot_scope() {
    let own = json!({"id":"agent_own","labels":{BOT_SCOPE_LABEL:ROOT}});
    let foreign_root = json!({"id":"agent_other","labels":{BOT_SCOPE_LABEL:"wks_other"}});
    let user = json!({"id":"agent_user","labels":{}});
    for kind in [bot(), subtree()] {
        let mut limited = scope(kind, capped(&["auto"]));
        limited.grant.permissions.manage_scope = ManageScope::Bot;
        for tool in ["agent_prompt", "agent_update", "agent_mode_set"] {
            assert_eq!(managed(&limited, tool, &own), Ok(()), "{tool}");
            for agent in [&foreign_root, &user] {
                assert_eq!(
                    managed(&limited, tool, agent),
                    Err(Failure::Refused(FOREIGN_AGENT)),
                    "{tool}"
                );
            }
        }
        // Reading and stopping are not management; their own groups decide them.
        for tool in ["agent_get", "agent_cancel", "agent_archive"] {
            assert_eq!(managed(&limited, tool, &user), Ok(()), "{tool}");
        }
    }
}

#[test]
fn all_managed_scope_steers_every_agent_in_scope() {
    let user = json!({"id":"agent_user","labels":{}});
    let all = scope(bot(), capped(&["auto"]));
    assert_eq!(all.grant.permissions.manage_scope, ManageScope::All);
    for tool in ["agent_prompt", "agent_update", "agent_mode_set"] {
        assert_eq!(managed(&all, tool, &user), Ok(()), "{tool}");
    }
}

fn exact_grant() -> BotPermissions {
    serde_json::from_value(
        json!({"groups":["create_agents","manage_agents","schedules"],
        "modes":{},"agentConfigs":[
            {"provider":"codex","model":"vendor/model","modeId":"auto",
                "thinkingOptionId":"high","featureValues":{"fast_mode":true,"service_tier":"fast"}},
            {"provider":"codex","model":"vendor/model","modeId":"read-only",
                "thinkingOptionId":"low","featureValues":{"fast_mode":false}},
            {"provider":"codex","model":"plain","modeId":"auto",
                "thinkingOptionId":null,"featureValues":{}}
        ]}),
    )
    .unwrap()
}

#[test]
fn scoped_launch_fills_only_a_unique_whole_configuration() {
    let grant = exact_grant();
    for kind in [bot(), subtree()] {
        let scope = scope(kind, grant.clone());
        for input in [
            json!({"provider":"codex/vendor/model"}),
            json!({"provider":"codex/other"}),
            json!({"provider":"codex/vendor/model","settings":{"thinkingOptionId":null}}),
            json!({"provider":"codex/vendor/model","settings":{"modeId":"auto","thinkingOptionId":"low"}}),
            json!({"provider":"codex/vendor/model","settings":{"modeId":"auto","features":{"fast_mode":false}}}),
            json!({"provider":"codex/vendor/model","settings":{"features":{"permissionMode":"bypassPermissions"}}}),
        ] {
            let mut request = input.clone();
            assert_eq!(
                rewrite_create_agent(&scope, None, None, &mut request),
                Err(ErrorCode::Forbidden),
                "{input}"
            );
        }
        let mut request = json!({"provider":"codex/vendor/model","settings":{"modeId":"auto"}});
        rewrite_create_agent(&scope, None, None, &mut request).unwrap();
        assert_eq!(
            request["settings"],
            json!({"modeId":"auto","thinkingOptionId":"high",
            "features":{"fast_mode":true,"service_tier":"fast"}})
        );
        let mut plain = json!({"provider":"codex/plain"});
        rewrite_create_agent(&scope, None, None, &mut plain).unwrap();
        assert_eq!(plain["settings"], json!({"modeId":"auto"}));
        assert_eq!(
            cap_mode(&BotPermissions::default(), &mut plain),
            Err(ErrorCode::Forbidden)
        );
    }
}

#[test]
fn scoped_changes_cannot_mix_permissions_or_reset_a_pinned_model() {
    let scope = scope(bot(), exact_grant());
    let agent = json!({"provider":"codex","model":"vendor/model","currentModeId":"read-only",
        "thinkingOptionId":"low","features":[{"id":"fast_mode","value":false}]});
    cap_update_agent(&scope, &agent, &json!({"title":"New title"})).unwrap();
    cap_agent_mode(&scope, &agent, &json!({"modeId":"read-only"})).unwrap();
    let switch = json!({"settings":{"modeId":"auto","thinkingOptionId":"high",
        "features":{"fast_mode":true,"service_tier":"fast"}}});
    cap_update_agent(&scope, &agent, &switch).unwrap();
    let mut extra = agent.clone();
    extra["features"] = json!([{"id":"unlisted","value":true}]);
    assert_eq!(
        cap_update_agent(&scope, &extra, &switch),
        Err(ErrorCode::Forbidden)
    );
    assert_eq!(
        cap_agent_mode(&scope, &agent, &json!({"modeId":"auto"})),
        Err(ErrorCode::Forbidden)
    );
    for settings in [
        json!({"model":null}),
        json!({"model":"other"}),
        json!({"thinkingOptionId":"high"}),
        json!({"features":{"fast_mode":true}}),
        json!({"features":{"unknown":true}}),
    ] {
        assert_eq!(
            cap_update_agent(&scope, &agent, &json!({"settings":settings})),
            Err(ErrorCode::Forbidden),
            "{settings}"
        );
    }
    let schedule = json!({"target":{"type":"new-agent","config":{"provider":"codex",
        "model":"vendor/model","modeId":"read-only","thinkingOptionId":"low",
        "featureValues":{"fast_mode":false}}}});
    cap_schedule(&scope.grant.permissions, &schedule).unwrap();
    for mut patch in [
        json!({"model":"other"}),
        json!({"provider":"codex/plain"}),
        json!({"modeId":"auto"}),
    ] {
        assert_eq!(
            cap_schedule_update(&scope.grant.permissions, &schedule, &mut patch),
            Err(ErrorCode::Forbidden)
        );
    }
    assert!(
        cap_schedule_update(
            &scope.grant.permissions,
            &schedule,
            &mut json!({"modeId":"read-only"})
        )
        .unwrap()
    );
}
