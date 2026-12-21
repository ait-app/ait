//! Callers placed in a read-only Workspace keep to tools that cannot change this Host
//! (ADR-340).

use domain::ConversationId;

use super::support::structured;
use super::*;

/// Create a read-only Workspace on the harness's second directory and return its id.
async fn read_only_workspace(scoped: &Scoped) -> String {
    let created = scoped
        .call(
            TOKEN,
            None,
            "workspace_create",
            json!({"isolation":"readonly","path":scoped.other_cwd}),
        )
        .await;
    let workspace = &structured(&created)["workspace"];
    assert_eq!(workspace["readOnly"], true, "{created}");
    assert!(workspace.get("sandbox").is_none(), "{created}");
    assert_eq!(
        workspace["workspaceDirectory"],
        json!(scoped.other_cwd),
        "{created}"
    );
    workspace["id"].as_str().unwrap().to_owned()
}

/// Assert that `response` is the guided refusal of a read-only caller.
fn refused(response: &Value) {
    assert_eq!(response["result"]["isError"], true, "{response}");
    let text = response["result"]["content"][0]["text"].as_str().unwrap();
    assert!(
        text.starts_with("This Agent runs in a read-only workspace"),
        "{response}"
    );
}

async fn count(scoped: &Scoped, method: &str, key: &str) -> usize {
    scoped.rpc(method, json!({})).await[key]
        .as_array()
        .unwrap_or_else(|| panic!("{method} {key}"))
        .len()
}

#[tokio::test]
async fn read_only_callers_cannot_run_commands_or_reach_other_workspaces() {
    let scoped = Scoped::start().await;
    let sealed = read_only_workspace(&scoped).await;
    let caller = scoped
        .agent_in(&sealed, &scoped.other_cwd, json!({}), None)
        .await;
    let outsider = scoped.agent(json!({})).await;
    let workspaces = count(&scoped, "workspace.list.request", "entries").await;

    for (tool, arguments) in [
        ("terminal_create", json!({})),
        ("terminal_send", json!({"terminalId":"x","keys":"Enter"})),
        (
            "script_start",
            json!({"workspaceId":sealed,"scriptName":"build"}),
        ),
        (
            "workspace_create",
            json!({"isolation":"local","path":scoped.cwd}),
        ),
        ("workspace_archive", json!({"workspaceId":sealed})),
        (
            "schedule_create",
            json!({"prompt":"work","cron":"0 * * * *","provider":"codex/offline-model"}),
        ),
        (
            "agent_create",
            json!({"provider":"codex/offline-model","title":"Elsewhere","initialPrompt":"work",
                "workspaceId":scoped.workspace}),
        ),
        (
            "agent_prompt",
            json!({"agentId":outsider,"prompt":"write it"}),
        ),
        (
            "agent_update",
            json!({"agentId":outsider,"title":"Renamed"}),
        ),
        (
            "permission_respond",
            json!({"agentId":outsider,"requestId":"x","response":{"behavior":"allow"}}),
        ),
        (
            "file_write",
            json!({"workspaceId":sealed,"path":"a.txt","content":"no"}),
        ),
        (
            "file_edit",
            json!({"workspaceId":sealed,"path":"a.txt","oldText":"a","newText":"b"}),
        ),
        (
            "file_create",
            json!({"workspaceId":sealed,"path":"a.txt","kind":"file"}),
        ),
        (
            "file_rename",
            json!({"workspaceId":sealed,"path":"a.txt","name":"b.txt"}),
        ),
        ("file_delete", json!({"workspaceId":sealed,"path":"a.txt"})),
    ] {
        let response = scoped.call(TOKEN, Some(&caller), tool, arguments).await;
        assert!(
            response.get("error").is_none(),
            "{tool} was rejected before the read-only rule: {response}"
        );
        refused(&response);
    }
    // An Agent token carries the caller itself, so the rule holds without the header.
    let token = scoped.fixture.agent_token(&caller);
    refused(
        &scoped
            .call(
                token.secret().expose_secret(),
                None,
                "terminal_create",
                json!({}),
            )
            .await,
    );

    assert_eq!(
        scoped
            .rpc("terminal.list.request", json!({"cwd":scoped.other_cwd}))
            .await["terminals"],
        json!([])
    );
    assert_eq!(
        count(&scoped, "workspace.list.request", "entries").await,
        workspaces
    );
    let outsider_title = scoped
        .rpc("agent.get.request", json!({"agentId":outsider}))
        .await["agent"]["title"]
        .clone();
    assert_eq!(outsider_title, "Scoped Agent");
    scoped.stop().await;
}

#[tokio::test]
async fn read_only_callers_read_keep_records_and_steer_their_own_workspace() {
    let scoped = Scoped::start().await;
    let sealed = read_only_workspace(&scoped).await;
    let caller = scoped
        .agent_in(&sealed, &scoped.other_cwd, json!({}), None)
        .await;
    let sibling = scoped
        .agent_in(&sealed, &scoped.other_cwd, json!({}), None)
        .await;

    let read = scoped
        .call(
            TOKEN,
            Some(&caller),
            "agent_get",
            json!({"agentId":sibling}),
        )
        .await;
    assert!(succeeded(&read), "{read}");
    let noted = scoped
        .call(
            TOKEN,
            Some(&caller),
            "notepad_write",
            json!({"text":"findings","mode":"append"}),
        )
        .await;
    assert!(succeeded(&noted), "{noted}");
    let renamed = scoped
        .call(
            TOKEN,
            Some(&caller),
            "agent_update",
            json!({"agentId":sibling,"title":"Reviewer"}),
        )
        .await;
    assert!(succeeded(&renamed), "{renamed}");
    for placement in [json!({}), json!({"workspaceId":sealed})] {
        let mut arguments =
            json!({"provider":"codex/offline-model","title":"Helper","initialPrompt":"read"});
        arguments
            .as_object_mut()
            .unwrap()
            .extend(placement.as_object().unwrap().clone());
        let created = scoped
            .call(TOKEN, Some(&caller), "agent_create", arguments)
            .await;
        assert_eq!(
            structured(&created)["agent"]["workspaceId"],
            json!(sealed),
            "{created}"
        );
    }

    // An unknown target is reported as such, not as a read-only refusal.
    let missing = scoped
        .call(
            TOKEN,
            Some(&caller),
            "agent_update",
            json!({"agentId":"missing","title":"x"}),
        )
        .await;
    assert_eq!(missing["result"]["isError"], true, "{missing}");
    assert_eq!(
        missing["result"]["content"][0]["text"],
        model::ErrorCode::InvalidMessage.message(),
        "{missing}"
    );
    scoped.stop().await;
}

#[tokio::test]
async fn read_only_callers_query_providers_only_in_their_own_directory() {
    let scoped = Scoped::start().await;
    let sealed = read_only_workspace(&scoped).await;
    let caller = scoped
        .agent_in(&sealed, &scoped.other_cwd, json!({}), None)
        .await;
    let outsider = scoped.agent(json!({})).await;

    for tool in ["provider_model_list", "provider_usage_get", "provider_get"] {
        for cwd in [&scoped.cwd, &scoped.other_cwd] {
            let response = scoped
                .call(
                    TOKEN,
                    Some(&caller),
                    tool,
                    json!({"provider":"codex","cwd":cwd}),
                )
                .await;
            refused(&response);
            let text = response["result"]["content"][0]["text"].as_str().unwrap();
            assert!(text.ends_with("Call the tool again without cwd."), "{text}");
        }
        let own = scoped
            .call(TOKEN, Some(&caller), tool, json!({"provider":"codex"}))
            .await;
        assert!(succeeded(&own), "{tool}: {own}");
        let elsewhere = scoped
            .call(
                TOKEN,
                Some(&outsider),
                tool,
                json!({"provider":"codex","cwd":scoped.other_cwd}),
            )
            .await;
        assert!(succeeded(&elsewhere), "{tool}: {elsewhere}");
    }
    scoped.stop().await;
}

#[tokio::test]
async fn an_agent_whose_workspace_is_archived_is_refused_like_a_read_only_one() {
    let scoped = Scoped::start().await;
    let sealed = read_only_workspace(&scoped).await;
    let caller = scoped
        .agent_in(&sealed, &scoped.other_cwd, json!({}), None)
        .await;
    scoped
        .rpc("workspace.archive.request", json!({"workspaceId":sealed}))
        .await;
    let described = scoped
        .rpc("workspace.get.request", json!({"workspaceId":sealed}))
        .await;
    assert!(described["workspace"].is_null(), "{described}");

    let response = scoped
        .call(TOKEN, Some(&caller), "terminal_create", json!({}))
        .await;

    assert_eq!(response["result"]["isError"], true, "{response}");
    let text = response["result"]["content"][0]["text"].as_str().unwrap();
    assert!(
        text.starts_with("The workspace of this Agent is archived or cannot be read"),
        "{response}"
    );
    let read = scoped
        .call(TOKEN, Some(&caller), "terminal_list", json!({}))
        .await;
    assert!(succeeded(&read), "{read}");
    scoped.stop().await;
}

#[tokio::test]
async fn callers_outside_a_read_only_workspace_are_not_restricted() {
    let scoped = Scoped::start().await;
    let sealed = read_only_workspace(&scoped).await;
    let inside = scoped
        .agent_in(&sealed, &scoped.other_cwd, json!({}), None)
        .await;
    let outsider = scoped.agent(json!({})).await;

    for caller in [None, Some(outsider.as_str())] {
        let terminal = scoped
            .call(TOKEN, caller, "terminal_create", json!({"cwd":scoped.cwd}))
            .await;
        assert!(
            structured(&terminal)["terminal"]["id"].is_string(),
            "{terminal}"
        );
        let renamed = scoped
            .call(
                TOKEN,
                caller,
                "agent_update",
                json!({"agentId":inside,"title":"Renamed"}),
            )
            .await;
        assert!(succeeded(&renamed), "{renamed}");
    }
    scoped.stop().await;
}

#[tokio::test]
async fn a_bot_session_of_a_read_only_workspace_follows_the_same_rule() {
    let scoped = Scoped::start().await;
    let sealed = read_only_workspace(&scoped).await;
    scoped
        .rpc(
            "bot.setup.request",
            json!({"workspaceId":sealed,"execution":{"provider":"codex"},"permissions":
                {"groups":["observe","agents","terminals"],"modes":{"codex":["auto"]}}}),
        )
        .await;
    let bot = scoped.bot_credential_of(&sealed, ConversationId::generate());

    refused(&scoped.call(&bot, None, "terminal_create", json!({})).await);
    let listed = scoped.call(&bot, None, "terminal_list", json!({})).await;
    assert_eq!(structured(&listed)["terminals"], json!([]));
    scoped.stop().await;
}
