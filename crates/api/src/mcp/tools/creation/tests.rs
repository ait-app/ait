use serde_json::json;

use super::created;

fn snapshot() -> serde_json::Value {
    json!({
        "id":"agent-1","title":"Fix login","provider":"claude","model":"opus","cwd":"/work",
        "workspaceId":"wks_1","status":"running","labels":{"team":"web"},
        "updatedAt":"2026-12-01T12:00:00.000Z","archivedAt":null,"pendingPermissions":[],
        "features":[{"id":"modelRole.subagent","options":[{"id":"native"}]}],
        "availableModes":[{"id":"auto"}],"capabilities":{"supportsCancel":true},
        "runtimeInfo":{"sessionId":"session-1"},"lastUsage":{"outputTokens":3}
    })
}

fn entry() -> serde_json::Value {
    json!({
        "id":"agent-1","title":"Fix login","provider":"claude","cwd":"/work",
        "workspaceId":"wks_1","status":"running","labels":{"team":"web"},
        "updatedAt":"2026-12-01T12:00:00.000Z","archivedAt":null,"pendingPermissions":[]
    })
}

#[test]
fn completed_creation_returns_the_directory_entry_and_phase_once() {
    let reply = json!({
        "status":"agent_created","agentId":"agent-1","agent":snapshot(),"error":null,
        "creation":{"kind":"agent","idempotencyKey":"key","revision":4,"phase":"completed",
            "agentId":"agent-1","workspaceId":null,"error":null,"agent":snapshot()}
    });

    let view = created(reply);

    assert_eq!(
        view,
        json!({
            "status":"agent_created","agentId":"agent-1","agent":entry(),"error":null,
            "phase":"completed"
        })
    );
}

#[test]
fn replay_of_a_running_creation_keeps_its_phase_without_an_agent_or_status() {
    let reply = json!({
        "agentId":"agent-1","agent":null,"error":null,
        "creation":{"kind":"agent","idempotencyKey":"key","revision":2,"phase":"agent_ready",
            "agentId":"agent-1","workspaceId":null,"error":null}
    });

    let view = created(reply);

    assert_eq!(
        view,
        json!({"agentId":"agent-1","agent":null,"error":null,"phase":"agent_ready"})
    );
}

#[test]
fn replay_of_a_failed_creation_keeps_its_error_and_uncertain_outcome() {
    let reply = json!({
        "agentId":"agent-1","agent":snapshot(),"error":"prompt failed",
        "creation":{"phase":"failed","error":"prompt failed","outcomeUnknown":true,
            "agent":snapshot()}
    });

    let view = created(reply);

    assert_eq!(
        view,
        json!({
            "agentId":"agent-1","agent":entry(),"error":"prompt failed","phase":"failed",
            "outcomeUnknown":true
        })
    );
}

#[test]
fn issue_link_belongs_to_a_new_branch() {
    let mut input = json!({"isolation":"worktree","projectId":"project","issue":17});
    let work = super::workspace(input.clone(), None).unwrap();
    assert_eq!(work["source"]["branchName"], "issue-17");
    assert_eq!(work["source"]["linkedWork"]["number"], 17);
    input["issue"] = json!(0);
    assert!(super::workspace(input.clone(), None).is_err());
    input["issue"] = json!(5);
    input["isolation"] = json!("local");
    assert!(super::workspace(input, None).is_err());
}
