//! The overview shows the calling Bot conversation the notifications it has not seen yet, and
//! Agent callers are registered as waiters instead of blocking or polling.

use ::bot::service::Notified;
use domain::bot::BOT_SCOPE_LABEL;
use domain::bot::notification::{Notification, NotificationKind};
use model::agent_wait::Observed;

use super::support::structured;
use super::*;

fn failed(id: &str, workspace: &str, conversation: domain::ConversationId) -> Notification {
    Notification {
        id: id.to_owned(),
        workspace_id: workspace.to_owned(),
        scope: Some(workspace.to_owned()),
        kind: NotificationKind::AgentFailed,
        agent_id: Some("agent-1".to_owned()),
        schedule_id: None,
        run_id: None,
        terminal_id: None,
        title: "Agent \"Fix\" failed".to_owned(),
        summary: Some("x".repeat(4096)),
        at: chrono::Utc::now(),
        conversation_id: Some(conversation),
        ticket_id: None,
        ticket_title: None,
        turn_started_at: None,
    }
}

#[tokio::test]
async fn overview_lists_unseen_notifications_of_the_calling_conversation() {
    let scoped = Scoped::start().await;
    scoped.setup(Value::Null).await;
    let conversation = scoped.conversation().await;
    let credential = scoped.bot_credential_in(conversation);
    let overview = scoped
        .call(&credential, None, "bot_overview", json!({}))
        .await;
    assert_eq!(structured(&overview)["notifications"], json!([]));

    let admitted = scoped
        .bots
        .notify(failed("agent:agent-1:t1", &scoped.workspace, conversation))
        .await
        .unwrap();
    assert_eq!(admitted, Notified::Admitted);
    let overview = scoped
        .call(&credential, None, "bot_overview", json!({}))
        .await;
    let listed = &structured(&overview)["notifications"];
    assert_eq!(listed.as_array().unwrap().len(), 1, "{listed}");
    assert_eq!(listed[0]["sequence"], 1);
    assert_eq!(listed[0]["kind"], "agent_failed");
    assert_eq!(listed[0]["agentId"], "agent-1");
    // The summary spills to the notification, which reads it whole (ADR-280).
    let summary = &listed[0]["summary"];
    assert_eq!(summary["preview"].as_str().unwrap().len(), 512);
    assert_eq!(summary["chars"], 1024);
    assert_eq!(summary["read"], "notification/1");
    let full = scoped
        .call(
            &credential,
            None,
            "bot_read",
            json!({"resource":summary["read"]}),
        )
        .await;
    assert_eq!(structured(&full)["summary"].as_str().unwrap().len(), 1024);

    // A session of a conversation the Bot no longer has gets no notification list.
    let stale = scoped
        .call(&scoped.bot_credential(), None, "bot_overview", json!({}))
        .await;
    assert!(structured(&stale)["notifications"].is_null());
    scoped.stop().await;
}

/// The wake state of the logged notification `id`, once it has left the inbox.
async fn settled(scoped: &Scoped, id: &str) -> Value {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let listed = scoped
                .rpc(
                    "bot.notifications.list.request",
                    json!({"workspaceId":scoped.workspace}),
                )
                .await;
            let wake = listed["notifications"]
                .as_array()
                .unwrap()
                .iter()
                .find(|entry| entry["notification"]["id"] == id)
                .map(|entry| entry["wake"].clone())
                .unwrap();
            if wake["state"] != "pending" {
                return wake;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap()
}

/// Wait until Bot turn `turn` is in `status`.
async fn turn_reaches(scoped: &Scoped, turn: &Value, status: &str) {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let current = scoped
                .rpc(
                    "bot.turn.get.request",
                    json!({"workspaceId":scoped.workspace,"turnId":turn}),
                )
                .await;
            if current["turn"]["status"] == status {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn agents_a_completed_bot_turn_read_settled_do_not_wake_its_conversation_again() {
    let scoped = Scoped::start().await;
    scoped.setup(Value::Null).await;
    let conversation = scoped.conversation().await;
    let credential = scoped.bot_credential_in(conversation);
    let finished = |id: &str, agent: &str| {
        let mut notification = failed(id, &scoped.workspace, conversation);
        notification.kind = NotificationKind::AgentFinished;
        notification.agent_id = Some(agent.to_owned());
        notification.at = chrono::Utc::now() - chrono::TimeDelta::minutes(1);
        notification
    };
    scoped.turns.run();
    let sent = scoped
        .rpc(
            "bot.message.send.request",
            json!({"workspaceId":scoped.workspace,"conversationId":conversation,
                "messageId":"u1","text":"how is the fix going?"}),
        )
        .await;
    let turn = &sent["turn"]["id"];
    turn_reaches(&scoped, turn, "running").await;
    let mut agents = Vec::new();
    for tool in ["agent_get", "agent_wait", "agent_activity_read"] {
        let agent = scoped.subtree_agent().await;
        let result = scoped
            .call(&credential, None, tool, json!({"agentId":agent}))
            .await;
        assert!(succeeded(&result), "{tool}: {result}");
        agents.push((tool, agent));
    }
    let unread = scoped.subtree_agent().await;
    // Only the Bot's own sessions observe; an Agent of its subtree reading it does not.
    let subtree = scoped.subtree_credential(&unread);
    let read = scoped
        .call(&subtree, None, "agent_get", json!({"agentId":unread}))
        .await;
    assert!(succeeded(&read), "{read}");
    for (tool, agent) in &agents {
        scoped.bots.notify(finished(tool, agent)).await.unwrap();
    }
    scoped
        .bots
        .notify(finished("unread", &unread))
        .await
        .unwrap();

    // Past a wake check: the reading turn has not replied, so nothing is settled as observed.
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let listed = scoped
        .rpc(
            "bot.notifications.list.request",
            json!({"workspaceId":scoped.workspace}),
        )
        .await;
    for entry in listed["notifications"].as_array().unwrap() {
        assert_eq!(entry["wake"], json!({"state":"pending"}), "{entry}");
    }
    scoped.turns.release();
    turn_reaches(&scoped, turn, "completed").await;

    for (tool, _) in &agents {
        assert_eq!(
            settled(&scoped, tool).await,
            json!({"state":"skipped","reason":"observed"}),
            "{tool}"
        );
    }
    assert_ne!(
        settled(&scoped, "unread").await,
        json!({"state":"skipped","reason":"observed"})
    );
    scoped.stop().await;
}

/// The Agents registered as waiters on Agent `agent`.
async fn waiters(scoped: &Scoped, agent: &str) -> Vec<String> {
    let labels = serde_json::from_value(scoped.agent_labels(agent).await).unwrap();
    domain::agent_runtime::labels::waiters(&labels)
}

/// Start an Agent in the root Workspace whose turn runs until the test ends.
async fn running(scoped: &Scoped, labels: Value) -> String {
    scoped
        .agent_in(&scoped.workspace, &scoped.cwd, labels, Some("hang"))
        .await
}

#[tokio::test]
async fn an_agent_caller_gets_waiting_from_agent_wait_without_blocking() {
    let scoped = Scoped::start().await;
    let caller = scoped.agent(json!({})).await;
    let target = running(&scoped, json!({})).await;

    // Without timeoutMs a blocking wait would end in `timeout` after the default 30 s.
    let waited = scoped
        .call(
            TOKEN,
            Some(&caller),
            "agent_wait",
            json!({"agentId":target}),
        )
        .await;

    let waited = structured(&waited);
    assert_eq!(waited["status"], "waiting", "{waited}");
    assert_eq!(waited["notifies"], true, "{waited}");
    assert_eq!(waited["final"]["id"], target, "{waited}");
    assert_eq!(waiters(&scoped, &target).await, [caller]);
    scoped.stop().await;
}

#[tokio::test]
async fn a_ten_minute_agent_wait_returns_its_own_timeout_over_http() {
    let scoped = Scoped::start().await;
    let target = running(&scoped, json!({})).await;
    let arguments = json!({"agentId":target,"timeoutMs":600_000});

    tokio::time::pause();
    let started = tokio::time::Instant::now();
    let waited = scoped.call(TOKEN, None, "agent_wait", arguments).await; // virtual time
    let elapsed = started.elapsed();
    tokio::time::resume();

    assert_eq!(structured(&waited)["status"], "timeout", "{waited}");
    assert!(elapsed >= Duration::from_secs(600));
    let current = scoped
        .call(TOKEN, None, "agent_get", json!({"agentId":target}))
        .await;
    assert_eq!(
        structured(&current)["snapshot"]["status"],
        "running",
        "{current}"
    );
    scoped.stop().await;
}

#[tokio::test]
async fn an_external_caller_still_blocks_in_agent_wait() {
    let scoped = Scoped::start().await;
    let target = running(&scoped, json!({})).await;

    let waited = scoped
        .call(
            TOKEN,
            None,
            "agent_wait",
            json!({"agentId":target,"timeoutMs":1}),
        )
        .await;

    let waited = structured(&waited);
    assert_eq!(waited["status"], "timeout", "{waited}");
    assert!(waited.get("notifies").is_none(), "{waited}");
    assert!(waiters(&scoped, &target).await.is_empty());
    scoped.stop().await;
}

#[tokio::test]
async fn a_bot_session_still_blocks_and_records_its_observation() {
    let scoped = Scoped::start().await;
    scoped.setup(Value::Null).await;
    let conversation = scoped.conversation().await;
    let credential = scoped.bot_credential_in(conversation);
    scoped.turns.run();
    let sent = scoped
        .rpc(
            "bot.message.send.request",
            json!({"workspaceId":scoped.workspace,"conversationId":conversation,
                "messageId":"u1","text":"how is the fix going?"}),
        )
        .await;
    let turn = &sent["turn"]["id"];
    turn_reaches(&scoped, turn, "running").await;
    let target = running(&scoped, json!({BOT_SCOPE_LABEL:scoped.workspace})).await;
    let idle = scoped.subtree_agent().await;

    let blocked = scoped
        .call(
            &credential,
            None,
            "agent_wait",
            json!({"agentId":target,"timeoutMs":1}),
        )
        .await;
    let read = scoped
        .call(&credential, None, "agent_wait", json!({"agentId":idle}))
        .await;

    let blocked = structured(&blocked);
    assert_eq!(blocked["status"], "timeout", "{blocked}");
    assert!(blocked.get("notifies").is_none(), "{blocked}");
    assert!(waiters(&scoped, &target).await.is_empty());
    assert_eq!(structured(&read)["status"], "idle", "{read}");
    let mut finished = failed("observed", &scoped.workspace, conversation);
    finished.kind = NotificationKind::AgentFinished;
    finished.agent_id = Some(idle);
    finished.at = chrono::Utc::now() - chrono::TimeDelta::minutes(1);
    scoped.bots.notify(finished).await.unwrap();
    scoped.turns.release();
    turn_reaches(&scoped, turn, "completed").await;
    assert_eq!(
        settled(&scoped, "observed").await,
        json!({"state":"skipped","reason":"observed"})
    );
    assert!(
        scoped.reads.taken().is_empty(),
        "a Bot session is no waiter"
    );
    scoped.stop().await;
}

#[tokio::test]
async fn a_peer_call_never_registers() {
    let scoped = Scoped::start().await;
    scoped.accept_peers().await;
    let from = peer::caller_host();
    // Even a calling Agent id that names a local Agent is another Host's caller.
    let caller = scoped.agent(json!({})).await;
    let target = running(&scoped, json!({})).await;
    let idle = scoped.agent(json!({})).await;

    tokio::time::pause();
    let waited = scoped
        .peer(
            &from,
            peer::request(
                "agent_wait",
                json!({"agentId":target,"timeoutMs":600_000}),
                Some(&caller),
            ),
        )
        .await // virtual time
        .expect("a tool result");
    tokio::time::resume();
    let created = scoped
        .peer(
            &from,
            peer::request(
                "agent_create",
                json!({"workspaceId":scoped.workspace,"provider":"codex/offline-model",
                    "title":"Remote child","initialPrompt":"hang"}),
                Some(&caller),
            ),
        )
        .await
        .expect("a tool result");
    let read = scoped
        .peer(
            &from,
            peer::request("agent_get", json!({"agentId":idle}), Some(&caller)),
        )
        .await
        .expect("a tool result");

    let waited = &waited["structuredContent"];
    assert_eq!(waited["status"], "timeout", "{waited}");
    assert!(waited.get("notifies").is_none(), "{waited}");
    assert!(waiters(&scoped, &target).await.is_empty());
    let child = created["structuredContent"]["agentId"].as_str().unwrap();
    assert!(
        created["structuredContent"].get("notifies").is_none(),
        "{created}"
    );
    assert!(waiters(&scoped, child).await.is_empty());
    assert_eq!(read["structuredContent"]["status"], "idle", "{read}");
    assert!(scoped.reads.taken().is_empty());
    scoped.stop().await;
}

#[tokio::test]
async fn agent_create_and_agent_prompt_report_notifies() {
    let scoped = Scoped::start().await;
    scoped.setup(codex_modes(&["auto"])).await;
    let caller = scoped.agent(json!({})).await;
    let create = json!({"provider":"codex/offline-model","title":"Child","initialPrompt":"hang"});

    let created = scoped
        .call(TOKEN, Some(&caller), "agent_create", create.clone())
        .await;
    let mut placed = create.clone();
    placed["workspaceId"] = json!(scoped.workspace);
    let external = scoped.call(TOKEN, None, "agent_create", placed).await;
    let subtree = scoped.subtree_agent().await;
    let grandchild = scoped
        .call(
            &scoped.subtree_credential(&subtree),
            None,
            "agent_create",
            create,
        )
        .await;

    let created = structured(&created);
    assert_eq!(created["notifies"], true, "{created}");
    let child = created["agentId"].as_str().unwrap();
    assert_eq!(waiters(&scoped, child).await, [caller.as_str()]);
    let external = structured(&external);
    assert!(external.get("notifies").is_none(), "{external}");
    let grandchild = structured(&grandchild);
    assert_eq!(grandchild["notifies"], true, "{grandchild}");
    let grandchild = grandchild["agentId"].as_str().unwrap();
    assert_eq!(waiters(&scoped, grandchild).await, [subtree.as_str()]);

    let idle = scoped.agent(json!({})).await;
    let prompted = scoped
        .call(
            TOKEN,
            Some(&caller),
            "agent_prompt",
            json!({"agentId":idle,"prompt":"hang"}),
        )
        .await;
    let other = scoped.agent(json!({})).await;
    let unregistered = scoped
        .call(
            TOKEN,
            None,
            "agent_prompt",
            json!({"agentId":other,"prompt":"hang"}),
        )
        .await;

    let prompted = structured(&prompted);
    assert_eq!(prompted["accepted"], true, "{prompted}");
    assert_eq!(prompted["notifies"], true, "{prompted}");
    assert_eq!(waiters(&scoped, &idle).await, [caller.as_str()]);
    let unregistered = structured(&unregistered);
    assert_eq!(unregistered["accepted"], true, "{unregistered}");
    assert!(unregistered.get("notifies").is_none(), "{unregistered}");
    assert!(waiters(&scoped, &other).await.is_empty());
    scoped.stop().await;
}

#[tokio::test]
async fn reading_a_settled_agent_reports_the_observation_once() {
    let scoped = Scoped::start().await;
    scoped.setup(Value::Null).await;
    let caller = scoped.agent(json!({})).await;
    let idle = scoped.agent(json!({})).await;
    let target = running(&scoped, json!({})).await;

    for tool in ["agent_get", "agent_activity_read"] {
        let read = scoped
            .call(TOKEN, Some(&caller), tool, json!({"agentId":idle}))
            .await;
        assert_eq!(structured(&read)["status"], "idle", "{tool}: {read}");
        assert_eq!(
            scoped.reads.taken(),
            [(caller.clone(), idle.clone(), Observed::Terminal)],
            "{tool}"
        );
    }
    // Neither a running target, a read without a caller Agent nor a hidden Agent's read counts.
    let busy = scoped
        .call(TOKEN, Some(&caller), "agent_get", json!({"agentId":target}))
        .await;
    assert_eq!(structured(&busy)["status"], "running", "{busy}");
    let anonymous = scoped
        .call(TOKEN, None, "agent_get", json!({"agentId":idle}))
        .await;
    assert!(succeeded(&anonymous), "{anonymous}");
    let subtree = scoped.subtree_agent().await;
    let bot = scoped
        .call(
            &scoped.owner_credential().await,
            None,
            "agent_get",
            json!({"agentId":subtree}),
        )
        .await;
    assert!(succeeded(&bot), "{bot}");
    assert!(scoped.reads.taken().is_empty());
    scoped.stop().await;
}

#[tokio::test]
async fn agent_inputs_use_resolved_caller_for_initial_and_followup_messages() {
    let scoped = Scoped::start().await;
    scoped.setup(codex_modes(&["auto"])).await;
    let caller = scoped.subtree_agent().await;
    let token = scoped.subtree_credential(&caller);
    let created = scoped
        .call(
            &token,
            None,
            "agent_create",
            json!({"provider":"codex/offline-model","title":"Child","initialPrompt":"hello"}),
        )
        .await;
    let child = structured(&created)["agentId"].as_str().unwrap();
    let target = json!({"agentId":child,"timeoutMs":10_000});
    scoped
        .rpc("agent.finish.wait.request", target.clone())
        .await;
    let reply = scoped
        .call(
            &token,
            None,
            "agent_prompt",
            json!({"agentId":child,"prompt":"hello"}),
        )
        .await;
    assert_eq!(structured(&reply)["accepted"], true, "{reply}");
    scoped.rpc("agent.finish.wait.request", target).await;
    let page = scoped
        .rpc("agent.timeline.get.request", json!({"agentId":child}))
        .await;
    let inputs: Vec<_> = page["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| &entry["item"])
        .filter(|item| item["type"] == "user_message")
        .collect();
    assert_eq!(inputs.len(), 2, "{page}");
    assert_ne!(inputs[0]["clientMessageId"], inputs[1]["clientMessageId"]);
    for input in inputs {
        assert_eq!(
            input["author"],
            json!({"kind":"agent","shortId":&caller[..8]}),
            "{input}"
        );
    }
    scoped.stop().await;
}

#[tokio::test]
async fn only_bound_credentials_sign_inputs_even_with_the_same_caller_header() {
    let scoped = Scoped::start().await;
    scoped.setup(codex_modes(&["auto"])).await;
    let caller = scoped.agent(json!({})).await;
    let token = scoped
        .fixture
        .api
        .shared
        .agent_tokens
        .as_ref()
        .unwrap()
        .issue(&caller);
    for (credential, verified) in [(TOKEN, false), (token.secret().expose_secret(), true)] {
        let reply = scoped
            .call(
                credential,
                Some(&caller),
                "agent_create",
                json!({"provider":"codex/offline-model","title":"Child","initialPrompt":"hello"}),
            )
            .await;
        let id = structured(&reply)["agentId"].as_str().unwrap();
        let wait = json!({"agentId":id,"timeoutMs":10_000});
        scoped.rpc("agent.finish.wait.request", wait.clone()).await;
        let result = scoped
            .call(
                credential,
                Some(&caller),
                "agent_prompt",
                json!({"agentId":id,"prompt":"hello"}),
            )
            .await;
        assert_eq!(structured(&result)["accepted"], true);
        scoped.rpc("agent.finish.wait.request", wait).await;
        let page = scoped
            .rpc("agent.timeline.get.request", json!({"agentId":id}))
            .await;
        let authors: Vec<_> = page["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| &e["item"])
            .filter(|i| i["type"] == "user_message")
            .map(|i| i["author"].clone())
            .collect();
        let expected = if verified {
            json!({"kind":"agent","shortId":&caller[..8]})
        } else {
            Value::Null
        };
        assert_eq!(authors, vec![expected; 2]);
    }
    scoped.stop().await;
}
