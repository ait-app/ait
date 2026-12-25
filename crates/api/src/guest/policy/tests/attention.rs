//! Each collaborator reads a shared Agent independently, across connections.
use super::*;
use provider::service::agent_execution::Operation;

#[tokio::test]
async fn guest_reads_follow_the_account_and_do_not_mutate_the_host() {
    let (mut guest, execution) = btw::guest_with_agent_directory().await;
    let alice = guest.visitor.clone();
    let bob = model::share::Visitor {
        user_id: uuid::Uuid::new_v4(),
        ..alice.clone()
    };
    let workspace = json!({"workspaceId":guest.fixture.shared});
    let agent = json!({"agentId":"owner-agent"});
    let cleared = guest
        .private("workspace.clear_attention.request", workspace.clone())
        .await;
    assert!(
        cleared["clearedAgentIds"]
            .as_array()
            .unwrap()
            .contains(&json!("owner-agent"))
    );
    for (visitor, unread) in [(&bob, true), (&alice, false)] {
        guest.session = admit_visitor(&guest.fixture.api.shared, visitor)
            .await
            .unwrap();
        let result = guest.private("agent.get.request", agent.clone()).await;
        assert_eq!(result["agent"]["requiresAttention"], unread);
        let summary = guest
            .private("workspace.get.request", workspace.clone())
            .await;
        assert_eq!(
            summary["workspace"]["status"],
            if unread { "attention" } else { "done" }
        );
        let page = guest.private("agent.list.request", json!({})).await;
        let entries = page["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 2);
        for entry in entries {
            let snapshot = &entry["agent"];
            assert_eq!(snapshot["requiresAttention"], unread);
            let own = visitor.user_id == alice.user_id && snapshot["id"] == "guest-agent";
            assert_eq!(
                snapshot["capabilities"]["supportsMessageSend"] != false,
                own
            );
        }
    }
    let marked = guest
        .private("workspace.mark_unread.request", workspace)
        .await;
    assert_eq!(marked["success"], true);
    let id = &marked["markedAgentId"];
    let cleared = guest
        .private("agent.attention.clear.request", json!({"agentId": [id]}))
        .await;
    assert_eq!(cleared["agents"][0]["requiresAttention"], false);
    let host = execution.execute(Operation::Get, agent).await.unwrap();
    assert_eq!(host["agent"]["requiresAttention"], true);
    assert_eq!(
        guest
            .refused(
                "agent.attention.clear.request",
                json!({"agentId":["owner-agent","foreign-agent"]})
            )
            .await,
        ErrorCode::Forbidden
    );
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn owner_read_does_not_clear_a_collaborators_completion() {
    let (guest, execution) = btw::guest_with_agent_directory().await;
    let agent = json!({"agentId":"owner-agent"});
    execution
        .execute(Operation::ClearAttention, agent.clone())
        .await
        .unwrap();
    let owner = execution
        .execute(Operation::Get, agent.clone())
        .await
        .unwrap();
    assert_eq!(owner["agent"]["requiresAttention"], false);
    let result = guest.private("agent.get.request", agent).await;
    assert_eq!(result["agent"]["requiresAttention"], true);
    assert_eq!(
        result["agent"]["capabilities"]["supportsMessageSend"],
        false
    );
    let workspace = guest
        .private(
            "workspace.get.request",
            json!({"workspaceId":guest.fixture.shared}),
        )
        .await;
    assert_eq!(workspace["workspace"]["status"], "attention");
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn personal_read_operations_never_dismiss_permission_requests() {
    let (guest, execution) = btw::guest_with_attention("permission").await;
    let cleared = guest
        .private(
            "workspace.clear_attention.request",
            json!({"workspaceId":guest.fixture.shared}),
        )
        .await;
    assert_eq!(cleared["clearedAgentIds"], json!([]));
    let reply = guest
        .private(
            "agent.attention.clear.request",
            json!({"agentId":"guest-agent"}),
        )
        .await;
    assert_eq!(reply["agents"][0]["attentionReason"], "permission");
    assert_eq!(reply["agents"][0]["requiresAttention"], true);
    execution.shutdown().await.unwrap();
}
