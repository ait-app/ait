use super::*;
use domain::agent_runtime::registry::AgentRuntimeRegistry;
use model::workspace::registry::{ProjectRegistry, WorkspaceRegistry};
use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;
use persistence::storage::registry::{FileBackedProjectRegistry, FileBackedWorkspaceRegistry};
use provider::service::agent_execution::{AgentExecution, ExecutionDependencies};
use provider::service::agent_manager::AgentManager;
use provider::service::agent_runtime::AgentRuntimeDirectory;

pub(super) async fn guest_with_agent_directory() -> (Guest, AgentExecution) {
    guest_with_attention("finished").await
}

pub(super) async fn guest_with_attention(reason: &str) -> (Guest, AgentExecution) {
    let mut fixture = Workspaces::new(address());
    let root = fixture.root.path().join("registry");
    let registry = FileBackedAgentRuntimeRegistry::new(root.join("agents.json"));
    registry.initialize().expect("agent registry");
    let projects = FileBackedProjectRegistry::new(root.join("projects.json"));
    let workspaces = FileBackedWorkspaceRegistry::new(root.join("workspaces.json"));
    projects.initialize().expect("existing project registry");
    workspaces
        .initialize()
        .expect("existing workspace registry");
    let execution = AgentExecution::spawn(ExecutionDependencies {
        manager: AgentManager::new(Box::new(registry.clone())),
        directory: AgentRuntimeDirectory::new(
            Box::new(registry.clone()),
            Box::new(workspaces.clone()),
            Box::new(projects.clone()),
        ),
        registry: Box::new(registry.clone()),
        workspaces: Box::new(workspaces),
        projects: Box::new(projects),
        lifetime: Arc::new(()),
        import_directory: None,
        workspace_automation: None,
    })
    .expect("read-only agent worker");
    let state = Arc::get_mut(&mut fixture.api.shared).expect("unshared API fixture");
    let previous = &state.provider;
    state.provider = Arc::new(provider::dispatch::State {
        runtime: previous.runtime.clone(),
        skills: previous.skills.clone(),
        agent_runtime: previous.agent_runtime.clone(),
        agent_execution: Some(execution.clone()),
        summary_source: previous.summary_source.clone(),
        directory_changes: previous.directory_changes.clone(),
        has_terminals: previous.has_terminals,
    });
    let visitor = fixture
        .accept(ResourceKind::Workspace, &fixture.shared)
        .await;
    let session = admit_visitor(&fixture.api.shared, &visitor)
        .await
        .expect("guest admission");
    for (id, workspace, guest_created) in [
        ("owner-agent", &fixture.shared, false),
        ("guest-agent", &fixture.shared, true),
        ("foreign-agent", &fixture.other, true),
    ] {
        let labels = if guest_created {
            json!({GUEST_SHARE: visitor.share_id.to_string(), GUEST_USER: visitor.user_id.to_string(), "ait.guest.task": "Fix sign-in"})
        } else {
            json!({})
        };
        registry.upsert(&serde_json::from_value(json!({
            "id":id, "provider":"codex", "cwd":fixture.shared_path(), "workspaceId":workspace,
            "createdAt":"2026-11-13T00:00:00Z", "updatedAt":"2026-11-13T00:00:00Z",
            "labels":labels, "lastStatus":"closed", "requiresAttention":true,
            "attentionTimestamp":"2026-11-13T00:00:00Z","attentionReason":reason
        })).expect("stored agent record")).expect("register scoped agent");
    }
    (
        Guest {
            fixture,
            session,
            visitor,
        },
        execution,
    )
}

#[tokio::test]
async fn btw_history_and_transfer_are_readable_but_asks_and_cancellation_require_ownership() {
    let (guest, execution) = guest_with_agent_directory().await;
    for method in [
        "agent.side_question.history.request",
        "agent.side_question.transfer.request",
    ] {
        let forwarded = guest
            .forwarded(method, json!({"agentId":"owner-agent","recordId":"topic"}))
            .await;
        assert_eq!(forwarded["agentId"], "owner-agent");
    }
    for method in [
        "agent.side_question.ask.request",
        "agent.side_question.cancel.request",
    ] {
        assert_eq!(
            guest
                .refused(method, json!({"agentId":"owner-agent","question":"why?"}))
                .await,
            ErrorCode::Forbidden
        );
        let forwarded = guest
            .forwarded(method, json!({"agentId":"guest-agent","question":"why?"}))
            .await;
        assert_eq!(forwarded["agentId"], "guest-agent");
    }
    execution
        .shutdown()
        .await
        .expect("directory worker shutdown");
}

#[tokio::test]
async fn btw_identity_must_remain_inside_the_shared_workspace_even_for_guest_created_agents() {
    let (guest, execution) = guest_with_agent_directory().await;
    for method in [
        "agent.side_question.ask.request",
        "agent.side_question.cancel.request",
        "agent.side_question.history.request",
        "agent.side_question.transfer.request",
    ] {
        for id in ["foreign-agent", "missing-agent"] {
            assert_eq!(
                guest
                    .refused(method, json!({"agentId":id,"recordId":"topic"}))
                    .await,
                ErrorCode::Forbidden
            );
        }
    }
    execution
        .shutdown()
        .await
        .expect("directory worker shutdown");
}

#[tokio::test]
async fn child_controls_require_a_guest_owned_parent_in_the_share() {
    let (guest, execution) = guest_with_agent_directory().await;
    for method in [
        "agent.subagents.guide.request",
        "agent.subagents.stop.request",
    ] {
        for id in ["owner-agent", "foreign-agent", "missing-agent"] {
            assert_eq!(
                guest
                    .refused(
                        method,
                        json!({"parentAgentId":id,"childAgentId":"child","message":"hello"})
                    )
                    .await,
                ErrorCode::Forbidden,
                "{method} {id}"
            );
        }
        let forwarded = guest
            .forwarded(
                method,
                json!({"parentAgentId":"guest-agent","childAgentId":"child"}),
            )
            .await;
        assert_eq!(forwarded["parentAgentId"], "guest-agent");
    }
    execution.shutdown().await.expect("worker shutdown");
}
