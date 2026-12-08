//! Whether the host shows the next user prompt that a provider predicts after a turn.
//!
//! A prediction is a further model request, so a session is launched to make them only for an
//! Agent that a person at a client started, and the Host can turn them off. The suggestion of a
//! turn is kept among the runtime facts of the Agent record until the Agent's next turn starts.

use domain::agent_runtime::PersistedAgentRuntimeRecord;
use model::storage::daemon_config::DaemonConfigStore;

use super::attention::{self, TurnOrigin};
use crate::ports::mcp_scope::McpSubject;

/// Daemon configuration field that turns suggestions off; absent means on.
const SETTING: &str = "promptSuggestions";
/// Runtime fact of the Agent record that holds the suggestion; clients read it from there.
pub(super) const FACT: &str = "promptSuggestion";
/// Longest suggestion kept, in characters. A prediction is a prompt a person sends as it is;
/// anything longer is provider output that the composer could not show as one.
const MAX_CHARS: usize = 2000;

/// Whether the host or `provider` configuration turns prompt suggestions off.
fn turned_off(config: Option<&dyn DaemonConfigStore>, provider: &str) -> bool {
    config
        .and_then(|config| config.get().ok())
        .is_some_and(|config| {
            config[SETTING] == false
                || config
                    .get("providers")
                    .and_then(|providers| providers.get(provider))
                    .is_some_and(|entry| entry[SETTING] == false)
        })
}

/// Whether the session opened for `subject` on `provider` is launched to predict prompts.
///
/// Decided once per launch: a later change of the setting reaches a running session only
/// through [`after_turn`], which then discards what the session still predicts.
pub(super) fn launched(
    config: Option<&dyn DaemonConfigStore>,
    subject: &McpSubject<'_>,
    provider: &str,
) -> bool {
    !subject.internal && !attention::automated(subject.labels) && !turned_off(config, provider)
}

/// What happens to a prompt the provider predicts for the turn of an Agent that ended last.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) enum Predictions {
    /// Nothing is kept: no turn ended yet, or its prediction is not shown.
    #[default]
    Dropped,
    /// The prediction becomes the Agent's suggestion.
    Kept,
}

/// What happens to a prediction that follows a turn `origin` started.
///
/// `completed` is the committed record of the Agent when the turn completed, and `None` when
/// it failed, was cancelled, or handed over to a queued input or a permission request.
pub(super) fn after_turn(
    config: Option<&dyn DaemonConfigStore>,
    origin: TurnOrigin,
    completed: Option<&PersistedAgentRuntimeRecord>,
) -> Predictions {
    let kept = completed.is_some_and(|record| {
        !record.internal
            && !attention::background(origin, record)
            && !turned_off(config, &record.provider)
    });
    if kept {
        Predictions::Kept
    } else {
        Predictions::Dropped
    }
}

/// The text kept for the provider's `suggestion`: trimmed, or `None` when nothing printable on
/// one screen is left.
pub(super) fn text(suggestion: &str) -> Option<&str> {
    let text = suggestion.trim();
    (!text.is_empty()
        && text.chars().count() <= MAX_CHARS
        && !text
            .chars()
            .any(|character| character.is_control() && character != '\n'))
    .then_some(text)
}

/// Keep `text` as the suggestion of `record`'s Agent. A record without runtime facts belongs
/// to an Agent that never ran a turn, so it has nothing to follow up on.
pub(super) fn keep(record: &mut PersistedAgentRuntimeRecord, text: &str) {
    if let Some(info) = &mut record.runtime_info {
        info.extra
            .get_or_insert_with(Default::default)
            .insert(FACT.to_owned(), text.into());
    }
}

/// The suggestion `record`'s Agent holds, if any.
pub(super) fn kept(record: &PersistedAgentRuntimeRecord) -> Option<&str> {
    record
        .runtime_info
        .as_ref()?
        .extra
        .as_ref()?
        .get(FACT)?
        .as_str()
}

/// Forget the suggestion of `record`'s Agent, because its next turn starts.
pub(super) fn clear(record: &mut PersistedAgentRuntimeRecord) {
    if let Some(extra) = record
        .runtime_info
        .as_mut()
        .and_then(|info| info.extra.as_mut())
    {
        extra.remove(FACT);
    }
}

#[cfg(test)]
mod tests;
