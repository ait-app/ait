//! Concrete service state and crate-owned request dispatch.

use std::sync::{Arc, Mutex};

use crate::service::agent_execution::Operation;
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
    /// Host-wide skills service, synchronized independently of native execution.
    pub skills: Arc<Mutex<crate::skills::service::Skills>>,
    /// Native Agent executor.
    pub agent_execution: crate::service::agent_execution::AgentExecution,
    /// Isolated generator used for explicit chat-history compaction requests.
    pub summary_source: Arc<dyn model::summary::SummarySource>,
    /// Shared wakeup signal for committed Agent and placement changes.
    pub directory_changes: Option<model::changes::Changes>,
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
/// Returns admission or registry failures.
pub async fn contains_identity(state: &State, id: String) -> Result<bool, ErrorCode> {
    let execution = state.agent_execution.clone();
    state
        .runtime
        .run_queued(
            Arc::new(Mutex::new(execution)),
            ErrorCode::AgentIo,
            move |execution| execution.contains_identity(&id).map_err(Into::into),
        )
        .await
}

/// Archive and close native Agents after their owning Workspace records become inactive.
/// # Errors
/// Returns registry, worker, or native cleanup failures; the caller must retain checkout files.
pub async fn retire_workspaces(
    state: &State,
    workspace_ids: Vec<String>,
) -> Result<Vec<String>, ErrorCode> {
    let value = state
        .agent_execution
        .execute(
            Operation::RetireWorkspaces,
            serde_json::json!(workspace_ids),
        )
        .await?;
    serde_json::from_value(value).map_err(|_| ErrorCode::AgentIo)
}

/// Hold all Agent work in `workspace_ids` while their files are replaced; see
/// [`AgentExecution::pause_workspaces`](crate::service::agent_execution::AgentExecution::pause_workspaces).
///
/// # Returns
/// The pause, which ends when it is dropped, or `None` when a turn runs there.
///
/// # Errors
/// Returns registry, worker, or native close failures; nothing is paused then.
pub async fn pause_workspaces(
    state: &State,
    workspace_ids: Vec<String>,
) -> Result<Option<crate::service::agent_execution::WorkspacePause>, ErrorCode> {
    state
        .agent_execution
        .pause_workspaces(workspace_ids)
        .await
        .map_err(Into::into)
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
    context: Context,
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
