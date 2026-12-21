//! Authorization and argument rewriting for Bot-scoped MCP callers.
//!
//! A scoped caller may reach only its grant's Workspaces: the root and the unarchived worktrees
//! its Bot created. Every target id is resolved through the existing capability RPCs and replaced
//! by the canonical id, so later RPCs never re-resolve a prefix or title to another target.

use std::collections::BTreeSet;

use bot::mcp::{Caller, CallerKind, Grant};
use domain::ConversationId;
use domain::bot::permissions::{BotPermissions, ManageScope, ToolAccess, ToolGroup, tool_access};
use domain::bot::{BOT_CONVERSATION_LABEL, BOT_SCOPE_LABEL, BOT_WORKSPACES};
use model::ErrorCode;
use serde_json::{Map, Value, json};

use crate::Shared;
use crate::connection::rpc;

use super::tools::{creation, recall};

mod agent_configs;

/// Label namespaces only Ait writes: its own, and the legacy one whose keys it rewrites.
const RESERVED_LABEL_PREFIXES: [&str; 2] = ["ait.", "paseo."];
/// The only native feature a caller can set without an explicit owner grant.
const ALLOWED_FEATURE: &str = "fast_mode";
/// Refusal for running or keeping a task without a stored mode, whose native default the cap
/// cannot vouch for.
const UNSET_MODE: &str = "This schedule has no explicit mode, so it would run at the \
    provider's native default, which may exceed the Workspace Bot mode cap; ask the user to set \
    an allowed mode for it in Ait";
/// Refusal for editing a task the user created; its prompt and configuration stay the user's.
const USER_SCHEDULE: &str = "Only schedules created by the Workspace Bot can be edited; ask the \
    user to change this schedule in Ait";

/// Refusal for prompting or reconfiguring an Agent the Bot did not start, while the Bot settings
/// limit management to the Bot's own Agents.
const FOREIGN_AGENT: &str = "The Bot settings let you prompt and reconfigure only agents the \
    Workspace Bot started, and this agent was started by someone else; ask the user to do it in \
    Ait, or to allow managing all agents in the Bot settings";

/// Refusal for a caller restricted to an external conversation's work; the notepad would show it
/// what other conversations wrote.
const RESTRICTED_NOTEPAD: &str = "The workspace notepad is shared by the whole workspace, so \
    this conversation and the agents working for it may not use it; only the workspace owner's \
    Ait conversation and its agents read and write the notepad. Keep notes for this task in \
    your ticket reports instead";

/// Why a tool call failed: a stable error code, or a scope refusal that guides the caller.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Failure {
    /// A stable error code; its message is the result text.
    Code(ErrorCode),
    /// A scope refusal whose text tells the caller how to proceed.
    Refused(&'static str),
}

impl From<ErrorCode> for Failure {
    fn from(code: ErrorCode) -> Self {
        Self::Code(code)
    }
}

impl Failure {
    /// The text returned to the caller.
    pub(super) fn message(self) -> &'static str {
        match self {
            Self::Code(code) => code.message(),
            Self::Refused(text) => text,
        }
    }
}

/// A scoped credential's identity with the grant read once for the current request.
#[derive(Debug)]
pub(super) struct Scope {
    /// Bot session or subtree Agent that presented the credential.
    pub(super) caller: Caller,
    /// Current tool groups, mode cap and Workspaces of the caller's root Workspace.
    pub(super) grant: Grant,
}

impl Scope {
    /// Whether `tool` is granted; Bot-only tools are granted to Bot sessions, never subtrees,
    /// and worker tools only to subtree Agents working on a ticket.
    pub(super) fn allows(&self, tool: &str) -> bool {
        self.grant.allows(tool, self.caller.kind.holder())
    }

    /// The Bot conversation that started the caller's work: a Bot session's own conversation,
    /// or the origin label of the subtree caller Agent `context`, if it carries a valid one.
    pub(super) fn origin(&self, context: Option<&Value>) -> Option<ConversationId> {
        match &self.caller.kind {
            CallerKind::Bot {
                conversation_id, ..
            } => Some(*conversation_id),
            CallerKind::Subtree { .. } => context?["labels"][BOT_CONVERSATION_LABEL]
                .as_str()?
                .parse()
                .ok(),
        }
    }

    /// The Workspaces this caller may reach, for filtering listings at their source.
    pub(super) fn workspaces(&self) -> &BTreeSet<String> {
        &self.grant.workspaces
    }

    /// Require `workspace` to be one of the grant's Workspaces.
    /// # Errors
    /// Returns `Forbidden` for a missing or foreign Workspace.
    fn contains(&self, workspace: Option<&str>) -> Result<(), ErrorCode> {
        if workspace.is_some_and(|workspace| self.grant.workspaces.contains(workspace)) {
            Ok(())
        } else {
            Err(ErrorCode::Forbidden)
        }
    }
}

/// How `confine` treats a tool; a tool without a rule is never executed for scoped callers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Rule {
    /// No Workspace or target arguments; whatever is implied comes from the credential.
    Open,
    /// Agent listings filtered at their source, or schedule listings filtered by `filter`.
    Listing,
    /// Provider discovery run in the root Workspace directory.
    RootDirectory,
    /// Agent creation placed, labelled and capped in scope.
    CreateAgent,
    /// One Agent target in scope.
    Agent,
    /// Agent mode change within the cap of the target's provider.
    AgentMode,
    /// Agent settings and labels, with modes capped and reserved labels refused.
    UpdateAgent,
    /// A required Workspace in scope.
    Workspace,
    /// A Workspace in scope, defaulting to the root.
    RootWorkspace,
    /// One terminal target in a scoped Workspace.
    Terminal,
    /// One schedule target in a scoped Workspace.
    Schedule,
    /// A schedule run or resumed only while its current provider and mode are within the cap.
    ScheduleControl,
    /// A schedule control whose patched provider and mode must also stay within the cap.
    UpdateSchedule,
    /// New-Agent schedule in a scoped Workspace, at the provider's default mode, in the Bot scope.
    CreateSchedule,
    /// Heartbeat targeting a subtree caller in a scoped Workspace; Bot sessions cannot be targets.
    CreateHeartbeat,
    /// The notepad of a Workspace in scope, defaulting to the caller's own Workspace; refused
    /// for callers restricted to an external conversation's work.
    Notepad,
    /// A worktree of the root Workspace's project, recorded in the Bot's scope.
    CreateWorkspace,
}

/// Return the rule of `tool`; tools must be registered here explicitly to be usable.
fn rule(tool: &str) -> Option<Rule> {
    Some(match tool {
        "profile_list" | "provider_list" | "bot_memory_read" | "bot_memory_update"
        | "bot_overview" | "bot_ticket_list" | "bot_ticket_update" | "ticket_report"
        | "bot_read" | "ticket_read" | "heartbeat_list" => Rule::Open,
        "notepad_read" | "notepad_write" => Rule::Notepad,
        "agent_list" | "permission_list" | "schedule_list" => Rule::Listing,
        "provider_model_list" | "provider_get" | "provider_usage_get" => Rule::RootDirectory,
        "agent_create" => Rule::CreateAgent,
        "agent_prompt"
        | "agent_cancel"
        | "agent_archive"
        | "agent_get"
        | "agent_activity_read"
        | "agent_wait" => Rule::Agent,
        "agent_mode_set" => Rule::AgentMode,
        "agent_update" => Rule::UpdateAgent,
        "script_list" | "script_start" | "script_stop" | "script_run_get" | "script_run_wait" => {
            Rule::Workspace
        }
        "terminal_list" | "terminal_create" => Rule::RootWorkspace,
        "terminal_kill" | "terminal_capture" | "terminal_send" => Rule::Terminal,
        "schedule_get" | "schedule_pause" | "schedule_delete" | "schedule_log_read"
        | "heartbeat_delete" => Rule::Schedule,
        "schedule_run" | "schedule_resume" => Rule::ScheduleControl,
        "schedule_update" => Rule::UpdateSchedule,
        "schedule_create" => Rule::CreateSchedule,
        "heartbeat_create" => Rule::CreateHeartbeat,
        "workspace_create" => Rule::CreateWorkspace,
        _ => return None,
    })
}

/// Rewrite or reject scoped `arguments` for `tool` before execution.
///
/// `context` is the resolved caller Agent of a subtree credential; Bot sessions have none.
/// Targets are resolved through existing RPCs and replaced by their canonical ids; a target
/// Workspace must be in the grant and unarchived. Directories always come from the server.
/// Created Agents, schedules and heartbeats record the root as their Bot scope and the caller's
/// origin conversation (see [`Scope::origin`]).
/// # Errors
/// Returns `Forbidden` for unlisted tools, `cwd`, foreign or archived Workspaces, reserved
/// labels, features or modes outside the cap (including a schedule's effective mode), and Bot
/// heartbeats; a guided refusal for an Agent a caller restricted to an external conversation's
/// work may not reach (ADR-280 §4), for
/// editing a schedule not created by a Bot or for running or resuming such a schedule without a
/// stored mode; `ResourceExhausted` when the Bot already records its maximum of Workspaces; and
/// propagates target lookup failures.
pub(super) async fn confine(
    state: &Shared,
    scope: &Scope,
    tool: &str,
    arguments: &mut Value,
    context: Option<&Value>,
) -> Result<(), Failure> {
    let root = scope.caller.root.as_str();
    let confined = match admit(tool, arguments)? {
        Rule::Open | Rule::Listing => Ok(()),
        Rule::RootDirectory => {
            arguments["cwd"] = active(state, root).await?["workspaceDirectory"].take();
            Ok(())
        }
        Rule::CreateAgent => {
            let inherited = context.and_then(|agent| agent["workspaceId"].as_str());
            rewrite_create_agent(scope, inherited, scope.origin(context), arguments)?;
            active(state, &text(&arguments["workspaceId"])?)
                .await
                .map(drop)
        }
        rule @ (Rule::Agent | Rule::AgentMode | Rule::UpdateAgent) => {
            let agent = reachable(state, scope, &arguments["agentId"], context).await?;
            managed(scope, tool, &agent)?;
            let id = text(&agent["id"])?;
            retarget(
                scope,
                "agentId",
                agent["workspaceId"].as_str(),
                &id,
                arguments,
            )?;
            match rule {
                Rule::AgentMode => cap_agent_mode(scope, &agent, arguments)?,
                Rule::UpdateAgent => cap_update_agent(scope, &agent, arguments)?,
                _ => {}
            }
            active(state, &text(&agent["workspaceId"])?).await.map(drop)
        }
        rule @ (Rule::Workspace | Rule::RootWorkspace | Rule::CreateSchedule) => {
            if rule == Rule::RootWorkspace && arguments.get("agentId").is_some() {
                let agent = reachable(state, scope, &arguments["agentId"], context).await?;
                let ws = agent["workspaceId"].as_str().ok_or(ErrorCode::Forbidden)?;
                scope.contains(Some(ws))?;
                if arguments
                    .get("workspaceId")
                    .is_some_and(|requested| requested != ws)
                {
                    return Err(Failure::Refused(
                        "agentId and workspaceId refer to different workspaces",
                    ));
                }
                if let Some(object) = arguments.as_object_mut() {
                    object.remove("agentId");
                    object.insert("workspaceId".to_owned(), json!(ws));
                }
            }
            if rule != Rule::Workspace && arguments.get("workspaceId").is_none() {
                arguments["workspaceId"] = json!(root);
            }
            let workspace = text(&arguments["workspaceId"])?;
            scope.contains(Some(&workspace))?;
            if rule == Rule::CreateSchedule {
                let inherited = context.map(|agent| &agent["provider"]);
                rewrite_create_schedule(scope, inherited, arguments)?;
                record_origin(scope.origin(context), arguments);
            }
            return Ok(active(state, &workspace).await.map(drop)?);
        }
        Rule::CreateHeartbeat => {
            let workspace = heartbeat_workspace(scope, context)?;
            arguments["workspaceId"] = json!(workspace);
            arguments["botScope"] = json!(root);
            record_origin(scope.origin(context), arguments);
            active(state, workspace).await.map(drop)
        }
        Rule::Notepad => return notepad(state, scope, arguments, context).await,
        Rule::CreateWorkspace => {
            let root = active(state, root).await?;
            rewrite_create_workspace(scope, &root, arguments)
        }
        Rule::Terminal => terminal(state, scope, arguments).await,
        rule @ (Rule::Schedule | Rule::ScheduleControl | Rule::UpdateSchedule) => {
            let schedule = schedule(state, scope, arguments).await?;
            let permissions = &scope.grant.permissions;
            match rule {
                Rule::ScheduleControl => cap_schedule(permissions, &schedule)?,
                Rule::UpdateSchedule if schedule.get("botScope").is_none() => {
                    return Err(Failure::Refused(USER_SCHEDULE));
                }
                // An update is checked by the configuration it leaves behind.
                Rule::UpdateSchedule
                    if !cap_schedule_update(permissions, &schedule, arguments)? =>
                {
                    cap_schedule(permissions, &schedule)?;
                }
                _ => {}
            }
            Ok(())
        }
    };
    Ok(confined?)
}

/// Require the target of a `ManageAgents` tool to be an Agent started in the Bot's scope when the
/// grant limits management to those (`ManageScope::Bot`); other tools and scopes pass.
/// # Errors
/// Returns the foreign-Agent refusal for an Agent without the root's `BOT_SCOPE_LABEL`.
fn managed(scope: &Scope, tool: &str, agent: &Value) -> Result<(), Failure> {
    let limited = scope.grant.permissions.manage_scope == ManageScope::Bot
        && tool_access(tool) == ToolAccess::Group(ToolGroup::ManageAgents);
    if limited && agent["labels"][BOT_SCOPE_LABEL].as_str() != Some(scope.caller.root.as_str()) {
        Err(Failure::Refused(FOREIGN_AGENT))
    } else {
        Ok(())
    }
}

/// Resolve Agent target `id` for `scope`'s caller and require that its sight reaches it
/// (ADR-280 §4): a caller whose work came from an external conversation only the Agents of
/// that conversation's tasks, one whose work came from the owner's conversation or from none
/// every Agent the Workspace scope allows. `context` is a subtree caller's own Agent record.
///
/// For a restricted caller an id that names no Agent is refused like an Agent of someone
/// else, so the refusal does not confirm that a title or prefix exists.
/// # Errors
/// Returns the unreachable-Agent refusal, and propagates lookup and Bot failures.
async fn reachable(
    state: &Shared,
    scope: &Scope,
    id: &Value,
    context: Option<&Value>,
) -> Result<Value, Failure> {
    let sight = recall::sight(state, scope, context).await?;
    let refused = Failure::Refused(recall::UNREACHABLE_AGENT);
    let agent = match creation::require_success(state, id).await {
        Err(ErrorCode::InvalidMessage) if recall::external(sight.as_ref()) => return Err(refused),
        other => other?,
    };
    if recall::sees_agent(sight.as_ref(), &agent) {
        Ok(agent)
    } else {
        Err(refused)
    }
}

/// Record a Workspace created by a scoped `workspace_create` in the Bot's scope.
///
/// `project` is the root project `confine` placed the worktree in. Business failures without a
/// Workspace pass through unchanged.
/// # Errors
/// Returns `Forbidden` when the created Workspace is not in `project`, and Bot service or
/// recording failures, including `ResourceExhausted` once the Bot records its maximum.
pub(super) async fn adopt(
    state: &Shared,
    scope: &Scope,
    project: Option<&Value>,
    created: &Value,
) -> Result<(), ErrorCode> {
    let Some(workspace) = created.pointer("/workspace/id").and_then(Value::as_str) else {
        return Ok(());
    };
    if project.is_none() || created.pointer("/workspace/projectId") != project {
        return Err(ErrorCode::Forbidden);
    }
    let bots = state
        .bot
        .bots
        .as_ref()
        .ok_or(ErrorCode::UnsupportedCapability)?;
    bots.record_workspace(&scope.caller.root, workspace).await
}

/// Remove out-of-scope entries from list results that cannot be filtered at the source.
pub(super) fn filter(scope: &Scope, tool: &str, result: &mut Value) {
    if tool != "schedule_list" {
        return;
    }
    if let Some(schedules) = result.get_mut("schedules").and_then(Value::as_array_mut) {
        schedules.retain(|schedule| scope.contains(schedule["workspaceId"].as_str()).is_ok());
    }
}

/// Refuse labels in the namespaces only Ait writes, `ait.` and its legacy spelling `paseo.`,
/// which the runtime rewrites into `ait.`. No MCP caller may write them: host callers, scoped
/// callers and sibling Hosts are all judged by this rule, before this Host adds its own labels.
/// # Errors
/// Returns `Forbidden` when `arguments.labels` names a reserved label.
pub(super) fn reserved_labels(arguments: &Value) -> Result<(), ErrorCode> {
    let reserved = arguments
        .get("labels")
        .and_then(Value::as_object)
        .is_some_and(|labels| {
            labels.keys().any(|key| {
                RESERVED_LABEL_PREFIXES
                    .iter()
                    .any(|prefix| key.starts_with(prefix))
            })
        });
    if reserved {
        Err(ErrorCode::Forbidden)
    } else {
        Ok(())
    }
}

/// Return the rule of a registered `tool`, refusing caller-supplied directories.
/// # Errors
/// Returns `Forbidden` for an unregistered tool or any `cwd` argument.
fn admit(tool: &str, arguments: &Value) -> Result<Rule, ErrorCode> {
    let rule = rule(tool).ok_or(ErrorCode::Forbidden)?;
    if arguments.get("cwd").is_some() {
        return Err(ErrorCode::Forbidden);
    }
    Ok(rule)
}

/// Confine a `workspace_create` to a new worktree cut from the `root` Workspace's project.
///
/// Replaying an idempotency key could return an earlier creation and adopt an arbitrary
/// Workspace, so keys are refused; the capacity is checked before anything is created.
/// # Errors
/// Returns `Forbidden` for directory isolation, a `path`, another project, an idempotency key or
/// a root outside any project, and `ResourceExhausted` when the Bot already records its maximum
/// of Workspaces.
fn rewrite_create_workspace(
    scope: &Scope,
    root: &Value,
    arguments: &mut Value,
) -> Result<(), ErrorCode> {
    let project = &root["projectId"];
    let worktree = matches!(
        arguments["isolation"].as_str(),
        Some("worktree" | "sandboxed-worktree")
    );
    let foreign = arguments
        .get("projectId")
        .is_some_and(|requested| requested != project);
    if !worktree
        || foreign
        || !project.is_string()
        || arguments.get("path").is_some()
        || arguments.get("idempotencyKey").is_some()
    {
        return Err(ErrorCode::Forbidden);
    }
    // The grant always contains the root itself besides the Bot's recorded Workspaces.
    if scope.grant.workspaces.len().saturating_sub(1) >= BOT_WORKSPACES {
        return Err(ErrorCode::ResourceExhausted);
    }
    arguments["projectId"] = project.clone();
    Ok(())
}

/// Place, label and cap a scoped `agent_create`.
///
/// The Workspace defaults to the caller's own Workspace for subtree callers (`inherited`) and to
/// the root for Bot sessions. Created Agents carry `BOT_SCOPE_LABEL = root`, so their sessions
/// receive derived credentials instead of the host token, and `BOT_CONVERSATION_LABEL = origin`
/// when the caller has an origin conversation, so their notifications reach it.
/// # Errors
/// Returns `Forbidden` for a foreign Workspace, reserved labels, features or modes outside the
/// cap, and `InvalidMessage` for malformed arguments.
fn rewrite_create_agent(
    scope: &Scope,
    inherited: Option<&str>,
    origin: Option<ConversationId>,
    arguments: &mut Value,
) -> Result<(), ErrorCode> {
    let root = scope.caller.root.as_str();
    let workspace = match arguments.get("workspaceId") {
        Some(workspace) => text(workspace)?,
        None => match scope.caller.kind {
            CallerKind::Subtree { .. } => inherited.unwrap_or(root).to_owned(),
            CallerKind::Bot { .. } => root.to_owned(),
        },
    };
    scope.contains(Some(&workspace))?;
    arguments["workspaceId"] = json!(workspace);
    cap_mode(&scope.grant.permissions, arguments)?;
    reserved_labels(arguments)?;
    let labels = object(arguments, "labels")?;
    labels.insert(BOT_SCOPE_LABEL.to_owned(), json!(root));
    if let Some(origin) = origin {
        labels.insert(BOT_CONVERSATION_LABEL.to_owned(), json!(origin));
    }
    Ok(())
}

/// Record `origin` as a created schedule's `botConversation`, which the tool schema does not let
/// callers supply themselves.
fn record_origin(origin: Option<ConversationId>, arguments: &mut Value) {
    if let Some(origin) = origin {
        arguments["botConversation"] = json!(origin);
    }
}

/// Cap `agent_update` settings by the resolved `agent`'s provider and refuse reserved labels.
/// # Errors
/// Returns `Forbidden` for reserved labels, features or a mode outside the cap.
fn cap_update_agent(scope: &Scope, agent: &Value, arguments: &Value) -> Result<(), ErrorCode> {
    reserved_labels(arguments)?;
    if let Some(configs) = &scope.grant.permissions.agent_configs {
        return agent_configs::check_update(configs, agent, &arguments["settings"]);
    }
    features(arguments)?;
    match arguments.pointer("/settings/modeId") {
        Some(mode) => cap_target(&scope.grant.permissions, agent, mode),
        None => Ok(()),
    }
}

/// Cap `agent_mode_set` by the resolved `agent`'s provider.
/// # Errors
/// Returns `Forbidden` for a mode outside the cap.
fn cap_agent_mode(scope: &Scope, agent: &Value, arguments: &Value) -> Result<(), ErrorCode> {
    if let Some(configs) = &scope.grant.permissions.agent_configs {
        return agent_configs::check_update(configs, agent, arguments);
    }
    cap_target(&scope.grant.permissions, agent, &arguments["modeId"])
}

/// Require `mode` to be allowed for the provider of existing `agent`.
fn cap_target(permissions: &BotPermissions, agent: &Value, mode: &Value) -> Result<(), ErrorCode> {
    let provider = text(&agent["provider"])?;
    permissions
        .mode(&provider, Some(&text(mode)?))
        .map(drop)
        .map_err(|_| ErrorCode::Forbidden)
}

/// Pin the approved launch settings, or apply the legacy mode and feature cap.
/// # Errors
/// Returns `InvalidMessage` for a malformed provider and `Forbidden` outside the cap.
fn cap_mode(permissions: &BotPermissions, arguments: &mut Value) -> Result<(), ErrorCode> {
    if let Some(configs) = &permissions.agent_configs {
        return agent_configs::apply(configs, arguments);
    }
    features(arguments)?;
    let (provider, _) = creation::provider_model(&arguments["provider"], true)?;
    let requested = arguments
        .pointer("/settings/modeId")
        .and_then(Value::as_str);
    let mode = permissions
        .mode(provider, requested)
        .map_err(|_| ErrorCode::Forbidden)?;
    arguments["settings"]["modeId"] = json!(mode);
    Ok(())
}

/// Apply the same launch rules to a scoped schedule as to a direct Agent creation.
///
/// The provider defaults to the subtree caller's own (`inherited`). The mode and scope are passed
/// as `modeId` and `botScope`, which the tool schema does not let callers supply themselves.
/// # Errors
/// Returns `InvalidMessage` for a missing or malformed provider and `Forbidden` for a provider
/// outside the cap.
fn rewrite_create_schedule(
    scope: &Scope,
    inherited: Option<&Value>,
    arguments: &mut Value,
) -> Result<(), ErrorCode> {
    if arguments.get("provider").is_none() {
        arguments["provider"] = inherited
            .filter(|provider| provider.is_string())
            .cloned()
            .ok_or(ErrorCode::InvalidMessage)?;
    }
    arguments["botScope"] = json!(scope.caller.root);
    if let Some(configs) = &scope.grant.permissions.agent_configs {
        return agent_configs::apply(configs, arguments);
    }
    let (provider, _) = creation::provider_model(&arguments["provider"], false)?;
    let mode = scope
        .grant
        .permissions
        .mode(provider, None)
        .map_err(|_| ErrorCode::Forbidden)?;
    arguments["modeId"] = json!(mode);
    Ok(())
}

/// Return the scoped Workspace of a heartbeat's target, the subtree caller Agent `context`.
/// # Errors
/// Returns `Forbidden` for Bot sessions, which have no targetable Agent, and for a caller
/// outside the grant; `InvalidMessage` without caller context.
fn heartbeat_workspace<'a>(
    scope: &Scope,
    context: Option<&'a Value>,
) -> Result<&'a str, ErrorCode> {
    if matches!(scope.caller.kind, CallerKind::Bot { .. }) {
        return Err(ErrorCode::Forbidden);
    }
    let workspace = context
        .and_then(|agent| agent["workspaceId"].as_str())
        .ok_or(ErrorCode::InvalidMessage)?;
    scope.contains(Some(workspace))?;
    Ok(workspace)
}

/// Require a new-Agent `schedule`'s current provider and mode to be within `permissions`' cap.
///
/// A Bot-created task (`botScope`) without a stored mode runs at the cap's default mode, so only
/// its provider must be listed. Any other mode-less task would run at the provider's native
/// default, which the cap cannot vouch for. Heartbeat targets have no mode and pass here;
/// `operate` rejects them for running, resuming and updating.
/// # Errors
/// Returns `Forbidden` outside the cap, the `UNSET_MODE` refusal for a mode-less task not created
/// by a Bot, and `InvalidMessage` for a malformed task.
fn cap_schedule(permissions: &BotPermissions, schedule: &Value) -> Result<(), Failure> {
    if schedule["target"]["type"] != "new-agent" {
        return Ok(());
    }
    let config = &schedule["target"]["config"];
    let mode = config["modeId"].as_str();
    permissions
        .schedule_mode(config)
        .map_err(|_| ErrorCode::Forbidden)?;
    if mode.is_none() && schedule.get("botScope").is_none() {
        return Err(Failure::Refused(UNSET_MODE));
    }
    Ok(())
}

/// Cap the provider and mode an `schedule_update` patch sets on `schedule`.
///
/// `mode: null` and a provider change without a mode select the provider's default mode, which
/// is written into the patch, so a patched task always stores an allowed mode.
/// # Returns
/// Whether the patch sets a provider or mode and was checked; otherwise the current
/// configuration stays in effect and must be checked by the caller.
/// # Errors
/// Returns `Forbidden` outside the cap and `InvalidMessage` for a malformed provider.
fn cap_schedule_update(
    permissions: &BotPermissions,
    schedule: &Value,
    arguments: &mut Value,
) -> Result<bool, ErrorCode> {
    if permissions.agent_configs.is_some() {
        return agent_configs::check_schedule_patch(permissions, schedule, arguments);
    }
    let provider = match arguments.get("provider") {
        Some(patch) => creation::provider_model(patch, false)?.0.to_owned(),
        None if arguments.get("modeId").is_some() => {
            text(&schedule["target"]["config"]["provider"])?
        }
        None => return Ok(false),
    };
    let requested = arguments.get("modeId").and_then(Value::as_str);
    let mode = permissions
        .mode(&provider, requested)
        .map_err(|_| ErrorCode::Forbidden)?;
    arguments["modeId"] = json!(mode);
    Ok(true)
}

/// Only legacy grants and the unscoped caller guard use the fast-mode exception.
/// # Errors
/// Returns `Forbidden` when `arguments.settings.features` names another feature.
pub(super) fn features(arguments: &Value) -> Result<(), ErrorCode> {
    let refused = arguments
        .pointer("/settings/features")
        .and_then(Value::as_object)
        .is_some_and(|features| features.keys().any(|feature| feature != ALLOWED_FEATURE));
    if refused {
        Err(ErrorCode::Forbidden)
    } else {
        Ok(())
    }
}

/// Require a target's `workspace` to be in scope and replace `arguments[key]` with its
/// canonical `id`.
/// # Errors
/// Returns `Forbidden` for a target outside the grant's Workspaces.
fn retarget(
    scope: &Scope,
    key: &str,
    workspace: Option<&str>,
    id: &str,
    arguments: &mut Value,
) -> Result<(), ErrorCode> {
    scope.contains(workspace)?;
    arguments[key] = json!(id);
    Ok(())
}

/// Confine a terminal by retained ownership, which survives a command's natural exit.
async fn terminal(state: &Shared, scope: &Scope, arguments: &mut Value) -> Result<(), ErrorCode> {
    let requested = text(&arguments["terminalId"])?;
    let workspace = terminal::dispatch::workspace_id(&state.terminal, requested.clone())
        .await?
        .ok_or(ErrorCode::Forbidden)?;
    retarget(scope, "terminalId", Some(&workspace), &requested, arguments)?;
    active(state, &workspace).await.map(drop)
}

/// Resolve schedule `arguments.scheduleId`, confine it to the scoped Workspaces and return its document.
async fn schedule(
    state: &Shared,
    scope: &Scope,
    arguments: &mut Value,
) -> Result<Value, ErrorCode> {
    let mut snapshot = rpc::execute(
        state,
        "schedule.inspect.request",
        json!({"scheduleId":arguments["scheduleId"]}),
    )
    .await?;
    let schedule = snapshot["schedule"].take();
    let id = text(&schedule["id"])?;
    retarget(
        scope,
        "scheduleId",
        schedule["workspaceId"].as_str(),
        &id,
        arguments,
    )?;
    active(state, &text(&schedule["workspaceId"])?).await?;
    Ok(schedule)
}

/// Place a notepad call in the caller's own Workspace unless it names another one in scope: a
/// subtree caller's is that of its Agent record `context`, a Bot session's the root.
///
/// The notepad is shared by the whole Workspace, so a caller restricted to an external
/// conversation's work may not use it (ADR-296).
/// # Errors
/// Returns the notepad refusal for a restricted caller, `Forbidden` for a foreign or archived
/// Workspace, and propagates lookup and Bot failures.
async fn notepad(
    state: &Shared,
    scope: &Scope,
    arguments: &mut Value,
    context: Option<&Value>,
) -> Result<(), Failure> {
    let sight = recall::sight(state, scope, context).await?;
    if recall::external(sight.as_ref()) {
        return Err(Failure::Refused(RESTRICTED_NOTEPAD));
    }
    let workspace = match arguments.get("workspaceId") {
        Some(workspace) => text(workspace)?,
        None => context
            .and_then(|agent| agent["workspaceId"].as_str())
            .unwrap_or(scope.caller.root.as_str())
            .to_owned(),
    };
    scope.contains(Some(&workspace))?;
    active(state, &workspace).await?;
    arguments["workspaceId"] = json!(workspace);
    Ok(())
}

/// Return the descriptor of unarchived Workspace `id`.
/// # Errors
/// Returns `Forbidden` for a missing or archived Workspace and propagates lookup failures.
async fn active(state: &Shared, id: &str) -> Result<Value, ErrorCode> {
    let mut target =
        rpc::execute(state, "workspace.get.request", json!({"workspaceId":id})).await?;
    match target.get_mut("workspace").map(Value::take) {
        Some(workspace) if target["state"] == "ready" && workspace.is_object() => Ok(workspace),
        _ => Err(ErrorCode::Forbidden),
    }
}

/// Return `value` as owned text.
fn text(value: &Value) -> Result<String, ErrorCode> {
    value
        .as_str()
        .map(str::to_owned)
        .ok_or(ErrorCode::InvalidMessage)
}

/// Return `arguments[key]` as a mutable object, inserting an empty one when absent.
pub(super) fn object<'a>(
    arguments: &'a mut Value,
    key: &str,
) -> Result<&'a mut Map<String, Value>, ErrorCode> {
    arguments
        .as_object_mut()
        .ok_or(ErrorCode::InvalidMessage)?
        .entry(key)
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or(ErrorCode::InvalidMessage)
}

#[cfg(test)]
mod tests;
