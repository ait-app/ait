//! Whole-node administration is separate from narrower resource grants.
use super::*;

#[tokio::test]
async fn management_requires_a_whole_node_grant() {
    for kind in [
        ResourceKind::Workspace,
        ResourceKind::Project,
        ResourceKind::Node,
    ] {
        let guest = Guest::with(kind).await;
        for method in [
            "daemon.get_status.request",
            "daemon.config.get.request",
            "daemon.config.set.request",
            "daemon.config.reload.request",
            "daemon.update.request",
            "server.restart.request",
            "server.shutdown.request",
            "diagnostics.request",
            "schedule.list.request",
            "bot.get.request",
            "bot.notifications.list.request",
            "bot.ticket.list.request",
            "bot.ticket.get.request",
            "provider.usage.list.request",
            "provider.usage.ledger.request",
            "agent.skills.get_status.request",
            "agent.commands.list.v2.request",
            "session.events.set_subscription.request",
            "file.upload.request",
        ] {
            if kind == ResourceKind::Node {
                assert_eq!(
                    guest.forwarded(method, json!({})).await,
                    json!({}),
                    "{method}"
                );
            } else {
                assert_eq!(
                    guest.refused(method, json!({})).await,
                    ErrorCode::Forbidden,
                    "{method}"
                );
            }
        }
        for method in [
            "share.list.request",
            "share.set.request",
            "share.remove.request",
            "publication.authorize.request",
            "publication.stop.request",
            "publication.status.request",
            "provider.usage.get.request",
            "unknown.method",
            "daemon.unknown.request",
        ] {
            assert_eq!(
                guest.refused(method, json!({})).await,
                ErrorCode::Forbidden,
                "{method}"
            );
        }
    }
}

#[tokio::test]
async fn node_visitors_drive_and_resize_other_peoples_terminals() {
    let guest = Guest::with(ResourceKind::Node).await;
    for id in ["owner-terminal", "other-visitor-terminal"] {
        for method in ["terminal.kill.request", "terminal.rename.request"] {
            let params = json!({"terminalId": id, "title": "renamed"});
            assert_eq!(guest.forwarded(method, params.clone()).await, params);
        }
        assert_eq!(
            event(&guest.session, "terminal.input", &json!({"terminalId": id})),
            EventDecision::Forward
        );
        // Both binary input and resize use this guard in the connection dispatcher.
        assert!(terminals::owned(&guest.session, id).is_ok());
        let params = json!({"terminalId": id, "restore": {"size": {"cols": 100, "rows": 30}}});
        assert_eq!(
            guest
                .forwarded("terminal.subscribe.request", params.clone())
                .await,
            params
        );
    }
    guest
        .forwarded(
            "agent.items.close.request",
            json!({"terminalIds": ["owner-terminal"]}),
        )
        .await;
    assert_eq!(
        event(&guest.session, "push.register", &json!({})),
        EventDecision::Refuse(ErrorCode::Forbidden)
    );
    assert_eq!(
        event(&guest.session, "session.heartbeat", &json!({})),
        EventDecision::Drop
    );
    assert_eq!(
        event(&guest.session, "unknown.event", &json!({})),
        EventDecision::Refuse(ErrorCode::Forbidden)
    );
}

#[tokio::test]
async fn node_method_directions_and_authority_are_checked() {
    let node = Guest::with(ResourceKind::Node).await;
    assert!(accepts(
        &node.session,
        "server.restart.request",
        InboundKind::Request
    ));
    assert!(!accepts(
        &node.session,
        "server.restart.request",
        InboundKind::Event
    ));
    assert!(!accepts(
        &node.session,
        "share.set.request",
        InboundKind::Request
    ));
    assert!(!accepts(
        &node.session,
        "hub.shares.publish",
        InboundKind::Request
    ));
    assert!(!accepts(&node.session, "unknown", InboundKind::Request));
}

#[tokio::test]
async fn only_writing_whole_host_guests_change_the_projects_of_a_super_workspace() {
    use model::share::{
        AccessLevel, AgentControl, AgentVisibility, CustomAccess, GitAccess, ShareRole,
    };

    for method in [
        "workspace.member.add.request",
        "workspace.member.remove.request",
    ] {
        for kind in [ResourceKind::Workspace, ResourceKind::Project] {
            let guest = Guest::with(kind).await;
            // Not even in the workspace and with the project the share is for.
            let params = json!({
                "workspaceId": guest.fixture.shared,
                "projectId": guest.fixture.project,
            });
            assert_eq!(
                guest.refused(method, params).await,
                ErrorCode::Forbidden,
                "{method}"
            );
        }
        let mut guest = Guest::with(ResourceKind::Node).await;
        let params = json!({"workspaceId": "wks_super", "projectId": "prj_app"});
        for role in [ShareRole::Operate, ShareRole::Collaborator] {
            guest.session.visitor.permission = role;
            assert_eq!(
                guest.forwarded(method, params.clone()).await,
                params,
                "{method} {role:?}"
            );
        }
        let custom = ShareRole::Custom(CustomAccess {
            files: AccessLevel::Edit,
            download: true,
            agents: AgentVisibility::All,
            control: AgentControl::Own,
            create: true,
            approve: true,
            terminal: AccessLevel::Edit,
            git: GitAccess::Push,
        });
        for role in [ShareRole::Viewer, ShareRole::Submitter, custom] {
            guest.session.visitor.permission = role;
            assert_eq!(
                guest.refused(method, params.clone()).await,
                ErrorCode::Forbidden,
                "{method} {role:?}"
            );
        }
    }
}
