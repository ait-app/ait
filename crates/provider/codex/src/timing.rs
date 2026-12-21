//! Codex content counters and timestamps belong to an item, not the entire tool loop.

use provider_core::ports::usage_ledger::Generation;
use provider_native::usage::timing::generation;
use serde_json::Value;

/// One foreground item at a time. No text or history is retained.
#[derive(Debug, Default)]
pub(super) struct ContentTiming {
    turn: String,
    item: String,
    first: u64,
    last: u64,
    completed: Option<Generation>,
}

impl ContentTiming {
    /// Observe a live `message` of `method` on the active foreground `turn`.
    pub(super) fn observe(&mut self, turn: &str, method: &str, message: &Value) {
        let params = &message["params"];
        match method {
            "item/agentMessage/delta" => {
                let Some(id) = params["itemId"]
                    .as_str()
                    .filter(|s| !s.is_empty() && s.len() <= 512)
                else {
                    return;
                };
                let Some(time) = message["emittedAtMs"].as_u64() else {
                    return;
                };
                if params["delta"].as_str().is_none_or(str::is_empty) {
                    return;
                }
                if self.turn != turn || self.item != id {
                    turn.clone_into(&mut self.turn);
                    id.clone_into(&mut self.item);
                    self.first = time;
                    self.completed = None;
                }
                self.last = time;
            }
            "item/completed"
                if params["item"]["type"] == "agentMessage"
                    && self.turn == turn
                    && params["item"]["id"] == self.item
                    && !self.item.is_empty() =>
            {
                self.completed = params["contentTokenCount"].as_u64().and_then(|tokens| {
                    generation(tokens, self.last.checked_sub(self.first)?, true)
                });
                self.item.clear();
            }
            _ => {}
        }
    }

    /// Consume the completed message once, only for the matching `turn`.
    pub(super) fn take(&mut self, turn: Option<&str>) -> Option<Generation> {
        let previous = std::mem::take(self);
        previous
            .completed
            .filter(|_| turn == Some(previous.turn.as_str()))
    }
}

#[cfg(test)]
mod tests;
