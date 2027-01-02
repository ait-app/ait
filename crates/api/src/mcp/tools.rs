//! Translate the agent-facing Paseo tool vocabulary to existing Ait operations.

use std::time::Instant;

use bot::mcp::CallerKind;
use bot::recall::Sight;
use chrono::{DateTime, Utc};
use model::ErrorCode;
use model::agent_wait::Observed;
use model::methods::Method;
use model::share::Actor;
use serde_json::{Value, json};

use crate::Shared;
use crate::connection::rpc;

use super::Scope;
use super::catalog::Tool;
use super::scope::{self, Failure};

pub(super) mod creation;
mod notepad;
mod overview;
mod queries;
pub(super) mod recall;
mod schedules;
mod tickets;

/// Execute `tool` with validated `arguments` using `state`, confining them to the granted scope for scoped
/// credentials and inheriting placement and parentage from the resolved `caller` Agent, which
/// is registered as a waiter where it can be (see [`waiter`]).
/// # Errors
/// Returns scope violations and guided scope refusals, reserved labels, invalid placement,
/// unavailable services or existing capability RPC failures.
pub(super) async fn execute(
    state: &Shared,
    tool: &Tool,
    mut arguments: Value,
    identity: &super::Identity,
    caller: Option<&Value>,
) -> Result<Value, Failure> {
    // Taken before anything awaits, so an observation belongs to the Bot turn that made the call.
    let started = Instant::now();
    let scope = identity.scope();
    // Schedules and heartbeats are one kind of record below this layer.
    if tool.name == "heartbeat_delete" {
        rename(&mut arguments, "heartbeatId", "scheduleId")?;
    }
    if let Some(scope) = scope {
        scope::confine(state, scope, &tool.name, &mut arguments, caller).await?;
    }
    if overview::handles(&tool.name) {
        return overview::execute(state, &tool.name, arguments, scope).await;
    }
    if recall::handles(&tool.name) {
        return recall::execute(state, &tool.name, &arguments, scope).await;
    }
    if tickets::handles(&tool.name) {
        return tickets::execute(state, &tool.name, arguments, scope, caller).await;
    }
    if let Some(scope) = scope
        && tool.name == "agent_create"
    {
        return tickets::create_agent(state, scope, arguments, caller, identity.input_actor())
            .await;
    }
    let ticket_note = match scope {
        Some(scope) if tool.name == "agent_prompt" => {
            tickets::reopen_for_prompt(state, scope, &arguments).await
        }
        _ => None,
    };
    let mut result = dispatch(
        state,
        tool,
        arguments,
        scope,
        caller,
        identity.input_actor(),
    )
    .await?;
    if let Some(note) = ticket_note
        && let Some(result) = result.as_object_mut()
    {
        result.insert("ticketNote".to_owned(), Value::String(note));
    }
    if let Some(scope) = scope {
        observe(state, scope, &tool.name, &result, started).await;
        scope::filter(scope, &tool.name, &mut result);
    }
    if let Some(waiter) = waiter(scope, caller) {
        report_read(state, waiter, &tool.name, &result);
    }
    Ok(result)
}

/// The caller Agent that a call may register as a waiter: the Agent it acts for, never a Bot
/// session (ADR-271 keeps its waits blocking). Calls from sibling Hosts have no caller Agent
/// here, so they never register.
fn waiter<'a>(scope: Option<&Scope>, caller: Option<&'a Value>) -> Option<&'a str> {
    if scope.is_some_and(|scope| matches!(scope.caller.kind, CallerKind::Bot { .. })) {
        return None;
    }
    caller?["id"].as_str()
}

/// Tell the notices component that `waiter` read, through `tool`'s `result`, an Agent that no
/// longer runs a turn, so a notice about what it read is not delivered as well.
fn report_read(state: &Shared, waiter: &str, tool: &str, result: &Value) {
    if let (Some(observer), Some((target, seen))) =
        (&state.wait_observer, observation(tool, result))
    {
        observer.observed(waiter, &target, seen);
    }
}

/// What a successful `tool` `result` shows of an Agent that no longer runs a turn: the Agent,
/// and whether it waits for approval, with the attention timestamp its snapshot shows, or ended
/// its turn. A permission read without an attention timestamp shows nothing to match a notice
/// against.
fn observation(tool: &str, result: &Value) -> Option<(String, Observed)> {
    let (agent, _) = settled(tool, result)?;
    let seen = if result["status"] == "permission" {
        let at = snapshot(tool, result)?["attentionTimestamp"].as_str()?;
        Observed::Permission { at: at.to_owned() }
    } else {
        Observed::Terminal
    };
    Some((agent, seen))
}

/// Agent statuses a read reports once the Agent no longer runs a turn.
const SETTLED: [&str; 3] = ["idle", "error", "permission"];

/// Tell the Bot service that a Bot conversation's turn read an Agent settled through a call that
/// began at `started`, so the notification about what it read does not wake that conversation
/// again (ADR-271).
async fn observe(state: &Shared, scope: &Scope, tool: &str, result: &Value, started: Instant) {
    let CallerKind::Bot {
        conversation_id, ..
    } = scope.caller.kind
    else {
        return;
    };
    let Some((agent, at)) = settled(tool, result) else {
        return;
    };
    if let Err(error) = state
        .bot
        .bots
        .observe(conversation_id, agent, at, started)
        .await
    {
        tracing::debug!(?error, "Bot observation was not recorded");
    }
}

/// The Agent a successful `tool` `result` shows no longer running, with the latest time the
/// read reflects: when the Agent last changed, or when it raised the attention its snapshot
/// shows if later, since a permission request raises attention without changing the Agent.
fn settled(tool: &str, result: &Value) -> Option<(String, DateTime<Utc>)> {
    let snapshot = snapshot(tool, result)?;
    if !SETTLED.contains(&result["status"].as_str()?) {
        return None;
    }
    let agent = snapshot["id"]
        .as_str()
        .or_else(|| snapshot["agentId"].as_str())?;
    let updated = timestamp(&snapshot["updatedAt"])?;
    let at =
        timestamp(&snapshot["attentionTimestamp"]).map_or(updated, |raised| raised.max(updated));
    Some((agent.to_owned(), at))
}

/// The Agent snapshot in a `tool` `result`, for the tools that read one Agent.
fn snapshot<'a>(tool: &str, result: &'a Value) -> Option<&'a Value> {
    match tool {
        "agent_wait" => Some(&result["final"]),
        "agent_get" => Some(&result["snapshot"]),
        "agent_activity_read" => Some(result),
        _ => None,
    }
}

fn timestamp(value: &Value) -> Option<DateTime<Utc>> {
    let at = DateTime::parse_from_rfc3339(value.as_str()?).ok()?;
    Some(at.with_timezone(&Utc))
}

async fn dispatch(
    state: &Shared,
    tool: &Tool,
    mut arguments: Value,
    scope: Option<&Scope>,
    caller: Option<&Value>,
    actor: Actor,
) -> Result<Value, ErrorCode> {
    let workspaces = scope.map(Scope::workspaces);
    let waiter = waiter(scope, caller);
    match tool.name.as_str() {
        "agent_create" => creation::agent(state, arguments, caller, waiter.is_some(), actor).await,
        "workspace_create" => {
            let project = arguments.get("projectId").cloned();
            let params = creation::workspace(arguments, caller)?;
            let created = rpc::execute_observed(
                state,
                Method::from("workspace.create.request"),
                params,
                actor,
                None,
            )
            .await?;
            if let Some(scope) = scope {
                scope::adopt(state, scope, project.as_ref(), &created).await?;
            }
            Ok(created)
        }
        "terminal_create" => {
            creation::anchor(&mut arguments, caller);
            creation::directory(state, &mut arguments, caller).await?;
            rpc::execute(state, Method::from("terminal.create.request"), arguments).await
        }
        "terminal_list" => {
            creation::anchor(&mut arguments, caller);
            rpc::execute(state, Method::from("terminal.list.request"), arguments).await
        }
        "agent_prompt" => {
            let params = prompt_arguments(arguments, waiter)?;
            rpc::execute_observed(
                state,
                Method::from("agent.message.send.request"),
                params,
                actor,
                None,
            )
            .await
        }
        "agent_get" => queries::status(state, arguments).await,
        "agent_list" => {
            let sight = reach(state, scope, caller).await?;
            queries::agents(state, &arguments, workspaces, sight.as_ref(), caller).await
        }
        "workspace_list" => queries::workspaces(state, &arguments).await,
        "permission_list" => {
            let sight = reach(state, scope, caller).await?;
            queries::permissions(state, workspaces, sight.as_ref()).await
        }
        "profile_list" => queries::profiles(state).await,
        "host_list" => Ok(super::hosts::list(state).await),
        "agent_activity_read" => queries::activity(state, arguments).await,
        "provider_model_list" => queries::models(state, arguments, caller).await,
        "provider_get" => queries::provider(state, arguments, caller).await,
        "provider_usage_get" => queries::usage(state, arguments, caller).await,
        "agent_update" => update_agent(state, arguments).await,
        "agent_wait" => {
            let params = wait_arguments(arguments, waiter);
            let result =
                rpc::execute(state, Method::from("agent.finish.wait.request"), params).await?;
            Ok(queries::waited(result))
        }
        "workspace_rename" => {
            if arguments.get("workspaceId").is_none() {
                arguments["workspaceId"] = caller
                    .and_then(|caller| caller.get("workspaceId"))
                    .cloned()
                    .ok_or(ErrorCode::InvalidMessage)?;
            }
            rpc::execute(
                state,
                Method::from("workspace.title.set.request"),
                arguments,
            )
            .await
        }
        "terminal_capture" => {
            if take(&mut arguments, "scrollback")? == Some(json!(true)) {
                arguments["start"] = json!(0);
            }
            rpc::execute(state, Method::from("terminal.capture.request"), arguments).await
        }
        "terminal_send" => terminal_keys(state, &arguments).await,
        "schedule_create" | "heartbeat_create" => {
            schedules::create(state, arguments, caller, tool.name == "heartbeat_create").await
        }
        "schedule_list" => schedules::list(state).await,
        "heartbeat_list" => schedules::heartbeats(state, caller).await,
        "notepad_read" | "notepad_write" => {
            notepad::execute(state, tool, arguments, scope, caller).await
        }
        "schedule_get" | "schedule_pause" | "schedule_resume" | "schedule_delete"
        | "schedule_log_read" | "schedule_run" | "schedule_update" | "heartbeat_delete" => {
            schedules::operate(state, tool, arguments, caller).await
        }
        _ => rpc::execute(state, Method::from(tool.methods[0].as_str()), arguments).await,
    }
}

/// The `agent.finish.wait` params for `agent_wait` `arguments`, naming `waiter` when the caller
/// can be registered. The default bound stays for every caller: a registered waiter is answered
/// at once, and one whose registration is refused blocks like any other wait.
fn wait_arguments(mut arguments: Value, waiter: Option<&str>) -> Value {
    if arguments.get("timeoutMs").is_none() {
        arguments["timeoutMs"] = json!(30_000);
    }
    if let Some(waiter) = waiter {
        arguments["waiterAgentId"] = json!(waiter);
    }
    arguments
}

/// Which Agents a scoped caller may list (ADR-280 §4), with `caller` a subtree caller's own
/// Agent record; `None` lists every Agent the Workspace scope allows.
async fn reach(
    state: &Shared,
    scope: Option<&Scope>,
    caller: Option<&Value>,
) -> Result<Option<Sight>, ErrorCode> {
    match scope {
        Some(scope) => recall::sight(state, scope, caller).await,
        None => Ok(None),
    }
}

async fn update_agent(state: &Shared, mut arguments: Value) -> Result<Value, ErrorCode> {
    let settings = take(&mut arguments, "settings")?;
    rename(&mut arguments, "title", "name")?;
    let id = arguments["agentId"].clone();
    // Validate and apply provider settings before committing the unrelated display metadata.
    let settings_result = if let Some(mut settings) = settings {
        rename(&mut settings, "model", "modelId")?;
        rename(&mut settings, "features", "featureValues")?;
        Some(
            rpc::execute(
                state,
                Method::from("agent.config.apply.request"),
                json!({"agentId":id,"config":settings}),
            )
            .await?,
        )
    } else {
        None
    };
    if settings_result.as_ref().is_some_and(queries::failed) {
        return Ok(settings_result.expect("failed settings result exists"));
    }
    if arguments.get("name").is_none() && arguments.get("labels").is_none() {
        return settings_result.ok_or(ErrorCode::InvalidMessage);
    }
    let metadata_result =
        rpc::execute(state, Method::from("agent.update.request"), arguments).await;
    match settings_result {
        Some(configuration) => Ok(with_configuration(metadata_result, configuration)),
        None => metadata_result,
    }
}

fn with_configuration(metadata: Result<Value, ErrorCode>, configuration: Value) -> Value {
    let mut result = match metadata {
        Ok(Value::Object(object)) => Value::Object(object),
        Ok(_) => json!({"accepted":false,"error":ErrorCode::InvalidMessage.message()}),
        Err(error) => json!({"accepted":false,"error":error.message()}),
    };
    result["configuration"] = configuration;
    result
}

async fn terminal_keys(state: &Shared, arguments: &Value) -> Result<Value, ErrorCode> {
    let keys = arguments["keys"]
        .as_str()
        .ok_or(ErrorCode::InvalidMessage)?;
    let data = if arguments["literal"] == true {
        keys
    } else {
        key_token(keys)
    };
    terminal::connection::TerminalConnection::default()
        .event(
            json!({"terminalId":arguments["terminalId"],"message":{"type":"input","data":data}}),
            &state.terminal,
        )
        .await?;
    Ok(json!({"success":true}))
}

fn key_token(keys: &str) -> &str {
    match keys {
        "Enter" => "\r",
        "Tab" => "\t",
        "Escape" => "\u{1b}",
        "Space" => " ",
        "BSpace" => "\u{7f}",
        "C-c" => "\u{3}",
        "C-d" => "\u{4}",
        "C-z" => "\u{1a}",
        "C-l" => "\u{c}",
        "C-a" => "\u{1}",
        "C-e" => "\u{5}",
        _ => keys,
    }
}

fn take(arguments: &mut Value, key: &str) -> Result<Option<Value>, ErrorCode> {
    Ok(arguments
        .as_object_mut()
        .ok_or(ErrorCode::InvalidMessage)?
        .remove(key))
}

/// Map `agent_prompt` onto `agent.message.send.request`. Agent-to-Agent messages steer by
/// default (ADR-346): the RPC's own default interrupts the target's turn.
fn prompt_arguments(mut arguments: Value, waiter: Option<&str>) -> Result<Value, ErrorCode> {
    rename(&mut arguments, "prompt", "text")?;
    if arguments
        .get("activeTurnBehavior")
        .is_none_or(Value::is_null)
    {
        arguments["activeTurnBehavior"] = json!("steer");
    }
    if let Some(waiter) = waiter {
        arguments["waiterAgentId"] = json!(waiter);
    }
    Ok(arguments)
}

fn rename(arguments: &mut Value, old: &str, new: &str) -> Result<(), ErrorCode> {
    if let Some(value) = take(arguments, old)? {
        arguments[new] = value;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
