use super::*;
use model::share::ShareRole;

#[tokio::test]
async fn read_only_guests_cannot_modify_resources_even_on_a_whole_host() {
    for kind in [
        ResourceKind::Workspace,
        ResourceKind::Project,
        ResourceKind::Node,
    ] {
        let mut guest = Guest::with(kind).await;
        guest.session.visitor.permission = ShareRole::Viewer;
        guest
            .personal_params(
                "workspace.get.request",
                json!({"workspaceId":guest.fixture.shared}),
            )
            .await;
        for method in [
            "agent.message.send.request",
            "agent.permission.resolve.request",
            "workspace.script.start.request",
            "workspace.notepad.write.request",
            "terminal.create.request",
            "fs.file.write.request",
            "checkout.push.request",
            "checkout.pr.update.request",
            "checkout.github.change.request",
            "workspace.pr_follow.set.request",
            "checkout.pr.rerun.request",
            "share.set.request",
            "rules.set.request",
            "daemon.config.set.request",
            "browser.host.register.request",
        ] {
            assert_eq!(
                guest.refused(method, json!({})).await,
                ErrorCode::Forbidden,
                "{method}"
            );
        }
        assert!(guest.session.registration.record_terminal("own".into()));
        assert!(terminals::owned(&guest.session, "own").is_err());
        assert_eq!(
            event(
                &guest.session,
                "terminal.input",
                &json!({"terminalId":"own"})
            ),
            EventDecision::Refuse(ErrorCode::Forbidden)
        );
    }
}

#[tokio::test]
async fn write_only_cannot_read_or_subscribe_and_read_write_cannot_administer() {
    let mut guest = Guest::with(ResourceKind::Node).await;
    guest.session.visitor.permission = ShareRole::Submitter;
    for method in [
        "workspace.list.request",
        "agent.list.request",
        "terminal.subscribe.request",
        "agent.timeline.set_subscription.request",
        "fs.file.download_token.request",
        "checkout.diff.get.request",
        "checkout.github.browse.request",
        "github.account.request",
        "checkout.pr.diff.request",
        "server.status.subscribe",
        "bot.get.request",
    ] {
        assert_eq!(
            guest.refused(method, json!({})).await,
            ErrorCode::Forbidden,
            "{method}"
        );
    }
    guest.session.visitor.permission = ShareRole::Collaborator;
    for method in [
        "daemon.config.set.request",
        "server.shutdown.request",
        "share.set.request",
        "rules.set.request",
        "bot.update.request",
        "project.remove.request",
        "browser.tunnel.open.request",
    ] {
        assert_eq!(
            guest.refused(method, json!({})).await,
            ErrorCode::Forbidden,
            "{method}"
        );
    }
    assert!(terminals::owned(&guest.session, "owner").is_err());
    guest
        .forwarded(
            "workspace.script.start.request",
            json!({"workspaceId":guest.fixture.shared}),
        )
        .await;
}

#[tokio::test]
async fn submitters_only_create_plain_tasks_with_host_assigned_identity() {
    let mut guest = Guest::new().await;
    guest.session.visitor.permission = ShareRole::Submitter;
    for method in [
        "agent.create.request",
        "terminal.create.request",
        "fs.file.write.request",
        "workspace.notepad.write.request",
        "agent.message.send.request",
    ] {
        assert_eq!(guest.refused(method, json!({})).await, ErrorCode::Forbidden);
    }
    let params = json!({"prompt":" test ","provider":"codex","labels":{"ait.guest.user-id":"spoof"},"config":{"cwd":guest.outside()},"subscribe":true});
    assert!(matches!(
        guest
            .decide("share.task.submit.request", params.clone())
            .await,
        Decision::Private(_, Private::Inbox)
    ));
    let task = inbox::submission(&guest.session, &guest.fixture.api.shared, &params)
        .await
        .unwrap();
    assert_eq!(task["config"]["cwd"], guest.root());
    assert_eq!(task["initialPrompt"], "test");
    assert_eq!(task["labels"]["ait.guest.task"], "test");
    assert_eq!(task["subscribe"], false);
    assert!(!task["labels"].to_string().contains("spoof"));
    assert!(
        task["labels"]
            .to_string()
            .contains(&guest.visitor.user_id.to_string())
    );
}

#[tokio::test]
async fn single_timeline_never_opens_parents_siblings_or_owner_credentials() {
    let mut guest = Guest::new().await;
    let id = uuid::Uuid::new_v4().to_string();
    guest.session.visitor.resource_kind = ResourceKind::Agent;
    guest.session.visitor.resource_key = id.clone();
    guest.session.visitor.permission = ShareRole::Viewer;
    assert!(matches!(
        guest
            .decide("agent.timeline.get.request", json!({"agentId":id}))
            .await,
        Decision::Private(_, Private::AgentTimeline)
    ));
    for method in [
        "agent.get.request",
        "workspace.get.request",
        "agent.list.request",
        "agent.message.send.request",
        "terminal.list.request",
        "agent.timeline.set_subscription.request",
    ] {
        assert_eq!(
            guest
                .refused(
                    method,
                    json!({"agentId":id,"workspaceId":guest.fixture.shared})
                )
                .await,
            ErrorCode::Forbidden
        );
    }
    for other in ["sibling", &id[..8]] {
        assert_eq!(
            guest
                .refused("agent.timeline.get.request", json!({"agentId":other}))
                .await,
            ErrorCode::Forbidden
        );
    }
}

#[test]
fn host_clock_changes_guest_policy_at_local_boundaries() {
    let at = |day, hour, minute| {
        let date = chrono::NaiveDate::from_ymd_opt(2026, 12, day).unwrap();
        access::time_at(date.and_hms_opt(hour, minute, 0).unwrap())
    };
    assert!(!at(11, 21, 59).night);
    assert!(at(11, 22, 0).night);
    assert!(!at(11, 23, 59).weekend);
    assert!(at(12, 0, 0).weekend);
    assert!(at(13, 7, 59).night);
    assert!(!at(13, 8, 0).night);
    assert!(at(13, 23, 59).weekend);
    assert!(!at(14, 0, 0).weekend);
}

#[tokio::test]
async fn task_receipts_exclude_other_visitors_and_workspaces_even_on_the_same_share() {
    let (mut guest, execution) = btw::guest_with_agent_directory().await;
    guest.session.visitor.permission = ShareRole::Submitter;
    let tasks = guest.private("share.task.list.request", json!({})).await;
    assert_eq!(
        tasks,
        json!({"tasks":[{
            "id":"guest-agent","title":"Fix sign-in","status":"closed",
            "createdAt":"2026-11-13T00:00:00.000Z"
        }]})
    );
    let other = model::share::Visitor {
        user_id: uuid::Uuid::new_v4(),
        ..guest.visitor.clone()
    };
    guest.session = admit_visitor(&guest.fixture.api.shared, &other)
        .await
        .unwrap();
    guest.session.visitor.permission = ShareRole::Submitter;
    assert_eq!(
        guest.private("share.task.list.request", json!({})).await,
        json!({"tasks":[]})
    );
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn recent_denials_are_owner_only_bounded_and_omit_untrusted_input() {
    let mut guest = Guest::new().await;
    guest.session.visitor.permission = ShareRole::Viewer;
    for _ in 0..12 {
        assert_eq!(
            guest
                .refused(
                    "agent.message.send.request",
                    json!({"text":"private-input"})
                )
                .await,
            ErrorCode::Forbidden
        );
    }
    assert_eq!(
        guest.refused("rules.list.request", json!({})).await,
        ErrorCode::Forbidden
    );
    assert_eq!(
        guest.refused("private-input", json!({})).await,
        ErrorCode::Forbidden
    );
    let shares = &guest.fixture.api.shared.shares;
    let rules = shares.rules();
    let entries = rules["recentDenials"].as_array().unwrap();
    assert_eq!(entries.len(), 10);
    assert_eq!(entries[0]["method"], "rules.list.request");
    assert_eq!(entries[1]["method"], "agent.message.send.request");
    assert_eq!(entries[1]["userId"], guest.visitor.user_id.to_string());
    assert!(!rules.to_string().contains("private-input"));
    assert!(shares.list().get("recentDenials").is_none());
}

#[tokio::test]
async fn single_agent_collaborators_only_send_plain_idle_text_to_the_exact_agent() {
    let mut guest = Guest::new().await;
    let id = uuid::Uuid::new_v4().to_string();
    let message = uuid::Uuid::new_v4();
    guest.session.visitor.resource_kind = ResourceKind::Agent;
    guest.session.visitor.resource_key = id.clone();
    guest.session.visitor.permission = ShareRole::Collaborator;
    let method = "agent.message.send.request";
    assert!(advertises(&guest.session, method));
    let params = json!({"agentId":id,"text":" hello ","messageId":message,
        "author":{"kind":"owner"},"waiterAgentId":"other","activeTurnBehavior":"interrupt",
        "attachments":[{"path":"private"}],"quotaFailureId":message});
    assert_eq!(
        guest.forwarded(method, params).await,
        json!({"agentId":id,"text":"hello","messageId":message,"activeTurnBehavior":"idle"})
    );
    for other in ["sibling", &id[..8]] {
        assert_eq!(
            guest
                .refused(
                    method,
                    json!({"agentId":other,"text":"hello","messageId":message})
                )
                .await,
            ErrorCode::Forbidden
        );
    }
    for method in [
        "agent.permission.resolve.request",
        "agent.cancel.request",
        "agent.get.request",
        "agent.create.request",
    ] {
        assert_eq!(
            guest.refused(method, json!({"agentId":id})).await,
            ErrorCode::Forbidden
        );
    }
    for text in ["", " /command"] {
        assert_eq!(
            guest
                .refused(
                    method,
                    json!({"agentId":id,"text":text,"messageId":message})
                )
                .await,
            ErrorCode::InvalidMessage
        );
    }
    assert_eq!(
        guest
            .refused(
                method,
                json!({"agentId":id,"text":"ok","messageId":"host:restart:1"})
            )
            .await,
        ErrorCode::InvalidMessage
    );
}

fn everyone(operation: authz::Operation, allow: bool) -> Arc<authz::Policies> {
    Arc::new(
        authz::Policies::compile(vec![authz::Rule {
            subject: authz::Subject::Everyone,
            operation,
            share_id: None,
            when: authz::When::Always,
            allow,
        }])
        .unwrap(),
    )
}

#[tokio::test]
async fn whole_host_denials_cover_discovery_requests_events_and_responses() {
    let mut guest = Guest::with(ResourceKind::Node).await;
    let status = "daemon.get_status.request";
    let upload = "file.upload.request";
    let config = "project.config.write.request";
    let restart = "server.restart.request";
    let audio = "voice.audio.chunk";
    let response = "browser.automation.execute.response";
    guest.session.registration.policies = everyone(authz::Operation::Write, false);
    for method in [
        upload,
        config,
        "daemon.config.set.request",
        "agent.resume.request",
    ] {
        assert!(!advertises(&guest.session, method));
        assert_eq!(guest.refused(method, json!({})).await, ErrorCode::Forbidden);
    }
    assert!(!accepts(&guest.session, upload, InboundKind::Request));
    assert_eq!(
        event(&guest.session, audio, &json!({})),
        EventDecision::Refuse(ErrorCode::Forbidden)
    );
    assert!(!accepts(&guest.session, response, InboundKind::Response));
    guest.forwarded(status, json!({})).await;
    guest.forwarded(restart, json!({})).await;

    guest.session.registration.policies = everyone(authz::Operation::Read, false);
    for method in [
        status,
        "schedule.logs.request",
        "bot.history.get.request",
        "browser.tunnel.read.request",
    ] {
        assert!(!advertises(&guest.session, method));
        assert_eq!(guest.refused(method, json!({})).await, ErrorCode::Forbidden);
    }
    guest.forwarded(config, json!({})).await;
    guest.forwarded(restart, json!({})).await;
}

#[tokio::test]
async fn connection_listing_remains_available_when_modifications_are_denied() {
    let mut guest = Guest::with(ResourceKind::Node).await;
    let method = "provider.connection.request";
    let params = |action: &str| json!({"provider":"ait","action":{"type":action}});
    guest.session.registration.policies = everyone(authz::Operation::Write, false);
    assert!(advertises(&guest.session, method));
    guest.forwarded(method, params("list")).await;
    for action in ["save", "test", "refresh", "delete", "unknown"] {
        assert_eq!(
            guest.refused(method, params(action)).await,
            ErrorCode::Forbidden
        );
    }
    guest.session.registration.policies = everyone(authz::Operation::Read, false);
    assert!(!advertises(&guest.session, method));
    assert_eq!(
        guest.refused(method, params("list")).await,
        ErrorCode::Forbidden
    );
}

#[tokio::test]
async fn read_and_write_permits_cannot_grant_whole_host_access() {
    let mut guest = Guest::with(ResourceKind::Node).await;
    guest.session.visitor.permission = ShareRole::Collaborator;
    for operation in [authz::Operation::Read, authz::Operation::Write] {
        guest.session.registration.policies = everyone(operation, true);
        for method in [
            "daemon.get_status.request",
            "project.config.write.request",
            "server.shutdown.request",
        ] {
            assert!(!advertises(&guest.session, method));
            assert_eq!(guest.refused(method, json!({})).await, ErrorCode::Forbidden);
        }
    }
}

#[tokio::test]
async fn owner_permits_cannot_open_an_inbox_or_a_read_only_agent() {
    let mut guest = Guest::new().await;
    guest.session.visitor.permission = ShareRole::Submitter;
    guest.session.registration.policies = everyone(authz::Operation::Read, true);
    assert!(advertises(&guest.session, "share.task.list.request"));
    assert!(advertises(&guest.session, "share.task.submit.request"));
    let info = guest.private("server.info", json!({})).await;
    let methods = info["implemented_capabilities"].as_array().unwrap();
    assert!(!methods.iter().any(|name| name == "workspace.list.request"));
    for method in [
        "workspace.list.request",
        "agent.list.request",
        "terminal.input",
    ] {
        assert!(!advertises(&guest.session, method));
        assert_eq!(guest.refused(method, json!({})).await, ErrorCode::Forbidden);
    }
    guest.session.visitor.resource_kind = ResourceKind::Agent;
    let method = "agent.message.send.request";
    let params = json!({"agentId":guest.session.visitor.resource_key,"messageId":uuid::Uuid::new_v4(),"text":"hello"});
    for (role, allow) in [(ShareRole::Viewer, true), (ShareRole::Collaborator, false)] {
        guest.session.visitor.permission = role;
        guest.session.registration.policies = everyone(authz::Operation::Write, allow);
        assert!(advertises(&guest.session, "agent.timeline.get.request"));
        assert!(!advertises(&guest.session, method));
        assert_eq!(
            guest.refused(method, params.clone()).await,
            ErrorCode::Forbidden
        );
    }
}

#[tokio::test]
async fn own_sessions_filter_lists_and_check_every_resolved_id() {
    use model::share::{AgentVisibility, CustomAccess};
    let (mut guest, execution) = btw::guest_with_agent_directory().await;
    guest.session.visitor.permission = ShareRole::Custom(CustomAccess {
        agents: AgentVisibility::Own,
        ..CustomAccess::default()
    });
    for method in ["agent.list.request", "agent.history.get.request"] {
        let reply = guest
            .private(
                method,
                json!({
                    "filter":{"labels":{"ait.guest.user-id":"someone-else"}}
                }),
            )
            .await;
        let entries = reply["entries"].as_array().expect("session page");
        assert!(
            entries
                .iter()
                .all(|entry| entry["agent"]["id"] == "guest-agent")
        );
        if method == "agent.list.request" {
            assert_eq!(entries.len(), 1);
        }
    }
    guest
        .personal_params("agent.get.request", json!({"agentId":"guest-agent"}))
        .await;
    for method in [
        "agent.get.request",
        "agent.timeline.get.request",
        "agent.message.send.request",
    ] {
        assert_eq!(
            guest
                .refused(method, json!({"agentId":"owner-agent"}))
                .await,
            ErrorCode::Forbidden
        );
    }
    assert_eq!(
        guest
            .refused(
                "agent.timeline.set_subscription.request",
                json!({"agentIds":["guest-agent","owner-agent"]})
            )
            .await,
        ErrorCode::Forbidden
    );
    assert!(!advertises(&guest.session, "terminal.input"));
    assert!(!advertises(&guest.session, "workspace.mark_unread.request"));
    execution.shutdown().await.expect("stop fixture");
}
