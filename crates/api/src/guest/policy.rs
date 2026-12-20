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

use authz::Resource;
use model::methods::{GuestTarget as Rule, InboundKind, MethodSpec};
use model::share::ResourceKind;
use model::{ErrorCode, Request};
use serde_json::{Map, Value, json};

use super::{Session, conceal};
use crate::Shared;

pub(crate) use access::{accepts, record_denial, time_boundary};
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

/// Confine one guest request to the guest's shared scope.
pub(crate) async fn request(session: &Session, state: &Shared, request: Request) -> Decision {
    let decision = decide(session, state, request).await;
    if let Decision::Refuse(request, ErrorCode::Forbidden) = &decision {
        record_denial(session, state, request.method.as_str());
    }
    decision
}

/// Recheck an owner Agent send at delivery, including time limits and creator restrictions.
pub(crate) fn allows_host_input(
    policies: &authz::Policies,
    visitor: &model::share::Visitor,
) -> bool {
    access::evaluate(
        policies,
        visitor,
        "agent.message.send.request",
        Resource::CreatedByVisitor(false),
    )
    .is_some()
}

fn single_agent(session: &Session, spec: MethodSpec, mut request: Request) -> Decision {
    // Do not expose a parent workspace, directory, sibling, subscription or Agent config.
    match spec.target {
        Rule::Timeline => Decision::Private(request, Private::AgentTimeline),
        Rule::Send => {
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
    let resource = if session.kind() == ResourceKind::Agent {
        Resource::Agent(request.params["agentId"].as_str().unwrap_or_default())
    } else {
        Resource::Method
    };
    let Some(spec) = access::request(session, &request, resource) else {
        return Decision::Refuse(request, ErrorCode::Forbidden);
    };
    if request.method == "server.info" {
        return Decision::Private(request, Private::ServerInfo);
    }
    if spec.target == Rule::Handshake {
        return Decision::Forward(request);
    }
    if session.kind() == ResourceKind::Agent {
        return single_agent(session, spec, request);
    }
    if spec.target == Rule::Inbox {
        return Decision::Private(request, Private::Inbox);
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
    if session.kind() == ResourceKind::Node
        && session.registration.policies.manages_host(&session.visitor)
    {
        return node::request(session, state, request).await;
    }
    if let Err(code) =
        resources::check(session, state, request.method.as_str(), &request.params).await
    {
        return Decision::Refuse(request, code);
    }
    if request.method == "agent.attention.clear.request" && request.params["agentId"].is_array() {
        return match agents::many(session, state, &mut request.params, "agentId", spec.name).await {
            Ok(()) => Decision::Private(request, Private::Personal),
            Err(code) => Decision::Refuse(request, code),
        };
    }
    let params = std::mem::take(&mut request.params);
    match confine(session, state, spec, params).await {
        Ok(Confined::Forward(params)) if attention::handles(request.method.as_str()) => {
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
    spec: MethodSpec,
    mut params: Value,
) -> Result<Confined, ErrorCode> {
    let rule = spec.target;
    match rule {
        Rule::Open | Rule::Node | Rule::Handshake => {}
        Rule::Owner | Rule::Legacy | Rule::Inbox => return Err(ErrorCode::Forbidden),
        Rule::Catalog => optional_path(session, state, &params).await?,
        Rule::WorkspaceManage if spec.name == "workspace.archive.inspect.request" => {
            workspaces(session, state, &params["workspaceIds"]).await?;
        }
        Rule::WorkspaceInfo | Rule::Workspace | Rule::WorkspaceManage | Rule::Notepad => {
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
        | Rule::RepoRoot
        | Rule::WorktreePaths => directory::confine(session, state, rule, &mut params).await?,
        Rule::TerminalCreate => {
            terminals::place(session, state, &mut params).await?;
            return Ok(Confined::Private(params, Private::TerminalCreate));
        }
        Rule::TerminalFilter => terminals::place(session, state, &mut params).await?,
        Rule::Terminal => {
            let id = params["terminalId"].as_str().ok_or(ErrorCode::Forbidden)?;
            terminals::check(session, state, id).await?;
            if terminals::owned(session, id).is_err() {
                terminals::watch_only(&mut params);
            }
        }
        Rule::TerminalDrive => {
            let id = params["terminalId"].as_str().ok_or(ErrorCode::Forbidden)?;
            terminals::owned(session, id)?;
        }
        Rule::Path | Rule::Edit | Rule::Git | Rule::GitPush | Rule::GitRemote => {
            path(session, state, &params).await?;
        }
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
            agents::confine(session, state, spec, &mut params).await?;
            if !session.take_download(std::time::Instant::now()) {
                return Err(ErrorCode::ResourceExhausted);
            }
            return Ok(Confined::Private(params, Private::Download));
        }
        Rule::AgentCreate => {
            agents::create(session, state, &mut params).await?;
            return Ok(Confined::Private(params, Private::AgentCreate));
        }
        Rule::Agent
        | Rule::ParentAgent
        | Rule::Timeline
        | Rule::Send
        | Rule::Approve
        | Rule::AgentDrive
        | Rule::ParentAgentDrive
        | Rule::AgentUpdate
        | Rule::AgentCommands
        | Rule::AgentFilter
        | Rule::AgentSubscription
        | Rule::ItemsClose => agents::confine(session, state, spec, &mut params).await?,
    }
    Ok(Confined::Forward(params))
}

/// Confine one guest event; heartbeats are dropped because a guest is not the owner's client.
pub(crate) fn event(session: &Session, method: &str, params: &Value) -> EventDecision {
    if method == "session.heartbeat" {
        return EventDecision::Drop;
    }
    if method == "terminal.input" {
        return match params["terminalId"].as_str() {
            Some(id) if terminals::owned(session, id).is_ok() => EventDecision::Forward,
            _ => EventDecision::Refuse(ErrorCode::Forbidden),
        };
    }
    if accepts(session, method, InboundKind::Event) {
        EventDecision::Forward
    } else {
        EventDecision::Refuse(ErrorCode::Forbidden)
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
    access::authorize(session, method, Resource::Method).is_some()
}

/// Use the same guest capability projection for hello and subsequent server info requests.
pub(crate) fn server_info(session: &Session, state: &Shared) -> model::server::ServerInfo {
    let mut info = state.info();
    info.implemented_capabilities
        .retain(|method| advertises(session, method));
    info
}
