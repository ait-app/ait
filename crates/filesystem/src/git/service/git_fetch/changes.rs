//! Checkout changes that the Workspace runtime cache notices between background fetches.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde_json::Value;
use tokio::sync::Notify;

/// Changed checkouts, coalesced per directory until the status publisher takes them.
///
/// The Workspace runtime cache reports here; reporting only records the directory and the
/// pull request payload, so cache workers never wait on the Git read that follows.
#[derive(Debug, Clone, Default)]
pub struct CheckoutChanges(Arc<Pending>);

#[derive(Debug, Default)]
struct Pending {
    /// The newest pull request payload of each reported directory, or None when only local
    /// Git facts changed.
    changes: Mutex<BTreeMap<String, Option<Value>>>,
    reported: Notify,
}

impl CheckoutChanges {
    /// Report that the local Git facts of `cwd` changed, keeping a pull request already pending.
    pub(crate) fn local(&self, cwd: &str) {
        self.record(cwd, None);
    }

    /// Report the pull request now current for `cwd`, replacing a pending one. `payload` is
    /// published as the `prStatus` of the checkout status event, so the reporter encodes it.
    pub(crate) fn pull_request(&self, cwd: &str, payload: Value) {
        self.record(cwd, Some(payload));
    }

    fn record(&self, cwd: &str, read: Option<Value>) {
        let mut changes = self
            .0
            .changes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        match read {
            Some(read) => {
                changes.insert(cwd.to_owned(), Some(read));
            }
            None if changes.contains_key(cwd) => {}
            None => {
                changes.insert(cwd.to_owned(), None);
            }
        }
        drop(changes);
        self.0.reported.notify_one();
    }

    /// Take every pending report without waiting.
    pub(crate) fn drain(&self) -> BTreeMap<String, Option<Value>> {
        std::mem::take(
            &mut *self
                .0
                .changes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        )
    }

    /// Wait for at least one report, then take every pending one. Dropping the future before it
    /// completes takes nothing.
    pub(super) async fn take(&self) -> BTreeMap<String, Option<Value>> {
        loop {
            let taken = self.drain();
            if !taken.is_empty() {
                return taken;
            }
            self.0.reported.notified().await;
        }
    }
}

#[cfg(test)]
mod tests;
