//! Delivery of a waiter's due notices: each is revalidated against its target's current record,
//! the rest are rendered into one input that is admitted only while the waiter has no turn, so
//! a notice never interrupts, steers into or queues behind one.

use domain::agent_runtime::{AgentAttentionReason, PersistedAgentRuntimeRecord};
use provider::rpc::ErrorCode;
use provider::service::agent_execution::AgentExecution;
use serde_json::{Value, json};

use super::inbox::{Kind, Notice};
use super::text::{Detailed, permission_summary, render};
use super::{Notices, now};
use crate::host::follow::idle;

/// Newest timeline entries searched for a finished target's final message.
const TIMELINE_ENTRIES: u64 = 20;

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
    /// waiter (the scan releases its registrations) and keep them for a busy one.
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
        let mut current = Vec::with_capacity(taken.len());
        for notice in taken {
            if let Some(notice) = self.revalidate(notice).await {
                current.push(notice);
            }
        }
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

    /// `notice` with what its text needs, while it is still current for its target's record.
    ///
    /// An approval is current only while the target still waits for the same one; the end of
    /// a turn only while the target is not running, and a newer end recorded on the target
    /// replaces it; an archiving always.
    async fn revalidate(&self, notice: Notice) -> Option<Detailed> {
        let record = self.record(&notice.target).await.ok()??;
        match notice.kind {
            Kind::Archived => Some((notice, record, None)),
            Kind::Permission => {
                let waiting = record.attention_reason == Some(AgentAttentionReason::Permission)
                    && record.attention_timestamp.as_deref() == Some(notice.at.as_str());
                if !waiting {
                    return None;
                }
                let summary = self.permission(&record.id).await;
                Some((notice, record, summary))
            }
            Kind::Finished | Kind::Error | Kind::Stopped => {
                if !idle(record.last_status) {
                    return None;
                }
                let notice = newer(notice, &record);
                let message = if notice.kind == Kind::Finished {
                    self.final_message(&record.id).await
                } else {
                    None
                };
                Some((notice, record, message))
            }
        }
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
