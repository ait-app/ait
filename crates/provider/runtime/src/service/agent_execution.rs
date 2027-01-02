//! Native execution and discovery lanes. Blocking registry work stays off HTTP/WS reactors.

use std::fmt;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use model::session::SessionEvents;
use model::workspace::registry::{ProjectRegistry, WorkspaceRegistry};
use serde_json::{Value, json};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc, oneshot};
use tokio_util::sync::CancellationToken;

pub mod attention;
pub(crate) mod operation;
use operation::Access;
pub use operation::Operation;
pub use routing::WorkspacePause;
mod export;
mod lane;
mod routing;
pub(crate) mod voice;
pub(crate) mod waiters;
pub(crate) mod waits;

use domain::agent_runtime::registry::AgentRuntimeRegistry;

use crate::rpc::ErrorCode;
use crate::rpc::agent_execution::ExecutionState;
use crate::service::agent_manager::AgentManager;
use crate::service::agent_runtime::AgentRuntimeDirectory;

/// Independently composed dependencies retained for the full worker lifetime.
pub struct ExecutionDependencies {
    /// Registered native factories and shared durable services.
    pub manager: AgentManager,
    /// Agent metadata service using the same registry instance.
    pub directory: AgentRuntimeDirectory,
    /// Shared durable Agent records.
    pub registry: Box<dyn AgentRuntimeRegistry>,
    /// Shared Workspace records for placement validation.
    pub workspaces: Box<dyn WorkspaceRegistry>,
    /// Shared Project records for active placement validation.
    pub projects: Box<dyn ProjectRegistry>,
    /// Optional Workspace coordinator for opening imported session Workspaces.
    pub import_directory: Option<Arc<dyn model::workspace::lifecycle::WorkspaceDirectory>>,
    /// Shared setup coordinator, started only after a worktree Agent is registered.
    pub workspace_automation: Option<Arc<dyn model::workspace::lifecycle::WorkspaceSetup>>,
    /// Host resource guard, such as the data-directory lease.
    pub lifetime: Arc<dyn Send + Sync>,
}

enum Command {
    Request {
        method: Operation,
        params: Value,
        reply: oneshot::Sender<Result<Value, ErrorCode>>,
        cancel: Option<CancellationToken>,
        realtime: Option<model::realtime::Endpoint>,
        permit: OwnedSemaphorePermit,
        queued: std::time::Instant,
    },
    Pause {
        workspaces: Vec<String>,
        reply: oneshot::Sender<Result<Option<WorkspacePause>, ErrorCode>>,
        permit: OwnedSemaphorePermit,
    },
    Shutdown(oneshot::Sender<Result<(), ErrorCode>>),
}

struct Worker {
    sender: mpsc::Sender<Command>,
    template: Arc<Mutex<ExecutionState>>,
    cancellation: CancellationToken,
    admission: Arc<Semaphore>,
    discovery_responses: Arc<Semaphore>,
    execution_responses: Arc<Semaphore>,
    exports: Arc<Semaphore>,
    thread: Mutex<Option<JoinHandle<()>>>,
    events: SessionEvents,
    timeline: crate::storage::timeline::Timeline,
    creations: model::creation::Creations,
    registry: Arc<dyn AgentRuntimeRegistry>,
}

// Field drop order keeps the instance lease until the runtime has reaped its children,
// including unwinding paths before the explicit shutdown handshake.
struct OwnedRuntime {
    runtime: tokio::runtime::Runtime,
    _lifetime: Arc<dyn Send + Sync>,
}

/// Cloneable bounded command handle; native sessions outlive individual client connections.
#[derive(Clone)]
pub struct AgentExecution(Arc<Worker>);

/// Owns one response slot through transport delivery, including after worker completion.
pub(crate) struct AdmittedResponse {
    receiver: oneshot::Receiver<Result<Value, ErrorCode>>,
    _permit: OwnedSemaphorePermit,
}

impl AdmittedResponse {
    /// Wait for the admitted result without releasing the bounded response slot.
    pub(crate) async fn receive(&mut self) -> Result<Value, ErrorCode> {
        (&mut self.receiver).await.map_err(|_| ErrorCode::AgentIo)?
    }
}

impl fmt::Debug for AgentExecution {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("AgentExecution")
            .finish_non_exhaustive()
    }
}

impl AgentExecution {
    /// Attach the Host share book before serving. Hosts without MCP cannot accept shared input.
    #[must_use]
    pub fn attach_shares(
        &self,
        shares: std::sync::Weak<dyn crate::ports::mcp_scope::AgentShares>,
    ) -> bool {
        self.0.template.lock().is_ok_and(|state| {
            state
                .manager
                .share_binding()
                .is_none_or(|binding| binding.attach_shares(shares))
        })
    }

    /// Whether the registered adapter can isolate a shared conversation on resume.
    #[must_use]
    pub fn supports_shared_input(&self, provider: &str) -> bool {
        self.0
            .template
            .lock()
            .is_ok_and(|state| state.manager.supports_shared_input(provider))
    }

    /// Start a dedicated current-thread runtime with independent execution and discovery lanes.
    ///
    /// # Errors
    /// Returns an I/O error if a runtime or worker thread cannot be created.
    pub fn spawn(mut dependencies: ExecutionDependencies) -> Result<Self, std::io::Error> {
        dependencies
            .manager
            .recover_permissions()
            .map_err(std::io::Error::other)?;
        let timeline = match dependencies.manager.timeline() {
            Some(timeline) => timeline,
            None => crate::storage::timeline::Timeline::memory()
                .map_err(|_| std::io::Error::other("initialize timeline"))?,
        };
        timeline
            .recover_inputs()
            .map_err(|_| std::io::Error::other("recover input receipts"))?;
        dependencies.manager = dependencies.manager.with_timeline(timeline.clone());
        dependencies
            .manager
            .recover_observed()
            .map_err(std::io::Error::other)?;
        dependencies
            .manager
            .recover_turns()
            .map_err(|_| std::io::Error::other("recover interrupted Agent turns"))?;
        dependencies
            .manager
            .recover_titles()
            .map_err(|_| std::io::Error::other("recover Agent titles"))?;
        let creations = dependencies.manager.creations();
        let events = dependencies.manager.events();
        let registry: Arc<dyn AgentRuntimeRegistry> = dependencies.registry.into();
        let worker_registry = registry.clone();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let (sender, receiver) = mpsc::channel(64);
        let template = Arc::new(Mutex::new(ExecutionState {
            preset_lookups: Vec::new(),
            pending_voices: Vec::new(),
            pending_creations: Vec::new(),
            pending_preparations: Vec::new(),
            message_observers: std::collections::BTreeMap::new(),
            child_controls: std::collections::BTreeMap::new(),
            observed: None,
            owners: crate::service::agent_manager::ownership::Owners::default().with_changes(
                dependencies
                    .import_directory
                    .as_ref()
                    .and_then(|directory| directory.changes()),
            ),
            manager: dependencies.manager,
            directory: dependencies.directory,
            registry: worker_registry,
            workspaces: dependencies.workspaces.into(),
            projects: dependencies.projects.into(),
            import_directory: dependencies.import_directory,
            workspace_automation: dependencies.workspace_automation,
        }));
        let worker_template = template.clone();
        let cancellation = CancellationToken::new();
        let worker_cancellation = cancellation.clone();
        let thread = std::thread::Builder::new()
            .name("provider".to_owned())
            .spawn(move || {
                let owned = OwnedRuntime {
                    runtime,
                    _lifetime: dependencies.lifetime,
                };
                owned
                    .runtime
                    .block_on(serve(worker_template, receiver, worker_cancellation));
            })?;
        Ok(Self(Arc::new(Worker {
            sender,
            template,
            cancellation,
            admission: Arc::new(Semaphore::new(64)),
            discovery_responses: Arc::new(Semaphore::new(64)),
            execution_responses: Arc::new(Semaphore::new(64)),
            exports: Arc::new(Semaphore::new(2)),
            thread: Mutex::new(Some(thread)),
            events,
            timeline,
            creations,
            registry,
        })))
    }

    /// Check an exact durable identity without waiting behind native startup or input execution.
    /// Includes archived/internal Agents; callers must perform this blocking read off the reactor.
    /// # Errors
    /// Returns a registry error when the identity cannot be read.
    pub(crate) fn contains_identity(&self, id: &str) -> Result<bool, ErrorCode> {
        self.0
            .registry
            .get(id)
            .map(|record| record.is_some())
            .map_err(|_| ErrorCode::AgentIo)
    }

    /// Whether Agent `id` still awaits a continuation for quota failure `failure`.
    /// Reads the shared record without opening a native session.
    ///
    /// # Errors
    /// Returns a registry error if the current snapshot cannot be read.
    pub fn awaits_quota_resume(&self, id: &str, failure: &str) -> Result<bool, ErrorCode> {
        self.0
            .registry
            .get_shared(id)
            .map(|record| {
                record.is_some_and(|record| {
                    super::agent_manager::quota_resume::current(&record, failure)
                })
            })
            .map_err(|_| ErrorCode::AgentIo)
    }

    /// Show why scheduled run `run_id` failed on Agent `id`, attached to `turn_id` when known.
    /// Repeating the same notice succeeds without adding another row or sending model input.
    ///
    /// # Errors
    /// Returns an error if the Agent is missing or its timeline cannot be read or written.
    pub async fn record_scheduled_approval_failure(
        &self,
        id: &str,
        run_id: &str,
        turn_id: Option<&str>,
    ) -> Result<(), ErrorCode> {
        const MESSAGE: &str = concat!(
            "This scheduled run stopped because a tool needed approval. ",
            "Review the agent's permissions before retrying."
        );
        let entry = provider_core::protocol::timeline::NativeItem {
            key: format!("host:provider-failure:schedule-approval:{run_id}"),
            turn_id: turn_id.map(str::to_owned),
            timestamp: crate::support::time::now_timestamp(),
            item: json!({"type":"error","message":MESSAGE}),
        };
        let id = id.to_owned();
        let worker = self.0.clone();
        tokio::task::spawn_blocking(move || {
            let record = worker
                .registry
                .get_shared(&id)
                .map_err(|_| ErrorCode::AgentIo)?
                .ok_or(ErrorCode::AgentNotFound)?;
            worker.timeline.append(&id, &record.provider, &[entry])?;
            Ok(())
        })
        .await
        .map_err(|_| ErrorCode::AgentIo)?
    }

    /// Return the installed durable timeline projection and its observers.
    #[must_use]
    pub(crate) fn timeline(&self) -> crate::storage::timeline::Timeline {
        self.0.timeline.clone()
    }

    /// Return shared shared creation receipts.
    #[must_use]
    pub fn creations(&self) -> model::creation::Creations {
        self.0.creations.clone()
    }

    /// Return connection events shared with this worker's Agent manager.
    #[must_use]
    pub fn events(&self) -> SessionEvents {
        self.0.events.clone()
    }

    /// Observe committed timeline changes independently of client history subscriptions.
    pub fn set_timeline_publisher(&self, publisher: Arc<dyn model::hub::EventPublisher>) {
        self.0.timeline.events().set_publisher(publisher);
    }

    /// Execute a canonical execution or Agent metadata request.
    ///
    /// Wait requests observe committed snapshots without holding a command lane; cancellation does not
    /// cancel an accepted turn. Input queues and native requests are bounded independently.
    ///
    /// # Errors
    /// Returns safe validation, admission, provider or registry errors.
    pub async fn execute(&self, operation: Operation, params: Value) -> Result<Value, ErrorCode> {
        if operation.access() == Access::Catalog {
            return self.catalog(operation, params).await;
        }
        if operation != Operation::Wait {
            // The worker parks a child control's reply, so awaiting here does not occupy the
            // single-writer lane while the native runtime answers.
            return self.call(operation, params).await;
        }
        self.wait(params).await
    }

    /// Hold all Agent work in `workspaces` so that their files can be replaced below it.
    ///
    /// Native sessions there are closed, because a process keeps its working directory in use;
    /// the next input resumes them. Inputs sent meanwhile wait for the pause to end.
    ///
    /// # Returns
    /// The pause, which ends when it is dropped, or `None` when a turn runs in one of the
    /// Workspaces. Nothing was closed then.
    ///
    /// # Errors
    /// Returns admission, registry, and native close failures.
    pub async fn pause_workspaces(
        &self,
        workspaces: Vec<String>,
    ) -> Result<Option<WorkspacePause>, ErrorCode> {
        let (reply, receiver) = oneshot::channel();
        self.submit(|permit| Command::Pause {
            workspaces,
            reply,
            permit,
        })?;
        receiver.await.map_err(|_| ErrorCode::AgentIo)?
    }

    /// Drain accepted commands, close native children, and join the owning thread.
    ///
    /// # Errors
    /// Returns a native close or worker failure. The host lifetime guard remains owned until
    /// the worker has actually terminated, including after the calling future is dropped.
    pub async fn shutdown(&self) -> Result<(), ErrorCode> {
        self.0.cancellation.cancel();
        let (reply, receiver) = oneshot::channel();
        let sent = self.0.sender.send(Command::Shutdown(reply)).await.is_ok();
        let result = if sent {
            receiver.await.unwrap_or(Err(ErrorCode::AgentIo))
        } else {
            Ok(())
        };
        let thread = self.0.thread.lock().map_err(|_| ErrorCode::AgentIo)?.take();
        if let Some(thread) = thread {
            tokio::task::spawn_blocking(move || thread.join())
                .await
                .map_err(|_| ErrorCode::AgentIo)?
                .map_err(|_| ErrorCode::AgentIo)?;
        }
        result
    }

    /// Start discovering the home Provider catalog in the background without waiting for it.
    ///
    /// The first client read is then answered from a warm cache, and new directory scopes
    /// borrow these entries while they discover their own.
    ///
    /// # Errors
    /// Rejects shutdown or a full worker queue.
    pub fn warm_providers(&self) -> Result<(), ErrorCode> {
        // Snapshot reads never wait for discovery, and nobody awaits this reply.
        self.enqueue(Operation::Snapshot, json!({}), None, None)
            .map(drop)
    }

    async fn catalog(&self, method: Operation, params: Value) -> Result<Value, ErrorCode> {
        self.admit_discovery_operation(method, params)?
            .receive()
            .await
    }

    /// Synchronously reserve bounded discovery work before a transport spawns its response task.
    /// The returned owner retains its slot until delivery or caller cancellation.
    /// # Errors
    /// Accepts catalog and account-usage reads; rejects other methods, shutdown, a closed worker
    /// or exhausted request/response slots.
    pub(crate) fn admit_discovery(
        &self,
        method: &str,
        params: Value,
    ) -> Result<AdmittedResponse, ErrorCode> {
        self.admit_discovery_operation(Operation::parse(method)?, params)
    }

    fn admit_discovery_operation(
        &self,
        method: Operation,
        params: Value,
    ) -> Result<AdmittedResponse, ErrorCode> {
        if method.access() != Access::Catalog
            && !matches!(method, Operation::Usage | Operation::UsageGet)
        {
            return Err(ErrorCode::UnsupportedCapability);
        }
        self.admit(method, params, &self.0.discovery_responses)
    }

    /// Admit an execution or Timeline request before its response task is spawned.
    /// The command enters the shared FIFO synchronously; the response slot remains owned
    /// until delivery or caller cancellation, independently of native operation completion.
    /// # Errors
    /// Rejects completion waits and catalog methods, shutdown, or exhausted bounded slots.
    pub(crate) fn admit_request(
        &self,
        method: &str,
        params: Value,
    ) -> Result<AdmittedResponse, ErrorCode> {
        let method = Operation::parse(method)?;
        if method == Operation::Wait || method.access() == Access::Catalog {
            return Err(ErrorCode::UnsupportedCapability);
        }
        self.admit(method, params, &self.0.execution_responses)
    }

    /// Enqueue an accepted `method` while holding one of `slots` until its response is delivered.
    /// # Errors
    /// Rejects shutdown, exhausted response or request slots, or a full or closed worker queue.
    fn admit(
        &self,
        method: Operation,
        params: Value,
        slots: &Arc<Semaphore>,
    ) -> Result<AdmittedResponse, ErrorCode> {
        if self.0.cancellation.is_cancelled() {
            return Err(ErrorCode::AgentIo);
        }
        let permit = slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| ErrorCode::CatalogBusy)?;
        Ok(AdmittedResponse {
            receiver: self.enqueue(method, params, None, None)?,
            _permit: permit,
        })
    }

    async fn call(&self, method: Operation, params: Value) -> Result<Value, ErrorCode> {
        self.call_cancellable(method, params, None).await
    }

    async fn call_cancellable(
        &self,
        method: Operation,
        params: Value,
        cancel: Option<CancellationToken>,
    ) -> Result<Value, ErrorCode> {
        self.call_with_realtime(method, params, cancel, None).await
    }

    async fn call_with_realtime(
        &self,
        method: Operation,
        params: Value,
        cancel: Option<CancellationToken>,
        realtime: Option<model::realtime::Endpoint>,
    ) -> Result<Value, ErrorCode> {
        self.enqueue(method, params, cancel, realtime)?
            .await
            .map_err(|_| ErrorCode::AgentIo)?
    }

    fn enqueue(
        &self,
        method: Operation,
        mut params: Value,
        cancel: Option<CancellationToken>,
        realtime: Option<model::realtime::Endpoint>,
    ) -> Result<oneshot::Receiver<Result<Value, ErrorCode>>, ErrorCode> {
        if method == Operation::Create
            && params.get("idempotencyKey").is_none()
            && params.is_object()
        {
            params["idempotencyKey"] = json!(uuid::Uuid::new_v4().to_string());
        }
        let (reply, receiver) = oneshot::channel();
        self.submit(|permit| Command::Request {
            method,
            params,
            reply,
            cancel,
            realtime,
            permit,
            queued: std::time::Instant::now(),
        })?;
        Ok(receiver)
    }

    /// Queue the command that `build` makes of one admission slot.
    /// # Errors
    /// Rejects shutdown, exhausted request slots, or a full or closed worker queue.
    fn submit(&self, build: impl FnOnce(OwnedSemaphorePermit) -> Command) -> Result<(), ErrorCode> {
        if self.0.cancellation.is_cancelled() {
            return Err(ErrorCode::AgentIo);
        }
        let permit = self
            .0
            .admission
            .clone()
            .try_acquire_owned()
            .map_err(|_| ErrorCode::CatalogBusy)?;
        self.0
            .sender
            .try_send(build(permit))
            .map_err(|error| match error {
                mpsc::error::TrySendError::Full(_) => ErrorCode::CatalogBusy,
                mpsc::error::TrySendError::Closed(_) => ErrorCode::AgentIo,
            })
    }
}

async fn serve(
    template: Arc<Mutex<ExecutionState>>,
    mut commands: mpsc::Receiver<Command>,
    cancellation: CancellationToken,
) {
    let owners = template
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .owners
        .clone();
    let mut router = routing::Router::new(template);
    let mut interval = tokio::time::interval(Duration::from_secs(1));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut shutdown = None;
    loop {
        tokio::select! {
            command = commands.recv() => match command {
                Some(Command::Shutdown(reply)) => {
                    cancellation.cancel();
                    commands.close();
                    shutdown = Some(reply);
                    while let Some(command) = commands.recv().await { router.dispatch(command).await; }
                    break;
                }
                Some(command) => router.dispatch(command).await,
                None => break,
            },
            _ = interval.tick() => {
                router.maintenance().await;
                // Failed or budget-limited retirements retry at the maintenance cadence.
                if owners.has_idle_retirements() {
                    router.retirements().await;
                }
            },
            () = owners.retired() => router.retirements().await,
        }
    }
    cancellation.cancel();
    let result = router.close().await;
    if let Some(reply) = shutdown {
        let _ = reply.send(result);
    }
}

#[cfg(all(test, unix))]
mod tests;
