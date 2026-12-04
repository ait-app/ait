use model::ErrorCode;
use serde_json::json;

use super::{Level, detail, entry, level, permission_entry, waited};

#[test]
fn permission_listing_routes_observed_requesters_through_the_verified_owner() {
    let agent = json!({"id":"child","management":"observed","observation":{"rootAgentId":"root"}});
    let request = json!({"id":"approval","ownerAgentId":"root","requestingAgentId":"child"});
    assert_eq!(
        permission_entry(&agent, &request),
        Some(json!({
            "agentId":"root","requestingAgentId":"child","request":request
        }))
    );
    assert_eq!(
        permission_entry(&agent, &json!({"id":"unattributed"})),
        None
    );
    assert_eq!(
        permission_entry(
            &agent,
            &json!({
                "id":"cross-tree","ownerAgentId":"other","requestingAgentId":"child"
            })
        ),
        None
    );
    assert_eq!(
        permission_entry(
            &agent,
            &json!({
                "id":"wrong-requester","ownerAgentId":"root","requestingAgentId":"sibling"
            })
        ),
        None
    );
}

#[test]
fn permission_listing_keeps_managed_requests_on_their_session() {
    let agent = json!({"id":"managed","management":"managed"});
    let request = json!({"id":"approval"});
    assert_eq!(
        permission_entry(&agent, &request),
        Some(json!({
            "agentId":"managed","request":request
        }))
    );
}

#[test]
fn listing_level_defaults_to_the_caller_workspace_or_the_host_without_one() {
    let caller = json!({"id":"agent-1","workspaceId":"wks_1"});
    let unplaced = json!({"id":"agent-2","workspaceId":null});

    assert_eq!(
        level(&json!({}), Some(&caller)),
        Ok(Level::Workspace("wks_1"))
    );
    assert_eq!(
        level(&json!({"level":"project"}), Some(&caller)),
        Ok(Level::Project("wks_1"))
    );
    assert_eq!(
        level(&json!({"level":"host"}), Some(&caller)),
        Ok(Level::Host)
    );
    assert_eq!(level(&json!({}), None), Ok(Level::Host));
    assert_eq!(level(&json!({}), Some(&unplaced)), Ok(Level::Host));
    assert_eq!(level(&json!({"level":"host"}), None), Ok(Level::Host));
    for requested in ["workspace", "project"] {
        assert_eq!(
            level(&json!({"level":requested}), Some(&unplaced)),
            Err(ErrorCode::InvalidMessage)
        );
        assert_eq!(
            level(&json!({"level":requested}), None),
            Err(ErrorCode::InvalidMessage)
        );
    }
}

#[test]
fn single_agent_reads_keep_state_and_drop_catalogs() {
    let snapshot = json!({
        "id":"agent-1","title":"Fix login","provider":"claude","model":"opus","cwd":"/work",
        "workspaceId":"wks_1","status":"idle","labels":{},"pendingPermissions":[],
        "updatedAt":"2026-12-01T12:00:00.000Z","archivedAt":null,"createdAt":"2026-12-01T11:00:00.000Z",
        "lastUserMessageAt":"2026-12-01T11:30:00.000Z","currentModeId":"auto",
        "thinkingOptionId":"high","requiresAttention":true,"attentionReason":"finished",
        "attentionTimestamp":"2026-12-01T12:00:01.000Z","lastError":null,
        "features":[{"id":"modelRole.subagent","options":[{"id":"native"}]}],
        "availableModes":[{"id":"auto"}],"capabilities":{"supportsCancel":true},
        "runtimeInfo":{"sessionId":"session-1"},"lastUsage":{"outputTokens":3},
        "persistence":{"sessionId":"session-1"}
    });
    let mut expected = snapshot.clone();
    for dropped in [
        "features",
        "availableModes",
        "capabilities",
        "runtimeInfo",
        "lastUsage",
        "persistence",
    ] {
        expected.as_object_mut().unwrap().remove(dropped);
    }

    let waited =
        waited(json!({"status":"idle","final":snapshot,"error":null,"lastMessage":"done"}));

    assert_eq!(detail(&snapshot), expected);
    assert_eq!(
        waited,
        json!({"status":"idle","final":expected,"error":null,"lastMessage":"done"})
    );
}

#[test]
fn a_wait_without_a_final_snapshot_is_unchanged() {
    let result =
        json!({"status":"error","final":null,"error":"Agent not found","lastMessage":null});

    assert_eq!(waited(result.clone()), result);
}

#[test]
fn compact_views_drop_the_mirrored_parent_label() {
    let snapshot = json!({"id":"child","labels":{
        "ait.agent.parent-id":"parent","paseo.parent-agent-id":"parent","team":"web"}});
    let expected = json!({"ait.agent.parent-id":"parent","team":"web"});

    assert_eq!(entry(&snapshot)["labels"], expected);
    assert_eq!(detail(&snapshot)["labels"], expected);
}
