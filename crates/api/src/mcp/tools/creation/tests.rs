use serde_json::json;

use super::{anchor, created};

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
fn a_relative_directory_resolves_against_the_caller_directory() {
    let caller = json!({"id":"agent-1","cwd":"/work/app","workspaceId":"wks_1"});
    for (given, expected) in [
        ("packages/web", "/work/app/packages/web"),
        ("../sibling", "/work/app/../sibling"),
        (".", "/work/app/."),
        ("/elsewhere", "/elsewhere"),
    ] {
        let mut arguments = json!({"cwd":given,"name":"shell"});

        anchor(&mut arguments, Some(&caller));

        assert_eq!(arguments, json!({"cwd":expected,"name":"shell"}), "{given}");
    }
}

#[test]
fn a_directory_without_a_caller_directory_is_left_unchanged() {
    for caller in [None, Some(json!({"id":"agent-1"}))] {
        let mut arguments = json!({"cwd":"packages/web"});

        anchor(&mut arguments, caller.as_ref());

        assert_eq!(arguments, json!({"cwd":"packages/web"}));
    }
    let mut absent = json!({"workspaceId":"wks_1"});
    anchor(&mut absent, Some(&json!({"cwd":"/work"})));
    assert_eq!(absent, json!({"workspaceId":"wks_1"}));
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
