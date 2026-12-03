//! Pure state of the agent-notice inbox: coalescing, batching, the notice-turn budget, the pause
//! after a failed notice turn, the retry cap and the dedupe of approval notices. It performs no
//! I/O and reads no clock; callers pass the current instant.

use std::collections::{HashMap, HashSet, VecDeque};
use std::time::{Duration, Instant};

/// Silence after the last notice before a waiter becomes due.
const QUIET: Duration = Duration::from_secs(3);
/// Longest time the oldest pending notice waits for that silence.
const MAX_DELAY: Duration = Duration::from_secs(30);
/// Most notices merged into one notice turn.
const BATCH: usize = 8;
/// Most pending notices per waiter.
const PENDING: usize = 64;
/// Most notice turns per waiter inside one [`WINDOW`].
const BUDGET: usize = 12;
/// Rolling window of the notice-turn budget.
const WINDOW: Duration = Duration::from_hours(1);
/// Consecutive delivery failures after which the failing batch is dropped.
const MAX_ATTEMPTS: u32 = 5;

/// What happened to a target agent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Kind {
    /// The target's turn finished.
    Finished,
    /// The target's turn failed.
    Error,
    /// The target waits for an approval; its turn has not ended.
    Permission,
    /// The target's turn was stopped.
    Stopped,
    /// The target was archived.
    Archived,
}

/// One event about a target, to be told to a waiter.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Notice {
    /// Agent the event is about.
    pub(super) target: String,
    /// What happened.
    pub(super) kind: Kind,
    /// RFC 3339 time of the event; all values share one precision.
    pub(super) at: String,
}

#[derive(Debug)]
struct Entry {
    notice: Notice,
    /// Arrival of the first notice for this target, for [`MAX_DELAY`].
    first: Instant,
    /// Arrival of the latest notice for this target, for [`QUIET`].
    last: Instant,
}

#[derive(Debug, Default)]
struct Waiter {
    /// At most one entry per target.
    pending: Vec<Entry>,
    /// Entries handed out by the last `take`, kept so that `failed` restores their arrival.
    taken: Vec<Entry>,
    /// Admission times of recent notice turns, oldest first.
    turns: VecDeque<Instant>,
    paused: bool,
    failures: u32,
    /// Latest approval notice per target that the waiter already knows about.
    known_permissions: HashMap<String, String>,
    /// Targets whose next approval notice the waiter has already read.
    read_ahead: HashSet<String>,
}

impl Waiter {
    fn position(&self, target: &str) -> Option<usize> {
        self.pending
            .iter()
            .position(|entry| entry.notice.target == target)
    }

    /// Whether this approval notice must not be sent, remembering one that was read ahead.
    fn suppresses(&mut self, notice: &Notice) -> bool {
        if self.read_ahead.remove(&notice.target) {
            self.known_permissions
                .insert(notice.target.clone(), notice.at.clone());
        }
        self.known_permissions.get(&notice.target) == Some(&notice.at)
    }

    fn is_due(&self, now: Instant) -> bool {
        let Some(latest) = self.pending.iter().map(|entry| entry.last).max() else {
            return false;
        };
        let recent_turns = self
            .turns
            .iter()
            .filter(|&&turn| now.saturating_duration_since(turn) < WINDOW)
            .count();
        !self.paused
            && recent_turns < BUDGET
            && (now.saturating_duration_since(latest) >= QUIET
                || self
                    .pending
                    .iter()
                    .any(|entry| now.saturating_duration_since(entry.first) >= MAX_DELAY))
    }

    /// Removes the oldest entries beyond [`PENDING`].
    fn trim(&mut self) -> Vec<Notice> {
        let excess = self.pending.len().saturating_sub(PENDING);
        if excess == 0 {
            return Vec::new();
        }
        self.pending.sort_by_key(|entry| entry.first);
        self.pending
            .drain(..excess)
            .map(|entry| entry.notice)
            .collect()
    }
}

/// Pending notices and delivery history of every waiter.
#[derive(Debug, Default)]
pub(super) struct Inbox {
    waiters: HashMap<String, Waiter>,
}

impl Inbox {
    fn waiter(&mut self, waiter: &str) -> &mut Waiter {
        self.waiters.entry(waiter.to_owned()).or_default()
    }

    /// Queues `notice` for `waiter`, replacing a pending notice about the same target.
    ///
    /// An approval notice the waiter already knows about is ignored. Returns the oldest
    /// notices dropped to keep the waiter within its pending cap, for the caller to log.
    pub(super) fn offer(&mut self, waiter: &str, notice: Notice, now: Instant) -> Vec<Notice> {
        let state = self.waiter(waiter);
        if notice.kind == Kind::Permission {
            if state.suppresses(&notice) {
                return Vec::new();
            }
        } else {
            state.read_ahead.remove(&notice.target);
        }
        if let Some(index) = state.position(&notice.target) {
            let entry = &mut state.pending[index];
            entry.notice = notice;
            entry.last = now;
        } else {
            state.pending.push(Entry {
                notice,
                first: now,
                last: now,
            });
        }
        state.trim()
    }

    /// Waiters whose notices are quiet or old enough, that are not paused and have budget left.
    pub(super) fn due(&self, now: Instant) -> Vec<String> {
        self.waiters
            .iter()
            .filter(|(_, state)| state.is_due(now))
            .map(|(waiter, _)| waiter.clone())
            .collect()
    }

    /// Takes the `BATCH` longest-waiting notices of `waiter`, ordered by their event time.
    ///
    /// The caller revalidates them and reports the outcome with [`Self::delivered`] or
    /// [`Self::failed`]; notices reported to neither are gone.
    pub(super) fn take(&mut self, waiter: &str) -> Vec<Notice> {
        let Some(state) = self.waiters.get_mut(waiter) else {
            return Vec::new();
        };
        state.pending.sort_by_key(|entry| entry.first);
        let count = state.pending.len().min(BATCH);
        state.taken = state.pending.drain(..count).collect();
        let mut notices: Vec<Notice> = state
            .taken
            .iter()
            .map(|entry| entry.notice.clone())
            .collect();
        notices.sort_by(|left, right| left.at.cmp(&right.at));
        notices
    }

    /// Records one admitted notice turn that carried `notices`.
    pub(super) fn delivered(&mut self, waiter: &str, notices: &[Notice], now: Instant) {
        let state = self.waiter(waiter);
        state.taken.clear();
        state.failures = 0;
        while state
            .turns
            .front()
            .is_some_and(|&turn| now.saturating_duration_since(turn) >= WINDOW)
        {
            state.turns.pop_front();
        }
        state.turns.push_back(now);
        for notice in notices {
            if notice.kind == Kind::Permission {
                state.read_ahead.remove(&notice.target);
                state
                    .known_permissions
                    .insert(notice.target.clone(), notice.at.clone());
            }
        }
    }

    /// Puts back the notices of a failed delivery, keeping any newer notice about a target.
    ///
    /// Returns `true` when this was the `MAX_ATTEMPTS`th consecutive failure and the notices
    /// were dropped instead.
    pub(super) fn failed(&mut self, waiter: &str, notices: Vec<Notice>) -> bool {
        let Some(state) = self.waiters.get_mut(waiter) else {
            return false;
        };
        let mut taken = std::mem::take(&mut state.taken);
        state.failures += 1;
        if state.failures >= MAX_ATTEMPTS {
            state.failures = 0;
            return true;
        }
        for notice in notices {
            let Some(index) = taken
                .iter()
                .position(|entry| entry.notice.target == notice.target)
            else {
                continue;
            };
            let mut entry = taken.swap_remove(index);
            if let Some(newer) = state.position(&notice.target) {
                let newer = &mut state.pending[newer];
                newer.first = newer.first.min(entry.first);
            } else if notice.kind != Kind::Permission || !state.suppresses(&notice) {
                entry.notice = notice;
                state.pending.push(entry);
            }
        }
        false
    }

    /// Notes the end of one of the waiter's turns: a failed notice turn pauses delivery, and
    /// the end of any other turn lifts the pause.
    pub(super) fn turn_ended(&mut self, waiter: &str, failed: bool, notice_turn: bool) {
        if !notice_turn {
            if let Some(state) = self.waiters.get_mut(waiter) {
                state.paused = false;
            }
        } else if failed {
            self.waiter(waiter).paused = true;
        }
    }

    /// Notes that the waiter itself read that `target` is not running.
    ///
    /// A terminal state drops the pending notice. Otherwise the target waits for an approval:
    /// the pending approval notice, or else the next one, counts as delivered. When an earlier
    /// approval of the target is already known, nothing is marked ahead, because the read
    /// cannot be told apart from that one and the next approval must not be lost.
    pub(super) fn observed(&mut self, waiter: &str, target: &str, terminal: bool) {
        let state = self.waiter(waiter);
        let pending = state.position(target);
        if terminal {
            if let Some(index) = pending {
                state.pending.swap_remove(index);
            }
            state.read_ahead.remove(target);
            state.known_permissions.remove(target);
        } else if let Some(index) =
            pending.filter(|&index| state.pending[index].notice.kind == Kind::Permission)
        {
            let entry = state.pending.swap_remove(index);
            state
                .known_permissions
                .insert(entry.notice.target, entry.notice.at);
        } else if !state.known_permissions.contains_key(target) {
            state.read_ahead.insert(target.to_owned());
        }
    }

    /// Discards everything about a waiter that is archived or gone.
    pub(super) fn forget(&mut self, waiter: &str) {
        self.waiters.remove(waiter);
    }
}

#[cfg(test)]
mod tests;
