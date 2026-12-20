//! Concrete service state and crate-owned request dispatch.

use std::sync::{Arc, Mutex};

use model::methods::{Method, split};
use model::outbound::QueueError;
use model::{Context, ErrorCode, Runtime};

mod requests;

/// Services installed for this capability crate, sharing server-wide runtime resources.
#[derive(Debug)]
pub struct State {
    /// Installed persistent push token leases.
    pub push_tokens: Option<Arc<Mutex<crate::push::service::PushTokens>>>,
    /// Shared Tokio admission, cancellation and task tracking.
    pub runtime: Arc<Runtime>,
    /// Installed daemon service.
    pub daemon: Option<Arc<crate::daemon::service::Daemon>>,
    /// Installed directory service.
    pub directory: Option<Arc<Mutex<crate::directory::service::directory::Directory>>>,
    /// Installed workspace labels service.
    pub workspace_labels: Option<Arc<Mutex<crate::labels::service::WorkspaceLabels>>>,
    /// Installed workspace notepad service.
    pub workspace_notepads: Option<Arc<Mutex<crate::notepad::service::WorkspaceNotepads>>>,
    /// Installed workspace automation service.
    pub workspace_automation: Option<Arc<Mutex<crate::automation::service::WorkspaceAutomation>>>,
    /// Installed workspace state service.
    pub workspace_state:
        Option<Arc<Mutex<crate::directory::service::workspace_state::WorkspaceState>>>,
    /// Installed managed worktree service, shared with directory creation.
    pub worktrees: Option<Arc<Mutex<crate::worktrees::service::worktrees::Worktrees>>>,
    /// Installed archived Workspace recovery service.
    pub workspace_recovery:
        Option<Arc<Mutex<crate::worktrees::service::workspace_recovery::WorkspaceRecovery>>>,
    /// Installed GitHub repository discovery and cloning service.
    pub github_projects:
        Option<Arc<Mutex<crate::directory::service::github_projects::GithubProjects>>>,
    /// Durable progress of Workspace and native Agent creation.
    pub creations: model::creation::Creations,
    /// Shared ephemeral session event hub.
    pub session_events: model::session::SessionEvents,
    /// Whether Agent attention event production is installed.
    pub has_agent_execution: bool,
    /// Whether terminal hook attention events are installed.
    pub has_terminals: bool,
    /// Whether background Git observations and checkout state events are installed.
    pub has_git_fetch: bool,
}

impl std::ops::Deref for State {
    type Target = Runtime;

    fn deref(&self) -> &Runtime {
        &self.runtime
    }
}

use model::server::SubscriptionReleaseRequest;
use model::{Lifecycle, LifecycleIntent, ServerMessage, valid_id};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::connection::Connection;

/// Connection-wide work that follows metadata dispatch.
pub enum Completion {
    /// Ask the API composition layer for the Provider owner's availability snapshot.
    DaemonSnapshot {
        /// Original correlation identifier.
        request_id: String,
        /// Canonical status or diagnostics operation.
        method: String,
        /// Validated request parameters.
        params: Value,
    },
    /// Release this connection's matching observers in every capability crate, then acknowledge.
    Release {
        /// Correlation ID of the admitted release request.
        request_id: String,
        /// Validated connection-local subscription ID.
        subscription_id: String,
    },
}

impl State {
    /// Request a process lifecycle transition under the common admission lock.
    pub(crate) fn request_lifecycle(&self, intent: LifecycleIntent) {
        let admission = self
            .admission
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut requested = self
            .lifecycle_intent
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if requested.is_none() {
            *requested = Some(intent);
        }
        self.start_draining();
        drop(requested);
        drop(admission);
    }

    /// Publish the first draining transition and close task admission.
    pub fn start_draining(&self) {
        if !self.cancellation.is_cancelled() {
            let mut info = self.info();
            info.lifecycle = Lifecycle::Draining;
            self.session_events.publish(
                domain::session::protocol::SessionEventKind::ServerInfo,
                &json!({"status":"server_info","info":info}),
            );
        }
        self.cancellation.cancel();
        self.tasks.close();
    }
}

/// Dispatch a request routed to this crate by its method namespace, including reusable API
/// connection protocol operations that require no metadata service.
/// The namespace and next segment select the owning branch; a branch that owns one namespace
/// receives the method with that namespace consumed.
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
/// Business errors, including unknown methods, are sent using the request's correlation ID.
pub async fn dispatch(
    method: Method,
    context: Context<'_>,
    state: &State,
    connection: &mut Connection,
) -> Result<Option<Completion>, QueueError> {
    let none = |result: Result<(), QueueError>| result.map(|()| None);
    let (root, path) = method.split();
    match (root, split(path)) {
        ("server", ("info" | "status", _)) | ("connection" | "subscription", _) => {
            base(&method, context, state, connection)
        }
        ("server" | "daemon" | "diagnostics", _) => requests::daemon(method, context, state).await,
        ("push", _) => none(crate::push::connection::unregister(context, state, connection).await),
        ("editor", _) => none(requests::editor(&method, context)),
        ("creation", _) => {
            none(crate::server::connection::creation::dispatch(context, state, connection).await)
        }
        ("session", _) => none(crate::server::connection::session::subscribe(
            context, state, connection,
        )),
        ("project" | "workspace", ("github", _)) => {
            none(requests::github_projects(method, context, state).await)
        }
        ("project", _) => none(requests::directory(method, context, state, connection).await),
        ("workspace", (area, _)) => none(match area {
            "setup" | "script" => {
                requests::automation(method.rest(), context, state, connection).await
            }
            "label" => labels(method.rest(), context, state, connection).await,
            "notepad" => requests::notepad(method, context, state).await,
            "clear_attention" | "mark_unread" => {
                requests::workspace_state(method, context, state).await
            }
            "worktree" => requests::worktrees(method, context, state).await,
            "recovery" => requests::workspace_recovery(method, context, state).await,
            _ => requests::directory(method, context, state, connection).await,
        }),
        _ => none(context.respond(Err(ErrorCode::MethodNotFound))),
    }
}

/// Run a Workspace label request; `method` is positioned after `workspace`.
async fn labels(
    method: Method,
    mut context: Context<'_>,
    state: &State,
    connection: &mut Connection,
) -> Result<(), QueueError> {
    if method.split() == ("label", "list")
        && context
            .request
            .params
            .get("subscribe")
            .is_some_and(|value| !value.is_null())
        && context.available_subscriptions == 0
    {
        return context.respond(Err(ErrorCode::ResourceExhausted));
    }
    let params = std::mem::take(&mut context.request.params);
    let reply = crate::labels::connection::dispatch(
        method.as_str(),
        params,
        state,
        context.outbound.clone(),
    )
    .await;
    match reply {
        Ok(reply) => {
            context.respond(Ok(reply.value))?;
            if let Some(pending) = reply.subscription {
                let (id, subscription) = pending.activate().map_err(|error| match error {
                    crate::labels::rpc::DeliveryError::Encode(error) => QueueError::Encode(error),
                    crate::labels::rpc::DeliveryError::Closed => QueueError::Full,
                })?;
                connection.labels.insert(id, subscription);
            }
            Ok(())
        }
        Err(error) => context.respond(Err(error)),
    }
}

fn base(
    method: &Method,
    context: Context<'_>,
    state: &State,
    connection: &mut Connection,
) -> Result<Option<Completion>, QueueError> {
    let (root, path) = method.split();
    if root == "subscription" {
        let request =
            serde_json::from_value::<SubscriptionReleaseRequest>(context.request.params.clone());
        if let Ok(request) = request
            && valid_id(&request.subscription_id)
        {
            return Ok(Some(Completion::Release {
                request_id: context.request.id,
                subscription_id: request.subscription_id,
            }));
        }
        context.respond(Err(ErrorCode::InvalidMessage))?;
        return Ok(None);
    }
    let mut status = None;
    let result = (|| {
        Ok(match (root, path) {
            ("server", "info") => {
                serde_json::to_value(state.info()).map_err(|_| ErrorCode::InvalidMessage)?
            }
            ("connection", "ping") => {
                crate::server::rpc::server::ping(context.request.params.clone())?
            }
            ("server", "status.subscribe") => {
                if context.available_subscriptions == 0 {
                    return Err(ErrorCode::ResourceExhausted);
                }
                let id = Uuid::new_v4().to_string();
                connection.status.insert(id.clone());
                status = Some(id.clone());
                json!({"subscription_id":id})
            }
            ("server", "status.unsubscribe") => {
                let id = context
                    .request
                    .params
                    .get("subscription_id")
                    .and_then(Value::as_str)
                    .ok_or(ErrorCode::InvalidMessage)?;
                if !connection.status.remove(id) {
                    return Err(ErrorCode::SubscriptionNotFound);
                }
                json!({"unsubscribed":true})
            }
            _ => return Err(ErrorCode::MethodNotFound),
        })
    })();
    let outbound = context.outbound;
    context.respond(result)?;
    if let Some(subscription_id) = status {
        outbound.send(&ServerMessage::Status {
            subscription_id,
            lifecycle: state.info().lifecycle,
        })?;
    }
    Ok(None)
}

/// Finish a daemon snapshot using live availability obtained by the API from Provider.
/// # Errors
/// Returns admission, missing-service, validation or serialization errors.
pub async fn daemon_snapshot(
    state: &State,
    method: String,
    params: Value,
    providers: Vec<crate::daemon::protocol::ProviderAvailability>,
) -> Result<Value, ErrorCode> {
    let capabilities = state.info.implemented_capabilities.clone();
    let lifecycle = state.info().lifecycle;
    state
        .run_shared(state.daemon.clone(), ErrorCode::DaemonIo, move |daemon| {
            crate::daemon::rpc::snapshot(
                daemon,
                &method,
                params,
                &providers,
                (&capabilities, lifecycle),
            )
            .map_err(Into::into)
        })
        .await
}
