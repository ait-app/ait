use model::ErrorCode;
use model::methods::Method;
use serde_json::Value;

use crate::dispatch::State as Shared;

/// Run an Agent directory request; `method` is positioned after `agent`.
pub(crate) async fn dispatch(
    method: &Method,
    mut params: Value,
    state: &Shared,
) -> Result<Reply, ErrorCode> {
    let terminal_ids = if method.split() == ("items", "close") {
        let request: crate::protocol::agent_lifecycle::AgentItemsCloseRequest =
            serde_json::from_value(params.clone()).map_err(|_| ErrorCode::InvalidMessage)?;
        if !request.terminal_ids.is_empty() && !state.has_terminals {
            return Err(ErrorCode::NotImplemented);
        }
        params["terminalIds"] = serde_json::json!([]);
        request.terminal_ids
    } else {
        Vec::new()
    };
    let value = super::agent_execution::dispatch(method.as_str(), params, state).await?;
    Ok(Reply {
        value,
        terminals: terminal_ids,
    })
}

pub(super) struct Reply {
    pub(super) value: Value,
    pub(super) terminals: Vec<String>,
}
