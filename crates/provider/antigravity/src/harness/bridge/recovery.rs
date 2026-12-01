//! Restore only the owned root's metadata into the same live execution mapper.

use provider_core::ports::agent_session::AgentTurnEvent;

use super::Actor;
use crate::harness::history;

impl Actor {
    /// A historical read never restores control capability or declares a live phase.
    pub(super) async fn restore_history(&mut self) {
        let Some((program, home)) = self.history_source.clone() else {
            return;
        };
        let root = self.client.root.clone();
        let restored = tokio::task::spawn_blocking(move || {
            history::Reader::open(&program, &home, &root, &[])?.read(&root)
        })
        .await;
        let Ok(Ok(snapshot)) = restored else {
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
}
