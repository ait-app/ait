use super::*;

#[tokio::test]
async fn native_sandbox_settings_survive_turns_and_permission_mode_changes() {
    let fixture = Fixture::new();
    std::fs::write(
        fixture.cwd.join("native-config.json"),
        json!({"sandbox_workspace_write":{
        "writable_roots":["/native/shared"], "network_access":true,
        "exclude_slash_tmp":true, "exclude_tmpdir_env_var":true}})
        .to_string(),
    )
    .unwrap();
    let effective = json!({"type":"workspaceWrite", "networkAccess":true,
        "writableRoots":["/native/shared", "/native/resolved"],
        "excludeSlashTmp":true, "excludeTmpdirEnvVar":true});
    std::fs::write(
        fixture.cwd.join("native-sandbox.json"),
        json!({
        "workspace-write":effective, "danger-full-access":{"type":"dangerFullAccess"},
        "read-only":{"type":"readOnly", "networkAccess":true}})
        .to_string(),
    )
    .unwrap();
    let client = fixture.client();
    let mut spec = fixture.spec();
    spec.config.mode_id = Some("auto".into());
    let mut session = client.create_session(&spec).await.unwrap();
    for mode in ["auto", "full-access", "auto", "read-only"] {
        spec.config.mode_id = Some(mode.into());
        session
            .start_turn("configured", &spec.config)
            .await
            .unwrap();
        assert!(matches!(
            terminal(session.as_mut()).await.unwrap(),
            AgentTurnEvent::Completed(_)
        ));
    }
    session.close().await.unwrap();
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("read-only", &spec.config).await.unwrap();
    assert!(matches!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(_)
    ));
    session.close().await.unwrap();
    let policies: Vec<_> = fixture
        .requests()
        .into_iter()
        .filter(|request| request["method"] == "turn/start")
        .map(|request| request["params"]["sandboxPolicy"].clone())
        .collect();
    assert_eq!(policies[0], effective);
    assert_eq!(policies[1], json!({"type":"dangerFullAccess"}));
    assert_eq!(policies[2], effective);
    assert_eq!(
        policies[3],
        json!({"type":"readOnly", "networkAccess":false})
    );
    assert_eq!(
        policies[4],
        json!({"type":"readOnly", "networkAccess":true})
    );
}

#[tokio::test]
async fn computer_use_approval_is_automatic_in_auto_review_and_full_access() {
    for mode in ["auto-review", "full-access"] {
        let fixture = Fixture::new();
        fixture.mode("workflows");
        let client = fixture.client();
        let mut spec = fixture.spec();
        spec.config.mode_id = Some(mode.to_owned());
        let mut session = client.create_session(&spec).await.unwrap();

        session
            .start_turn("permit-cua-app", &spec.config)
            .await
            .unwrap();
        let outcome = terminal(session.as_mut()).await.unwrap();
        assert!(
            matches!(outcome, AgentTurnEvent::Completed(Some(ref text)) if text == "Echo: approved"),
            "{mode} should approve computer use automatically, got {outcome:?}"
        );
        assert_eq!(session.pending_permissions(), [] as [Value; 0]);
        let requests = fixture.requests();
        let reply = requests
            .iter()
            .find(|request| request.get("method").is_none() && request["id"] == "approval-1")
            .unwrap();
        assert_eq!(
            reply["result"],
            json!({"action":"accept","content":{},"_meta":null})
        );
        session.start_turn("next", &spec.config).await.unwrap();
        assert!(matches!(
            terminal(session.as_mut()).await.unwrap(),
            AgentTurnEvent::Completed(_)
        ));
        session.close().await.unwrap();
    }
}

#[tokio::test]
async fn computer_use_app_approval_remains_manual_for_lower_modes_and_explicit_prompts() {
    for config in [
        json!({"modeId":"auto"}),
        json!({"modeId":"read-only"}),
        json!({"modeId":"auto-review","providerOptions":{"plugins":{
            "unified-computer-use@openai-bundled":{"mcp_servers":{"cua_repl":{
                "tools":{"js":{"approval_mode":"prompt"}}}}}}}}),
        json!({"modeId":"full-access","providerOptions":{"plugins":{
            "unified-computer-use@openai-bundled":{"mcp_servers":{"cua_repl":{
                "tools":{"js":{"approval_mode":"prompt"}}}}}}}}),
    ] {
        let fixture = Fixture::new();
        fixture.mode("workflows");
        let client = fixture.client();
        let mut spec = fixture.spec();
        spec.config = serde_json::from_value(config).unwrap();
        let mut session = client.create_session(&spec).await.unwrap();
        session
            .start_turn("permit-cua-app", &spec.config)
            .await
            .unwrap();
        let AgentTurnEvent::PermissionRequested(request) =
            terminal(session.as_mut()).await.unwrap()
        else {
            panic!("expected manual approval");
        };
        assert_eq!(session.pending_permissions().len(), 1);
        assert_eq!(request["input"]["_meta"]["connector_id"], "computer-use");
        session
            .respond_permission(request["id"].as_str().unwrap(), &json!({"behavior":"deny"}))
            .await
            .unwrap();
        assert!(matches!(
            terminal(session.as_mut()).await.unwrap(),
            AgentTurnEvent::Completed(_)
        ));
        assert_eq!(session.pending_permissions(), [] as [Value; 0]);
        let requests = fixture.requests();
        let reply = requests
            .iter()
            .find(|request| request.get("method").is_none() && request["id"] == "approval-1")
            .unwrap();
        assert_eq!(
            reply["result"],
            json!({"action":"decline","content":null,"_meta":null})
        );
        session.close().await.unwrap();
    }
}

#[tokio::test]
async fn full_access_computer_use_approval_is_reloaded_and_cleared_on_the_same_thread() {
    let fixture = Fixture::new();
    fixture.mode("workflows");
    let client = fixture.client();
    let mut spec = fixture.spec();
    spec.config.mode_id = Some("auto".to_owned());
    let mut session = client.create_session(&spec).await.unwrap();
    let thread = session.persistence().unwrap().session_id;
    for mode in ["full-access", "auto-review", "auto"] {
        spec.config.mode_id = Some(mode.to_owned());
        session
            .start_turn("permit-cua-app", &spec.config)
            .await
            .unwrap();
        let outcome = terminal(session.as_mut()).await.unwrap();
        if mode == "auto" {
            let AgentTurnEvent::PermissionRequested(request) = outcome else {
                panic!("expected restored manual approval");
            };
            session
                .respond_permission(request["id"].as_str().unwrap(), &json!({"behavior":"deny"}))
                .await
                .unwrap();
            assert!(matches!(
                terminal(session.as_mut()).await.unwrap(),
                AgentTurnEvent::Completed(_)
            ));
        } else {
            assert!(matches!(outcome, AgentTurnEvent::Completed(_)));
        }
    }
    assert_eq!(session.persistence().unwrap().session_id, thread);
    session.close().await.unwrap();
    let requests = fixture.requests();
    let resumed: Vec<_> = requests
        .iter()
        .filter(|request| request["method"] == "thread/resume")
        .map(|request| &request["params"])
        .collect();
    assert_eq!(resumed.len(), 2);
    assert_eq!(resumed[0]["approvalPolicy"], "never");
    assert_eq!(resumed[0]["sandbox"], "danger-full-access");
    assert_eq!(
        resumed[0]["config"]["plugins"]["unified-computer-use@openai-bundled"]["mcp_servers"]["cua_repl"]
            ["tools"]["js"]["approval_mode"],
        "approve"
    );
    assert_eq!(resumed[1]["config"], json!({}));
}

#[tokio::test]
async fn auto_review_cua_approval_is_native_and_is_cleared_on_the_same_thread() {
    let fixture = Fixture::new();
    fixture.mode("workflows");
    let client = fixture.client();
    let mut spec = fixture.spec();
    spec.config.mode_id = Some("auto".to_owned());
    let mut session = client.create_session(&spec).await.unwrap();
    let thread = session.persistence().unwrap().session_id;
    session.start_turn("first", &spec.config).await.unwrap();
    assert!(matches!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(_)
    ));
    spec.config.mode_id = Some("auto-review".to_owned());
    session.start_turn("second", &spec.config).await.unwrap();
    assert!(matches!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(_)
    ));
    spec.config.mode_id = Some("auto".to_owned());
    session.start_turn("third", &spec.config).await.unwrap();
    assert!(matches!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(_)
    ));
    assert_eq!(session.persistence().unwrap().session_id, thread);
    session.close().await.unwrap();
    let requests = fixture.requests();
    let start = &requests
        .iter()
        .find(|request| request["method"] == "thread/start")
        .unwrap()["params"];
    assert_eq!(start["approvalPolicy"], "on-request");
    assert_eq!(start["sandbox"], "workspace-write");
    assert_eq!(start["approvalsReviewer"], "user");
    assert_eq!(start["config"], json!({}));
    let resumed: Vec<_> = requests
        .iter()
        .filter(|request| request["method"] == "thread/resume")
        .map(|request| &request["params"])
        .collect();
    assert_eq!(resumed.len(), 2);
    assert_eq!(resumed[0]["approvalPolicy"], "on-request");
    assert_eq!(resumed[0]["sandbox"], "workspace-write");
    assert_eq!(resumed[0]["approvalsReviewer"], "auto_review");
    assert_eq!(
        resumed[0]["config"]["plugins"]["unified-computer-use@openai-bundled"]["mcp_servers"]["cua_repl"]
            ["tools"]["js"]["approval_mode"],
        "approve"
    );
    assert_eq!(resumed[1]["approvalsReviewer"], "user");
    assert_eq!(resumed[1]["config"], json!({}));
}

#[tokio::test]
async fn computer_use_approval_choices_preserve_native_labels_in_auto_review() {
    for answer in ["Accept", "Decline", "Cancel"] {
        let fixture = Fixture::new();
        fixture.mode("workflows");
        let client = fixture.client();
        let mut spec = fixture.spec();
        spec.config.mode_id = Some("auto-review".to_owned());
        let mut session = client.create_session(&spec).await.unwrap();
        session
            .start_turn("permit-cua", &spec.config)
            .await
            .unwrap();
        let AgentTurnEvent::PermissionRequested(request) =
            terminal(session.as_mut()).await.unwrap()
        else {
            panic!("expected a native computer use approval");
        };
        assert_eq!(request["kind"], "question");
        assert_eq!(request["input"]["questions"][0]["header"], "cua_repl.js");
        session
            .respond_permission(
                request["id"].as_str().unwrap(),
                &json!({"behavior":"allow","updatedInput":{"answers":{"cua-approval":answer}}}),
            )
            .await
            .unwrap();
        assert_eq!(session.pending_permissions(), [] as [Value; 0]);
        assert!(matches!(
            terminal(session.as_mut()).await.unwrap(),
            AgentTurnEvent::Completed(_)
        ));
        let requests = fixture.requests();
        let reply = requests
            .iter()
            .find(|request| request.get("method").is_none() && request["id"] == "approval-1")
            .unwrap();
        assert_eq!(
            reply["result"],
            json!({"answers":{"cua-approval":{"answers":[answer]}}})
        );
        session.close().await.unwrap();
    }
}

#[tokio::test]
async fn advanced_options_override_presets_and_reconfigure_the_same_native_thread() {
    let fixture = Fixture::new();
    let client = fixture.client();
    let mut spec = fixture.spec();
    spec.config = serde_json::from_value(json!({"modeId":"read-only", "providerOptions":{
        "approval_policy":{"granular":{"sandbox_approval":true,"mcp_elicitations":true}},
        "sandbox_mode":"workspace-write", "sandbox_workspace_write":{
            "writable_roots":["/tmp/fixture"],"network_access":true,"exclude_slash_tmp":true}},
        "mcpServers":{"docs":{"type":"http","url":"https://example.com/mcp"}},
        "toolPolicy":{"preapproved":[{"kind":"mcp","server":"docs","tool":"search"}]}}))
    .unwrap();
    let mut session = client.create_session(&spec).await.unwrap();
    let thread = session.persistence().unwrap().session_id;
    session
        .start_turn("configured", &spec.config)
        .await
        .unwrap();
    assert!(matches!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(_)
    ));
    spec.config.mcp_servers = None;
    spec.config.provider_options = None;
    spec.config.tool_policy = None;
    session.start_turn("cleared", &spec.config).await.unwrap();
    assert!(matches!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(_)
    ));
    assert_eq!(session.persistence().unwrap().session_id, thread);
    session.close().await.unwrap();
    let requests = fixture.requests();
    let start = &requests
        .iter()
        .find(|request| request["method"] == "thread/start")
        .unwrap()["params"];
    assert_eq!(
        start["approvalPolicy"]["granular"]["sandbox_approval"],
        true
    );
    assert_eq!(start["sandbox"], "workspace-write");
    assert_eq!(
        start["config"]["mcp_servers"]["docs"]["tools"]["search"]["approval_mode"],
        "approve"
    );
    let turns: Vec<_> = requests
        .iter()
        .filter(|request| request["method"] == "turn/start")
        .collect();
    assert_eq!(
        turns[0]["params"]["sandboxPolicy"],
        json!({"type":"workspaceWrite","networkAccess":true,"excludeSlashTmp":true,"writableRoots":["/tmp/fixture"]})
    );
    assert_eq!(turns[1]["params"]["sandboxPolicy"]["type"], "readOnly");
    let resumed = &requests
        .iter()
        .find(|request| request["method"] == "thread/resume")
        .unwrap()["params"];
    assert_eq!(resumed["config"], json!({}));
    assert_eq!(resumed["approvalPolicy"], "never");
}

#[tokio::test]
async fn thread_usage_notifications_without_turn_identity_are_retained() {
    let fixture = Fixture::new();
    let client = fixture.client();
    let spec = fixture.spec();
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("usage", &spec.config).await.unwrap();
    let AgentTurnEvent::Usage(usage) = terminal(session.as_mut()).await.unwrap() else {
        panic!("expected native usage before completion");
    };
    assert_eq!(usage.context_window_used_tokens, Some(107));
    assert_eq!(usage.cached_input_tokens, Some(30));
    assert_eq!(usage.context_window_max_tokens, Some(200_000));
    assert!(matches!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(_)
    ));
    session.close().await.unwrap();
}

/// Run one turn of `text`, returning its id, request segments and snapshot count.
async fn usage_turn(
    session: &mut dyn AgentSession,
    text: &str,
    config: &StoredAgentConfig,
) -> (
    String,
    Vec<provider_core::ports::usage_ledger::RequestUsage>,
    usize,
) {
    let turn = session.start_turn(text, config).await.unwrap();
    let mut requests = Vec::new();
    let mut snapshots = 0;
    loop {
        match terminal(session).await.unwrap() {
            AgentTurnEvent::RequestUsage(request) => requests.push(request),
            AgentTurnEvent::Usage(_) => snapshots += 1,
            AgentTurnEvent::Completed(_) => return (turn, requests, snapshots),
            event => assert!(!matches!(event, AgentTurnEvent::Failed)),
        }
    }
}

fn segment_ids(requests: &[provider_core::ports::usage_ledger::RequestUsage]) -> Vec<&str> {
    requests
        .iter()
        .map(|request| request.segment_id.as_str())
        .collect()
}

#[tokio::test]
async fn request_usage_is_deduplicated_by_running_total_and_queued_before_completion() {
    let fixture = Fixture::new();
    let client = fixture.client();
    let spec = fixture.spec();
    let mut session = client.create_session(&spec).await.unwrap();
    assert!(session.reports_token_usage());
    let (turn, requests, snapshots) =
        usage_turn(session.as_mut(), "request-usage", &spec.config).await;
    assert_eq!(
        snapshots, 4,
        "every notification still publishes its snapshot"
    );
    assert_eq!(
        segment_ids(&requests),
        [format!("codex:{turn}:107"), format!("codex:{turn}:150")]
    );
    assert_eq!(
        (
            requests[0].input_tokens,
            requests[0].cache_read_tokens,
            requests[0].output_tokens,
            requests[0].reasoning_tokens
        ),
        (70, 30, 7, Some(3))
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn request_usage_cursor_restarts_with_a_relaunched_app_server() {
    let fixture = Fixture::new();
    let client = fixture.client();
    let mut spec = fixture.spec();
    let mut session = client.create_session(&spec).await.unwrap();
    usage_turn(session.as_mut(), "request-usage", &spec.config).await;
    // A changed system prompt relaunches the app server and resumes the same thread.
    spec.config.system_prompt = Some("relaunch".to_owned());

    let (turn, requests, _) = usage_turn(session.as_mut(), "request-usage", &spec.config).await;

    assert_eq!(
        segment_ids(&requests),
        [format!("codex:{turn}:107"), format!("codex:{turn}:150")],
        "lower totals from the new process are accepted"
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn usage_replayed_on_resume_adds_no_segment_to_the_next_turn() {
    let fixture = Fixture::new();
    fixture.mode("replay-usage");
    let client = fixture.client();
    let spec = fixture.spec();
    let mut session = client.create_session(&spec).await.unwrap();
    usage_turn(session.as_mut(), "request-usage", &spec.config).await;
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();
    let mut resumed = client
        .resume_session(&handle, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();

    // The resumed app server re-reports the previous turn's last usage under that turn.
    let (_, requests, snapshots) = usage_turn(resumed.as_mut(), "after-resume", &spec.config).await;

    assert_eq!(
        snapshots, 1,
        "the replayed snapshot still reaches the context meter"
    );
    assert_eq!(segment_ids(&requests), Vec::<&str>::new());
    resumed.close().await.unwrap();
}

#[tokio::test]
async fn sub_agent_usage_counts_toward_the_active_turn_until_its_terminal_event() {
    let fixture = Fixture::new();
    let client = fixture.client();
    let spec = fixture.spec();
    let mut session = client.create_session(&spec).await.unwrap();
    let child = format!("child-{}", session.persistence().unwrap().session_id);

    // The child reports 40 twice and 70 while running, 90 after its turn and 120 after ours.
    let (turn, requests, snapshots) =
        usage_turn(session.as_mut(), "subagent-usage", &spec.config).await;

    assert_eq!(
        snapshots, 0,
        "a child's usage never replaces the parent's snapshot"
    );
    assert_eq!(
        segment_ids(&requests),
        [
            format!("codex:{turn}:{child}:40"),
            format!("codex:{turn}:{child}:70")
        ]
    );
    assert!(
        requests
            .iter()
            .all(|request| request.parent.as_deref() == Some(child.as_str()))
    );
    assert_eq!(
        (
            requests[0].input_tokens,
            requests[0].cache_read_tokens,
            requests[0].output_tokens
        ),
        (15, 5, 3)
    );
    let late = tokio::time::timeout(Duration::from_millis(300), async {
        loop {
            if let Some(AgentTurnEvent::RequestUsage(request)) = session.poll_turn().unwrap() {
                return request;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await;
    assert!(
        late.is_err(),
        "usage after the terminal event belongs to no call"
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn a_ticket_worker_keeps_every_ait_tool_and_its_approval_settings() {
    let fixture = Fixture::new();
    let client = fixture.client();
    let build = || Box::new(client.clone()) as Box<dyn AgentClient>;
    let adapter = provider::testing::agent_mcp::Adapter {
        client: &build,
        spec: fixture.spec(),
        openings: &Vec::new,
        prompts: true,
    };

    let stored = provider::testing::agent_mcp::open_worker(&adapter, &"w".repeat(64)).await;

    let started: Vec<Value> = fixture
        .requests()
        .into_iter()
        .filter(|request| request["method"] == "thread/start")
        .collect();
    let ait = &started[0]["params"]["config"]["mcp_servers"]["ait"];
    assert_eq!(ait["http_headers"]["X-Ait-Agent-Id"], "agent-worker");
    for key in ["enabled_tools", "default_tools_approval_mode", "tools"] {
        assert!(ait.get(key).is_none(), "{key}: {ait}");
    }
    assert_eq!(stored.tool_policy, None);
    assert!(!client.additive_tool_preapproval());
}

fn user_servers(fixture: &Fixture) {
    std::fs::write(
        fixture.cwd.join("native-config.json"),
        json!({"mcp_servers":{
            "bonsai_staging":{"url":"https://staging.example.invalid/mcp","enabled":true},
            "off":{"url":"https://off.example.invalid/mcp","enabled":false},
            "local":{"command":"node","args":["server.js"]}},
            "plugins":{"github@openai-curated":{"enabled":true}}})
        .to_string(),
    )
    .unwrap();
}

#[tokio::test]
async fn mcp_inventory_lists_the_enabled_servers_of_the_effective_configuration() {
    let fixture = Fixture::new();
    user_servers(&fixture);

    let mut servers = fixture.client().mcp_servers(&fixture.spec()).await.unwrap();

    servers.sort_by(|left, right| left["name"].as_str().cmp(&right["name"].as_str()));
    assert_eq!(
        servers,
        [
            json!({"name":"bonsai_staging","url":"https://staging.example.invalid/mcp",
                "type":"http","product":null}),
            json!({"name":"local","url":null,"type":"stdio","product":null}),
        ]
    );
    let read = fixture
        .requests()
        .into_iter()
        .find(|request| request["method"] == "config/read")
        .unwrap();
    assert_eq!(read["params"]["cwd"], json!(fixture.spec().cwd));
}

#[tokio::test]
async fn a_strict_thread_switches_off_every_inherited_server_plugin_and_app() {
    let fixture = Fixture::new();
    user_servers(&fixture);
    let mut spec = fixture.spec();
    spec.config = serde_json::from_value(json!({
        "toolPolicy":{"preapproved":[],"mcp":{"inherited":"none","keep":["bonsai_staging"]}},
        "mcpServers":{"bonsai_run":{"type":"http","url":"http://localhost:8860/mcp"}}}))
    .unwrap();

    let mut session = fixture.client().create_session(&spec).await.unwrap();
    session.close().await.unwrap();

    let start = fixture
        .requests()
        .into_iter()
        .find(|request| request["method"] == "thread/start")
        .unwrap();
    let config = &start["params"]["config"];
    assert_eq!(config["mcp_servers"]["local"], json!({"enabled":false}));
    assert_eq!(config["mcp_servers"]["off"], json!({"enabled":false}));
    assert!(config["mcp_servers"].get("bonsai_staging").is_none());
    assert_eq!(
        config["mcp_servers"]["bonsai_run"]["url"],
        "http://localhost:8860/mcp"
    );
    assert_eq!(
        config["plugins"]["github@openai-curated"],
        json!({"enabled":false})
    );
    assert_eq!(config["features"]["apps"], false);
}
