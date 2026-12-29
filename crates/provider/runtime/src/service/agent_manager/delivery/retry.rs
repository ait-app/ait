//! Bounded retry of queued input whose native session could not be started.
//!
//! A queued input is dispatched in two steps: the Agent's session is started, then the input is
//! claimed and written to it. A failure of the first step has written nothing, so the input can
//! stay queued and be tried again; a failure of the second may have reached the provider and is
//! never replayed. This ledger counts the attempts of the first step and spaces them out.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tokio::time::Instant;

use super::AgentManagerError;
use crate::storage::timeline::inbox::QueuedInputRetry;

/// Attempts to start the session for one queued input before the failure is final.
const MAX_ATTEMPTS: u32 = 5;
/// Wait after the first failed attempt; every later failure doubles it, so the attempts of one
/// input span 30 seconds of waiting.
const FIRST_DELAY: Duration = Duration::from_secs(2);

/// Whether `error`, returned while starting the session for a queued input, may pass on its own.
///
/// Only failures of the start itself qualify: the provider is not available right now, the
/// adapter could not start or resume the session in time (start-up timeout, transport not
/// ready), the provider reads no login (a desktop keyring may still be locked after boot), or
/// every session slot is taken. A request the provider or the host refuses for what
/// it is (unknown Agent, no resumable session, rejected configuration, unsupported confinement)
/// fails the same way on every attempt, and storage failures keep their existing handling.
pub(super) const fn transient(error: &AgentManagerError) -> bool {
    match error {
        AgentManagerError::ProviderUnavailable(_)
        | AgentManagerError::Session
        | AgentManagerError::SignInRequired
        | AgentManagerError::Busy => true,
        AgentManagerError::InvalidRequest
        | AgentManagerError::NotFound(_)
        | AgentManagerError::AlreadyExists(_)
        | AgentManagerError::MissingPersistence(_)
        | AgentManagerError::History(_)
        | AgentManagerError::SessionRejected
        | AgentManagerError::Registry
        | AgentManagerError::PresetPending
        | AgentManagerError::CommandCatalogChanged
        | AgentManagerError::ConfinementUnsupported(_) => false,
    }
}

/// Failed start attempts of the input at the head of one Agent's queue.
#[derive(Debug)]
struct Attempts {
    /// The queued input the attempts belong to.
    message: String,
    failed: u32,
    /// When the next attempt may run.
    next: Instant,
}

/// Start attempts per Agent, shared by every lane so that a reclaimed lane keeps the count.
#[derive(Debug, Clone, Default)]
pub(crate) struct StartRetries(Arc<Mutex<BTreeMap<String, Attempts>>>);

impl StartRetries {
    fn lock(&self) -> MutexGuard<'_, BTreeMap<String, Attempts>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether the queued input `message` of `agent` still waits for its next attempt at `now`.
    pub(super) fn waiting(&self, agent: &str, message: &str, now: Instant) -> bool {
        self.lock()
            .get(agent)
            .is_some_and(|attempts| attempts.message == message && now < attempts.next)
    }

    /// Record a failed attempt to start the session for the queued input `message` of `agent`.
    ///
    /// # Returns
    ///
    /// The number of failed attempts and the wait before the next one, or `None` when the
    /// attempts are used up; the count is then forgotten.
    pub(super) fn failed(
        &self,
        agent: &str,
        message: &str,
        now: Instant,
    ) -> Option<(u32, Duration)> {
        let mut retries = self.lock();
        let failed = retries
            .get(agent)
            .filter(|attempts| attempts.message == message)
            .map_or(0, |attempts| attempts.failed)
            + 1;
        if failed >= MAX_ATTEMPTS {
            retries.remove(agent);
            return None;
        }
        let delay = FIRST_DELAY.saturating_mul(1 << (failed - 1));
        retries.insert(
            agent.to_owned(),
            Attempts {
                message: message.to_owned(),
                failed,
                next: now + delay,
            },
        );
        Some((failed, delay))
    }

    /// Return retry progress when `message` is waiting after a transient session-start failure.
    pub(crate) fn state(&self, agent: &str, message: &str) -> Option<QueuedInputRetry> {
        self.lock()
            .get(agent)
            .filter(|attempts| attempts.message == message)
            .map(|attempts| QueuedInputRetry {
                attempt: attempts.failed,
                max_attempts: MAX_ATTEMPTS,
            })
    }

    /// Forget the attempts of `agent` only when they belong to `message`.
    pub(crate) fn clear_if_message(&self, agent: &str, message: &str) {
        let mut retries = self.lock();
        if retries
            .get(agent)
            .is_some_and(|attempts| attempts.message == message)
        {
            retries.remove(agent);
        }
    }

    /// Forget the attempts of `agent`: its session started, or its queue head was settled.
    pub(super) fn clear(&self, agent: &str) {
        self.lock().remove(agent);
    }
}

#[cfg(test)]
mod tests;
