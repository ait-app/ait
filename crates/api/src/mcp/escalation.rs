//! Keep a caller Agent from raising its own permissions through MCP.
//!
//! An Agent that runs under approvals could otherwise lift them itself: move itself, or an Agent
//! it created and then steers, to a more permissive mode, or answer its own permission request.
//! Calls that name no caller Agent, and changes to Agents outside the caller's lineage, are not
//! judged here. An Agent's own token names the caller, so the rule binds its injected tools
//! (ADR-1080); under the daemon token it is best effort, as every caller rule is: there
//! `X-Ait-Agent-Id` is not a permission boundary (ADR-1001).

use model::ErrorCode;
use serde_json::Value;

use crate::Shared;

use super::Scope;
use super::catalog::Tool;
use super::scope::{self, Failure};
use super::tools::creation;

/// Text of a refused mode or feature change.
const RAISED: &str = "An Agent may not raise its own permission mode, or that of an Agent it \
    created, above its own mode through Ait tools, nor change their permission features. Keep \
    working in the current mode and ask the user to change it in Ait if the task needs more.";

/// Text of a refused answer to the caller's own permission request.
const OWN_REQUEST: &str = "An Agent may not answer a permission request of its own session. \
    Wait for the user to answer it in Ait.";

/// Tiers a provider declares for its modes, least permissive first.
const TIERS: [&str; 4] = ["planning", "safe", "moderate", "dangerous"];

/// Most ancestors followed from a target Agent before its lineage counts as the caller's.
const MAX_DEPTH: usize = 32;

/// How permissive a mode is within the catalog of one provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Standing {
    /// A mode under approvals, by its index in [`TIERS`].
    Tier(usize),
    /// A mode the provider declares to run without approvals.
    Unattended,
}

/// Admit `tool` with `arguments` for the caller Agent `caller` of an unscoped call,
/// replacing `arguments.agentId` with the canonical id of the Agent it resolves to.
///
/// A caller whose own mode is declared unattended may change any mode. Any other caller may
/// give itself or a descendant only a mode that does not raise the target (its present mode, or
/// one its provider ranks no higher) or that is within the caller's own (the caller's mode, or
/// one their common provider ranks no higher), and may set no feature but `fast_mode` on them.
/// A mode that cannot be compared is refused. No caller may answer a permission request of its
/// own session. Scoped callers are capped by their grant and are not judged here.
/// # Errors
/// Returns a guided refusal for such a change or answer, and the lookup failure of the target
/// Agent or of one of its ancestors.
pub(super) async fn admit(
    state: &Shared,
    tool: &Tool,
    arguments: &mut Value,
    scope: Option<&Scope>,
    caller: Option<&Value>,
) -> Result<(), Failure> {
    let (None, Some(caller)) = (scope, caller) else {
        return Ok(());
    };
    let name = tool.name.as_str();
    if !matches!(
        name,
        "agent_mode_set" | "agent_update" | "permission_respond"
    ) {
        return Ok(());
    }
    let target = creation::require_success(state, &arguments["agentId"]).await?;
    // Later RPCs never re-resolve a prefix or title to another target than the one judged.
    arguments["agentId"] = target["id"].clone();
    if name == "permission_respond" {
        return own_request(caller, &target, arguments);
    }
    let mode = match name {
        "agent_mode_set" => arguments["modeId"].as_str(),
        _ => arguments
            .pointer("/settings/modeId")
            .and_then(Value::as_str),
    };
    let features = scope::features(arguments).is_err();
    if (mode.is_none() && !features)
        || unattended(caller)
        || !descends(state, caller, &target).await?
        || (!features && mode.is_none_or(|mode| within(caller, &target, mode)))
    {
        return Ok(());
    }
    tracing::warn!(
        caller = %caller["id"],
        caller_provider = %caller["provider"],
        caller_mode = %caller["currentModeId"],
        agent = %target["id"],
        agent_provider = %target["provider"],
        agent_mode = %target["currentModeId"],
        requested_mode = mode,
        features,
        "Refused an MCP permission change that is not provably within the caller Agent's mode"
    );
    Err(Failure::Refused(RAISED))
}

/// Refuse `caller` answering a request of its own: one of its session `target`, raised by it or
/// by a native child and answered through its writer, or one it raised as a native child.
/// # Errors
/// Returns the guided refusal for such a request.
fn own_request(caller: &Value, target: &Value, arguments: &Value) -> Result<(), Failure> {
    if target["id"] != caller["id"] && arguments["requestingAgentId"] != caller["id"] {
        return Ok(());
    }
    tracing::warn!(
        caller = %caller["id"],
        request = %arguments["requestId"],
        "Refused an Agent answering its own permission request through MCP"
    );
    Err(Failure::Refused(OWN_REQUEST))
}

/// Whether `target` is the `caller` Agent or one of its descendants.
///
/// A lineage deeper than [`MAX_DEPTH`], which only a cycle produces, counts as the caller's.
/// # Errors
/// Propagates the lookup failure of an ancestor; a missing ancestor ends the lineage.
async fn descends(state: &Shared, caller: &Value, target: &Value) -> Result<bool, ErrorCode> {
    let own = &caller["id"];
    if &target["id"] == own {
        return Ok(true);
    }
    let mut parent = target["parentAgentId"].clone();
    for _ in 0..MAX_DEPTH {
        if parent.is_null() {
            return Ok(false);
        }
        if &parent == own {
            return Ok(true);
        }
        parent = match creation::require_success(state, &parent).await {
            // A lookup also matches prefixes and titles; only the Agent with this id counts.
            Ok(ancestor) if ancestor["id"] == parent => ancestor["parentAgentId"].clone(),
            Ok(_) | Err(ErrorCode::InvalidMessage) => Value::Null,
            Err(error) => return Err(error),
        };
    }
    tracing::warn!(
        agent = %target["id"],
        "Agent lineage does not end; treating it as the caller's"
    );
    Ok(true)
}

/// Whether `agent` currently runs in a mode its provider declares unattended.
fn unattended(agent: &Value) -> bool {
    agent["currentModeId"]
        .as_str()
        .and_then(|mode| standing(agent, mode))
        == Some(Standing::Unattended)
}

/// Whether giving `target` the mode `mode` neither raises it nor exceeds the mode of `caller`.
fn within(caller: &Value, target: &Value, mode: &str) -> bool {
    let present = target["currentModeId"].as_str();
    let own = caller["currentModeId"]
        .as_str()
        .filter(|_| caller["provider"] == target["provider"]);
    if present == Some(mode) || own == Some(mode) {
        return true;
    }
    let Some(requested) = standing(target, mode) else {
        return false;
    };
    let at_most = |agent: &Value, mode: Option<&str>| {
        mode.and_then(|mode| standing(agent, mode))
            .is_some_and(|limit| requested <= limit)
    };
    at_most(target, present) || at_most(caller, own)
}

/// Where `mode` stands among the modes of `agent`'s provider; `None` when that cannot be told.
///
/// Tiers are taken only from a catalog that declares an unattended mode: an adapter that
/// mirrors native mode names without knowing their permissions labels every mode alike.
fn standing(agent: &Value, mode: &str) -> Option<Standing> {
    let modes = agent["availableModes"].as_array()?;
    if !modes.iter().any(|entry| entry["isUnattended"] == true) {
        return None;
    }
    let entry = modes.iter().find(|entry| entry["id"] == mode)?;
    if entry["isUnattended"] == true {
        return Some(Standing::Unattended);
    }
    TIERS
        .iter()
        .position(|tier| entry["colorTier"] == *tier)
        .map(Standing::Tier)
}

#[cfg(test)]
mod tests;
