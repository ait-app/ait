//! Restore only the owned root's metadata into the same live execution mapper.

use provider_core::ports::agent_session::AgentTurnEvent;

use super::Actor;
use crate::harness::history;

impl Actor {
    /// Load historical metadata off the async reactor so startup fetches can run concurrently.
    pub(super) async fn load_history(&self) -> Option<history::Snapshot> {
        let (program, home) = self.history_source.clone()?;
        let root = self.client.root.clone();
        let restored = tokio::task::spawn_blocking(move || {
            history::Reader::open(&program, &home, &root, &[])?.read(&root)
        })
        .await;
        restored.ok()?.ok()
    }

    /// Apply a loaded historical snapshot into the live execution mapper as unknown state.
    pub(super) async fn apply_history(&mut self, snapshot: Option<history::Snapshot>) {
        let Some(snapshot) = snapshot else {
            return;
        };
        // One mapper owns both historical and live event keys. Publishing both independent
        // projections could commit different payloads under the same immutable timeline key.
        let observed = self.orchestration.update(&snapshot.update);
        if let Some(value) = self.orchestration.unknown().or(observed)
            && super::relevant(&value, &self.runtime)
        {
            self.publish_runtime(value).await;
        }
        for entry in self.orchestration.handoffs() {
            let _ = self.events.send(AgentTurnEvent::Timeline(entry)).await;
        }
    }

    /// A historical read never restores control capability or declares a live phase.
    pub(super) async fn restore_history(&mut self) {
        let snapshot = self.load_history().await;
        self.apply_history(snapshot).await;
    }
}
