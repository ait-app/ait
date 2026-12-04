//! Agent label keys Ait writes, and the rewrite of their legacy `paseo.` spellings.

use std::collections::BTreeMap;

/// Agent that created or observed this child Agent.
pub const PARENT_AGENT_ID: &str = "ait.agent.parent-id";
/// Agents waiting to be notified about this Agent, as a JSON array of Agent ids.
pub const WAITERS: &str = "ait.agent.waiters";
/// Schedule that created the Agent.
pub const SCHEDULE_ID: &str = "ait.schedule-id";
/// Schedule run that created the Agent.
pub const SCHEDULE_RUN: &str = "ait.schedule-run";
/// RFC 3339 end time of the schedule run, on an Agent the run keeps.
pub const SCHEDULE_RUN_ENDED: &str = "ait.schedule-run-ended";
/// Legacy spelling of [`PARENT_AGENT_ID`].
pub const LEGACY_PARENT_AGENT_ID: &str = "paseo.parent-agent-id";

/// Most Agents that [`WAITERS`] can hold.
pub const MAX_WAITERS: usize = 16;

/// Each legacy key with the key that replaces it.
const RENAMED: [(&str, &str); 4] = [
    (LEGACY_PARENT_AGENT_ID, PARENT_AGENT_ID),
    ("paseo.schedule-id", SCHEDULE_ID),
    ("paseo.schedule-run", SCHEDULE_RUN),
    ("paseo.schedule-run-ended", SCHEDULE_RUN_ENDED),
];

/// Rewrite legacy keys in `labels` to their current names. A value already stored under the
/// current key wins, and the legacy key is removed either way.
///
/// # Returns
///
/// `true` when `labels` changed.
pub fn migrate(labels: &mut BTreeMap<String, String>) -> bool {
    let mut changed = false;
    for (legacy, current) in RENAMED {
        if let Some(value) = labels.remove(legacy) {
            labels.entry(current.to_owned()).or_insert(value);
            changed = true;
        }
    }
    changed
}

/// Add the legacy spelling of the parent label for clients that still read it.
///
/// # Returns
///
/// A copy of `labels` that also holds [`LEGACY_PARENT_AGENT_ID`], with the same value, when
/// [`PARENT_AGENT_ID`] is present.
#[must_use]
pub fn with_legacy_mirror(labels: &BTreeMap<String, String>) -> BTreeMap<String, String> {
    let mut mirrored = labels.clone();
    if let Some(parent) = labels.get(PARENT_AGENT_ID) {
        mirrored.insert(LEGACY_PARENT_AGENT_ID.to_owned(), parent.clone());
    }
    mirrored
}

/// Read the Agents registered under [`WAITERS`] in `labels`.
///
/// # Returns
///
/// The waiter ids; empty when the label is absent or is not a JSON array of strings.
#[must_use]
pub fn waiters(labels: &BTreeMap<String, String>) -> Vec<String> {
    labels
        .get(WAITERS)
        .and_then(|value| serde_json::from_str(value).ok())
        .unwrap_or_default()
}

/// Register `waiter` under [`WAITERS`] in `labels`, replacing a malformed value.
///
/// # Returns
///
/// `true` when `waiter` is registered, already or now; `false`, leaving `labels` unchanged, when
/// the label already holds [`MAX_WAITERS`] other Agents.
pub fn add_waiter(labels: &mut BTreeMap<String, String>, waiter: &str) -> bool {
    let mut registered = waiters(labels);
    if registered.iter().any(|id| id == waiter) {
        return true;
    }
    if registered.len() >= MAX_WAITERS {
        return false;
    }
    registered.push(waiter.to_owned());
    store_waiters(labels, &registered);
    true
}

/// Remove `waiter` from [`WAITERS`] in `labels`, dropping the label when no waiter is left.
///
/// # Returns
///
/// `true` when `labels` changed.
pub fn remove_waiter(labels: &mut BTreeMap<String, String>, waiter: &str) -> bool {
    let mut registered = waiters(labels);
    let before = registered.len();
    registered.retain(|id| id != waiter);
    if registered.len() == before {
        return false;
    }
    if registered.is_empty() {
        labels.remove(WAITERS);
    } else {
        store_waiters(labels, &registered);
    }
    true
}

fn store_waiters(labels: &mut BTreeMap<String, String>, registered: &[String]) {
    let value = serde_json::to_string(registered).expect("a string array always serializes");
    labels.insert(WAITERS.to_owned(), value);
}

#[cfg(test)]
mod tests;
