//! Retry pacing shared by the Hub's publication loops.

use std::time::Duration;

use super::{MAX_BACKOFF, RETRY};

/// A doubling retry delay that starts at [`RETRY`], is capped at [`MAX_BACKOFF`], and starts over
/// after a success.
#[derive(Debug)]
pub(super) struct Backoff {
    next: Duration,
}

impl Backoff {
    /// Start at the shortest delay.
    pub(super) const fn new() -> Self {
        Self { next: RETRY }
    }

    /// Return the pause before retrying a failed attempt, and double the one after it.
    pub(super) fn fail(&mut self) -> Duration {
        let pause = self.next;
        self.next = self.next.saturating_mul(2).min(MAX_BACKOFF);
        pause
    }

    /// Start over at the shortest delay after a success.
    pub(super) const fn reset(&mut self) {
        self.next = RETRY;
    }

    /// Return the pause before retrying when `retry` is set, or `None` once the attempt settled,
    /// so the loop waits for the next change.
    pub(super) fn after(&mut self, retry: bool) -> Option<Duration> {
        if retry {
            Some(self.fail())
        } else {
            self.reset();
            None
        }
    }
}

/// Sleep for `pause`, or never finish when there is none.
pub(super) async fn pause(pause: Option<Duration>) {
    match pause {
        Some(pause) => tokio::time::sleep(pause).await,
        None => std::future::pending().await,
    }
}

#[cfg(test)]
mod tests;
