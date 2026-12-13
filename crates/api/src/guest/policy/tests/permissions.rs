use super::*;
use model::share::Permission;

#[tokio::test]
async fn read_only_guests_cannot_modify_resources_even_on_a_whole_host() {
    for kind in [
        ResourceKind::Workspace,
        ResourceKind::Project,
        ResourceKind::Node,
    ] {
        let mut guest = Guest::with(kind).await;
        guest.session.visitor.permission = Permission::Read;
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
    guest.session.visitor.permission = Permission::Write;
    for method in [
        "workspace.list.request",
        "agent.list.request",
        "terminal.subscribe.request",
        "agent.timeline.set_subscription.request",
        "fs.file.download_token.request",
        "checkout.diff.get.request",
        "server.status.subscribe",
        "bot.get.request",
    ] {
        assert_eq!(
            guest.refused(method, json!({})).await,
            ErrorCode::Forbidden,
            "{method}"
        );
    }
    guest.session.visitor.permission = Permission::ReadWrite;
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
