//! MCP tool cards built from AGY's `call_mcp_tool` wrapper, in the shape AGY 1.6.4 sends.

use super::*;

fn update(session_update: &str, status: &str, input: &Value) -> Value {
    json!({
        "sessionUpdate": session_update, "toolCallId": "call-1", "name": "call_mcp_tool",
        "title": "MCP Tool agent_get", "kind": "execute", "status": status,
        "args": input, "rawInput": input,
    })
}

fn projected(updates: &[Value]) -> projection::Projection {
    let mut projection =
        projection::Projection::new("turn", provider_native::images::ImageStore::default());
    for update in updates {
        projection.update(update).unwrap();
    }
    projection
}

/// Project the updates of one call and return its cards in event order.
fn cards(updates: &[Value]) -> Vec<Value> {
    items(&projected(updates))
}

fn items(projection: &projection::Projection) -> Vec<Value> {
    projection
        .stream
        .events
        .iter()
        .map(|event| match event {
            AgentTurnEvent::Timeline(entry) | AgentTurnEvent::Progress { entry, .. } => {
                entry.item.clone()
            }
            other => panic!("unexpected event: {other:?}"),
        })
        .collect()
}

#[test]
fn every_card_of_an_mcp_call_names_the_tool_and_carries_its_arguments() {
    let input = json!({
        "ServerName":"ait","ToolName":"agent_get","Arguments":{"agentId":"agent-1"}
    });
    let mut completed = update("tool_call_update", "completed", &input);
    completed["rawOutput"] = json!("{\"status\":\"running\"}");

    let cards = cards(&[
        update("tool_call", "in_progress", &input),
        update("tool_call_update", "pending", &input),
        completed,
    ]);

    assert_eq!(cards.len(), 3);
    for card in &cards {
        assert_eq!(card["name"], "mcp__ait__agent_get");
        assert_eq!(card["detail"]["type"], "unknown");
        assert_eq!(card["detail"]["input"], json!({"agentId":"agent-1"}));
    }
    assert_eq!(cards[2]["status"], "completed");
    assert_eq!(cards[2]["detail"]["output"], "{\"status\":\"running\"}");
}

#[test]
fn args_without_raw_input_are_unwrapped_too() {
    let mut call = update(
        "tool_call",
        "completed",
        &json!({"ServerName":"docs","ToolName":"search","Arguments":{"query":"x"}}),
    );
    call.as_object_mut().unwrap().remove("rawInput");

    let cards = cards(&[call]);

    assert_eq!(cards[0]["name"], "mcp__docs__search");
    assert_eq!(cards[0]["detail"]["input"], json!({"query":"x"}));
}

#[test]
fn a_call_without_arguments_shows_an_empty_input() {
    for input in [
        json!({"ServerName":"ait","ToolName":"permission_list"}),
        json!({"ServerName":"ait","ToolName":"permission_list","Arguments":null}),
        json!({"ServerName":"ait","ToolName":"permission_list","Arguments":{}}),
    ] {
        let cards = cards(&[update("tool_call", "completed", &input)]);

        assert_eq!(cards[0]["name"], "mcp__ait__permission_list", "{input}");
        assert_eq!(cards[0]["detail"]["input"], json!({}), "{input}");
    }
}

#[test]
fn a_wrapper_without_both_names_keeps_its_native_card() {
    for input in [
        json!({"ServerName":"ait","Arguments":{"a":1}}),
        json!({"ServerName":"","ToolName":"agent_get","Arguments":{"a":1}}),
        json!({"ServerName":"ait","ToolName":7,"Arguments":{"a":1}}),
        json!("not an object"),
    ] {
        let cards = cards(&[update("tool_call", "completed", &input)]);

        assert_eq!(cards[0]["name"], "call_mcp_tool", "{input}");
        assert_eq!(cards[0]["detail"]["input"], input);
    }
}

#[test]
fn an_update_without_input_keeps_the_unwrapped_card() {
    let input = json!({
        "ServerName":"ait","ToolName":"agent_get","Arguments":{"agentId":"agent-1"}
    });
    let status_only = json!({
        "sessionUpdate":"tool_call_update","toolCallId":"call-1","status":"completed"
    });
    let mut named = status_only.clone();
    named["name"] = json!("call_mcp_tool");
    named["title"] = json!("MCP Tool agent_get");

    for last in [status_only, named] {
        let cards = cards(&[update("tool_call", "in_progress", &input), last]);

        assert_eq!(cards[1]["status"], "completed");
        assert_eq!(cards[1]["name"], "mcp__ait__agent_get");
        assert_eq!(cards[1]["detail"]["input"], json!({"agentId":"agent-1"}));
    }
}

#[test]
fn an_unfinished_call_settles_under_the_tool_name() {
    let input = json!({"ServerName":"ait","ToolName":"agent_wait","Arguments":{}});
    for (cancelled, status) in [(true, "canceled"), (false, "failed")] {
        let mut projection = projected(&[update("tool_call", "in_progress", &input)]);
        projection.finish(cancelled);

        let cards = items(&projection);
        assert_eq!(cards[1]["status"], status);
        assert_eq!(cards[1]["name"], "mcp__ait__agent_wait");
    }
}
