//! Whether a finished turn raises a notification.
//!
//! A turn nobody at a client started still ends with `finished` attention, so the Agent shows as
//! unread, but the Host can be told not to notify for it. The decision is made once, when the
//! turn ends, and stored on the Agent record so every later reader agrees with it.

use std::collections::BTreeMap;

use domain::agent_runtime::{PersistedAgentRuntimeRecord, labels};
use domain::bot::{BOT_SCOPE_LABEL, BOT_TICKET_LABEL};
use domain::input_envelope::{self, Origin};
use model::storage::daemon_config::DaemonConfigStore;

use crate::service::agent_runtime::PARENT_AGENT_ID_LABEL;

/// Daemon configuration field that turns these notifications off; absent means on.
const SETTING: &str = "backgroundAgentNotifications";
/// Labels written on an Agent that something other than a person at a client started: an Agent
/// of this Host, an Agent of a sibling Host (the API's label), a schedule run (the schedule
/// runner's label), and a Bot, for its scope or for one of its tickets.
const BACKGROUND_LABELS: [&str; 5] = [
    PARENT_AGENT_ID_LABEL,
    "ait.parent.agent-id",
    labels::SCHEDULE_RUN,
    BOT_SCOPE_LABEL,
    BOT_TICKET_LABEL,
];

/// What started an Agent's current turn.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) enum TurnOrigin {
    /// Input sent to the Agent directly, by a person at a client or by an MCP caller.
    #[default]
    Direct,
    /// One occurrence of a schedule or heartbeat, which Ait wrote.
    Schedule,
}

impl TurnOrigin {
    /// The origin of a turn that input `text` starts.
    pub(super) fn of(text: &str) -> Self {
        match input_envelope::parse(text).map(|envelope| envelope.origin) {
            Some(Origin::Schedule { .. }) => Self::Schedule,
            Some(
                Origin::BotInstructions
                | Origin::BotWake
                | Origin::TicketPull { .. }
                | Origin::TicketAnswer { .. }
                | Origin::AgentNotice,
            )
            | None => Self::Direct,
        }
    }
}

/// Whether a turn that `origin` started on `record`'s Agent is a background turn: a schedule
/// started the turn, or another Agent, a schedule run or a Bot started the Agent.
pub(super) fn background(origin: TurnOrigin, record: &PersistedAgentRuntimeRecord) -> bool {
    origin == TurnOrigin::Schedule || automated(&record.labels)
}

/// Whether `labels` are those of an Agent that another Agent, a schedule run or a Bot started.
pub(super) fn automated(labels: &BTreeMap<String, String>) -> bool {
    BACKGROUND_LABELS
        .iter()
        .any(|label| labels.contains_key(*label))
}

/// Whether `config` turns background `finished` notifications off.
pub(super) fn disabled(config: Option<&dyn DaemonConfigStore>) -> bool {
    turned_off(config, SETTING)
}

/// Whether `config` turns off `setting`, a daemon configuration field that is on by default.
///
/// An absent store, an unreadable configuration and an absent field all keep it on.
pub(super) fn turned_off(config: Option<&dyn DaemonConfigStore>, setting: &str) -> bool {
    config
        .and_then(|config| config.get().ok())
        .is_some_and(|config| config[setting] == false)
}

#[cfg(test)]
mod tests;
