//! Agent-facing browser tools on the desktop connection that owns each workspace tab.

use std::time::Duration;

use serde_json::{Value, json};

use crate::Shared;

use super::{Failure, tool_result};

/// Execute a catalogued browser command with the workspace of the resolved caller. Returns an
/// MCP tool result including page dialogs, or a refusal if the caller lacks workspace context.
pub(super) async fn execute(
    state: &Shared,
    command: &str,
    arguments: Value,
    caller: Option<&Value>,
) -> Value {
    let Some(broker) = state.browser.broker.as_ref() else {
        return tool_result(Err(model::ErrorCode::UnsupportedCapability.into()));
    };
    let Some(agent) = caller.filter(|agent| {
        agent["workspaceId"]
            .as_str()
            .is_some_and(|id| !id.is_empty())
    }) else {
        return tool_result(Err(Failure::Refused(
            "Browser tools require an Ait workspace agent. Open the agent in a workspace and pass its X-Ait-Agent-Id.",
        )));
    };
    if command == "list_hosts" {
        return tool_result(Ok(json!({"browserHosts":broker.hosts()})));
    }
    let mut context = json!({"agentId":agent["id"],"workspaceId":agent["workspaceId"]});
    if command == "upload" {
        match super::tools::creation::workspace_directory(state, &agent["workspaceId"]).await {
            Ok(cwd) => context["cwd"] = cwd,
            Err(error) => return tool_result(Err(error.into())),
        }
    }
    let timeout = Duration::from_millis(arguments["timeoutMs"].as_u64().unwrap_or(10_000) + 5_000);
    let response = broker
        .execute(
            json!({"command":command,"args":arguments}),
            context,
            timeout,
        )
        .await;
    result(response)
}

/// Preserve the desktop's structured result and dialogs. Deliver screenshot bytes once as an
/// MCP image and render accessibility trees directly for text-only consumers.
fn result(mut response: Value) -> Value {
    let image = response
        .get_mut("result")
        .and_then(Value::as_object_mut)
        .and_then(|result| result.remove("dataBase64"));
    let text = match response["result"]["snapshot"].as_str() {
        Some(tree) => match response["dialogs"].as_array() {
            Some(dialogs) if !dialogs.is_empty() => {
                format!("{tree}\nDialogs: {}", response["dialogs"])
            }
            _ => tree.to_owned(),
        },
        None => response.to_string(),
    };
    let mut content = vec![json!({"type":"text","text":text})];
    if let Some(image) = image {
        content.push(json!({"type":"image","mimeType":"image/png","data":image}));
    }
    json!({"isError":response["ok"] != true,"content":content,"structuredContent":response})
}

#[cfg(test)]
mod tests;
