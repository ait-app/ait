use std::sync::Arc;

use model::methods::Method;
use serde_json::json;

use super::*;
use crate::guest::admit_visitor;
use crate::test_support::{Workspaces, address};

mod attention;
mod btw;
mod node;
mod permissions;
mod regressions;
mod scopes;

struct Guest {
    fixture: Workspaces,
    session: Session,
    visitor: model::share::Visitor,
}

impl Guest {
    async fn new() -> Self {
        Self::with(ResourceKind::Workspace).await
    }

    /// A guest of a share of the fixture's shared workspace, shared project, or node.
    async fn with(kind: ResourceKind) -> Self {
        let fixture = Workspaces::new(address());
        let key = match kind {
            ResourceKind::Agent => panic!("Agent tests require an active Agent"),
            ResourceKind::Workspace => fixture.shared.clone(),
            ResourceKind::Project => fixture.project.clone(),
            ResourceKind::Node => String::new(),
        };
        let visitor = fixture.accept(kind, &key).await;
        let session = admit_visitor(&fixture.api.shared, &visitor).await.unwrap();
        Self {
            fixture,
            session,
            visitor,
        }
    }

    async fn private(&self, method: &str, params: Value) -> Value {
        let decision = self.decide(method, params).await;
        let Decision::Private(request, private) = decision else {
            panic!("{method} was not private: {decision:?}");
        };
        private::execute(
            &self.session,
            &self.fixture.api.shared,
            Method::from(method),
            request.params,
            private,
        )
        .await
        .unwrap()
    }

    fn path(&self, name: &str) -> String {
        self.fixture.path(name).to_string_lossy().into_owned()
    }

    async fn decide(&self, method: &str, params: Value) -> Decision {
        let incoming = Request {
            id: "r".into(),
            method: method.into(),
            params,
        };
        request(&self.session, &self.fixture.api.shared, incoming).await
    }

    async fn refused(&self, method: &str, params: Value) -> ErrorCode {
        match self.decide(method, params).await {
            Decision::Refuse(_, code) => code,
            decision => panic!("{method} was not refused: {decision:?}"),
        }
    }

    async fn creation_params(&self, method: &str, params: Value) -> Value {
        match self.decide(method, params).await {
            Decision::Private(request, Private::AgentCreate) => request.params,
            decision => panic!("{method} was not tracked creation: {decision:?}"),
        }
    }

    async fn personal_params(&self, method: &str, params: Value) -> Value {
        match self.decide(method, params).await {
            Decision::Private(request, Private::Personal) => request.params,
            decision => panic!("{method} expected a viewer-specific response: {decision:?}"),
        }
    }

    async fn forwarded(&self, method: &str, params: Value) -> Value {
        match self.decide(method, params).await {
            Decision::Forward(request) => request.params,
            decision => panic!("{method} was not forwarded: {decision:?}"),
        }
    }

    fn root(&self) -> String {
        self.fixture.shared_path().to_string_lossy().into_owned()
    }

    fn outside(&self) -> String {
        self.fixture
            .root
            .path()
            .join("other")
            .to_string_lossy()
            .into_owned()
    }
}

fn classify(method: &str) -> Rule {
    crate::connection::validation::lookup(method)
        .map_or(Rule::Owner, |metadata| metadata.spec.target)
}

#[tokio::test]
async fn methods_are_classified_by_default_deny() {
    let guest = Guest::new().await;
    for (method, rule) in [
        ("server.info", Rule::Handshake),
        ("subscription.release.request", Rule::Open),
        ("checkout.diff.unsubscribe.request", Rule::Open),
        ("provider.models.list.request", Rule::Catalog),
        ("provider.snapshot.refresh.request", Rule::HostOperator),
        ("provider.usage.get.request", Rule::Owner),
        ("workspace.mark_unread.request", Rule::Workspace),
        ("workspace.script.run.get.request", Rule::Workspace),
        ("workspace.script.run.wait.request", Rule::Workspace),
        ("workspace.list.request", Rule::WorkspaceList),
        ("agent.get.request", Rule::Agent),
        ("agent.statistics.get.request", Rule::Agent),
        ("agent.timeline.get.request", Rule::Timeline),
        ("agent.message.send.request", Rule::Send),
        ("agent.commands.list.v2.request", Rule::AgentCommands),
        ("agent.permission.resolve.request", Rule::Approve),
        ("agent.cancel.request", Rule::AgentDrive),
        ("agent.provider_subagents.list.request", Rule::ParentAgent),
        ("agent.history.get.request", Rule::AgentFilter),
        ("agent.items.close.request", Rule::ItemsClose),
        ("terminal.input", Rule::TerminalDrive),
        ("terminal.kill.request", Rule::TerminalDrive),
        ("terminal.rename.request", Rule::TerminalDrive),
        ("terminal.subscribe.request", Rule::Terminal),
        ("checkout.push.request", Rule::GitPush),
        ("checkout.pr.update.request", Rule::GitRemote),
        ("checkout.pr.diff.request", Rule::Git),
        ("github.account.request", Rule::Owner),
        ("workspace.pr_follow.set.request", Rule::Owner),
        ("checkout.github.browse.request", Rule::Git),
        ("checkout.github.change.request", Rule::GitRemote),
        ("checkout.pr.rerun.request", Rule::GitRemote),
        ("fs.file.download_token.request", Rule::Download),
    ] {
        assert_eq!(classify(method), rule, "{method}");
    }
    for denied in [
        "daemon.get_status.request",
        "daemon.config.set.request",
        "daemon.update.request",
        "server.shutdown.request",
        "server.restart.request",
        "diagnostics.request",
        "push.unregister.request",
        "publication.status.request",
        "schedule.create.request",
        "bot.setup.request",
        "browser.tunnel.open.request",
        "voice.mode.set.request",
        "dictation.stream.start",
        "session.events.set_subscription.request",
        "creation.subscribe.request",
        "share.list.request",
        "share.set.request",
        "share.groups.list.request",
        "agent.config.apply.request",
        "agent.skills.reconcile.request",
        "agent.import.request",
        "agent.refresh.request",
        "agent.resume.request",
        "agent.fork_context.request",
        "agent.delete.request",
        "agent.detach.request",
        "agent.timeline.append.request",
        "provider.usage.list.request",
        "provider.usage.ledger.request",
        "provider.connection.request",
        "provider.diagnostic.request",
        "provider.sessions.recent.list.request",
        "file.upload.request",
        "unknown.method",
    ] {
        assert!(!advertises(&guest.session, denied), "{denied}");
    }
}

#[tokio::test]
async fn workspace_management_rules_obey_share_scope() {
    let workspace = Guest::new().await;
    let project = Guest::with(ResourceKind::Project).await;
    let node = Guest::with(ResourceKind::Node).await;
    for (method, rule) in [
        ("workspace.create.request", Rule::WorkspaceCreate),
        ("workspace.archive.request", Rule::WorkspaceManage),
        ("workspace.worktree.create.request", Rule::WorktreeCreate),
        ("workspace.turn.rewind.request", Rule::WorkspaceManage),
        ("workspace.turn.fork.request", Rule::WorkspaceFork),
        ("workspace.worktree.archive.request", Rule::WorktreeArchive),
        ("workspace.worktree.list.request", Rule::WorktreePaths),
        ("workspace.open.request", Rule::WorkspaceOpen),
        ("project.list.request", Rule::ProjectList),
        ("project.icon.get.request", Rule::Project),
        ("project.add.request", Rule::HostOperator),
        ("project.rename.request", Rule::HostOperator),
        ("workspace.label.list.request", Rule::HostOperator),
        ("workspace.recovery.inspect.request", Rule::HostOperator),
        ("workspace.setup.run.request", Rule::HostOperator),
        ("workspace.member.add.request", Rule::Node),
        ("workspace.member.remove.request", Rule::Node),
        ("workspace.directory.apply.request", Rule::HostOperator),
        ("workspace.storage.get.request", Rule::HostOperator),
        ("workspace.storage.scan.request", Rule::HostOperator),
        ("workspace.storage.compact.request", Rule::HostOperator),
        ("workspace.storage.doctor.request", Rule::HostOperator),
    ] {
        assert_eq!(classify(method), rule, "{method}");
        assert!(!advertises(&workspace.session, method), "{method}");
        assert!(advertises(&node.session, method), "{method}");
        assert_eq!(
            advertises(&project.session, method),
            !matches!(rule, Rule::HostOperator | Rule::Node),
            "{method}"
        );
    }
    assert!(!advertises(&node.session, "unknown.method"));
}

#[test]
fn child_controls_require_drive_on_parent() {
    for method in [
        "agent.subagents.guide.request",
        "agent.subagents.stop.request",
    ] {
        assert_eq!(classify(method), Rule::ParentAgentDrive);
    }
}

#[tokio::test]
async fn the_workspace_notepad_follows_the_workspace_share() {
    // Guests of a shared Workspace see its Notepad tab, so they reach its notepad (ADR-296).
    for method in ["get", "write"] {
        let rule = classify(&format!("workspace.notepad.{method}.request"));
        assert_eq!(rule, Rule::Notepad, "{method}");
        for kind in [
            ResourceKind::Workspace,
            ResourceKind::Project,
            ResourceKind::Node,
        ] {
            assert!(advertises(
                &Guest::with(kind).await.session,
                &format!("workspace.notepad.{method}.request")
            ));
        }
    }
    assert_eq!(classify("workspace.notepad.list.request"), Rule::Owner);
}

#[tokio::test]
async fn a_guest_reaches_only_its_workspaces_notepad_and_cannot_forge_the_author() {
    let guest = Guest::new().await;
    let shared = guest.fixture.shared.clone();
    let forwarded = guest
        .forwarded(
            "workspace.notepad.write.request",
            json!({"workspaceId":shared,"text":"note","author":{"kind":"bot"}}),
        )
        .await;
    assert_eq!(forwarded["author"]["kind"], "guest");
    let title = forwarded["author"]["title"]
        .as_str()
        .expect("guest identity");
    assert!(title.contains(&guest.visitor.user_id.to_string()));
    assert!(title.contains(&guest.fixture.group.to_string()));
    assert_eq!(
        guest
            .forwarded(
                "workspace.notepad.get.request",
                json!({"workspaceId":shared})
            )
            .await,
        json!({"workspaceId":shared})
    );
    for method in ["get", "write"] {
        let other = json!({"workspaceId":guest.fixture.other,"text":"note"});
        let method = format!("workspace.notepad.{method}.request");
        assert!(
            matches!(
                guest.decide(&method, other).await,
                Decision::Refuse(_, ErrorCode::Forbidden)
            ),
            "{method}"
        );
    }
}

#[tokio::test]
async fn a_guest_opens_only_the_notepad_files_of_its_workspaces() {
    // The Notepad tab opens the notepad file with the file editor (ADR-297).
    const EDITOR: [&str; 3] = [
        "fs.explorer.request",
        "fs.file.subscribe.request",
        "fs.file.write.request",
    ];
    let open = |directory: &std::path::Path| json!({"cwd":directory,"path":"notepad.md"});
    let guest = Guest::new().await;
    let notepads = guest.fixture.notepads();
    let own = notepads.join(&guest.fixture.shared);
    let sibling = notepads.join(&guest.fixture.sibling);
    for method in EDITOR {
        assert_eq!(classify(method), Rule::File, "{method}");
        guest.forwarded(method, open(&own)).await;
        for foreign in [
            notepads.join(&guest.fixture.other),
            sibling.clone(),
            notepads.clone(),
            own.join("..").join(&guest.fixture.other),
        ] {
            assert_eq!(
                guest.refused(method, open(&foreign)).await,
                ErrorCode::Forbidden,
                "{method} {foreign:?}"
            );
        }
    }
    // Nothing else reaches a notepad directory, which is outside every checkout.
    for (method, params) in [
        ("fs.entry.delete.request", open(&own)),
        (
            "fs.entry.create.request",
            json!({"cwd":own,"parentPath":".","name":"other.md"}),
        ),
        ("fs.file.download_token.request", open(&own)),
        ("checkout.status.get.request", json!({"cwd":own})),
    ] {
        assert_eq!(
            guest.refused(method, params).await,
            ErrorCode::Forbidden,
            "{method}"
        );
    }

    let project = Guest::with(ResourceKind::Project).await;
    let notepads = project.fixture.notepads();
    for method in EDITOR {
        project
            .forwarded(method, open(&notepads.join(&project.fixture.sibling)))
            .await;
        assert_eq!(
            project
                .refused(method, open(&notepads.join(&project.fixture.other)))
                .await,
            ErrorCode::Forbidden,
            "{method}"
        );
    }
}

#[tokio::test]
async fn host_and_owner_methods_are_forbidden() {
    let guest = Guest::new().await;
    for method in [
        "daemon.get_status.request",
        "share.list.request",
        "provider.snapshot.refresh.request",
    ] {
        assert_eq!(guest.refused(method, json!({})).await, ErrorCode::Forbidden);
    }
    let ping = guest
        .forwarded("connection.ping", json!({"nonce": "n"}))
        .await;
    assert_eq!(ping, json!({"nonce": "n"}));
}

#[tokio::test]
async fn workspace_methods_name_only_the_shared_workspace() {
    let guest = Guest::new().await;
    let shared = guest.fixture.shared.clone();
    let other = guest.fixture.other.clone();
    guest
        .personal_params("workspace.get.request", json!({"workspaceId": shared}))
        .await;
    guest
        .personal_params(
            "workspace.clear_attention.request",
            json!({"workspaceId": [shared]}),
        )
        .await;
    for method in [
        "workspace.script.run.get.request",
        "workspace.script.run.wait.request",
    ] {
        guest
            .forwarded(method, json!({"workspaceId": shared, "runId": "run_1"}))
            .await;
        assert_eq!(
            guest
                .refused(method, json!({"workspaceId": other, "runId": "run_1"}))
                .await,
            ErrorCode::Forbidden
        );
    }
    for params in [
        json!({"workspaceId": other}),
        json!({"workspaceId": [shared, other]}),
        json!({"workspaceId": []}),
        json!({}),
    ] {
        assert_eq!(
            guest
                .refused("workspace.clear_attention.request", params)
                .await,
            ErrorCode::Forbidden
        );
    }
}

#[tokio::test]
async fn workspace_lists_are_private_and_filtered() {
    let guest = Guest::new().await;
    assert_eq!(
        guest
            .refused("workspace.list.request", json!({"subscribe": {}}))
            .await,
        ErrorCode::Forbidden
    );
    let decision = guest
        .decide(
            "workspace.list.request",
            json!({"page": {"limit": 1}, "sync": {}, "subscribe": null}),
        )
        .await;
    let Decision::Private(request, private) = decision else {
        panic!("workspace list was not private: {decision:?}");
    };
    assert_eq!(private, Private::WorkspaceList);
    assert_eq!(request.params, json!({"page": {"limit": 1}}));
    // The shared workspace is found wherever it sorts in the directory.
    for direction in ["asc", "desc"] {
        let params = json!({"sort": [{"key": "name", "direction": direction}],
            "page": {"limit": 1}});
        let Decision::Private(request, private) =
            guest.decide("workspace.list.request", params).await
        else {
            panic!("workspace list was not private");
        };
        let listed = private::execute(
            &guest.session,
            &guest.fixture.api.shared,
            Method::from("workspace.list.request"),
            request.params,
            private,
        )
        .await
        .unwrap();
        let entries = listed["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1, "{direction}");
        assert_eq!(entries[0]["id"], json!(guest.fixture.shared));
        assert_eq!(listed["emptyProjects"], json!([]));
        assert_eq!(listed["pageInfo"]["hasMore"], false);
    }
}

#[test]
fn workspace_listings_keep_only_the_guest_workspace() {
    let listing = json!({
        "entries": [{"id": "a", "name": "A"}, {"id": "b"}],
        "emptyProjects": [{"projectId": "p"}],
        "pageInfo": {"nextCursor": "c", "prevCursor": null, "hasMore": true},
        "sync": {"cursor": "x"},
    });
    assert_eq!(
        private::filter_workspaces(&listing, private::Keep::Workspace("a")),
        json!({
            "entries": [{"id": "a", "name": "A"}],
            "emptyProjects": [],
            "pageInfo": {"nextCursor": null, "prevCursor": null, "hasMore": false},
        })
    );
    assert_eq!(
        private::filter_workspaces(&json!({}), private::Keep::Workspace("a"))["entries"],
        json!([])
    );
}

#[tokio::test]
async fn paths_must_stay_inside_the_workspace() {
    let guest = Guest::new().await;
    let root = guest.root();
    guest
        .forwarded("fs.explorer.request", json!({"cwd": root}))
        .await;
    let escape = format!("{root}/../other");
    for params in [
        json!({"cwd": guest.outside()}),
        json!({"cwd": escape}),
        json!({"cwd": "relative"}),
        json!({}),
    ] {
        assert_eq!(
            guest.refused("checkout.status.get.request", params).await,
            ErrorCode::Forbidden
        );
    }
    assert_eq!(
        guest
            .refused("directory.suggestions.request", json!({"query": "/"}))
            .await,
        ErrorCode::Forbidden
    );
    guest
        .forwarded("provider.models.list.request", json!({"provider": "codex"}))
        .await;
    assert_eq!(
        guest
            .refused(
                "provider.models.list.request",
                json!({"provider": "codex", "cwd": guest.outside()}),
            )
            .await,
        ErrorCode::Forbidden
    );
}

#[tokio::test]
async fn download_tokens_are_rate_limited() {
    let guest = Guest::new().await;
    let params = json!({"cwd": guest.root(), "path": "file"});
    for _ in 0..16 {
        let decision = guest
            .decide("fs.file.download_token.request", params.clone())
            .await;
        assert!(matches!(decision, Decision::Private(_, Private::Download)));
    }
    assert_eq!(
        guest
            .refused("fs.file.download_token.request", params)
            .await,
        ErrorCode::ResourceExhausted
    );
}

/// A token a guest connection issues serves only that visitor; the owner path and other
/// visitors are refused and leave it usable.
#[tokio::test]
async fn guest_download_tokens_are_bound_to_their_visitor() {
    let mut guest = Guest::new().await;
    let root = guest.fixture.shared_path();
    std::fs::write(root.join("file"), b"abc").unwrap();
    let files = filesystem::files::service::files::Files::new(Box::new(
        filesystem::files::local::LocalFiles::new(root.clone(), &root.join("data")),
    ));
    let state = Arc::get_mut(&mut guest.fixture.api.shared).unwrap();
    Arc::get_mut(&mut state.filesystem).unwrap().files = crate::shared_service(files);
    let decision = guest
        .decide(
            "fs.file.download_token.request",
            json!({"cwd": guest.root(), "path": "file"}),
        )
        .await;
    let Decision::Private(request, Private::Download) = decision else {
        panic!("download token was not private: {decision:?}");
    };
    let reply = private::execute(
        &guest.session,
        &guest.fixture.api.shared,
        Method::from("fs.file.download_token.request"),
        request.params,
        Private::Download,
    )
    .await
    .unwrap();
    let token = reply["token"].as_str().unwrap().to_owned();
    let visitor = guest.visitor.user_id.to_string();
    let files = guest.fixture.api.shared.filesystem.files.clone();
    let mut files = files.lock().unwrap();
    assert!(files.consume_download(&token, None).is_err());
    assert!(
        files
            .consume_download(&token, Some(&uuid::Uuid::new_v4().to_string()))
            .is_err()
    );
    assert!(files.consume_download(&token, Some(&visitor)).is_ok());
}

#[tokio::test]
async fn agent_creation_is_forced_into_the_workspace() {
    let guest = Guest::new().await;
    let created = guest
        .creation_params(
            "agent.create.request",
            json!({
                "config": {"provider": "codex", "cwd": guest.outside()},
                "workspaceId": guest.fixture.other,
                "labels": {"topic": "demo"},
            }),
        )
        .await;
    assert_eq!(created["workspaceId"], json!(guest.fixture.shared));
    assert_eq!(created["config"]["cwd"], json!(guest.root()));
    let grant = guest.session.registration.grant();
    assert_eq!(created["labels"]["topic"], "demo");
    assert_eq!(created["labels"]["ait.guest.display-name"], "Guest");
    assert_eq!(
        created["labels"][GUEST_SHARE],
        json!(grant.share_id.to_string())
    );
    assert_eq!(
        created["labels"][GUEST_USER],
        json!(grant.user_id.to_string())
    );
    for params in [
        json!({"config": {"provider": "codex"}, "env": {"A": "1"}}),
        json!({"config": {"provider": "codex"}, "worktree": {"mode": "new"}}),
        json!({"config": {"provider": "codex"}, "git": {}}),
        json!({"config": {"provider": "codex"}, "worktreeName": "x"}),
        json!({"config": {"provider": "codex", "mcpServers": {"x": {}}}}),
        json!({"config": {"provider": "codex", "providerOptions": {}}}),
        json!({"config": {"provider": "codex"}, "labels": {GUEST_SHARE: "forged"}}),
        json!({"config": {"provider": "codex"}, "labels": {"ait.guest.display-name": "Owner"}}),
        json!({"config": {"provider": "codex"}, "labels": {"ait.bot.scope": "forged"}}),
        json!({"config": {"provider": "codex"}, "labels": {"ait.bot.ticket": "forged"}}),
        json!({"config": {"provider": "codex"}, "labels": {"ait.parent.agent-id": "forged"}}),
        json!({"config": {"provider": "codex"}, "callerAgentId": "owner-agent"}),
    ] {
        assert_eq!(
            guest.refused("agent.create.request", params).await,
            ErrorCode::Forbidden
        );
    }
    assert_eq!(
        guest.refused("agent.create.request", json!({})).await,
        ErrorCode::InvalidMessage
    );
}

const GUEST_SHARE: &str = provider::service::agent_mcp::GUEST_SHARE_LABEL;
const GUEST_USER: &str = provider::service::agent_mcp::GUEST_USER_LABEL;

#[tokio::test]
async fn agent_directories_are_filtered_and_unknown_agents_forbidden() {
    let guest = Guest::new().await;
    let workspaces = json!([guest.fixture.shared]);
    let listed = guest
        .personal_params(
            "agent.list.request",
            json!({"filter": {"workspaceIds": [guest.fixture.other]}}),
        )
        .await;
    assert_eq!(listed["filter"]["workspaceIds"], workspaces);
    let history = guest
        .personal_params("agent.history.get.request", json!(null))
        .await;
    assert_eq!(history["filter"]["workspaceIds"], workspaces);
    for (method, params) in [
        (
            "agent.timeline.export.request",
            json!({"agentId":"outside","format":"html","scope":"timeline"}),
        ),
        (
            "agent.timeline.export.cancel.request",
            json!({"agentId":"outside","token":"secret"}),
        ),
        (
            "agent.message.send.request",
            json!({"agentId": "a", "text": "hi"}),
        ),
        (
            "agent.subagents.guide.request",
            json!({"parentAgentId":"a", "childAgentId":"c", "message":"hi"}),
        ),
        (
            "agent.subagents.stop.request",
            json!({"parentAgentId":"a", "childAgentId":"c"}),
        ),
        (
            "agent.update.request",
            json!({"agentId": "a", "labels": {}}),
        ),
        ("agent.commands.list.request", json!({"draftConfig": {}})),
        ("agent.commands.list.v2.request", json!({"draftConfig": {}})),
        (
            "agent.timeline.set_subscription.request",
            json!({"agentIds": ["a"]}),
        ),
        ("agent.items.close.request", json!({"terminalIds": ["t"]})),
        ("agent.cancel.request", json!({})),
    ] {
        assert_eq!(guest.refused(method, params).await, ErrorCode::Forbidden);
    }
    guest
        .forwarded(
            "agent.timeline.set_subscription.request",
            json!({"agentIds": []}),
        )
        .await;
}

#[tokio::test]
async fn terminals_are_forced_into_the_workspace() {
    let guest = Guest::new().await;
    let decision = guest
        .decide("terminal.create.request", json!({"cwd": guest.root()}))
        .await;
    let Decision::Private(request, Private::TerminalCreate) = decision else {
        panic!("terminal creation was not private: {decision:?}");
    };
    assert_eq!(request.params["workspaceId"], json!(guest.fixture.shared));
    let defaulted = guest.decide("terminal.create.request", json!({})).await;
    let Decision::Private(request, _) = defaulted else {
        panic!("terminal creation was not private: {defaulted:?}");
    };
    assert_eq!(request.params["cwd"], json!(guest.root()));
    assert_eq!(
        guest
            .refused("terminal.create.request", json!({"cwd": guest.outside()}))
            .await,
        ErrorCode::Forbidden
    );
    let listed = guest
        .forwarded(
            "terminal.list.subscribe.request",
            json!({"workspaceId": guest.fixture.other}),
        )
        .await;
    assert_eq!(listed["workspaceId"], json!(guest.fixture.shared));
    assert_eq!(listed["cwd"], json!(guest.root()));
    assert_eq!(
        guest
            .refused("terminal.kill.request", json!({"terminalId": "t"}))
            .await,
        ErrorCode::Forbidden
    );
}

#[tokio::test]
async fn events_are_confined() {
    let guest = Guest::new().await;
    let session = &guest.session;
    assert_eq!(
        event(session, "session.heartbeat", &json!({})),
        EventDecision::Drop
    );
    assert_eq!(
        event(session, "push.register", &json!({})),
        EventDecision::Refuse(ErrorCode::Forbidden)
    );
    assert_eq!(
        event(session, "terminal.input", &json!({})),
        EventDecision::Refuse(ErrorCode::Forbidden)
    );
    // A terminal in scope is not enough: only the visitor's own terminals take input.
    session.remember_terminal("owners");
    assert_eq!(
        event(session, "terminal.input", &json!({"terminalId": "owners"})),
        EventDecision::Refuse(ErrorCode::Forbidden)
    );
    assert!(session.registration.record_terminal("mine".into()));
    assert_eq!(
        event(session, "terminal.input", &json!({"terminalId": "mine"})),
        EventDecision::Forward
    );
}

/// Scoped shares watch other terminals but drive only the visitor's own.
#[tokio::test]
async fn visitors_drive_only_terminals_they_created() {
    let guest = Guest::with(ResourceKind::Project).await;
    guest.session.remember_terminal("owners");
    guest.session.remember_terminal("mine");
    let session = &guest.session;
    assert!(session.registration.record_terminal("mine".into()));
    for method in ["terminal.kill.request", "terminal.rename.request"] {
        assert_eq!(
            guest
                .refused(method, json!({"terminalId": "owners", "title": "x"}))
                .await,
            ErrorCode::Forbidden,
            "{method}"
        );
        guest
            .forwarded(method, json!({"terminalId": "mine", "title": "x"}))
            .await;
    }
    assert_eq!(
        guest
            .refused(
                "agent.items.close.request",
                json!({"terminalIds": ["mine", "owners"]})
            )
            .await,
        ErrorCode::Forbidden
    );
    guest
        .forwarded(
            "agent.items.close.request",
            json!({"terminalIds": ["mine"]}),
        )
        .await;

    // Watching another terminal never claims its size; the visitor's own keeps it.
    let restore = json!({"mode": "live", "size": {"rows": 10, "cols": 20}});
    let watched = guest
        .forwarded(
            "terminal.subscribe.request",
            json!({"terminalId": "owners", "restore": restore}),
        )
        .await;
    assert_eq!(watched["restore"], json!({"mode": "live"}));
    let own = guest
        .forwarded(
            "terminal.subscribe.request",
            json!({"terminalId": "mine", "restore": restore}),
        )
        .await;
    assert_eq!(own["restore"], restore);

    // Ownership follows the visitor to new connections, not other visitors of the share.
    let state = &guest.fixture.api.shared;
    let mut visitor = guest.visitor.clone();
    let again = admit_visitor(state, &visitor).await.unwrap();
    assert!(again.owns_terminal("mine"));
    visitor.user_id = uuid::Uuid::new_v4();
    let other = admit_visitor(state, &visitor).await.unwrap();
    assert!(!other.owns_terminal("mine"));
    assert_eq!(
        event(&other, "terminal.input", &json!({"terminalId": "mine"})),
        EventDecision::Refuse(ErrorCode::Forbidden)
    );
}

#[test]
fn only_agents_created_by_the_same_visitor_of_the_share_can_be_instructed() {
    let share = "0193f2c4-0000-7000-8000-000000000001";
    let guest = json!({"labels": {GUEST_SHARE: share, GUEST_USER: "u"}});
    let other_visitor = json!({"labels": {GUEST_SHARE: share, GUEST_USER: "v"}});
    let other_share = json!({"labels": {
        GUEST_SHARE: "0193f2c4-0000-7000-8000-000000000002", GUEST_USER: "u"}});
    let owner = json!({"labels": {}});
    assert!(agents::created_under(&guest, share, "u"));
    assert!(!agents::created_under(&other_visitor, share, "u"));
    assert!(!agents::created_under(&other_share, share, "u"));
    assert!(!agents::created_under(&owner, share, "u"));
    assert!(!agents::created_under(&json!({}), share, "u"));
}

#[tokio::test]
async fn node_timeline_exports_use_private_visitor_bound_download_delivery() {
    let guest = Guest::with(ResourceKind::Node).await;
    let decision = guest
        .decide(
            "agent.timeline.export.request",
            json!({"agentId":"agent","format":"markdown","scope":"timeline"}),
        )
        .await;
    assert!(matches!(decision, Decision::Private(_, Private::Download)));
}

#[tokio::test]
async fn preset_source_operations_follow_node_or_scoped_authority() {
    let node = Guest::with(ResourceKind::Node).await;
    let workspace = Guest::new().await;
    for method in [
        "agent.model_preset.select.request",
        "agent.model_preset.context.request",
    ] {
        assert!(!advertises(&workspace.session, method));
        assert!(advertises(&node.session, method));
    }
}

#[tokio::test]
async fn preset_creation_is_denied_for_scoped_guests_and_allowed_for_node() {
    for kind in [ResourceKind::Workspace, ResourceKind::Project] {
        let guest = Guest::with(kind).await;
        let params = json!({"config":{"provider":"codex","cwd":guest.root()},"modelPreset":{"name":"secret","source":"project"}});
        assert_eq!(
            guest.refused("agent.create.request", params).await,
            ErrorCode::Forbidden
        );
    }
    let guest = Guest::with(ResourceKind::Node).await;
    let params = json!({"config":{"provider":"codex","cwd":guest.root()},"modelPreset":{"name":"team","source":"project"}});
    let created = guest.creation_params("agent.create.request", params).await;
    assert_eq!(created["modelPreset"]["name"], "team");
    for method in [
        "agent.model_preset.select.request",
        "agent.model_preset.context.request",
    ] {
        let params = json!({"agentId":"any-agent"});
        assert_eq!(guest.forwarded(method, params.clone()).await, params);
    }
}

/// The waiter list decides which Agents get woken, so only the daemon registers waiters or
/// writes the list; a guest of any share is refused.
#[tokio::test]
async fn guests_cannot_register_waiters_or_write_the_waiter_label() {
    for kind in [ResourceKind::Workspace, ResourceKind::Node] {
        let guest = Guest::with(kind).await;
        let config = json!({"provider": "codex", "cwd": guest.root()});
        for (method, params) in [
            (
                "agent.create.request",
                json!({"config": config, "initialPrompt": "hi", "notifyCaller": true}),
            ),
            (
                "agent.create.request",
                json!({"config": config, "labels": {domain::agent_runtime::labels::WAITERS: "[]"}}),
            ),
            (
                "agent.message.send.request",
                json!({"agentId": "a", "text": "hi", "waiterAgentId": "w"}),
            ),
            (
                "agent.finish.wait.request",
                json!({"agentId": "a", "waiterAgentId": "w"}),
            ),
            (
                "agent.update.request",
                json!({"agentId": "a", "labels": {domain::agent_runtime::labels::WAITERS: "[]"}}),
            ),
        ] {
            assert_eq!(
                guest.refused(method, params).await,
                ErrorCode::Forbidden,
                "{kind:?} {method}"
            );
        }
        guest
            .creation_params("agent.create.request", json!({"config": config}))
            .await;
    }
}
