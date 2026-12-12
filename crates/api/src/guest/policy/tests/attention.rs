//! Each collaborator reads a shared Agent independently, across connections.
use super::*;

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
        guest.session = crate::guest::admit_visitor(&guest.fixture.api.shared, visitor)
            .await
            .unwrap();
        let result = guest.private("agent.get.request", agent.clone()).await;
        assert_eq!(result["agent"]["requiresAttention"], unread);
        let page = guest.private("agent.list.request", json!({})).await;
        let entries = page["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 2);
        for entry in entries {
            assert_eq!(entry["agent"]["requiresAttention"], unread);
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
    let host = execution.execute("agent.get.request", agent).await.unwrap();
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
