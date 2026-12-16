//! Pure state of the agent-notice inbox: coalescing, batching, the notice-turn budget, the pause
//! after a failed notice turn, the retry cap and the dedupe of approval notices. It performs no
//! I/O and reads no clock; callers pass the current instant.

use std::collections::{HashMap, VecDeque};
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
    /// The target was deleted; its record is gone.
    Deleted,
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
    /// Since when a wait cycle holds the notice back, while it does.
    held: Option<Instant>,
    /// Whether the notice is kept because its target still waits on another Agent.
    awaiting: bool,
    /// Since when the target is registered only on Agents at rest with no notice on its way
    /// to it, while it is.
    unsettled: Option<Instant>,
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
    /// Whether the current budget hold was already reported.
    hold_reported: bool,
    /// Event time of the latest approval per target that the waiter already knows about.
    known_permissions: HashMap<String, String>,
}

impl Waiter {
    fn position(&self, target: &str) -> Option<usize> {
        self.pending
            .iter()
            .position(|entry| entry.notice.target == target)
    }

    /// Whether this is an approval the waiter already knows about.
    fn knows(&self, notice: &Notice) -> bool {
        notice.kind == Kind::Permission
            && self.known_permissions.get(&notice.target) == Some(&notice.at)
    }

    /// Drops the notice turns that left the budget window.
    fn expire_turns(&mut self, now: Instant) {
        while self
            .turns
            .front()
            .is_some_and(|&turn| now.saturating_duration_since(turn) >= WINDOW)
        {
            self.turns.pop_front();
        }
    }

    /// Whether nothing about this waiter needs to be kept.
    fn is_empty(&self) -> bool {
        self.pending.is_empty()
            && self.taken.is_empty()
            && self.turns.is_empty()
            && !self.paused
            && self.known_permissions.is_empty()
    }

    /// Puts handed-back notices among the pending ones with their arrival times and forgets
    /// the rest of the taken entries.
    fn restore(&mut self, notices: Vec<Notice>) {
        let mut taken = std::mem::take(&mut self.taken);
        self.put_back(&mut taken, notices);
    }

    /// Moves the entries of `notices` from `taken` back among the pending ones.
    fn put_back(&mut self, taken: &mut Vec<Entry>, notices: Vec<Notice>) {
        for notice in notices {
            let Some(index) = taken
                .iter()
                .position(|entry| entry.notice.target == notice.target)
            else {
                continue;
            };
            let mut entry = taken.swap_remove(index);
            if let Some(newer) = self.position(&notice.target) {
                let newer = &mut self.pending[newer];
                newer.first = newer.first.min(entry.first);
            } else if !self.knows(&notice) {
                entry.notice = notice;
                self.pending.push(entry);
            }
        }
    }

    fn is_due(&self, now: Instant) -> bool {
        let Some(latest) = self.pending.iter().map(|entry| entry.last).max() else {
            return false;
        };
        !self.paused
            && self.turns.len() < BUDGET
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
        if state.knows(&notice) {
            return Vec::new();
        }
        if notice.kind != Kind::Permission {
            state.known_permissions.remove(&notice.target);
        }
        if let Some(index) = state.position(&notice.target) {
            let entry = &mut state.pending[index];
            entry.notice = notice;
            entry.last = now;
            entry.held = None;
            entry.awaiting = false;
            entry.unsettled = None;
        } else {
            state.pending.push(Entry {
                notice,
                first: now,
                last: now,
                held: None,
                awaiting: false,
                unsettled: None,
            });
        }
        state.trim()
    }

    /// Waiters whose notices are quiet or old enough, that are not paused and have budget left.
    ///
    /// Also releases the state of waiters with nothing left to keep.
    pub(super) fn due(&mut self, now: Instant) -> Vec<String> {
        self.waiters.retain(|_, state| {
            state.expire_turns(now);
            !state.is_empty()
        });
        self.waiters
            .iter()
            .filter(|(_, state)| state.is_due(now))
            .map(|(waiter, _)| waiter.clone())
            .collect()
    }

    /// Waiters with pending notices whose budget is used up, each named once per hold, for the
    /// caller to log.
    pub(super) fn newly_held(&mut self, now: Instant) -> Vec<String> {
        let mut held = Vec::new();
        for (waiter, state) in &mut self.waiters {
            state.expire_turns(now);
            if !state.hold_reported && !state.pending.is_empty() && state.turns.len() >= BUDGET {
                state.hold_reported = true;
                held.push(waiter.clone());
            }
        }
        held
    }

    /// Takes the `BATCH` longest-waiting notices of `waiter`, ordered by their event time.
    ///
    /// The caller revalidates them and reports the outcome with [`Self::delivered`],
    /// [`Self::failed`] or [`Self::deferred`]; notices not reported back are gone. When all of
    /// them are stale, `deferred` with an empty list releases them.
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
        state.hold_reported = false;
        state.expire_turns(now);
        state.turns.push_back(now);
        for notice in notices {
            if notice.kind == Kind::Permission {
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
        state.failures += 1;
        if state.failures >= MAX_ATTEMPTS {
            state.failures = 0;
            state.taken.clear();
            return true;
        }
        state.restore(notices);
        false
    }

    /// Puts back the taken notices that are held for a later attempt, because a turn of their
    /// target is still to come or to be told first. The other taken notices stay taken, to be
    /// reported with [`Self::delivered`], [`Self::failed`] or [`Self::deferred`].
    pub(super) fn held(&mut self, waiter: &str, notices: Vec<Notice>) {
        if let Some(state) = self.waiters.get_mut(waiter) {
            let mut taken = std::mem::take(&mut state.taken);
            state.put_back(&mut taken, notices);
            state.taken = taken;
        }
    }

    /// Notes that a wait cycle holds the taken notice of `waiter` about `target` back at `now`.
    ///
    /// Returns since when the cycle holds that notice and whether the hold starts now; `None`
    /// when no such notice is taken. A newer notice about the target starts a new hold.
    pub(super) fn hold(
        &mut self,
        waiter: &str,
        target: &str,
        now: Instant,
    ) -> Option<(Instant, bool)> {
        let entry = self.taken_entry(waiter, target)?;
        let started = entry.held.is_none();
        Some((*entry.held.get_or_insert(now), started))
    }

    /// Notes that no wait cycle holds the taken notice of `waiter` about `target` any more.
    pub(super) fn release_hold(&mut self, waiter: &str, target: &str) {
        if let Some(entry) = self.taken_entry(waiter, target) {
            entry.held = None;
        }
    }

    /// Notes whether the taken notice of `waiter` about `target` is kept because the target
    /// still waits on another Agent.
    ///
    /// Returns whether that starts now, for the caller to log it once; `false` when no such
    /// notice is taken. A newer notice about the target starts anew.
    pub(super) fn awaiting(&mut self, waiter: &str, target: &str, awaits: bool) -> bool {
        let Some(entry) = self.taken_entry(waiter, target) else {
            return false;
        };
        let started = awaits && !entry.awaiting;
        entry.awaiting = awaits;
        started
    }

    /// Notes at `now` whether the target of the taken notice of `waiter` about `target` is
    /// `unsettled`: registered only on Agents at rest, with no notice on its way to it.
    ///
    /// Returns since when it has been without a break; `None` when it is not, or when no such
    /// notice is taken. A newer notice about the target starts anew.
    pub(super) fn unsettled(
        &mut self,
        waiter: &str,
        target: &str,
        unsettled: bool,
        now: Instant,
    ) -> Option<Instant> {
        let entry = self.taken_entry(waiter, target)?;
        if !unsettled {
            entry.unsettled = None;
        }
        unsettled.then(|| *entry.unsettled.get_or_insert(now))
    }

    /// The target of a notice that waits to be delivered to `waiter`, if any: the waiter is
    /// going to be woken about it.
    pub(super) fn pending_target(&self, waiter: &str) -> Option<&str> {
        let entry = self.waiters.get(waiter)?.pending.first()?;
        Some(&entry.notice.target)
    }

    /// Whether a `kind` notice about `target` still waits to be delivered to some waiter.
    pub(super) fn tells(&self, target: &str, kind: Kind) -> bool {
        self.waiters.values().any(|state| {
            state
                .pending
                .iter()
                .chain(&state.taken)
                .any(|entry| entry.notice.kind == kind && entry.notice.target == target)
        })
    }

    fn taken_entry(&mut self, waiter: &str, target: &str) -> Option<&mut Entry> {
        self.waiters
            .get_mut(waiter)?
            .taken
            .iter_mut()
            .find(|entry| entry.notice.target == target)
    }

    /// Puts back the notices of a delivery that has to wait because the waiter is busy. Like
    /// [`Self::failed`], but it does not count as a failure.
    pub(super) fn deferred(&mut self, waiter: &str, notices: Vec<Notice>) {
        if let Some(state) = self.waiters.get_mut(waiter) {
            state.restore(notices);
        }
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

    /// Notes that the waiter itself read a terminal state of `target`: its pending notice is
    /// dropped.
    pub(super) fn observed_terminal(&mut self, waiter: &str, target: &str) {
        let Some(state) = self.waiters.get_mut(waiter) else {
            return;
        };
        if let Some(index) = state.position(target) {
            state.pending.swap_remove(index);
        }
        state.known_permissions.remove(target);
    }

    /// Notes that the waiter itself read that `target` waits for the approval of time `at`:
    /// the notice of that approval, pending or offered later, is not delivered.
    pub(super) fn observed_permission(&mut self, waiter: &str, target: &str, at: &str) {
        let state = self.waiter(waiter);
        state
            .known_permissions
            .insert(target.to_owned(), at.to_owned());
        if let Some(index) = state.position(target)
            && state.knows(&state.pending[index].notice)
        {
            state.pending.swap_remove(index);
        }
    }

    /// The waiters the inbox keeps state for.
    pub(super) fn waiters(&self) -> impl Iterator<Item = &str> {
        self.waiters.keys().map(String::as_str)
    }

    /// Discards everything about a waiter that is archived or gone.
    pub(super) fn forget(&mut self, waiter: &str) {
        self.waiters.remove(waiter);
    }
}

#[cfg(test)]
mod tests;
