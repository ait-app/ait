//! Same-socket child control and permission delivery against a deterministic adapter.

use domain::agent_runtime::registry::AgentRuntimeRegistry;
use model::workspace::registry::{ProjectRegistry, WorkspaceRegistry};
use provider::service::agent_manager::AgentManager;
use provider::testing::child_controls::Fixture as ChildFixture;

use super::*;
use crate::testing::{self, Registries};

fn services(root: &std::path::Path, child_fixture: &ChildFixture) -> Services {
    let registries = Registries::new(root);
    registries.agents.initialize().unwrap();
    registries.workspaces.initialize().unwrap();
    registries.projects.initialize().unwrap();
    registries.projects.upsert(&serde_json::from_value(json!({
        "projectId":"project-1", "rootPath":root, "kind":"non_git", "displayName":"project",
        "createdAt":"2026-09-24T00:00:00Z", "updatedAt":"2026-09-24T00:00:00Z", "archivedAt":null
    })).unwrap()).unwrap();
    registries
        .workspaces
        .upsert(
            &serde_json::from_value(json!({
                "workspaceId":"wks_0123456789abcdef", "projectId":"project-1", "cwd":root,
                "kind":"local_checkout", "displayName":"main", "createdAt":"2026-09-24T00:00:00Z",
                "updatedAt":"2026-09-24T00:00:00Z", "archivedAt":null
            }))
            .unwrap(),
            domain::workspace::registry::WorkspaceMutationContext::default(),
        )
        .unwrap();
    let mut manager = AgentManager::new(Box::new(registries.agents.clone()));
    child_fixture.register(&mut manager).unwrap();
    Services {
        provider: Some(testing::provider(root, &registries, manager)),
        ..testing::services(&root.join("services"))
    }
}

async fn reply(socket: &mut Socket, id: &str) -> Value {
    loop {
        let message = receive(socket).await;
        if message["request_id"] == id {
            return message;
        }
    }
}

#[tokio::test]
async fn child_controls_do_not_block_permission_on_the_same_socket() {
    for single in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let child_fixture = ChildFixture::default();
        let fixture = Fixture::with_services(services(root.path(), &child_fixture)).await;
        let mut socket = fixture.socket().await;
        let capabilities = json!([
            "connection.single.v1",
            "agent.create.request",
            "agent.message.send.request",
            "agent.subagents.list.request",
            "agent.subagents.guide.request",
            "agent.subagents.stop.request",
            "agent.permission.resolve.request"
        ]);
        send(&mut socket, json!({"type":"hello", "client_id":"child-test", "protocol":{"major":1,"min_minor":0,"max_minor":4}, "capabilities":capabilities, "required_capabilities":if single {json!(["connection.single.v1"])} else {json!([])}})).await;
        assert_eq!(receive(&mut socket).await["type"], "server_info");
        send(&mut socket, json!({"type":"request","request_id":"create","method":"agent.create.request","params":{"config":{"provider":"test-child-controls","cwd":root.path()}}})).await;
        let created = reply(&mut socket, "create").await;
        let parent = created["result"]["agentId"]
            .as_str()
            .unwrap_or_else(|| panic!("create: {created}"));
        send(&mut socket, json!({"type":"request","request_id":"input","method":"agent.message.send.request","params":{"agentId":parent,"text":"start"}})).await;
        assert_eq!(
            reply(&mut socket, "input").await["result"]["accepted"],
            true
        );
        send(&mut socket, json!({"type":"request","request_id":"list","method":"agent.subagents.list.request","params":{"parentAgentId":parent}})).await;
        let listed = reply(&mut socket, "list").await;
        let child = listed["result"]["agents"][0]["id"]
            .as_str()
            .unwrap_or_else(|| panic!("child: {listed}"));
        let revision = listed["result"]["agents"][0]["observation"]["revision"]
            .as_u64()
            .unwrap();
        send(&mut socket, json!({"type":"request","request_id":"guide","method":"agent.subagents.guide.request","params":{"parentAgentId":parent,"childAgentId":child,"message":"help","expectedRevision":revision}})).await;
        tokio::time::timeout(Duration::from_secs(5), child_fixture.control_admitted())
            .await
            .expect("child control was not admitted");
        send(&mut socket, json!({"type":"request","request_id":"permission","method":"agent.permission.resolve.request","params":{"agentId":parent,"requestId":"permission-1","response":{"behavior":"allow"}}})).await;
        let mut permission = false;
        let mut guide = false;
        while !permission || !guide {
            let result = receive(&mut socket).await;
            if result["request_id"] == "permission" {
                assert_eq!(result["type"], "response", "{result}");
                permission = true;
            }
            if result["request_id"] == "guide" {
                assert_eq!(result["result"]["disposition"], "accepted", "{result}");
                guide = true;
            }
        }
        assert_eq!(child_fixture.controls(), 1);
        assert_eq!(child_fixture.answers(), 1);
        socket.close(None).await.unwrap();
        fixture.stop().await;
    }
}
