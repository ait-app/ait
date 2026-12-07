//! Host publication application: bounded ingress, durable retry and directory projection.

mod automation;
mod events;
mod markers;
mod outbox;
mod peers;
mod publisher;
mod shares;
pub(super) mod sources;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::Context;
use chrono::Utc;
use model::hub::{CallError, Center, EventPublisher, LinkState, Scope};
use serde_json::Value;
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc, watch};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

use events::{Actor, Event};
use markers::{Marker, Markers};
use outbox::{DIRECTORY, EVENTS, Job, Outbox, OutboxFull};
use sources::Sources;

const INGRESS_EVENTS: usize = 256;
const INGRESS_BYTES: usize = 4 * 1024 * 1024;
const RETRY: Duration = Duration::from_secs(2);
const MAX_BACKOFF: Duration = Duration::from_secs(60);
const COALESCE: Duration = Duration::from_millis(250);

struct Incoming {
    scope: Scope,
    event: Event,
    _bytes: OwnedSemaphorePermit,
}

#[derive(Debug)]
struct Ingress {
    state: watch::Receiver<LinkState>,
    queue: mpsc::Sender<Incoming>,
    bytes: Arc<Semaphore>,
    changes: model::changes::Changes,
    native: bool,
    /// Set while ingress is rejecting events, so one overflow logs one error.
    overflowing: AtomicBool,
    /// Who each Agent's turn is owed to, read while its event is being published.
    senders: Option<Arc<dyn model::hub::TurnSenders>>,
}

impl EventPublisher for Ingress {
    fn publish(&self, method: &str, params: &Value) -> bool {
        let (scope, account) = {
            let state = self.state.borrow();
            let scope = state
                .supports(EVENTS)
                .then(|| state.scope.clone())
                .flatten();
            (scope, state.account)
        };
        let Some(scope) = scope else {
            return false;
        };
        let Some((mut event, size)) = Event::project(method, params) else {
            return false;
        };
        // Only a center that names the account accepts who caused an event. Ask now: by the
        // time the event leaves the queue, the Agent may have admitted somebody else's input.
        event.actor = account.and_then(|account| {
            let sender = self.senders.as_ref()?.turn_sender(event.turn_agent()?)?;
            Actor::of(&sender, account)
        });
        let attention = event.attention();
        let permit = u32::try_from(size)
            .ok()
            .and_then(|size| self.bytes.clone().try_acquire_many_owned(size).ok());
        let accepted = permit.is_some_and(|bytes| {
            self.queue
                .try_send(Incoming {
                    scope,
                    event,
                    _bytes: bytes,
                })
                .is_ok()
        });
        if accepted {
            self.overflowing.store(false, Ordering::Relaxed);
        } else {
            self.changes.notify();
            if !self.overflowing.swap(true, Ordering::Relaxed) {
                tracing::error!(
                    "Host publication ingress full or closed; resynchronizing committed state"
                );
            }
        }
        // Selecting the center route must never also invoke legacy APNs/FCM.
        attention && self.native
    }
}

struct Application {
    center: Arc<dyn Center>,
    sources: Sources,
    server: String,
    outbox: Arc<Mutex<Outbox>>,
    markers: Mutex<Markers>,
    changed: tokio::sync::Notify,
    cancel: CancellationToken,
    native: bool,
}

/// Owns publication workers through shutdown, including the final ingress flush.
pub(super) struct Worker {
    cancel: CancellationToken,
    tasks: TaskTracker,
}

impl Worker {
    pub(super) async fn shutdown(&self) {
        self.cancel.cancel();
        self.tasks.wait().await;
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

pub(super) async fn start(
    api: &api::Api,
    sources: Sources,
    data: &std::path::Path,
    lifetime: Arc<crate::instance::InstanceLease>,
    native: bool,
) -> anyhow::Result<Worker> {
    let store = Arc::new(persistence::storage::hub::FileOutbox::new(
        data.join("hub/publications.json"),
    ));
    let outbox = blocking(move || Outbox::open(store)).await?;
    let center = api.hub_center();
    let (sender, receiver) = mpsc::channel(INGRESS_EVENTS);
    let ingress = Ingress {
        state: center.state(),
        queue: sender,
        bytes: Arc::new(Semaphore::new(INGRESS_BYTES)),
        changes: sources.changes.clone(),
        native,
        overflowing: AtomicBool::new(false),
        senders: sources.senders.clone(),
    };
    let cancel = CancellationToken::new();
    let tasks = TaskTracker::new();
    let application = Arc::new(Application {
        center,
        sources,
        server: lifetime.server_id.to_string(),
        outbox: Arc::new(Mutex::new(outbox)),
        markers: Mutex::default(),
        changed: tokio::sync::Notify::new(),
        cancel: cancel.clone(),
        native,
    });
    let spool = application.clone();
    let spool_lifetime = lifetime.clone();
    tasks.spawn(async move {
        spool.spool(receiver).await;
        drop(spool_lifetime);
    });
    let shares_center = application.center.clone();
    let shares_cancel = cancel.clone();
    let book = api.share_book();
    let restore = api.restore_guests();
    let shares_lifetime = lifetime.clone();
    tasks.spawn(async move {
        restore.await;
        shares::run(shares_center, book, shares_cancel).await;
        drop(shares_lifetime);
    });
    if let Some(bots) = api.webhook_bots() {
        let automation_center = application.center.clone();
        let automation_cancel = cancel.clone();
        let automation_lifetime = lifetime.clone();
        tasks.spawn(async move {
            automation::run(automation_center, bots, automation_cancel).await;
            drop(automation_lifetime);
        });
    }
    let peers_center = application.center.clone();
    let peers_accepting = api.peer_acceptance();
    let peers_cancel = cancel.clone();
    let peers_lifetime = lifetime.clone();
    tasks.spawn(async move {
        peers::run(peers_center, peers_accepting, peers_cancel).await;
        drop(peers_lifetime);
    });
    tasks.spawn(async move {
        application.deliver().await;
        drop(lifetime);
    });
    tasks.close();
    api.set_event_publisher(Arc::new(ingress));
    Ok(Worker { cancel, tasks })
}

impl Application {
    async fn spool(self: Arc<Self>, mut incoming: mpsc::Receiver<Incoming>) {
        let mut state = self.center.state();
        let mut changes = self.sources.changes.subscribe();
        let mut dirty = true;
        let mut last_link = None;
        let mut reconcile_at = tokio::time::Instant::now();
        loop {
            tokio::select! {
                biased;
                () = self.cancel.cancelled() => {
                    incoming.close();
                    while let Ok(event) = incoming.try_recv() {
                        if let Err(error) = self.store_event(&event).await {
                            tracing::error!(%error, "Host ingress flush failed at shutdown");
                        }
                    }
                    return;
                }
                result = state.changed() => {
                    if result.is_err() { return; }
                    dirty = true;
                    reconcile_at = tokio::time::Instant::now();
                }
                () = tokio::time::sleep_until(reconcile_at), if dirty => {
                    let current = state.borrow().clone();
                    let force = current.online && current.link != last_link;
                    match self.reconcile(current.clone(), force).await {
                        Ok(()) => { dirty = false; if current.online { last_link = current.link; } }
                        Err(error) => {
                            tracing::warn!(%error, "Host publication reconciliation will retry");
                            reconcile_at = tokio::time::Instant::now() + RETRY;
                        }
                    }
                }
                Some(event) = incoming.recv() => self.admit(&event).await,
                result = changes.changed() => {
                    if result.is_err() { return; }
                    if !dirty { reconcile_at = tokio::time::Instant::now() + COALESCE; }
                    dirty = true;
                }
            }
        }
    }

    /// Store one ingress event, retrying storage failures until shutdown.
    /// A full journal drops the event instead: retrying cannot succeed until delivery drains it,
    /// and the resynchronization it triggers recovers current attention later.
    async fn admit(&self, event: &Incoming) {
        loop {
            let Err(error) = self.store_event(event).await else {
                return;
            };
            if error.is::<OutboxFull>() {
                tracing::warn!("Host event outbox full; dropping event and resynchronizing");
                self.sources.changes.notify();
                return;
            }
            tracing::warn!(%error, "Host publication journal enqueue will retry");
            tokio::select! {
                () = self.cancel.cancelled() => {
                    if let Err(error) = self.store_event(event).await {
                        tracing::error!(%error, "Host event flush failed at shutdown");
                    }
                    return;
                }
                () = tokio::time::sleep(RETRY) => {}
            }
        }
    }

    async fn store_event(&self, incoming: &Incoming) -> anyhow::Result<()> {
        let current = self.center.state().borrow().clone();
        if current.scope.as_ref() != Some(&incoming.scope) {
            return Ok(());
        }
        if incoming.event.timeline() {
            return self.remember(incoming);
        }
        let sources = self.sources.clone();
        let server = self.server.clone();
        let event = Event {
            method: incoming.event.method.clone(),
            params: incoming.event.params.clone(),
            actor: incoming.event.actor,
        };
        let outbox = self.outbox.clone();
        let scope = incoming.scope.clone();
        let native = self.native;
        blocking(move || {
            let publication = event.publication(&sources, &server, native)?;
            let mut outbox = outbox
                .lock()
                .map_err(|_| anyhow::anyhow!("Host publication journal poisoned"))?;
            let now = Utc::now().timestamp_millis();
            outbox.activate(&scope, now)?;
            outbox.enqueue(&scope, publication, now)
        })
        .await?;
        self.changed.notify_one();
        Ok(())
    }

    /// Keep a Timeline marker in memory; journaling every committed item would rewrite and sync
    /// the whole journal per item, while only the newest marker per Agent matters to clients.
    fn remember(&self, incoming: &Incoming) -> anyhow::Result<()> {
        let publication = incoming
            .event
            .publication(&self.sources, &self.server, self.native)?;
        let Some(agent) = publication["resourceId"].as_str().map(str::to_owned) else {
            return Ok(());
        };
        self.lock_markers()?
            .insert(&incoming.scope, Marker { agent, publication });
        self.changed.notify_one();
        Ok(())
    }

    fn lock_markers(&self) -> anyhow::Result<std::sync::MutexGuard<'_, Markers>> {
        self.markers
            .lock()
            .map_err(|_| anyhow::anyhow!("Host Timeline markers poisoned"))
    }

    async fn reconcile(&self, state: LinkState, force: bool) -> anyhow::Result<()> {
        let Some(scope) = state.scope.clone() else {
            return Ok(());
        };
        let sources = self.sources.clone();
        let server = self.server.clone();
        let outbox = self.outbox.clone();
        let native = self.native;
        blocking(move || {
            let now = Utc::now().timestamp_millis();
            let mut outbox = outbox
                .lock()
                .map_err(|_| anyhow::anyhow!("Host publication journal poisoned"))?;
            outbox.activate(&scope, now)?;
            if force {
                outbox.unblock()?;
            }
            if state.supports(DIRECTORY) {
                for (kind, items) in sources.snapshots()? {
                    outbox.snapshot(kind, items, force, now)?;
                }
            }
            if state.supports(EVENTS) {
                for params in sources.attention(now)? {
                    // Attention found again after a reconnect: who caused it is no longer known.
                    let event = Event {
                        method: "agent_attention_required".to_owned(),
                        params,
                        actor: None,
                    };
                    let publication = event.publication(&sources, &server, native)?;
                    match outbox.enqueue(&scope, publication, now) {
                        Ok(()) => {}
                        Err(error) if error.is::<OutboxFull>() => {
                            tracing::warn!("Host event outbox full; attention recovery deferred");
                            break;
                        }
                        Err(error) => return Err(error),
                    }
                }
            }
            Ok(())
        })
        .await?;
        self.changed.notify_one();
        Ok(())
    }

    async fn deliver(&self) {
        let mut state = self.center.state();
        let mut delay = Duration::ZERO;
        let mut backoff = RETRY;
        loop {
            let current = state.borrow().clone();
            if current.online && delay.is_zero() {
                match self.attempt(current).await {
                    Ok(true) => {
                        backoff = RETRY;
                        continue;
                    }
                    Ok(false) => {}
                    Err(error) => {
                        tracing::warn!(%error, "Host publication delivery will retry");
                        delay = backoff;
                        backoff = backoff.saturating_mul(2).min(MAX_BACKOFF);
                    }
                }
            }
            tokio::select! {
                biased;
                () = self.cancel.cancelled() => return,
                result = state.changed() => {
                    if result.is_err() { return; }
                    delay = Duration::ZERO;
                }
                () = tokio::time::sleep(delay), if !delay.is_zero() => delay = Duration::ZERO,
                () = self.changed.notified(), if delay.is_zero() => {}
            }
        }
    }

    async fn attempt(&self, state: LinkState) -> anyhow::Result<bool> {
        let Some(scope) = state.scope else {
            return Ok(false);
        };
        let outbox = self.outbox.clone();
        let methods = state.methods.clone();
        let marker_scope = scope.clone();
        let job = blocking(move || {
            let outbox = outbox
                .lock()
                .map_err(|_| anyhow::anyhow!("Host publication journal poisoned"))?;
            Ok(outbox.next(&scope, &methods, Utc::now().timestamp_millis()))
        })
        .await?;
        let Some(job) = job else {
            return self.deliver_marker(marker_scope, &state.methods).await;
        };
        let sources = self.sources.clone();
        let server = self.server.clone();
        let params = job.entry.params.clone();
        if job.method == EVENTS
            && !blocking(move || Event::current_notification(&params, &sources, &server)).await?
        {
            let outbox = self.outbox.clone();
            blocking(move || {
                outbox
                    .lock()
                    .map_err(|_| anyhow::anyhow!("Host publication journal poisoned"))?
                    .complete(&job, None)
            })
            .await?;
            return Ok(true);
        }
        let result = tokio::select! {
            () = self.cancel.cancelled() => return Ok(false),
            result = self.center.call(
                job.scope.clone(), job.method, job.entry.params.clone()
            ) => result,
        };
        let blocked = match result {
            Ok(value) => {
                validate_result(&job, &value)?;
                None
            }
            Err(CallError::Rejected(code)) if permanent(&code) => {
                tracing::error!(
                    code,
                    method = job.method,
                    "Host publication quarantined; inspect center compatibility"
                );
                Some(code)
            }
            Err(error) => return Err(error.into()),
        };
        let outbox = self.outbox.clone();
        blocking(move || {
            outbox
                .lock()
                .map_err(|_| anyhow::anyhow!("Host publication journal poisoned"))?
                .complete(&job, blocked)
        })
        .await?;
        Ok(true)
    }

    /// Deliver one in-memory Timeline marker after journal entries; failures return it for retry.
    async fn deliver_marker(&self, scope: Scope, methods: &[String]) -> anyhow::Result<bool> {
        if !methods.iter().any(|method| method == EVENTS) {
            return Ok(false);
        }
        let Some(marker) = self.lock_markers()?.take(&scope) else {
            return Ok(false);
        };
        let result = tokio::select! {
            () = self.cancel.cancelled() => return Ok(false),
            result = self.center.call(scope.clone(), EVENTS, marker.publication.clone()) => result,
        };
        let failure = match result {
            Ok(value) if valid_events_result(&value) => return Ok(true),
            Ok(_) => anyhow::anyhow!("invalid center publication result"),
            Err(CallError::Rejected(code)) if permanent(&code) => {
                tracing::warn!(code, "Host Timeline marker rejected; dropping it");
                return Ok(true);
            }
            Err(error) => error.into(),
        };
        self.lock_markers()?.restore(&scope, marker);
        Err(failure)
    }
}

fn permanent(code: &str) -> bool {
    matches!(
        code,
        "invalid_params"
            | "invalid_request"
            | "bad_request"
            | "conflict"
            | "not_found"
            | "forbidden"
            | "unauthorized"
            | "method_not_found"
    )
}

fn validate_result(job: &Job, value: &Value) -> anyhow::Result<()> {
    let valid = if job.method == EVENTS {
        valid_events_result(value)
    } else {
        value["revision"] == job.entry.params["revision"]
    };
    anyhow::ensure!(valid, "invalid center publication result");
    Ok(())
}

fn valid_events_result(value: &Value) -> bool {
    value["cursor"].is_u64() && value["inserted"].is_boolean()
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> anyhow::Result<T> + Send + 'static,
) -> anyhow::Result<T> {
    tokio::task::spawn_blocking(work)
        .await
        .context("join Host publication storage task")?
}

#[cfg(test)]
mod tests;
