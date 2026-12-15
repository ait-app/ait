//! Live guest connections and the resources each visiting account created.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::Arc;

use model::share::VisitorGrant as Grant;
use tokio_util::sync::CancellationToken;

use super::Shares;

/// A grant that lost authorization, with the terminals its guests created.
#[derive(Debug)]
pub(super) struct Revoked {
    pub(super) grant: Grant,
    pub(super) terminals: Vec<String>,
}

#[derive(Debug)]
struct Live {
    grant: Grant,
    cancel: CancellationToken,
    timeline_visit: Option<serde_json::Value>,
}

/// Bounded, memory-only device picker entries. Separate from live timeline reads.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DeviceVisit {
    #[serde(flatten)]
    grant: Grant,
    device_id: uuid::Uuid,
    device_name: Option<String>,
    display_name: Option<String>,
    last_seen_at: chrono::DateTime<chrono::Utc>,
}

/// Registry of live guest connections and the grants seen since the daemon started.
#[derive(Debug, Default)]
pub(super) struct Guests {
    /// Last verified admissions, newest first. Never used for authorization.
    pub(super) recent_devices: VecDeque<DeviceVisit>,
    next: u64,
    live: BTreeMap<u64, Live>,
    grants: BTreeMap<Grant, BTreeSet<String>>,
}

impl Guests {
    fn register(&mut self, grant: Grant) -> (u64, CancellationToken) {
        self.next = self.next.wrapping_add(1);
        let cancel = CancellationToken::new();
        self.live.insert(
            self.next,
            Live {
                grant,
                cancel: cancel.clone(),
                timeline_visit: None,
            },
        );
        self.grants.entry(grant).or_default();
        (self.next, cancel)
    }

    pub(super) fn unregister(&mut self, id: u64) {
        self.live.remove(&id);
    }

    /// The owner's snapshot of connections that successfully read a shared Agent.
    pub(super) fn timeline_visits(&self) -> Vec<&serde_json::Value> {
        self.live
            .values()
            .rev()
            .filter(|live| !live.cancel.is_cancelled())
            .filter_map(|live| live.timeline_visit.as_ref())
            .take(64)
            .collect()
    }

    /// Remember `terminal_id` for `grant`; false when the grant was already revoked.
    pub(super) fn record_terminal(&mut self, grant: Grant, terminal_id: String) -> bool {
        let Some(terminals) = self.grants.get_mut(&grant) else {
            return false;
        };
        terminals.insert(terminal_id);
        true
    }

    /// Snapshot all recorded terminal IDs for a later live-process check.
    pub(super) fn terminal_ids(&self) -> Vec<String> {
        self.grants
            .values()
            .flat_map(|ids| ids.iter().cloned())
            .collect()
    }

    /// Remove confirmed exited terminals without evicting newer or long-lived ones.
    pub(super) fn forget_terminals(&mut self, stale: &[String]) {
        let stale = stale.iter().map(String::as_str).collect::<BTreeSet<_>>();
        for terminals in self.grants.values_mut() {
            terminals.retain(|id| !stale.contains(id.as_str()));
        }
    }

    /// Remember `grant` without a live connection, after a restart found Agents its guest
    /// created. Returns false when the registry is full.
    pub(super) fn restore(&mut self, grant: Grant, limit: usize) -> bool {
        if self.grants.len() >= limit && !self.grants.contains_key(&grant) {
            return false;
        }
        self.grants.entry(grant).or_default();
        true
    }

    /// Grants seen since the daemon started, or restored at start, and not revoked since.
    pub(super) fn grants(&self) -> impl Iterator<Item = Grant> + '_ {
        self.grants.keys().copied()
    }

    /// Whether a guest of `grant` created terminal `terminal_id`.
    pub(super) fn owns_terminal(&self, grant: Grant, terminal_id: &str) -> bool {
        self.grants
            .get(&grant)
            .is_some_and(|terminals| terminals.contains(terminal_id))
    }

    /// Re-evaluate changed permissions on reconnect, keeping the grant and its resources.
    pub(super) fn disconnect(&self, affected: impl Fn(Grant) -> bool) {
        for live in self.live.values().filter(|live| affected(live.grant)) {
            live.cancel.cancel();
        }
    }

    /// End every connection of each grant for which `stale` holds and forget the grant.
    pub(super) fn revoke(&mut self, stale: impl Fn(&Grant) -> bool) -> Vec<Revoked> {
        self.recent_devices.retain(|visit| !stale(&visit.grant));
        let revoked: Vec<Grant> = self.grants.keys().copied().filter(&stale).collect();
        for live in self.live.values().filter(|live| stale(&live.grant)) {
            live.cancel.cancel();
        }
        revoked
            .into_iter()
            .map(|grant| Revoked {
                grant,
                terminals: self
                    .grants
                    .remove(&grant)
                    .map(|terminals| terminals.into_iter().collect())
                    .unwrap_or_default(),
            })
            .collect()
    }

    #[cfg(test)]
    pub(super) fn live(&self) -> usize {
        self.live.len()
    }
}

/// Admission of one guest connection; dropping it unregisters the connection.
#[derive(Debug)]
pub(crate) struct Registration {
    shares: Arc<Shares>,
    /// Local grant captured under the admission lock together with the rules.
    pub(crate) permission: model::share::Permission,
    /// Policy snapshot taken under the same lock as admission and disconnect.
    pub(crate) policies: Arc<authz::Policies>,
    id: u64,
    grant: Grant,
    cancel: CancellationToken,
}

impl Registration {
    pub(super) fn new(
        shares: &Arc<Shares>,
        book: &mut super::Book,
        grant: Grant,
        permission: model::share::Permission,
    ) -> Self {
        let (id, cancel) = book.guests.register(grant);
        Self {
            shares: shares.clone(),
            permission,
            policies: book.policies.clone(),
            id,
            grant,
            cancel,
        }
    }

    /// Cancelled when the share stops admitting this connection.
    pub(crate) fn cancellation(&self) -> &CancellationToken {
        &self.cancel
    }

    /// Remember the verified installation in `author` after successful admission.
    pub(crate) fn note_device(&self, author: &model::share::GuestAuthor) {
        let Some(device_id) = author.device_id else {
            return;
        };
        let mut book = super::lock(&self.shares.book);
        if self.cancel.is_cancelled() {
            return;
        }
        let devices = &mut book.guests.recent_devices;
        devices.retain(|visit| visit.grant != self.grant || visit.device_id != device_id);
        devices.truncate(63);
        devices.push_front(DeviceVisit {
            grant: self.grant,
            device_id,
            device_name: author.device_name.clone(),
            display_name: author.display_name.clone(),
            last_seen_at: chrono::Utc::now(),
        });
    }

    /// Record the first successful read for this connection using Host-authenticated
    /// attribution. A connected client is not necessarily still looking at the Agent.
    pub(crate) fn note_timeline_opened(&self, author: &model::share::GuestAuthor) {
        let mut book = super::lock(&self.shares.book);
        if let Some(live) = book.guests.live.get_mut(&self.id) {
            live.timeline_visit.get_or_insert_with(|| {
                serde_json::json!({
                    "openedAt": chrono::Utc::now().to_rfc3339(),
                    "shareId": self.grant.share_id,
                    "userId": self.grant.user_id,
                    "displayName": author.display_name,
                    "deviceName": author.device_name,
                    "deviceId": author.device_id,
                })
            });
        }
    }

    /// Remember a terminal this guest created so revocation can end it.
    /// Returns false when the grant was revoked meanwhile; the caller must end the terminal.
    #[cfg(test)]
    pub(crate) fn record_terminal(&self, terminal_id: String) -> bool {
        self.shares.record_terminal(self.grant, terminal_id)
    }

    /// Whether this visitor created terminal `terminal_id` through this share, on any of
    /// its connections. Only such terminals take the visitor's input.
    pub(crate) fn owns_terminal(&self, terminal_id: &str) -> bool {
        self.shares.owns_terminal(self.grant, terminal_id)
    }

    /// The share and account this connection was admitted for.
    pub(crate) fn grant(&self) -> Grant {
        self.grant
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        self.shares.unregister(self.id);
    }
}
