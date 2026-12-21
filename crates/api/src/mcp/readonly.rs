//! Keep a caller Agent of a read-only Workspace from changing this Host through MCP.
//!
//! The OS sandbox confines what the Agent's own process tree writes. Tools that run commands
//! outside it, or that steer work placed in another Workspace, would undo that, so they are
//! refused. An Agent's own token names the caller, so the rule binds its injected tools
//! (ADR-1080); under the daemon token it is best effort, as every caller rule is: there
//! `X-Ait-Agent-Id` is not a permission boundary (ADR-340).

use serde_json::{Value, json};

use crate::Shared;
use crate::connection::rpc;

use super::Scope;
use super::catalog::Tool;
use super::scope::Failure;

/// Text of a refused call; it tells the Agent not to hunt for another way to write.
const REFUSED: &str = "This Agent runs in a read-only workspace. Tools that run commands, \
    change workspaces or schedules, or reach Agents outside this workspace are refused here. \
    Do not look for another way to change files: report the change that is needed instead.";

/// Text of a refused provider query that names a directory.
const DIRECTORY_REFUSED: &str = "This Agent runs in a read-only workspace, so provider tools \
    run only in its own directory. Call the tool again without cwd.";

/// Text of a refused call when the caller's Workspace is archived, missing or unreadable.
const UNKNOWN_REFUSED: &str = "The workspace of this Agent is archived or cannot be read, so \
    tools that change this host are refused.";

/// Read-only tools that start a provider process outside the sandbox in the directory `cwd`
/// names, where it loads that directory's project configuration.
const PROBE_TOOLS: [&str; 3] = ["provider_get", "provider_model_list", "provider_usage_get"];

/// Tools that change only records the daemon keeps for collaboration.
const RECORD_TOOLS: [&str; 4] = [
    "notepad_write",
    "ticket_report",
    "bot_ticket_update",
    "bot_memory_update",
];

/// Tools acting on the Agent named by `agentId`, allowed for one in the caller's Workspace.
const AGENT_TOOLS: [&str; 6] = [
    "agent_prompt",
    "agent_cancel",
    "agent_archive",
    "agent_update",
    "agent_mode_set",
    "permission_respond",
];

/// Admit `tool` with `arguments` for the caller Agent `caller`, or for the Bot session of
/// `scope` when the call names no Agent.
///
/// A caller outside a read-only Workspace is always admitted. One inside may read, write the
/// daemon's collaboration records, and create or steer Agents of its own Workspace, which run
/// under the same sandbox. It may query providers only in its own directory, which it cannot
/// write: a provider started elsewhere would load configuration the Agent wrote there.
/// # Errors
/// Returns a guided refusal for any other tool, and the lookup failure of a target Agent.
pub(super) async fn admit(
    state: &Shared,
    tool: &Tool,
    arguments: &Value,
    scope: Option<&Scope>,
    caller: Option<&Value>,
) -> Result<(), Failure> {
    let name = tool.name.as_str();
    let probe = PROBE_TOOLS.contains(&name) && arguments.get("cwd").is_some();
    if (tool.read_only() && !probe) || RECORD_TOOLS.contains(&name) {
        return Ok(());
    }
    let agent = caller.and_then(|agent| agent["workspaceId"].as_str());
    let Some(workspace) = agent.or_else(|| scope.map(|scope| scope.caller.root.as_str())) else {
        return Ok(());
    };
    match level(state, workspace).await {
        Level::Unrestricted => return Ok(()),
        Level::Unknown if agent.is_none() => return Ok(()),
        Level::Unknown => return Err(Failure::Refused(UNKNOWN_REFUSED)),
        Level::ReadOnly if probe => return Err(Failure::Refused(DIRECTORY_REFUSED)),
        Level::ReadOnly => {}
    }
    let inside = if name == "agent_create" {
        arguments
            .get("workspaceId")
            .is_none_or(|target| target == workspace)
    } else if AGENT_TOOLS.contains(&name) {
        let target = arguments["agentId"]
            .as_str()
            .ok_or(model::ErrorCode::InvalidMessage)?;
        super::context(state, target).await?["workspaceId"] == workspace
    } else {
        false
    };
    if inside {
        Ok(())
    } else {
        Err(Failure::Refused(REFUSED))
    }
}

/// Whether Workspace `id` is read-only (or unreadable, which fails closed as read-only).
pub(super) async fn is_readonly(state: &Shared, id: &str) -> bool {
    matches!(level(state, id).await, Level::ReadOnly)
}

/// What `workspace.get` says about a caller's Workspace.
enum Level {
    /// The Workspace is live and not read-only.
    Unrestricted,
    /// The Workspace is read-only, or could not be read.
    ReadOnly,
    /// The Workspace is archived or missing: `workspace.get` answers without a `workspace`.
    Unknown,
}

/// The level of Workspace `id`. One that cannot be read counts as read-only.
///
/// An Agent of an unknown Workspace is refused, as it is for calls to another Host; the
/// root of a Bot session need not be a live Workspace, so a Bot session stays admitted.
async fn level(state: &Shared, id: &str) -> Level {
    match rpc::execute(state, "workspace.get.request", json!({"workspaceId":id})).await {
        Ok(found) => match found["workspace"].as_object() {
            Some(workspace) if workspace.get("readOnly") == Some(&Value::Bool(true)) => {
                Level::ReadOnly
            }
            Some(_) => Level::Unrestricted,
            None => Level::Unknown,
        },
        Err(error) => {
            tracing::warn!(
                ?error,
                "Caller Workspace unreadable; treating it as read-only"
            );
            Level::ReadOnly
        }
    }
}
