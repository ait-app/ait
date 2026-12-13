//! Default-deny request policy for guest connections.
//!
//! Each admitted method is checked against the guest's shared workspace, project or node,
//! rewritten where placement must be forced, or executed privately when its reply must be
//! filtered. Refusals use [`ErrorCode::Forbidden`] and never reveal resources outside the
//! shared scope.

mod access;
mod agents;
mod attention;
mod directory;
mod inbox;
mod node;
pub(crate) mod private;
mod resources;
pub(crate) mod terminals;

use model::share::ResourceKind;
use model::{ErrorCode, Request};
use serde_json::{Map, Value, json};

use super::{Session, conceal};
use crate::Shared;

pub(crate) use access::{record_denial, time_boundary};
use private::Private;

/// What the connection does with a guest request.
#[derive(Debug)]
pub(crate) enum Decision {
    /// Dispatch normally with these, possibly rewritten, parameters.
    Forward(Request),
    /// Dispatch privately and confine its reply; tracked Agent creation relays progress.
    Private(Request, Private),
    /// Refuse the request with `code`.
    Refuse(Request, ErrorCode),
}

/// What the connection does with a guest event.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum EventDecision {
    /// Handle the event normally.
    Forward,
    /// Ignore the event without replying.
    Drop,
    /// Reply with this error.
    Refuse(ErrorCode),
}

/// How one method is confined to the guest's shared scope.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Rule {
    /// Reveals nothing outside the scope.
    Open,
    /// Provider catalog read with an optional `cwd`.
    Catalog,
    /// `workspaceId` must name only workspaces inside the scope.
    Workspace,
    /// As [`Rule::Workspace`] for the Workspace notepad, with host-assigned attribution.
    Notepad,
    /// As [`Rule::Workspace`] for renaming or archiving; project and node shares only.
    WorkspaceManage,
    /// Listed workspaces are filtered to the scope.
    WorkspaceList,
    /// Workspace creation is forced into the shared project; project and node shares only.
    WorkspaceCreate,
    /// Worktree creation is forced into the shared project; project and node shares only.
    WorktreeCreate,
    /// Worktree archive names only workspaces and paths in scope; project and node shares only.
    WorktreeArchive,
    /// Opening reuses a workspace of the shared project; project and node shares only.
    WorkspaceOpen,
    /// Listed projects are filtered to the shared project; project and node shares only.
    ProjectList,
    /// `projectId` must name the shared project; project and node shares only.
    Project,
    /// Every listed path parameter that is present must be in scope and one must be present;
    /// project and node shares only.
    Paths(&'static [&'static str]),
    /// Host-wide project and workspace management; node shares only.
    Node,
    /// Agent creation is forced into the scope and labelled as guest-created.
    AgentCreate,
    /// The Agent named by this parameter must belong to the scope; read-only.
    Agent(&'static str),
    /// The Agent named by this parameter must have been created by a guest of this
    /// share. Owner Agents keep the daemon MCP, which reaches every workspace, so
    /// guests may read them but never instruct them.
    AgentDrive(&'static str),
    /// As [`Rule::AgentDrive`], without changing labels.
    AgentUpdate,
    /// As [`Rule::Agent`], without draft configurations.
    AgentCommands,
    /// Directory filters are forced to the scope.
    AgentFilter,
    /// Every listed Agent must belong to the scope.
    AgentSubscription,
    /// Every listed Agent and terminal must belong to the scope.
    ItemsClose,
    /// Terminal creation is forced into a workspace in scope.
    TerminalCreate,
    /// Terminal listings are forced to a workspace in scope.
    TerminalFilter,
    /// The terminal named by `terminalId` must belong to the scope. A subscription to a
    /// terminal the visitor did not create cannot claim its size.
    Terminal,
    /// The terminal named by `terminalId` must have been created by this visitor.
    TerminalDrive,
    /// `cwd` must resolve inside the scope.
    Path,
    /// As [`Rule::Path`], or `cwd` is the notepad directory of a Workspace in scope: the
    /// Notepad tab opens that file with the file editor (ADR-297).
    File,
    /// As [`Rule::Path`], within the guest's download token budget.
    Download,
    /// Read a scoped Agent's saved Timeline and bind its artifact to the visiting account.
    AgentDownload,
    /// Not available to guests.
    Deny,
}

impl Rule {
    /// Whether a share of `kind` may use methods of this rule at all.
    fn admits(self, kind: ResourceKind) -> bool {
        match self {
            Self::Deny => false,
            Self::Node => kind == ResourceKind::Node,
            Self::WorkspaceManage
            | Self::WorkspaceCreate
            | Self::WorktreeCreate
            | Self::WorktreeArchive
            | Self::WorkspaceOpen
            | Self::ProjectList
            | Self::Project
            | Self::Paths(_) => kind != ResourceKind::Workspace,
            Self::Open
            | Self::Catalog
            | Self::Workspace
            | Self::Notepad
            | Self::WorkspaceList
            | Self::AgentCreate
            | Self::Agent(_)
            | Self::AgentDownload
            | Self::AgentDrive(_)
            | Self::AgentUpdate
            | Self::AgentCommands
            | Self::AgentFilter
            | Self::AgentSubscription
            | Self::ItemsClose
            | Self::TerminalCreate
            | Self::TerminalFilter
            | Self::Terminal
            | Self::TerminalDrive
            | Self::Path
            | Self::File
            | Self::Download => true,
        }
    }
}

/// Classify a scoped resource method; whole-node grants use the separate node policy.
fn classify(method: &str) -> Rule {
    match method {
        "server.info"
        | "connection.ping"
        | "subscription.release.request"
        | "server.status.subscribe"
        | "server.status.unsubscribe"
        | "fs.file.unsubscribe.request"
        | "checkout.diff.unsubscribe.request" => Rule::Open,
        "provider.available.list.request"
        | "provider.models.list.request"
        | "provider.modes.list.request"
        | "provider.features.list.request"
        | "provider.snapshot.get.request" => Rule::Catalog,
        "workspace.get.request"
        | "workspace.setup.status.request"
        | "workspace.setup.summary.request"
        | "workspace.setup.subscribe.request"
        | "workspace.script.list.request"
        | "workspace.script.start.request"
        | "workspace.script.stop.request"
        | "workspace.script.run.get.request"
        | "workspace.script.run.wait.request"
        | "workspace.clear_attention.request"
        | "workspace.mark_unread.request" => Rule::Workspace,
        "workspace.notepad.get.request" | "workspace.notepad.write.request" => Rule::Notepad,
        "workspace.archive.request" | "workspace.title.set.request" => Rule::WorkspaceManage,
        "workspace.list.request" => Rule::WorkspaceList,
        "workspace.create.request" => Rule::WorkspaceCreate,
        "workspace.worktree.create.request" => Rule::WorktreeCreate,
        "workspace.worktree.archive.request" => Rule::WorktreeArchive,
        "workspace.worktree.list.request" => Rule::Paths(&["cwd", "repoRoot"]),
        "workspace.open.request" => Rule::WorkspaceOpen,
        "project.list.request" => Rule::ProjectList,
        "project.icon.get.request" => Rule::Project,
        "project.config.read.request" => Rule::Paths(&["repoRoot"]),
        "project.add.request"
        | "project.create_directory.request"
        | "project.github.clone.request"
        | "project.rename.request"
        | "project.remove.request"
        | "project.config.write.request"
        | "project.icon.set.request"
        | "workspace.pin.set.request"
        | "workspace.setup.run.request"
        | "workspace.recovery.inspect.request"
        | "workspace.recovery.restore.request"
        | "workspace.github.search_repositories.request" => Rule::Node,
        method if method.starts_with("workspace.label.") => Rule::Node,
        method => classify_resource(method),
    }
}

/// Classify Agent, terminal and file methods.
fn classify_resource(method: &str) -> Rule {
    match method {
        "agent.create.request" => Rule::AgentCreate,
        "agent.timeline.export.request" => Rule::AgentDownload,
        "agent.get.request"
        | "agent.attention.clear.request"
        | "agent.timeline.export.cancel.request"
        | "agent.finish.wait.request"
        | "agent.timeline.get.request"
        | "agent.timeline.search.request"
        | "agent.timeline.list_prompts.request" => Rule::Agent("agentId"),
        "agent.side_question.history.request" | "agent.side_question.transfer.request" => {
            Rule::Agent("agentId")
        }
        "agent.side_question.ask.request" | "agent.side_question.cancel.request" => {
            Rule::AgentDrive("agentId")
        }
        "agent.archive.request"
        | "agent.message.send.request"
        | "agent.cancel.request"
        | "agent.model.set.request"
        | "agent.thinking.set.request"
        | "agent.mode.set.request"
        | "agent.feature.set.request"
        | "agent.permission.resolve.request"
        | "agent.rewind.request"
        | "agent.context.compact.request" => Rule::AgentDrive("agentId"),
        "agent.provider_subagents.list.request"
        | "agent.provider_subagents.timeline.get.request" => Rule::Agent("parentAgentId"),
        "agent.subagents.guide.request" | "agent.subagents.stop.request" => {
            Rule::AgentDrive("parentAgentId")
        }
        "agent.update.request" => Rule::AgentUpdate,
        "agent.commands.list.request" | "agent.commands.list.v2.request" => Rule::AgentCommands,
        "agent.list.request" | "agent.history.get.request" => Rule::AgentFilter,
        "agent.timeline.set_subscription.request" => Rule::AgentSubscription,
        "agent.items.close.request" => Rule::ItemsClose,
        "terminal.create.request" => Rule::TerminalCreate,
        "terminal.list.request"
        | "terminal.list.subscribe.request"
        | "terminal.list.unsubscribe.request" => Rule::TerminalFilter,
        "terminal.subscribe.request"
        | "terminal.unsubscribe.request"
        | "terminal.capture.request" => Rule::Terminal,
        "terminal.rename.request" | "terminal.kill.request" => Rule::TerminalDrive,
        "fs.file.download_token.request" => Rule::Download,
        "fs.explorer.request" | "fs.file.subscribe.request" | "fs.file.write.request" => Rule::File,
        "directory.suggestions.request"
        | "fs.entry.create.request"
        | "fs.entry.rename.request"
        | "fs.entry.duplicate.request"
        | "fs.entry.delete.request"
        | "forge.search.request"
        | "github.search.request" => Rule::Path,
        method if method.starts_with("checkout.") => Rule::Path,
        _ => Rule::Deny,
    }
}

/// Confine one guest request to the guest's shared scope.
pub(crate) async fn request(session: &Session, state: &Shared, request: Request) -> Decision {
    let decision = decide(session, state, request).await;
    if let Decision::Refuse(request, ErrorCode::Forbidden) = &decision {
        record_denial(session, state, &request.method);
    }
    decision
}

fn single_agent(session: &Session, mut request: Request) -> Decision {
    // Do not expose a parent workspace, directory, sibling, subscription or Agent config.
    match request.method.as_str() {
        "server.info" | "connection.ping" => Decision::Forward(request),
        "agent.timeline.get.request"
            if request.params["agentId"] == session.visitor.resource_key =>
        {
            Decision::Private(request, Private::AgentTimeline)
        }
        "agent.message.send.request"
            if session.visitor.permission == model::share::Permission::ReadWrite
                && request.params["agentId"] == session.visitor.resource_key =>
        {
            let Some(text) = request.params["text"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && !s.starts_with('/') && s.len() <= 65_536)
            else {
                return Decision::Refuse(request, ErrorCode::InvalidMessage);
            };
            let Some(message) = request.params["messageId"]
                .as_str()
                .and_then(|id| uuid::Uuid::parse_str(id).ok())
            else {
                return Decision::Refuse(request, ErrorCode::InvalidMessage);
            };
            // Only text crosses the boundary. The provider enforces the narrow binding
            // on its serialized execution lane before it admits the input.
            request.params = json!({
                "agentId":session.visitor.resource_key,
                "text":text, "messageId":message, "activeTurnBehavior":"idle"
            });
            Decision::Forward(request)
        }
        _ => Decision::Refuse(request, ErrorCode::Forbidden),
    }
}

async fn decide(session: &Session, state: &Shared, mut request: Request) -> Decision {
    if !access::allows(session, &request.method) {
        return Decision::Refuse(request, ErrorCode::Forbidden);
    }
    if session.kind() == ResourceKind::Agent {
        return single_agent(session, request);
    }
    if session.visitor.permission == model::share::Permission::Write {
        match request.method.as_str() {
            "share.task.submit.request" | "share.task.list.request" => {
                return Decision::Private(request, Private::Inbox);
            }
            "server.info" | "connection.ping" => {}
            _ => return Decision::Refuse(request, ErrorCode::Forbidden),
        }
    }
    if request.method == "workspace.notepad.write.request" {
        let visitor = &session.visitor;
        let title = [
            Some(visitor.user_id),
            visitor.group_id,
            visitor.client.as_ref().map(|client| client.node_id),
        ]
        .into_iter()
        .flatten()
        .map(|id| id.to_string())
        .collect::<Vec<_>>()
        .join(" · ");
        let title = format!("Guest {title}");
        if let Some(params) = request.params.as_object_mut() {
            params.insert("author".into(), json!({"kind":"guest","title":title}));
        }
    }
    if session.legacy_node() {
        return node::request(session, state, request).await;
    }
    if let Err(code) = resources::check(session, state, &request.method, &request.params).await {
        return Decision::Refuse(request, code);
    }
    if session.kind() == ResourceKind::Node
        && matches!(
            request.method.as_str(),
            "bot.ticket.list.request" | "bot.ticket.get.request" | "bot.get.request"
        )
    {
        return Decision::Forward(request);
    }
    let rule = classify(&request.method);
    if request.method == "agent.attention.clear.request" && request.params["agentId"].is_array() {
        return match agents::many(session, state, &mut request.params, "agentId", false).await {
            Ok(()) => Decision::Private(request, Private::Personal),
            Err(code) => Decision::Refuse(request, code),
        };
    }
    let params = std::mem::take(&mut request.params);
    match confine(session, state, rule, params).await {
        Ok(Confined::Forward(params)) if attention::handles(&request.method) => {
            Decision::Private(Request { params, ..request }, Private::Personal)
        }
        Ok(Confined::Forward(params)) => Decision::Forward(Request { params, ..request }),
        Ok(Confined::Private(params, private)) => {
            Decision::Private(Request { params, ..request }, private)
        }
        Err(code) => Decision::Refuse(request, code),
    }
}

enum Confined {
    Forward(Value),
    Private(Value, Private),
}

async fn confine(
    session: &Session,
    state: &Shared,
    rule: Rule,
    mut params: Value,
) -> Result<Confined, ErrorCode> {
    if !rule.admits(session.kind()) {
        return Err(ErrorCode::Forbidden);
    }
    match rule {
        Rule::Open | Rule::Node => {}
        Rule::Deny => return Err(ErrorCode::Forbidden),
        Rule::Catalog => optional_path(session, state, &params).await?,
        Rule::Workspace | Rule::WorkspaceManage | Rule::Notepad => {
            workspaces(session, state, &params["workspaceId"]).await?;
        }
        Rule::WorkspaceList | Rule::ProjectList => {
            return Ok(
                match private::prepare(session, rule == Rule::ProjectList, params)? {
                    (params, Some(private)) => Confined::Private(params, private),
                    (params, None) => Confined::Forward(params),
                },
            );
        }
        Rule::WorkspaceCreate
        | Rule::WorktreeCreate
        | Rule::WorktreeArchive
        | Rule::WorkspaceOpen
        | Rule::Project
        | Rule::Paths(_) => directory::confine(session, state, rule, &mut params).await?,
        Rule::TerminalCreate => {
            terminals::place(session, state, &mut params).await?;
            return Ok(Confined::Private(params, Private::TerminalCreate));
        }
        Rule::TerminalFilter => terminals::place(session, state, &mut params).await?,
        Rule::Terminal => {
            let id = params["terminalId"].as_str().ok_or(ErrorCode::Forbidden)?;
            terminals::check(session, state, id).await?;
            if !session.owns_terminal(id) || !access::allows(session, "terminal.input") {
                terminals::watch_only(&mut params);
            }
        }
        Rule::TerminalDrive => {
            let id = params["terminalId"].as_str().ok_or(ErrorCode::Forbidden)?;
            terminals::owned(session, id)?;
        }
        Rule::Path => path(session, state, &params).await?,
        Rule::File => {
            let notepad = match params["cwd"].as_str() {
                Some(cwd) => notepad_workspace(state, cwd).await.map_err(conceal)?,
                None => None,
            };
            match notepad {
                Some(workspace) => reached(session, state, &workspace).await?,
                None => path(session, state, &params).await?,
            }
        }
        Rule::Download => {
            path(session, state, &params).await?;
            if !session.take_download(std::time::Instant::now()) {
                return Err(ErrorCode::ResourceExhausted);
            }
            return Ok(Confined::Private(params, Private::Download));
        }
        Rule::AgentDownload => {
            agents::confine(session, state, Rule::Agent("agentId"), &mut params).await?;
            if !session.take_download(std::time::Instant::now()) {
                return Err(ErrorCode::ResourceExhausted);
            }
            return Ok(Confined::Private(params, Private::Download));
        }
        Rule::AgentCreate => {
            agents::create(session, state, &mut params).await?;
            return Ok(Confined::Private(params, Private::AgentCreate));
        }
        Rule::Agent(_)
        | Rule::AgentDrive(_)
        | Rule::AgentUpdate
        | Rule::AgentCommands
        | Rule::AgentFilter
        | Rule::AgentSubscription
        | Rule::ItemsClose => agents::confine(session, state, rule, &mut params).await?,
    }
    Ok(Confined::Forward(params))
}

/// Confine one guest event; heartbeats are dropped because a guest is not the owner's client.
pub(crate) fn event(session: &Session, method: &str, params: &Value) -> EventDecision {
    if session.legacy_node()
        && access::allows(session, method)
        && node::allows(method, model::methods::InboundKind::Event)
    {
        return EventDecision::Forward;
    }
    match method {
        "session.heartbeat" => EventDecision::Drop,
        "terminal.input" => match params["terminalId"].as_str() {
            Some(id) => match terminals::owned(session, id) {
                Ok(()) => EventDecision::Forward,
                Err(code) => EventDecision::Refuse(code),
            },
            None => EventDecision::Refuse(ErrorCode::Forbidden),
        },
        _ => EventDecision::Refuse(ErrorCode::Forbidden),
    }
}

fn object(params: &mut Value) -> Result<&mut Map<String, Value>, ErrorCode> {
    if params.is_null() {
        *params = json!({});
    }
    params.as_object_mut().ok_or(ErrorCode::InvalidMessage)
}

fn present(value: Option<&Value>) -> bool {
    value.is_some_and(|value| !value.is_null())
}

/// Require a workspace ID, or a non-empty list of them, naming only workspaces in scope.
async fn workspaces(session: &Session, state: &Shared, selection: &Value) -> Result<(), ErrorCode> {
    let ids: Vec<&Value> = match selection {
        Value::String(_) => vec![selection],
        Value::Array(ids) if !ids.is_empty() => ids.iter().collect(),
        _ => return Err(ErrorCode::Forbidden),
    };
    for id in ids {
        reached(session, state, id.as_str().ok_or(ErrorCode::Forbidden)?).await?;
    }
    Ok(())
}

/// Require workspace `id` to be inside the scope.
async fn reached(session: &Session, state: &Shared, id: &str) -> Result<(), ErrorCode> {
    if session.reaches(state, id).await.map_err(conceal)? {
        Ok(())
    } else {
        Err(ErrorCode::Forbidden)
    }
}

/// Require `path` to resolve inside the scope.
async fn inside(session: &Session, state: &Shared, path: &str) -> Result<(), ErrorCode> {
    if session.contains(state, path).await.map_err(conceal)? {
        Ok(())
    } else {
        Err(ErrorCode::Forbidden)
    }
}

/// Require `cwd` inside the scope; node shares reach every path.
async fn path(session: &Session, state: &Shared, params: &Value) -> Result<(), ErrorCode> {
    if session.kind() == ResourceKind::Node {
        return Ok(());
    }
    let cwd = params["cwd"].as_str().ok_or(ErrorCode::Forbidden)?;
    inside(session, state, cwd).await
}

/// The Workspace whose notepad file is kept directly in `cwd`, when `cwd` is a notepad directory.
/// # Errors
/// Returns `RegistryIo` when the notepad service cannot be asked.
async fn notepad_workspace(state: &Shared, cwd: &str) -> Result<Option<String>, ErrorCode> {
    let notepads = state.metadata.workspace_notepads.clone();
    if notepads.is_none() {
        return Ok(None);
    }
    let directory = std::path::PathBuf::from(cwd);
    state
        .runtime
        .run_queued(notepads, ErrorCode::RegistryIo, move |notepads| {
            Ok(notepads.workspace_of(&directory))
        })
        .await
}

async fn optional_path(session: &Session, state: &Shared, params: &Value) -> Result<(), ErrorCode> {
    if present(params.get("cwd")) {
        path(session, state, params).await
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests;

/// Limit discovery to a guest's effective actions. Every dispatch still rechecks
/// policy, time, ownership and the exact target.
pub(crate) fn advertises(session: &Session, method: &str) -> bool {
    if !access::allows(session, method) {
        return false;
    }
    if session.kind() == ResourceKind::Agent {
        return matches!(
            method,
            "server.info" | "connection.ping" | "agent.timeline.get.request"
        );
    }
    if session.visitor.permission == model::share::Permission::Write {
        return matches!(
            method,
            "server.info"
                | "connection.ping"
                | "share.task.list.request"
                | "share.task.submit.request"
        );
    }
    if session.legacy_node() {
        return node::allows(method, model::methods::InboundKind::Request)
            || node::allows(method, model::methods::InboundKind::Event);
    }
    if session.kind() == ResourceKind::Node
        && matches!(
            method,
            "bot.ticket.list.request" | "bot.ticket.get.request" | "bot.get.request"
        )
    {
        return true;
    }
    method == "terminal.input" || classify(method).admits(session.kind())
}
