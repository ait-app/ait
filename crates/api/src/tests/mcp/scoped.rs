//! Bot and subtree credentials on the Agent MCP route: recognition, caller context and groups.

use std::collections::BTreeSet;

use domain::bot::permissions::{BotPermissions, Holder, ToolGroup};

use super::*;

mod browser;
mod confinement;
mod directories;
mod escalation;
mod follow;
mod hosts;
mod levels;
mod notepad;
mod notifications;
mod peer;
mod peer_acceptance;
mod readonly;
mod recall;
mod schedules;
mod shared_agent;
mod support;
mod terminals;
mod tickets;
mod transport;
mod updates;

use support::{BOT_SESSION, Scoped, codex_modes, rejected, structured, succeeded};

#[tokio::test]
async fn scoped_credential_lists_only_granted_tools() {
    let scoped = Scoped::start().await;
    scoped.setup(Value::Null).await;
    let host = scoped.tools(TOKEN).await;
    let bot = scoped.tools(&scoped.bot_credential()).await;
    for granted in [
        "agent_create",
        "schedule_list",
        "agent_cancel",
        "agent_list",
        "bot_overview",
        "bot_memory_read",
        "bot_memory_update",
        "bot_ticket_list",
        "bot_ticket_update",
        "bot_read",
    ] {
        assert!(bot.contains(granted), "{granted}: {bot:?}");
    }
    assert!(host.contains("permission_respond"));
    for withheld in [
        "permission_respond",
        "workspace_archive",
        "workspace_rename",
        "workspace_list",
        "terminal_create",
        "ticket_report",
        "ticket_read",
    ] {
        assert!(!bot.contains(withheld), "{withheld}");
    }
    let defaults = BotPermissions::default();
    let bot_only = [
        "bot_memory_read",
        "bot_memory_update",
        "bot_overview",
        "bot_ticket_list",
        "bot_ticket_update",
        "bot_read",
    ];
    assert!(bot_only.iter().all(|tool| !host.contains(*tool)));
    let expected: BTreeSet<_> = host
        .iter()
        .filter(|tool| defaults.allows(tool, Holder::Bot))
        .cloned()
        .chain(bot_only.map(str::to_owned))
        .collect();
    assert_eq!(bot, expected);
    scoped.stop().await;
}

#[tokio::test]
async fn bot_calls_with_session_header_resolve_root_context() {
    let scoped = Scoped::start().await;
    scoped.setup(Value::Null).await;
    let credential = scoped.bot_credential();
    let header = Some(BOT_SESSION);
    let schedules = scoped
        .call(&credential, header, "schedule_list", json!({}))
        .await;
    assert!(succeeded(&schedules), "{schedules}");
    let provider = scoped
        .call(
            &credential,
            header,
            "provider_get",
            json!({"provider":"codex"}),
        )
        .await;
    assert!(succeeded(&provider), "{provider}");
    let other = scoped.agent(json!({})).await;
    rejected(
        &scoped
            .call(&credential, Some(&other), "schedule_list", json!({}))
            .await,
        "Caller does not match credential",
    );
    scoped.stop().await;
}

#[tokio::test]
async fn permission_change_applies_on_next_request() {
    let scoped = Scoped::start().await;
    scoped.setup(codex_modes(&["auto", "full-access"])).await;
    let child = scoped.subtree_agent().await;
    let credential = scoped.subtree_credential(&child);
    let create = |mode: Option<&str>| {
        let mut arguments = json!({"provider":"codex/offline-model","title":"Grandchild",
            "initialPrompt":"work"});
        if let Some(mode) = mode {
            arguments["settings"] = json!({"modeId":mode});
        }
        arguments
    };
    let configured = scoped
        .call(&credential, None, "agent_create", create(Some("auto")))
        .await;
    assert!(succeeded(&configured), "{configured}");
    scoped
        .permissions(json!({"groups":["observe","stop"],"modes":{"codex":["auto","full-access"]}}))
        .await;
    rejected(
        &scoped
            .call(&credential, None, "agent_create", create(None))
            .await,
        "Unknown or unavailable tool",
    );
    scoped
        .permissions(codex_modes(&["auto", "full-access"]))
        .await;
    let restored = scoped
        .call(&credential, None, "agent_create", create(None))
        .await;
    assert!(succeeded(&restored), "{restored}");
    scoped.permissions(codex_modes(&["auto"])).await;
    let capped = scoped
        .call(
            &credential,
            None,
            "agent_create",
            create(Some("full-access")),
        )
        .await;
    assert_eq!(capped["result"]["isError"], true, "{capped}");
    assert_eq!(
        capped["result"]["content"][0]["text"],
        model::ErrorCode::Forbidden.message()
    );
    scoped.stop().await;
}

#[tokio::test]
async fn unscoped_credentials_are_rejected_for_subtree_caller() {
    let scoped = Scoped::start().await;
    scoped.setup(Value::Null).await;
    let child = scoped.subtree_agent().await;
    let external = scoped.agent(json!({})).await;
    rejected(
        &scoped
            .call(TOKEN, Some(&child), "agent_list", json!({}))
            .await,
        "Bot-scoped agents must use their own credential",
    );
    let listed = scoped.call(TOKEN, None, "agent_list", json!({})).await;
    assert!(succeeded(&listed), "{listed}");
    let inherited = scoped
        .call(TOKEN, Some(&external), "agent_list", json!({}))
        .await;
    assert!(succeeded(&inherited), "{inherited}");
    // The provider never issues one, but an Agent token naming a Bot-scoped Agent is no way
    // around its grant either.
    let token = scoped.fixture.agent_token(&child);
    rejected(
        &scoped
            .call(
                token.secret().expose_secret(),
                None,
                "agent_list",
                json!({}),
            )
            .await,
        "Bot-scoped agents must use their own credential",
    );
    scoped.stop().await;
}

#[tokio::test]
async fn an_agent_token_acts_as_its_agent_and_as_no_other() {
    let scoped = Scoped::start().await;
    let agent = scoped.agent(json!({})).await;
    let other = scoped.agent(json!({})).await;
    let token = scoped.fixture.agent_token(&agent);
    let secret = token.secret().expose_secret().to_owned();

    assert_eq!(scoped.tools(&secret).await, scoped.tools(TOKEN).await);
    rejected(
        &scoped
            .call(&secret, Some(&other), "agent_list", json!({}))
            .await,
        "Caller does not match credential",
    );
    // The caller comes from the token: the header may agree with it or be left out.
    for caller in [None, Some(agent.as_str())] {
        let created = scoped
            .call(
                &secret,
                caller,
                "agent_create",
                json!({"provider":"codex/offline-model","title":"Delegated child",
                    "initialPrompt":"work"}),
            )
            .await;
        let child = structured(&created)["agentId"].as_str().unwrap().to_owned();
        let snapshot = scoped
            .rpc("agent.get.request", json!({"agentId":child}))
            .await;
        assert_eq!(
            snapshot["agent"]["labels"]["ait.agent.parent-id"], agent,
            "{snapshot}"
        );
        assert_eq!(
            snapshot["agent"]["workspaceId"], scoped.workspace,
            "{snapshot}"
        );
    }
    // Another Agent's token does not become this one by naming it.
    let impostor = scoped.fixture.agent_token(&other);
    rejected(
        &scoped
            .call(
                impostor.secret().expose_secret(),
                Some(&agent),
                "agent_list",
                json!({}),
            )
            .await,
        "Caller does not match credential",
    );
    drop(token);
    assert_eq!(
        scoped.listing_status(&secret).await,
        StatusCode::UNAUTHORIZED
    );
    scoped.stop().await;
}

#[tokio::test]
async fn caller_header_must_match_scoped_credential() {
    let scoped = Scoped::start().await;
    scoped.setup(codex_modes(&["auto"])).await;
    let child = scoped.subtree_agent().await;
    let other = scoped.subtree_agent().await;
    let credential = scoped.subtree_credential(&child);
    rejected(
        &scoped
            .call(&credential, Some(&other), "agent_list", json!({}))
            .await,
        "Caller does not match credential",
    );
    let created = scoped
        .call(
            &credential,
            None,
            "agent_create",
            json!({"provider":"codex/offline-model","title":"Grandchild","initialPrompt":"work"}),
        )
        .await;
    assert!(succeeded(&created), "{created}");
    let grandchild = created["result"]["structuredContent"]["agent"]["id"].clone();
    let status = scoped
        .call(TOKEN, None, "agent_get", json!({"agentId":grandchild}))
        .await;
    let snapshot = &status["result"]["structuredContent"]["snapshot"];
    assert_eq!(snapshot["labels"]["ait.agent.parent-id"], child);
    assert_eq!(snapshot["workspaceId"], scoped.workspace);
    scoped.stop().await;
}

#[tokio::test]
async fn scoped_credential_is_limited_to_the_mcp_route() {
    let scoped = Scoped::start().await;
    scoped.setup(Value::Null).await;
    let credential = scoped.bot_credential();
    let subtree = scoped.subtree_credential(&scoped.subtree_agent().await);
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    for path in ["/v1/server/info", "/v1/ws"] {
        let status = client
            .get(scoped.fixture.url(path))
            .bearer_auth(&credential)
            .send()
            .await
            .unwrap()
            .status();
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{path}");
    }
    assert_eq!(scoped.listing_status(&credential).await, StatusCode::OK);
    scoped.bot("bot.pause.request").await;
    assert_eq!(
        scoped.listing_status(&credential).await,
        StatusCode::UNAUTHORIZED
    );
    scoped.bot("bot.resume.request").await;
    assert_eq!(
        scoped.listing_status(&credential).await,
        StatusCode::UNAUTHORIZED
    );
    let reissued = scoped.bot_credential();
    assert_eq!(scoped.listing_status(&reissued).await, StatusCode::OK);
    scoped.bot("bot.remove.request").await;
    assert_eq!(
        scoped.listing_status(&reissued).await,
        StatusCode::UNAUTHORIZED
    );
    let observe = BotPermissions::observe_only();
    let host = scoped.tools(TOKEN).await;
    let remaining = scoped.tools(&subtree).await;
    assert!(!remaining.is_empty());
    assert!(
        remaining
            .iter()
            .all(|tool| observe.allows(tool, Holder::Subtree))
    );
    assert_eq!(
        remaining,
        host.iter()
            .filter(|tool| domain::bot::permissions::tool_access(tool)
                == domain::bot::permissions::ToolAccess::Group(ToolGroup::Observe))
            .cloned()
            .collect()
    );
    scoped.setup(Value::Null).await;
    assert_eq!(
        scoped.listing_status(&reissued).await,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        scoped.listing_status(&scoped.bot_credential()).await,
        StatusCode::OK
    );
    scoped.stop().await;
}

#[tokio::test]
async fn bot_memory_tools_are_revision_checked_and_bot_only() {
    let scoped = Scoped::start().await;
    scoped.setup(Value::Null).await;
    let credential = scoped.bot_credential();
    let read = scoped
        .call(&credential, None, "bot_memory_read", json!({}))
        .await;
    let first = structured(&read)["revision"].as_str().unwrap().to_owned();
    assert_eq!(structured(&read)["text"], "");
    let update = |text: &str, expected: &str| json!({"text":text,"expected":expected});
    let saved = scoped
        .call(
            &credential,
            None,
            "bot_memory_update",
            update("PR titles in Chinese", &first),
        )
        .await;
    let second = structured(&saved)["revision"].as_str().unwrap().to_owned();
    assert_ne!(second, first);
    let stale = scoped
        .call(
            &credential,
            None,
            "bot_memory_update",
            update("lost", &first),
        )
        .await;
    assert_eq!(stale["result"]["isError"], true, "{stale}");
    assert!(
        stale["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("bot_memory_read"),
        "{stale}"
    );
    let reread = scoped
        .call(&credential, None, "bot_memory_read", json!({}))
        .await;
    assert_eq!(structured(&reread)["text"], "PR titles in Chinese");
    assert_eq!(structured(&reread)["revision"], second.as_str());
    let oversized = scoped
        .call(
            &credential,
            None,
            "bot_memory_update",
            update(&"x".repeat(32 * 1024 + 1), &second),
        )
        .await;
    rejected(&oversized, "Arguments do not match the tool input schema");
    let overview = scoped
        .call(&credential, None, "bot_overview", json!({}))
        .await;
    let overview = structured(&overview);
    assert_eq!(overview["workspace"]["id"], scoped.workspace.as_str());
    assert_eq!(overview["workspace"]["branch"], "main");
    assert_eq!(overview["memory"]["revision"], second.as_str());
    assert_eq!(overview["memory"]["bytes"], 20);
    assert_eq!(overview["botAgents"], json!([]));
    assert!(overview["notifications"].is_null(), "no such conversation");
    let child = scoped.subtree_agent().await;
    let other = scoped
        .agent_in(&scoped.other, &scoped.other_cwd, json!({}), None)
        .await;
    // A conversation that is not the owner's sees only the Agents of its own tasks (ADR-280).
    let stranger = scoped
        .call(&credential, None, "bot_overview", json!({}))
        .await;
    assert_eq!(structured(&stranger)["botAgents"], json!([]));
    let owner = scoped.owner_credential().await;
    let overview = scoped.call(&owner, None, "bot_overview", json!({})).await;
    let overview = structured(&overview);
    let listed: Vec<_> = overview["botAgents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|agent| agent["id"].as_str().unwrap())
        .collect();
    assert_eq!(listed, [child.as_str()]);
    assert!(!overview.to_string().contains(&other));
    let subtree = scoped.subtree_credential(&child);
    assert!(scoped.tools(TOKEN).await.is_disjoint(&bot_only_names()));
    assert!(scoped.tools(&subtree).await.is_disjoint(&bot_only_names()));
    for token in [TOKEN, subtree.as_str()] {
        for tool in bot_only_names() {
            rejected(
                &scoped.call(token, None, &tool, json!({})).await,
                "Unknown or unavailable tool",
            );
        }
    }
    scoped.stop().await;
}

fn bot_only_names() -> BTreeSet<String> {
    [
        "bot_memory_read",
        "bot_memory_update",
        "bot_overview",
        "bot_ticket_list",
        "bot_ticket_update",
        "bot_read",
    ]
    .map(str::to_owned)
    .into()
}

#[tokio::test]
async fn exact_launch_receives_the_saved_session_and_revocation_denies_the_next_call() {
    let scoped = Scoped::start().await;
    let mut grant = json!({"groups":["create_agents","manage_agents"],"modes":{},
        "agentConfigs":[{"provider":"codex","model":"offline-model","modeId":"auto",
            "thinkingOptionId":"high","featureValues":{"service_tier":"default"}}]});
    scoped.setup(grant.clone()).await;
    let credential = scoped.owner_credential().await;
    let mut args = json!({"provider":"codex/offline-model","title":"Task","initialPrompt":"work"});
    let created = scoped
        .call(&credential, None, "agent_create", args.clone())
        .await;
    let id = structured(&created)["agent"]["id"].clone();
    let status = scoped.rpc("agent.get.request", json!({"agentId":id})).await;
    let agent = &status["agent"];
    assert_eq!(agent["model"], "offline-model");
    assert_eq!(agent["currentModeId"], "auto");
    assert_eq!(agent["thinkingOptionId"], "high");
    for settings in [
        json!({"model":"other"}),
        json!({"thinkingOptionId":"low"}),
        json!({"features":{"service_tier":"fast"}}),
    ] {
        support::forbidden(
            &scoped
                .call(
                    &credential,
                    None,
                    "agent_update",
                    json!({
            "agentId":id,"settings":settings}),
                )
                .await,
        );
    }
    grant["agentConfigs"] = json!([]);
    scoped.permissions(grant).await;
    args["title"] = json!("Second task");
    support::forbidden(&scoped.call(&credential, None, "agent_create", args).await);
    scoped.stop().await;
}
