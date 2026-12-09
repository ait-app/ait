//! Configuration receipts on caller-directed updates, including combined metadata changes.

use super::*;

#[tokio::test]
async fn parent_updates_ait_child_without_losing_the_next_turn_receipt() {
    let scoped = Scoped::start().await;
    // Only an unattended parent may raise its child to an unattended mode.
    let parent = scoped.agent_at("full-access", json!({}), None).await;
    let created = scoped
        .call(
            TOKEN,
            Some(&parent),
            "agent_create",
            json!({"provider":"codex/offline-model","title":"Delegated child",
                "initialPrompt":"work","settings":{"modeId":"auto"}}),
        )
        .await;
    let child = structured(&created)["agent"]["id"].clone();
    // The parent would be answered `waiting` at once; a caller without an Agent blocks.
    let finished = scoped
        .call(TOKEN, None, "agent_wait", json!({"agentId":child}))
        .await;
    assert_eq!(structured(&finished)["status"], "idle", "{finished}");

    let settings = scoped
        .call(
            TOKEN,
            Some(&parent),
            "agent_update",
            json!({"agentId":child,"settings":{"modeId":"full-access"}}),
        )
        .await;
    let receipt = structured(&settings);
    assert_eq!(receipt["accepted"], true);
    assert_eq!(receipt["appliesTo"], "next_turn");
    assert_eq!(receipt["configuredModeId"], "full-access");
    assert!(receipt.get("nativeModeId").is_some());
    assert!(receipt.get("notice").is_some());
    assert!(receipt.get("configuration").is_none());

    let combined = scoped
        .call(
            TOKEN,
            Some(&parent),
            "agent_update",
            json!({"agentId":child,"title":"Updated child",
                "settings":{"modeId":"full-access"}}),
        )
        .await;
    assert_eq!(structured(&combined)["accepted"], true);
    assert_eq!(structured(&combined)["configuration"], *receipt);
    let snapshot = scoped
        .rpc("agent.get.request", json!({"agentId":child}))
        .await;
    assert_eq!(snapshot["agent"]["title"], "Updated child");
    assert_eq!(snapshot["agent"]["labels"]["ait.agent.parent-id"], parent);

    let metadata = scoped
        .call(
            TOKEN,
            Some(&parent),
            "agent_update",
            json!({"agentId":child,"title":"Metadata only"}),
        )
        .await;
    assert_eq!(structured(&metadata)["accepted"], true);
    assert!(structured(&metadata).get("configuration").is_none());
    scoped.stop().await;
}

#[tokio::test]
async fn scoped_updates_keep_mode_and_permission_feature_caps_before_metadata() {
    let scoped = Scoped::start().await;
    scoped.setup(codex_modes(&["auto"])).await;
    let child = scoped.subtree_agent().await;
    let bot = scoped.owner_credential().await;
    let subtree = scoped.subtree_credential(&child);
    for credential in [&bot, &subtree] {
        let allowed = scoped
            .call(
                credential,
                None,
                "agent_update",
                json!({"agentId":child,"settings":{"modeId":"auto"}}),
            )
            .await;
        assert_eq!(structured(&allowed)["configuredModeId"], "auto");
        for settings in [
            json!({"modeId":"full-access"}),
            json!({"features":{"permissionMode":"bypassPermissions"}}),
        ] {
            let denied = scoped
                .call(
                    credential,
                    None,
                    "agent_update",
                    json!({"agentId":child,"title":"Must not change","settings":settings}),
                )
                .await;
            support::forbidden(&denied);
        }
    }
    let snapshot = scoped
        .rpc("agent.get.request", json!({"agentId":child}))
        .await;
    assert_eq!(snapshot["agent"]["title"], "Scoped Agent");
    scoped.stop().await;
}
