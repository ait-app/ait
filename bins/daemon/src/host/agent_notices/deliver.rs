//! Delivery of a waiter's due notices: each is revalidated against its target's current record,
//! the rest are rendered into one input that is admitted only while the waiter has no turn, so
//! a notice never interrupts, steers into or queues behind one.

use std::sync::Arc;
use std::time::Duration;

use domain::agent_runtime::{AgentAttentionReason, PersistedAgentRuntimeRecord};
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
/// Longest time a finished target that is registered only on Agents at rest, with no notice on
/// its way to it, is still taken to wait. The end of one of those Agents may be committed but
/// not offered yet; a registration that outlived its notice delays the news by this much.
const SETTLE: Duration = Duration::from_secs(10);

/// How an idle target still waits to be woken, for a waiter that would be told it finished.
enum Wait {
    /// A notice is on its way to the target, or this Agent, which the target is registered
    /// on, is in a turn or has admitted input waiting to run.
    On(String),
    /// The target is registered on this Agent, and every Agent it is registered on is at
    /// rest: the notice of that end is yet to be offered, or it will never come.
    Unsettled(String),
    /// Nothing is going to wake the target, or it waits on the waiter itself.
    Over,
}

/// What revalidating a notice against its target's current record decided.
enum Verdict {
    /// Tell the waiter now.
    Current(Detailed),
    /// Keep the notice for a later attempt: input of the target still waits to run, the
    /// finished target still waits on another Agent, or it waits on the waiter around a cycle
    /// in which another end is told first.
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
        let taken = self.lock().inbox.take(waiter);
        // Who waits on whom decides only whether the end of a turn is news yet.
        let agents = if taken.iter().any(|notice| ends_turn(notice.kind)) {
            self.snapshot().await
        } else {
            None
        };
        let waits = agents.as_deref().map(Waits::of);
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
                // An approval keeps the registration; a deleted target took it along.
                for notice in notices
                    .iter()
                    .filter(|notice| !matches!(notice.kind, Kind::Permission | Kind::Deleted))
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
    /// always, and a deletion while the deleted record is kept. The end of a turn is current
    /// only while the target is not running, and a newer end recorded on the target replaces
    /// it; it is held while admitted input of the target still waits to run, while a finished
    /// target still waits on another Agent (see [`Self::still_waits`]), and while `waits` shows
    /// the target waiting on `waiter` around a cycle in which another Agent's end comes first
    /// (see [`Waits::held_by`]).
    async fn revalidate(&self, notice: Notice, waiter: &str, waits: Option<&Waits<'_>>) -> Verdict {
        // A deleted target has no record left but the one its delete announced.
        let record = if notice.kind == Kind::Deleted {
            self.lock().deleted.get(&notice.target).cloned()
        } else {
            self.record(&notice.target).await.ok().flatten()
        };
        let Some(record) = record else {
            return Verdict::Stale;
        };
        match notice.kind {
            Kind::Archived | Kind::Deleted => Verdict::Current((notice, record, None)),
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
                if self.still_waits(waiter, &notice, waits).await
                    || self.cycle_holds(waiter, &notice, waits)
                {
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

    /// Whether the taken `notice` that its target finished is kept from `waiter` because the
    /// target has not finished for it: it ended its turn only to be woken again (see
    /// [`Self::awaited`]). The notice is dropped when that turn starts and the end of that turn
    /// is told instead, so a wait that is certain has no time limit; one that is not is given
    /// up after [`SETTLE`]. The start of the hold is logged.
    async fn still_waits(&self, waiter: &str, notice: &Notice, waits: Option<&Waits<'_>>) -> bool {
        let target = notice.target.as_str();
        let wait = match waits {
            Some(waits) if notice.kind == Kind::Finished => {
                self.awaited(target, waiter, waits).await
            }
            _ => Wait::Over,
        };
        let now = now();
        let mut state = self.lock();
        let unsettled = matches!(wait, Wait::Unsettled(_));
        let since = state.inbox.unsettled(waiter, target, unsettled, now);
        let (held, waits_on) = match &wait {
            Wait::Over => (false, ""),
            Wait::On(agent) => (true, agent.as_str()),
            Wait::Unsettled(agent) => (
                since.is_some_and(|since| now.saturating_duration_since(since) < SETTLE),
                agent.as_str(),
            ),
        };
        let started = state.inbox.awaiting(waiter, target, held);
        drop(state);
        if started {
            tracing::info!(
                waiter,
                target,
                waits_on,
                "agent notice held: its target still waits on another Agent"
            );
        }
        held
    }

    /// How idle `target` still waits to be woken: a notice waits to be delivered to it, or it
    /// is registered on an Agent that is in a turn or has admitted input waiting to run.
    /// [`Wait::Over`] also when `target` waits on `waiter` itself, directly or through other
    /// Agents: [`Self::cycle_holds`] decides about a cycle.
    async fn awaited(&self, target: &str, waiter: &str, waits: &Waits<'_>) -> Wait {
        if waits.waits_on(target, waiter) {
            return Wait::Over;
        }
        let pending = self.lock().inbox.pending_target(target).map(str::to_owned);
        if let Some(pending) = pending {
            return Wait::On(pending);
        }
        let mut at_rest = None;
        for (agent, record) in waits.awaited_by(target) {
            if !idle(record.last_status) || self.execution.awaits_turn(agent).await == Ok(true) {
                return Wait::On(agent.to_owned());
            }
            at_rest.get_or_insert(agent);
        }
        at_rest.map_or(Wait::Over, |agent| Wait::Unsettled(agent.to_owned()))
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

/// Whether a `kind` notice tells the end of a turn of its target.
fn ends_turn(kind: Kind) -> bool {
    matches!(kind, Kind::Finished | Kind::Error | Kind::Stopped)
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
