use super::*;

#[test]
fn only_long_agent_waits_extend_the_ordinary_deadlines() {
    for name in ["agent_wait", "wait_for_agent"] {
        let (tool, _) = catalog::resolve(name).unwrap();
        let schema = tool.schema(None);
        let mut call = ToolCall {
            tool,
            arguments: json!({"agentId":"target"}),
            caller: None,
        };
        assert!(validation::matches(&schema, &call.arguments));
        assert_eq!(call.extra_wait(), Duration::ZERO);
        for (millis, extra) in [(1, 0), (45_000, 0), (45_001, 1), (600_000, 555_000)] {
            call.arguments["timeoutMs"] = json!(millis);
            assert!(validation::matches(&schema, &call.arguments));
            assert_eq!(call.extra_wait(), Duration::from_millis(extra));
        }
        for invalid in [0, 600_001] {
            call.arguments["timeoutMs"] = json!(invalid);
            assert!(!validation::matches(&schema, &call.arguments));
        }
    }

    let (tool, _) = catalog::resolve("script_run_wait").unwrap();
    assert_eq!(
        tool.input_schema["properties"]["timeoutMs"]["maximum"],
        45_000
    );
    let other = ToolCall {
        tool,
        arguments: json!({"timeoutMs":600_000}),
        caller: None,
    };
    assert_eq!(other.extra_wait(), Duration::ZERO);
}

#[test]
fn catalog_has_unique_registered_methods_and_closed_schemas() {
    let mut names = std::collections::BTreeSet::new();
    let methods: Vec<_> = crate::capabilities::implemented_methods()
        .map(|method| method.name)
        .collect();
    for tool in catalog::all() {
        assert!(names.insert(&tool.name));
        for method in &tool.methods {
            assert!(
                methods.contains(&method.as_str()),
                "{}: {method}",
                tool.name
            );
        }
        let descriptor = tool.descriptor(None);
        assert_eq!(descriptor["inputSchema"]["type"], "object");
        assert_eq!(descriptor["inputSchema"]["additionalProperties"], false);
        assert!(descriptor["description"].as_str().unwrap().len() > 10);
        assert!(!validation::matches(
            &tool.input_schema,
            &json!({"unexpected":true})
        ));
    }
}

#[test]
fn mcp_server_management_is_never_a_daemon_tool() {
    for tool in catalog::all() {
        assert!(
            !tool.methods.iter().any(|m| m.starts_with("agent.mcp.")),
            "{}",
            tool.name
        );
    }
}

#[test]
fn negotiates_supported_versions_and_latest_for_unknown_clients() {
    for version in VERSIONS.iter().copied().chain(["future"]) {
        let result = initialize(&json!({"protocolVersion":version,"capabilities":{},"clientInfo":{"name":"test","version":"1"}}), None).unwrap();
        assert_eq!(
            result["protocolVersion"],
            if version == "future" {
                "2025-11-25"
            } else {
                version
            }
        );
        assert_eq!(result["serverInfo"]["name"], "ait-daemon");
        assert_eq!(result["capabilities"], json!({"tools":{}}));
    }
    assert!(initialize(&json!({}), None).is_err());
    assert!(initialize(&json!({"protocolVersion":"2025-03-26"}), None).is_err());
}

#[test]
fn checks_header_media_types_and_protocol_versions() {
    let mut headers = HeaderMap::new();
    assert_eq!(
        validate_headers(&headers).unwrap_err().0,
        StatusCode::UNSUPPORTED_MEDIA_TYPE
    );
    headers.insert(
        "content-type",
        "application/json; charset=utf-8".parse().unwrap(),
    );
    assert_eq!(
        validate_headers(&headers).unwrap_err().0,
        StatusCode::NOT_ACCEPTABLE
    );
    headers.insert(
        "accept",
        "application/json, text/event-stream".parse().unwrap(),
    );
    assert!(validate_headers(&headers).is_ok());
    headers.insert("mcp-protocol-version", "invalid".parse().unwrap());
    assert_eq!(
        validate_headers(&headers).unwrap_err().0,
        StatusCode::BAD_REQUEST
    );
    headers.insert("mcp-protocol-version", "2025-11-25".parse().unwrap());
    assert!(validate_headers(&headers).is_ok());
    headers.insert(
        "accept",
        "application/json, text/event-stream;q=0".parse().unwrap(),
    );
    assert_eq!(
        validate_headers(&headers).unwrap_err().0,
        StatusCode::NOT_ACCEPTABLE
    );
}

#[test]
fn validation_rejects_unknown_nested_fields_invalid_ranges_and_types() {
    let schema = json!({"type":"object","required":["count"],"additionalProperties":false,
        "properties":{"count":{"type":"integer","minimum":1,"maximum":5},
            "text":{"type":["string","null"],"minLength":1,"maxLength":3},
            "flags":{"type":"array","items":{"type":"boolean"}},
            "labels":{"type":"object","additionalProperties":{"type":"string"}},
            "mode":{"type":"string","enum":["yes","no"]}}});
    assert!(validation::matches(
        &schema,
        &json!({"count":3,"text":"中文","flags":[true],"labels":{"a":"b"},"mode":"yes"})
    ));
    assert!(validation::matches(
        &schema,
        &json!({"count":3,"text":null})
    ));
    for invalid in [
        json!({}),
        json!({"count":0}),
        json!({"count":6}),
        json!({"count":1.5}),
        json!({"count":3,"text":""}),
        json!({"count":3,"text":"1234"}),
        json!({"count":3,"flags":[1]}),
        json!({"count":3,"labels":{"a":false}}),
        json!({"count":3,"mode":"wrong"}),
        json!({"count":3,"extra":true}),
    ] {
        assert!(!validation::matches(&schema, &invalid), "{invalid}");
    }
}

#[test]
fn tool_errors_are_safe_and_visible_while_structured_results_keep_text() {
    let success = tool_result(Ok(json!({"count":3})));
    assert_eq!(success["structuredContent"]["count"], 3);
    assert_eq!(success["content"][0]["text"], "{\"count\":3}");
    assert_eq!(success["isError"], false);
    for value in [
        json!({"error":"missing"}),
        json!({"success":false}),
        json!({"accepted":false}),
    ] {
        assert_eq!(tool_result(Ok(value))["isError"], true);
    }
    let failure = tool_result(Err(model::ErrorCode::InvalidMessage.into()));
    assert_eq!(failure["isError"], true);
    assert!(failure.get("structuredContent").is_none());
    for id in [Value::Null, json!(true), json!(1.2), json!({})] {
        assert!(!valid_id(&id, true));
    }
    for id in [json!(1), json!("request")] {
        assert!(valid_id(&id, true));
    }
    assert!(valid_id(&Value::Null, false));
}

#[test]
fn every_catalog_tool_has_an_explicit_access_class() {
    let table: std::collections::BTreeSet<_> = domain::bot::permissions::TOOLS
        .iter()
        .map(|(name, _)| *name)
        .collect();
    for tool in catalog::all() {
        assert!(table.contains(tool.name.as_str()), "{}", tool.name);
    }
    assert_eq!(table.len(), catalog::all().len());
}

#[test]
fn names_lead_with_a_known_domain_and_end_with_a_known_verb() {
    const DOMAINS: [&str; 14] = [
        "agent",
        "host",
        "workspace",
        "script",
        "terminal",
        "schedule",
        "heartbeat",
        "provider",
        "profile",
        "permission",
        "notepad",
        "bot",
        "ticket",
        "browser",
    ];
    const VERBS: [&str; 23] = [
        "create", "list", "get", "update", "delete", "read", "write", "wait", "start", "stop",
        "pause", "resume", "run", "cancel", "archive", "rename", "set", "send", "prompt",
        "capture", "kill", "respond", "report",
    ];
    for tool in catalog::all() {
        let (domain, rest) = tool.name.split_once('_').unwrap();
        assert!(DOMAINS.contains(&domain), "{}", tool.name);
        let verb = rest.rsplit('_').next().unwrap();
        // `bot_overview` is the one tool named for what it returns.
        assert!(
            VERBS.contains(&verb) || domain == "browser" || tool.name == "bot_overview",
            "{}",
            tool.name
        );
        let descriptor = tool.descriptor(None);
        assert!(!descriptor["title"].as_str().unwrap().is_empty());
        assert_eq!(descriptor["annotations"]["title"], descriptor["title"]);
    }
}

#[test]
fn only_archiving_killing_and_deleting_tools_are_destructive() {
    let destructive: Vec<_> = catalog::all()
        .iter()
        .filter(|tool| tool.descriptor(None)["annotations"]["destructiveHint"] == true)
        .map(|tool| tool.name.as_str())
        .collect();
    assert_eq!(
        destructive,
        [
            "agent_archive",
            "workspace_archive",
            "terminal_kill",
            "schedule_delete",
            "heartbeat_delete",
            "browser_close_tab"
        ]
    );
    for tool in catalog::all() {
        let annotations = &tool.descriptor(None)["annotations"];
        assert!(annotations["readOnlyHint"] == false || annotations["destructiveHint"] == false);
    }
}

#[test]
fn caller_context_follows_the_credential_and_rejects_other_headers() {
    let scoped = |kind| {
        Identity::Scoped(Scope {
            caller: Caller {
                root: "wks_root".to_owned(),
                kind,
            },
            grant: bot::mcp::Grant {
                permissions: domain::bot::permissions::BotPermissions::default(),
                workspaces: std::collections::BTreeSet::new(),
                access: domain::bot::permissions::ChannelAccess::Same,
            },
        })
    };
    let agent = Identity::Agent("agent".to_owned());
    assert_eq!(claimed(&Identity::Host, None), Ok(None));
    assert_eq!(claimed(&Identity::Host, Some("agent")), Ok(Some("agent")));
    assert_eq!(claimed(&agent, None), Ok(Some("agent")));
    assert_eq!(claimed(&agent, Some("agent")), Ok(Some("agent")));
    assert_eq!(
        claimed(&agent, Some("other")),
        Err((-32602, "Caller does not match credential"))
    );
    let bot = scoped(CallerKind::Bot {
        bot_id: domain::BotId::generate(),
        conversation_id: domain::ConversationId::generate(),
        session_id: "session".to_owned(),
    });
    assert_eq!(claimed(&bot, None), Ok(None));
    assert_eq!(claimed(&bot, Some("session")), Ok(None));
    let subtree = scoped(CallerKind::Subtree {
        agent_id: "child".to_owned(),
        ticket: None,
    });
    assert_eq!(claimed(&subtree, None), Ok(Some("child")));
    assert_eq!(claimed(&subtree, Some("child")), Ok(Some("child")));
    for (scope, header) in [(&bot, "child"), (&subtree, "session")] {
        assert_eq!(
            claimed(scope, Some(header)),
            Err((-32602, "Caller does not match credential"))
        );
    }
}

#[tokio::test]
async fn a_detached_call_holds_its_permit_until_it_ends_and_is_dropped_at_its_own_bound() {
    let budget = Arc::new(tokio::sync::Semaphore::new(1));
    let wait = Duration::from_millis(1);
    let tasks = tokio_util::task::TaskTracker::new();
    let (release, released) = tokio::sync::oneshot::channel::<()>();
    let slow = async move {
        let _ = released.await;
        1
    };
    let permit = budget.clone().try_acquire_owned().unwrap();

    let waited = bounded(&tasks, slow, permit, Some(Duration::from_secs(5)), wait).await;
    let while_running = budget.available_permits();
    release.send(()).unwrap();
    tasks.close();
    tokio::time::timeout(Duration::from_secs(5), tasks.wait())
        .await
        .unwrap();

    assert_eq!((waited, while_running), (None, 0));
    assert_eq!(budget.available_permits(), 1);

    // A creation that never ends is dropped at the detached bound and frees its permit.
    let tasks = tokio_util::task::TaskTracker::new();
    let (alive, dropped) = tokio::sync::oneshot::channel::<()>();
    let stuck = async move {
        let _alive = alive;
        std::future::pending::<()>().await;
    };
    let permit = budget.clone().try_acquire_owned().unwrap();
    let waited = bounded(&tasks, stuck, permit, Some(Duration::from_millis(20)), wait).await;
    tasks.close();
    let drained = tokio::time::timeout(Duration::from_secs(5), tasks.wait()).await;

    assert_eq!(waited, None);
    assert!(
        drained.is_ok(),
        "a stuck detached call kept the tracker open"
    );
    assert!(dropped.await.is_err(), "the stuck work was not dropped");
    assert_eq!(budget.available_permits(), 1);
}

#[tokio::test]
async fn a_detached_call_finishes_its_work_after_the_wait_times_out() {
    let tasks = tokio_util::task::TaskTracker::new();
    let work = |done: tokio::sync::oneshot::Sender<()>| async move {
        tokio::time::sleep(Duration::from_millis(50)).await;
        let _ = done.send(());
        7
    };
    let (detached_done, detached_finished) = tokio::sync::oneshot::channel();
    let (attached_done, attached_finished) = tokio::sync::oneshot::channel();

    let detach = Some(Duration::from_secs(5));
    let wait = Duration::from_millis(1);

    let detached = bounded(&tasks, work(detached_done), (), detach, wait).await;
    let attached = bounded(&tasks, work(attached_done), (), None, wait).await;
    let quick = bounded(&tasks, async { 3 }, (), detach, Duration::from_secs(5)).await;

    assert_eq!((detached, attached, quick), (None, None, Some(3)));
    assert!(detached_finished.await.is_ok(), "detached work was dropped");
    assert!(
        attached_finished.await.is_err(),
        "attached work outlived its wait"
    );
}
