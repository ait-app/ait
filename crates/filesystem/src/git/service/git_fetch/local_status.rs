//! Local checkout status reads between background fetches.
//!
//! Two sources request a read. An Agent that finishes or fails a turn has usually just edited or
//! committed in its checkout, which changes whether clients compare uncommitted changes or the
//! branch against its base. The Workspace runtime cache reports checkouts whose Git facts or
//! pull request changed, which is how commits made outside a turn and activity on the forge
//! reach clients. Only the local status is read; remote refs keep their own fetch interval.
//!
//! A turn end is a guess that something changed, so it reads a checkout at most once a minute.
//! What the cache reports did change, and clients show nothing newer than the last status they
//! were sent: a reported local change is read a few seconds after the read before it at the
//! latest, and a reported pull request is read and published at once. The cache reports a
//! checkout at most once per Git read, and a pull request only when a Forge read differs from
//! the read before.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use domain::agent_runtime::registry::AgentRuntimeRegistry;
use domain::session::protocol::SessionEventKind;
use serde_json::Value;
use tokio::sync::broadcast;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use super::changes::CheckoutChanges;
use super::{StatusPublisher, status_snapshot};
use crate::git::ports::git_fetch::GitFetchRuntime;

/// Shortest time from a status read of a checkout to the read that a turn end requests.
const TURN_INTERVAL: Duration = Duration::from_secs(60);
/// Shortest time from a status read of a checkout to the read that a reported local change
/// requests. It bounds the reads of a checkout whose facts keep changing, such as during a
/// rebase, without holding a commit back from the Git controls.
const CHANGE_INTERVAL: Duration = Duration::from_secs(5);

/// Per-checkout schedule that reads at once, then no sooner after that read than each request
/// allows; requests of one checkout collapse into one read at the earliest of their deadlines.
#[derive(Debug, Default)]
struct Throttle {
    /// When each checkout was last read, kept only while it still delays the next read.
    last_read: BTreeMap<String, Instant>,
    /// When each requested checkout becomes due.
    due: BTreeMap<String, Instant>,
}

impl Throttle {
    /// Request a read of `cwd`, due once `interval` has passed since it was last read, or
    /// earlier when a pending request already is.
    fn request(&mut self, cwd: String, now: Instant, interval: Duration) {
        let due = self
            .last_read
            .get(&cwd)
            .map_or(now, |last| (*last + interval).max(now));
        self.due
            .entry(cwd)
            .and_modify(|pending| *pending = (*pending).min(due))
            .or_insert(due);
    }

    /// The earliest pending deadline, or None when nothing is requested.
    fn next_due(&self) -> Option<Instant> {
        self.due.values().min().copied()
    }

    /// Remove and return the checkouts due by `now`, recording them as read at `now`.
    fn take_due(&mut self, now: Instant) -> Vec<String> {
        // The longest interval a request can ask for.
        self.last_read.retain(|_, last| *last + TURN_INTERVAL > now);
        let ready: Vec<String> = self
            .due
            .iter()
            .filter(|(_, due)| **due <= now)
            .map(|(cwd, _)| cwd.clone())
            .collect();
        for cwd in &ready {
            self.due.remove(cwd);
            self.last_read.insert(cwd.clone(), now);
        }
        ready
    }
}

type Attention = broadcast::Receiver<(SessionEventKind, Value)>;

/// What requests local status reads; a source left out never requests one.
pub(super) struct Sources {
    /// Committed attention events, subscribed before the task was admitted, with the registry
    /// resolving an Agent identity to its checkout directory.
    pub(super) turns: Option<(Attention, Arc<dyn AgentRuntimeRegistry>)>,
    /// Changes reported by the Workspace runtime cache.
    pub(super) changes: Option<CheckoutChanges>,
}

/// Publish the local status of each checkout that `sources` request, until `cancellation`.
///
/// # Arguments
///
/// * `sources` - Agent turn ends and reported checkout changes
/// * `backend` - Blocking Git adapter used for the status read
/// * `publisher` - Status publisher shared with the background fetch workers
/// * `cancellation` - Server cancellation ending the task
pub(super) async fn publish_on_request(
    sources: Sources,
    backend: Arc<dyn GitFetchRuntime>,
    publisher: StatusPublisher,
    cancellation: CancellationToken,
) {
    let (mut attention, agents) = sources.turns.unzip();
    let mut throttle = Throttle::default();
    loop {
        let next_due = throttle.next_due();
        // Pull requests reported in this pass; their checkouts are due at once.
        let mut pull_requests = BTreeMap::new();
        tokio::select! {
            biased;
            () = cancellation.cancelled() => break,
            () = sleep_until(next_due) => {}
            event = received(attention.as_mut()) => match event {
                Ok((kind, payload)) => {
                    if let Some(agents) = &agents
                        && let Some(cwd) = turn_end_checkout(agents, kind, &payload).await
                    {
                        throttle.request(cwd, Instant::now(), TURN_INTERVAL);
                    }
                }
                // Lost turn ends are covered by the next client refresh or remote fetch.
                Err(broadcast::error::RecvError::Lagged(_)) => {}
                Err(broadcast::error::RecvError::Closed) => break,
            },
            changes = reported(sources.changes.as_ref()) => {
                let now = Instant::now();
                for (cwd, pull_request) in changes {
                    match pull_request {
                        Some(read) => {
                            pull_requests.insert(cwd.clone(), read);
                            throttle.request(cwd, now, Duration::ZERO);
                        }
                        None => throttle.request(cwd, now, CHANGE_INTERVAL),
                    }
                }
            }
        }
        let ready: Vec<_> = throttle
            .take_due(Instant::now())
            .into_iter()
            .map(|cwd| {
                let pull_request = pull_requests.remove(&cwd);
                (cwd, pull_request)
            })
            .collect();
        if !ready.is_empty() {
            publish_statuses(ready, &backend, &publisher, &cancellation).await;
        }
    }
}

/// The next committed attention event, or never without a subscription.
async fn received(
    attention: Option<&mut Attention>,
) -> Result<(SessionEventKind, Value), broadcast::error::RecvError> {
    match attention {
        Some(attention) => attention.recv().await,
        None => std::future::pending().await,
    }
}

/// The next batch of reported checkout changes, or never without a reporter.
async fn reported(changes: Option<&CheckoutChanges>) -> BTreeMap<String, Option<Value>> {
    match changes {
        Some(changes) => changes.take().await,
        None => std::future::pending().await,
    }
}

/// Sleep until `deadline`, or forever without one.
async fn sleep_until(deadline: Option<Instant>) {
    match deadline {
        Some(deadline) => tokio::time::sleep_until(deadline).await,
        None => std::future::pending().await,
    }
}

/// The checkout directory of the Agent whose turn finished or failed in this event.
async fn turn_end_checkout(
    agents: &Arc<dyn AgentRuntimeRegistry>,
    kind: SessionEventKind,
    payload: &Value,
) -> Option<String> {
    if kind != SessionEventKind::AgentAttention
        || !matches!(payload["reason"].as_str(), Some("finished" | "error"))
    {
        return None;
    }
    let agent_id = payload["agentId"].as_str()?.to_owned();
    let registry = agents.clone();
    match tokio::task::spawn_blocking(move || registry.get(&agent_id)).await {
        Ok(Ok(record)) => record.map(|record| record.cwd),
        Ok(Err(error)) => {
            tracing::warn!(%error, "cannot read the Agent whose turn ended");
            None
        }
        Err(_) => None,
    }
}

/// Read and publish the status of each checkout outside the reactor, with its reported pull
/// request when there is one.
async fn publish_statuses(
    checkouts: Vec<(String, Option<Value>)>,
    backend: &Arc<dyn GitFetchRuntime>,
    publisher: &StatusPublisher,
    cancellation: &CancellationToken,
) {
    let backend = backend.clone();
    let publisher = publisher.clone();
    let cancellation = cancellation.clone();
    let _ = tokio::task::spawn_blocking(move || {
        for (path, pull_request) in checkouts {
            if cancellation.is_cancelled() {
                break;
            }
            let read = publisher.begin();
            let status = status_snapshot(backend.as_ref(), &path);
            publisher.publish(path, read, status, pull_request);
        }
    })
    .await;
}

#[cfg(test)]
mod tests;
