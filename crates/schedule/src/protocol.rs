//! Schedule input and shared durable records.

use chrono::{DateTime, Utc};
use domain::ConversationId;
use domain::schedule::{Cadence, Target};
use model::methods::Method;
use serde::Deserialize;

/// A schedule request, decoded from its method once when it enters this crate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Operation {
    /// `schedule.create`.
    Create,
    /// `schedule.list`.
    List,
    /// `schedule.inspect`.
    Inspect,
    /// `schedule.logs`.
    Logs,
    /// `schedule.update`.
    Update,
    /// `schedule.pause`.
    Pause,
    /// `schedule.resume`.
    Resume,
    /// `schedule.delete`.
    Delete,
    /// `schedule.run_once`, which waits for the occurrence to settle.
    RunOnce,
    /// `schedule.run_once.start`, which answers once the occurrence is recorded as running.
    StartRun,
}

impl Operation {
    /// Decode a method whose `schedule` segment was already consumed.
    ///
    /// # Arguments
    /// * `method` - The request's method, positioned after its namespace.
    ///
    /// # Returns
    /// The operation, or `None` when no schedule operation has that name.
    #[must_use]
    pub fn parse(method: &Method) -> Option<Self> {
        Some(match method.split() {
            ("create", "") => Self::Create,
            ("list", "") => Self::List,
            ("inspect", "") => Self::Inspect,
            ("logs", "") => Self::Logs,
            ("update", "") => Self::Update,
            ("pause", "") => Self::Pause,
            ("resume", "") => Self::Resume,
            ("delete", "") => Self::Delete,
            ("run_once", "") => Self::RunOnce,
            ("run_once", "start") => Self::StartRun,
            _ => return None,
        })
    }
}

/// Input accepted by create; unknown fields are rejected before any write.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[expect(clippy::struct_field_names, reason = "field names are the wire schema")]
pub(crate) struct Create {
    /// Existing Workspace that owns the task and its execution.
    pub(crate) workspace_id: String,
    /// Root Workspace of the creating Bot's scope; immutable afterwards.
    pub(crate) bot_scope: Option<String>,
    /// Bot conversation of the creating scoped caller; immutable afterwards.
    pub(crate) bot_conversation: Option<ConversationId>,
    /// Limit this one-time delivery to the Agent's current quota failure.
    pub(crate) quota_failure_id: Option<String>,
    /// Optional display name.
    pub(crate) name: Option<String>,
    /// Nonempty prompt.
    pub(crate) prompt: String,
    /// Schedule cadence.
    pub(crate) cadence: Cadence,
    /// First eligible trigger for a recurring task.
    pub(crate) start_at: Option<DateTime<Utc>>,
    /// Existing Agent or new-Agent configuration.
    pub(crate) target: Target,
    /// Completed-run limit.
    pub(crate) max_runs: Option<u64>,
    /// Automatic expiry.
    pub(crate) expires_at: Option<DateTime<Utc>>,
    /// Defaults to true for intervals and false for cron.
    pub(crate) run_on_create: Option<bool>,
}

#[cfg(test)]
mod tests;
