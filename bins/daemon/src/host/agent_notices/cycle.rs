//! The wait relation between Agents, read from their waiters labels, and the cycles in it.
//!
//! A target that ended its turn while it waits, directly or through other Agents, on one of its
//! own waiters has not finished for that waiter: it stopped only to be woken by it. Telling the
//! waiter would wake it for nothing, and its turn would in turn wake the target. Around such a
//! cycle only the end that happened last is news to its waiter; the others are held until the
//! cycle is broken. This module is pure: it reads a snapshot of the records.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use domain::agent_runtime::{AgentAttentionReason, PersistedAgentRuntimeRecord, labels};

use crate::host::follow::idle;

/// Who waits on whom among the unarchived Agents of one registry snapshot.
#[derive(Debug)]
pub(super) struct Waits<'a> {
    records: HashMap<&'a str, &'a PersistedAgentRuntimeRecord>,
    /// The waiters registered on each Agent.
    waiters: HashMap<&'a str, Vec<String>>,
    /// The Agents each Agent is registered on.
    targets: HashMap<String, Vec<&'a str>>,
}

impl<'a> Waits<'a> {
    /// The wait relation of `records`; archived Agents neither wait nor are waited on.
    pub(super) fn of(records: &'a [Arc<PersistedAgentRuntimeRecord>]) -> Self {
        let live = || records.iter().filter(|record| record.archived_at.is_none());
        let known: HashMap<&str, &PersistedAgentRuntimeRecord> = live()
            .map(|record| (record.id.as_str(), record.as_ref()))
            .collect();
        let mut waiters = HashMap::new();
        let mut targets: HashMap<String, Vec<&str>> = HashMap::new();
        for record in live() {
            let mut registered = labels::waiters(&record.labels);
            registered.retain(|waiter| known.contains_key(waiter.as_str()));
            if registered.is_empty() {
                continue;
            }
            for waiter in &registered {
                targets
                    .entry(waiter.clone())
                    .or_default()
                    .push(record.id.as_str());
            }
            waiters.insert(record.id.as_str(), registered);
        }
        Self {
            records: known,
            waiters,
            targets,
        }
    }

    /// Every Agent reachable from `start` along `edges`, `start` itself only through a cycle.
    fn reach<'b, T: AsRef<str> + 'b>(
        start: &'b str,
        edges: impl Fn(&str) -> &'b [T],
    ) -> HashSet<&'b str> {
        let mut seen = HashSet::new();
        let mut open = vec![start];
        while let Some(agent) = open.pop() {
            for next in edges(agent) {
                if seen.insert(next.as_ref()) {
                    open.push(next.as_ref());
                }
            }
        }
        seen
    }

    /// Whether `target` waits on `waiter`, directly or through other Agents.
    pub(super) fn waits_on(&self, target: &str, waiter: &str) -> bool {
        self.ahead(target).contains(waiter)
    }

    /// The unarchived Agents `agent` is registered on as a waiter, each with its record.
    pub(super) fn awaited_by(
        &self,
        agent: &str,
    ) -> impl Iterator<Item = (&'a str, &'a PersistedAgentRuntimeRecord)> + '_ {
        let targets = self.targets.get(agent).map_or(&[][..], Vec::as_slice);
        targets
            .iter()
            .filter_map(|target| self.records.get_key_value(target))
            .map(|(id, record)| (*id, *record))
    }

    /// Every Agent `target` waits on, directly or through other Agents.
    fn ahead<'b>(&'b self, target: &'b str) -> HashSet<&'b str> {
        Self::reach(target, |agent| {
            self.targets.get(agent).map_or(&[][..], Vec::as_slice)
        })
    }

    /// The Agent that holds back telling `waiter` that `target` ended at `at`, if any.
    ///
    /// # Arguments
    ///
    /// * `target` - The Agent whose turn ended
    /// * `at` - RFC 3339 time of that end; all times share one precision
    /// * `waiter` - The idle Agent, registered on `target`, that the notice would wake
    ///
    /// # Returns
    ///
    /// `None` when `target` does not wait on `waiter`, also not through other Agents, or when
    /// its end is the latest around every such cycle. Otherwise an Agent on a cycle that is in
    /// a turn or ended one after `target` did: its own end is told first.
    pub(super) fn held_by(&self, target: &str, at: &str, waiter: &str) -> Option<&'a str> {
        let ahead = self.ahead(target);
        if !ahead.contains(waiter) {
            return None;
        }
        let behind = Self::reach(waiter, |agent| {
            self.waiters.get(agent).map_or(&[][..], Vec::as_slice)
        });
        // Between the two on some cycle: the target waits on it, and it waits on the waiter.
        let mut between: Vec<&str> = ahead
            .into_iter()
            .filter(|agent| *agent != target && (*agent == waiter || behind.contains(agent)))
            .collect();
        between.sort_unstable();
        between.into_iter().find_map(|agent| {
            let (id, record) = self.records.get_key_value(agent)?;
            let later = !idle(record.last_status) || (ended(record), *id) > (at, target);
            later.then_some(*id)
        })
    }
}

/// When the last turn of `record` ended: its committed `finished` or `error` attention, else
/// its last activity.
fn ended(record: &PersistedAgentRuntimeRecord) -> &str {
    let attention = match record.attention_reason {
        Some(AgentAttentionReason::Finished | AgentAttentionReason::Error) => record
            .attention_timestamp
            .as_deref()
            .filter(|at| !at.is_empty()),
        Some(AgentAttentionReason::Permission) | None => None,
    };
    attention
        .or(record.last_activity_at.as_deref())
        .unwrap_or(&record.updated_at)
}

#[cfg(test)]
mod tests;
