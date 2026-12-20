//! Concrete service state and crate-owned request dispatch.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use model::methods::{Method, split};
use model::outbound::QueueError;
use model::{Context, ErrorCode, Runtime};

pub(crate) mod exports;
mod requests;

/// Services installed for this capability crate, sharing server-wide runtime resources.
#[derive(Debug)]
pub struct State {
    /// Shared Tokio admission, cancellation and task tracking.
    pub runtime: Arc<Runtime>,
    /// Installed host-wide skills service, synchronized independently of native execution.
    pub skills: Option<Arc<Mutex<crate::skills::service::Skills>>>,
    /// Installed agent runtime service.
    pub agent_runtime: Option<Arc<Mutex<crate::service::agent_runtime::AgentRuntimeDirectory>>>,
    /// Installed native Agent executor.
    pub agent_execution: Option<crate::service::agent_execution::AgentExecution>,
    /// Isolated generator used for explicit chat-history compaction requests.
    pub summary_source: Option<Arc<dyn model::summary::SummarySource>>,
    /// Shared wakeup signal for committed Agent and placement changes.
    pub directory_changes: Option<model::changes::Changes>,
    /// Whether the host can finish a coordinated Terminal close.
    pub has_terminals: bool,
}

impl std::ops::Deref for State {
    type Target = Runtime;

    fn deref(&self) -> &Runtime {
        &self.runtime
    }
}

pub(crate) mod agent_execution;
mod agent_runtime;
pub(crate) mod catalog;

/// Check exact Agent resource occupancy without serializing behind a native startup.
/// # Errors
/// Returns unavailable-service, admission, or registry failures.
pub async fn contains_identity(state: &State, id: String) -> Result<bool, ErrorCode> {
    if let Some(execution) = state.agent_execution.clone() {
        return state
            .runtime
            .run_queued(
                Some(Arc::new(Mutex::new(execution))),
                ErrorCode::AgentIo,
                move |execution| execution.contains_identity(&id).map_err(Into::into),
            )
            .await;
    }
    state
        .runtime
        .run_queued(
            state.agent_runtime.clone(),
            ErrorCode::AgentIo,
            move |directory| {
                directory
                    .contains_identity(&id)
                    .map_err(|_| ErrorCode::AgentIo)
            },
        )
        .await
}

/// Count initializing or running Agents per selected Workspace, excluding an acting Agent.
/// # Errors
/// Returns unavailable-service, admission, or registry failures.
pub async fn running_workspaces(
    state: &State,
    workspace_ids: Vec<String>,
    except: Option<String>,
) -> Result<BTreeMap<String, u32>, ErrorCode> {
    if let Some(execution) = state.agent_execution.clone() {
        return state
            .runtime
            .run_queued(
                Some(Arc::new(Mutex::new(execution))),
                ErrorCode::AgentIo,
                move |execution| {
                    execution
                        .running_by_workspace(&workspace_ids, except.as_deref())
                        .map_err(Into::into)
                },
            )
            .await;
    }
    if let Some(directory) = state.agent_runtime.clone() {
        return state
            .runtime
            .run_queued(
                Some(directory),
                ErrorCode::AgentIo,
                move |directory: &mut crate::service::agent_runtime::AgentRuntimeDirectory| {
                    directory
                        .running_by_workspace(&workspace_ids, except.as_deref())
                        .map_err(|_| ErrorCode::AgentIo)
                },
            )
            .await;
    }
    Ok(BTreeMap::new())
}

/// Archive and close native Agents after their owning Workspace records become inactive.
/// # Errors
/// Returns registry, worker, or native cleanup failures; the caller must retain checkout files.
pub async fn retire_workspaces(
    state: &State,
    workspace_ids: Vec<String>,
) -> Result<Vec<String>, ErrorCode> {
    if let Some(execution) = &state.agent_execution {
        let value = execution
            .execute(
                "internal.workspace.retire",
                serde_json::json!(workspace_ids),
            )
            .await?;
        return serde_json::from_value(value).map_err(|_| ErrorCode::AgentIo);
    }
    if state.agent_runtime.is_none() {
        return Ok(Vec::new());
    }
    state
        .runtime
        .run_queued(
            state.agent_runtime.clone(),
            ErrorCode::AgentIo,
            move |directory| {
                directory
                    .archive_workspaces(&workspace_ids, &chrono::Utc::now().to_rfc3339())
                    .map_err(|_| ErrorCode::AgentIo)
            },
        )
        .await
}

/// Remaining composition work after provider dispatch has completed.
pub enum Completion {
    /// Close requested Terminals after Agent closure, then send the combined response.
    CloseTerminals {
        /// Correlation ID of the original request.
        request_id: String,
        /// Provider's completed portion of the response.
        value: serde_json::Value,
        /// Terminals to close using the terminal crate.
        terminal_ids: Vec<String>,
    },
    /// Register a completed saved-Timeline artifact in the existing Files download service.
    TimelineExport {
        /// Correlation ID of the original request.
        request_id: String,
        /// Typed completed content and selection.
        export: crate::ports::timeline_export::ExportedTimeline,
    },
    /// Release a generated download that the client no longer needs.
    ReleaseTimelineExport {
        /// Correlation ID of the original request.
        request_id: String,
        /// Exact owning Agent identity.
        agent_id: String,
        /// Previously issued single-use token.
        token: String,
    },
}

/// Dispatch a request routed to this crate by its `agent` or `provider` namespace.
/// The leading segments select the owning branch, which receives the method with the
/// segments it no longer needs consumed.
/// Returns optional work for the API to finish before ending request processing.
///
/// # Arguments
/// * `method` - The request's method, split on entry, with nothing consumed yet.
/// * `context` - Request payload whose namespace belongs to this crate.
/// * `state` - Installed services and resources used to execute the request.
/// * `connection` - Connection-owned subscriptions and streams for this capability.
///
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
/// Business failures, including unknown methods, are sent using the original request ID.
pub async fn dispatch(
    method: Method,
    context: Context<'_>,
    state: &State,
    connection: &mut crate::connection::Connection,
) -> Result<Option<Completion>, QueueError> {
    let none = |result: Result<(), QueueError>| result.map(|()| None);
    let (root, path) = method.split();
    match (root, split(path)) {
        ("agent", ("timeline", "export" | "export.cancel")) => {
            exports::dispatch(method.rest().rest(), context, state).await
        }
        ("agent", ("timeline", _)) => {
            none(requests::timeline(method.rest().rest(), context, state, connection).await)
        }
        ("agent", ("skills", _)) => none(requests::skills(method, context, state).await),
        (
            "agent",
            (
                "list" | "history" | "get" | "update" | "archive" | "delete" | "detach"
                | "attention" | "items",
                _,
            ),
        ) => requests::runtime(method.rest(), context, state, connection).await,
        (
            "provider",
            ("usage", "list" | "get")
            | ("available" | "models" | "modes" | "features" | "snapshot", _),
        ) => none(catalog::request(&method, context, state)),
        ("agent" | "provider", _) => none(requests::execution(method, context, state).await),
        _ => none(context.respond(Err(ErrorCode::MethodNotFound))),
    }
}
