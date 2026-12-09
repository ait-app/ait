//! Delivery of a waiter's due notices: each is revalidated against its target's current record,
//! the rest are rendered into one input that is admitted only while the waiter has no turn, so
//! a notice never interrupts, steers into or queues behind one.

use std::sync::Arc;
use std::time::Duration;

use domain::agent_runtime::{AgentAttentionReason, PersistedAgentRuntimeRecord, labels};
use provider::rpc::ErrorCode;
use provider::service::agent_execution::AgentExecution;
use serde_json::{Value, json};

use super::cycle::Waits;
use super::inbox::{Kind, Notice};
use super::text::{Detailed, permission_summary, render};
use super::{Notices, now};
use crate::host::follow::idle;

/// Newest timeline entries searched for a finished target's final message.
const TIMELINE_ENTRIES: u64 = 20;
/// Longest time a wait cycle holds a notice back; it is delivered after that even when the
/// cycle did not resolve, so a held notice is late at worst and never lost.
const CYCLE_HOLD: Duration = Duration::from_mins(5);

/// What revalidating a notice against its target's current record decided.
enum Verdict {
    /// Tell the waiter now.
    Current(Detailed),
    /// Keep the notice for a later attempt: input of the target still waits to run, or the
    /// target waits on the waiter around a cycle in which another end is told first.
    Held(Notice),
    /// Drop the notice; the registration stays and a later end of the target is told instead.
    Stale,
}

/// Agent execution as the notices use it.
#[async_trait::async_trait]
pub(super) trait Execution: Send + Sync + std::fmt::Debug {
    /// Execute Agent RPC `method` with `params`.
    ///
    /// # Errors
    ///
    /// Returns the request's error code.
    async fn execute(&self, method: &str, params: Value) -> Result<Value, ErrorCode>;

    /// Remove `waiter` from the waiters of Agent `target`; whether it was registered.
    ///
    /// # Errors
    ///
    /// Returns `AgentIo` when the registry cannot be written.
    async fn release_waiter(&self, target: &str, waiter: &str) -> Result<bool, ErrorCode>;

    /// Remove `waiter` from the waiters of Agent `target`, which it read settled, unless the
    /// target's record shows a turn starting or running; whether it was removed.
    ///
    /// # Errors
    ///
    /// Returns `AgentIo` when the registry cannot be written.
    async fn release_settled_waiter(&self, target: &str, waiter: &str) -> Result<bool, ErrorCode>;

    /// Whether admitted input of Agent `target` still waits to run as a turn.
    ///
    /// # Errors
    ///
    /// Returns `AgentIo` when the input queue cannot be read.
    async fn awaits_turn(&self, target: &str) -> Result<bool, ErrorCode>;
}

#[async_trait::async_trait]
impl Execution for AgentExecution {
    async fn execute(&self, method: &str, params: Value) -> Result<Value, ErrorCode> {
        Self::execute(self, method, params).await
    }

    async fn release_waiter(&self, target: &str, waiter: &str) -> Result<bool, ErrorCode> {
        Self::release_waiter(self, target, waiter).await
    }

    async fn release_settled_waiter(&self, target: &str, waiter: &str) -> Result<bool, ErrorCode> {
        Self::release_settled_waiter(self, target, waiter).await
    }

    async fn awaits_turn(&self, target: &str) -> Result<bool, ErrorCode> {
        Self::awaits_turn(self, target).await
    }
}

impl Notices {
    /// Deliver to every waiter whose notices are due, logging waiters newly held by their
    /// notice-turn budget.
    pub(super) async fn deliver_due(&self) {
        let now = now();
        let (due, held) = {
            let mut state = self.lock();
            (state.inbox.due(now), state.inbox.newly_held(now))
        };
        for waiter in held {
            tracing::warn!(
                waiter,
                "agent notice turns used up their hourly budget; notices wait"
            );
        }
        for waiter in due {
            self.deliver(&waiter).await;
        }
    }

    /// Deliver the due notices of `waiter` if it has no turn: forget an archived or missing
    /// waiter (the scan releases its registrations), keep them for a busy one, and put back
    /// those that are held for a later attempt.
    async fn deliver(&self, waiter: &str) {
        let Ok(record) = self.record(waiter).await else {
            return;
        };
        let Some(record) = record.filter(|record| record.archived_at.is_none()) else {
            self.lock().inbox.forget(waiter);
            return;
        };
        if !idle(record.last_status) {
            return;
        }
        // Only a waiter that is itself waited on can be part of a wait cycle.
        let agents = if labels::waiters(&record.labels).is_empty() {
            None
        } else {
            self.snapshot().await
        };
        let waits = agents.as_deref().map(Waits::of);
        let taken = self.lock().inbox.take(waiter);
        let mut current = Vec::with_capacity(taken.len());
        let mut held = Vec::new();
        for notice in taken {
            match self.revalidate(notice, waiter, waits.as_ref()).await {
                Verdict::Current(notice) => current.push(notice),
                Verdict::Held(notice) => held.push(notice),
                Verdict::Stale => {}
            }
        }
        self.lock().inbox.held(waiter, held);
        if current.is_empty() {
            self.lock().inbox.deferred(waiter, Vec::new());
            return;
        }
        let text = render(&current);
        let notices: Vec<Notice> = current.into_iter().map(|(notice, ..)| notice).collect();
        let sent = self
            .execution
            .execute(
                "agent.message.send.request",
                json!({"agentId":waiter,"text":text,
                    "messageId":format!("agent-notice:{}", uuid::Uuid::new_v4()),
                    "activeTurnBehavior":"idle"}),
            )
            .await;
        self.settle(waiter, notices, sent).await;
    }

    /// Report the outcome `sent` of delivering `notices` to `waiter` to the inbox.
    async fn settle(&self, waiter: &str, notices: Vec<Notice>, sent: Result<Value, ErrorCode>) {
        match sent {
            Ok(result) if result["accepted"] == true => {
                {
                    let mut state = self.lock();
                    state.inbox.delivered(waiter, &notices, now());
                    state.notice_turns.insert(waiter.to_owned());
                    state.failing.remove(waiter);
                }
                for notice in notices
                    .iter()
                    .filter(|notice| notice.kind != Kind::Permission)
                {
                    self.release(&notice.target, waiter).await;
                }
            }
            Err(ErrorCode::CatalogBusy) => self.lock().inbox.deferred(waiter, notices),
            outcome => {
                let mut state = self.lock();
                if state.inbox.failed(waiter, notices) {
                    tracing::warn!(
                        waiter,
                        "agent notices dropped after repeated delivery failures"
                    );
                } else if state.failing.insert(waiter.to_owned()) {
                    let error = outcome.err();
                    tracing::warn!(waiter, ?error, "agent notice delivery failed; retrying");
                }
            }
        }
    }

    /// `notice` for `waiter` with what its text needs, while it is still current for its
    /// target's record.
    ///
    /// An approval is current only while the target still waits for the same one; an archiving
    /// always. The end of a turn is current only while the target is not running, and a newer
    /// end recorded on the target replaces it; it is held while admitted input of the target
    /// still waits to run, and while `waits` shows the target waiting on `waiter` around a
    /// cycle in which another Agent's end comes first (see [`Waits::held_by`]).
    async fn revalidate(&self, notice: Notice, waiter: &str, waits: Option<&Waits<'_>>) -> Verdict {
        let Ok(Some(record)) = self.record(&notice.target).await else {
            return Verdict::Stale;
        };
        match notice.kind {
            Kind::Archived => Verdict::Current((notice, record, None)),
            Kind::Permission => {
                let waiting = record.attention_reason == Some(AgentAttentionReason::Permission)
                    && record.attention_timestamp.as_deref() == Some(notice.at.as_str());
                if !waiting {
                    return Verdict::Stale;
                }
                let summary = self.permission(&record.id).await;
                Verdict::Current((notice, record, summary))
            }
            Kind::Finished | Kind::Error | Kind::Stopped => {
                if !idle(record.last_status) {
                    return Verdict::Stale;
                }
                // The record shows the target idle while its next turn has yet to start.
                if self.execution.awaits_turn(&record.id).await == Ok(true) {
                    return Verdict::Held(notice);
                }
                let notice = newer(notice, &record);
                if self.cycle_holds(waiter, &notice, waits) {
                    return Verdict::Held(notice);
                }
                let message = if notice.kind == Kind::Finished {
                    self.final_message(&record.id).await
                } else {
                    None
                };
                Verdict::Current((notice, record, message))
            }
        }
    }

    /// Whether a wait cycle holds the taken `notice` back from `waiter`: the target waits on
    /// `waiter` around a cycle in which another Agent's end comes first, and the notice has not
    /// been held for [`CYCLE_HOLD`] yet. The start of a hold and its expiry are logged.
    fn cycle_holds(&self, waiter: &str, notice: &Notice, waits: Option<&Waits<'_>>) -> bool {
        let target = notice.target.as_str();
        let blocker = waits.and_then(|waits| waits.held_by(target, &notice.at, waiter));
        let mut state = self.lock();
        let Some(blocker) = blocker else {
            state.inbox.release_hold(waiter, target);
            return false;
        };
        let now = now();
        let Some((since, started)) = state.inbox.hold(waiter, target, now) else {
            return false;
        };
        drop(state);
        if started {
            tracing::info!(
                waiter,
                target,
                waits_on = blocker,
                "agent notice held: its target waits on the waiter through a wait cycle"
            );
        }
        if now.saturating_duration_since(since) < CYCLE_HOLD {
            return true;
        }
        tracing::warn!(
            waiter,
            target,
            waits_on = blocker,
            "agent notice delivered although its wait cycle did not resolve"
        );
        false
    }

    /// The current records of every Agent, or `None` when the registry cannot be read.
    async fn snapshot(&self) -> Option<Arc<[Arc<PersistedAgentRuntimeRecord>]>> {
        let registry = self.agents.clone();
        tokio::task::spawn_blocking(move || registry.snapshot())
            .await
            .ok()?
            .ok()
    }

    /// The last assistant reply of `target`: the completion's message, else the newest one in
    /// the tail of its timeline.
    async fn final_message(&self, target: &str) -> Option<String> {
        let finished = self
            .execution
            .execute(
                "agent.finish.wait.request",
                json!({"agentId":target,"timeoutMs":1}),
            )
            .await;
        if let Some(message) = finished
            .as_ref()
            .ok()
            .and_then(|result| result["lastMessage"].as_str())
            .filter(|message| !message.is_empty())
        {
            return Some(message.to_owned());
        }
        let page = self
            .execution
            .execute(
                "agent.timeline.get.request",
                json!({"agentId":target,"direction":"tail","limit":TIMELINE_ENTRIES}),
            )
            .await
            .ok()?;
        page["entries"]
            .as_array()?
            .iter()
            .rev()
            .map(|entry| &entry["item"])
            .find(|item| item["type"] == "assistant_message")
            .and_then(|item| item["text"].as_str())
            .map(str::to_owned)
    }

    /// The one-line summary of the approval `target` waits for.
    async fn permission(&self, target: &str) -> Option<String> {
        let agent = self
            .execution
            .execute("agent.get.request", json!({"agentId":target}))
            .await
            .ok()?;
        permission_summary(agent["agent"]["pendingPermissions"].as_array()?.first()?)
    }
}

/// `notice` about the end of a turn, replaced by the end `record` committed later, if any.
fn newer(notice: Notice, record: &PersistedAgentRuntimeRecord) -> Notice {
    let Some(at) = record
        .attention_timestamp
        .as_deref()
        .filter(|at| !at.is_empty() && *at > notice.at.as_str())
    else {
        return notice;
    };
    let kind = match record.attention_reason {
        Some(AgentAttentionReason::Finished) => Kind::Finished,
        Some(AgentAttentionReason::Error) => Kind::Error,
        Some(AgentAttentionReason::Permission) | None => return notice,
    };
    Notice {
        target: notice.target,
        kind,
        at: at.to_owned(),
    }
}
