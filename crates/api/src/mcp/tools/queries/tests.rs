use serde_json::json;

use super::permission_entry;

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
