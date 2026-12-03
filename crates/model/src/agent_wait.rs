//! Port through which Agent reads report what a waiting Agent has already seen of the Agents it
//! waits on, so that it is not notified of the same state again.

use std::fmt::Debug;

/// What a waiting Agent read about a target Agent that is not running a turn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Observed {
    /// The target's turn ended: finished, failed, stopped or archived.
    Terminal,
    /// The target waits for an approval.
    Permission {
        /// The target record's attention timestamp, in the form the permission notice carries.
        at: String,
    },
}

/// Receives the target states a waiting Agent read itself.
pub trait WaitObserver: Debug + Send + Sync {
    /// Note that `waiter` read `seen` about Agent `target`.
    ///
    /// # Arguments
    ///
    /// * `waiter` - The reading Agent
    /// * `target` - The Agent it read
    /// * `seen` - What the read returned
    fn observed(&self, waiter: &str, target: &str, seen: Observed);
}
