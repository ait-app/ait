//! Follow one submitted prompt through the Host's inbox to the native turn that runs it.
//!
//! The Host also opens turns Ait did not ask for, for example to deliver the result of a
//! background subagent. A prompt submitted while such a turn runs waits in the inbox, so the
//! next `turn/end` is not necessarily the prompt's own.
use provider_core::ports::agent_session::AgentSessionError;
use provider_native::acp_config::text;
use serde_json::Value;

/// How a prompt ends when the Host removes it from the inbox without running it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Withdrawal {
    Cancelled,
    Failed,
}

/// Inbox position of a waiting prompt.
#[derive(Debug)]
struct Place {
    item: String,
    target: String,
    index: u64,
}

#[derive(Debug)]
pub(super) struct Input {
    request: String,
    place: Option<Place>,
    /// The current native turn took this prompt from the inbox.
    claimed: bool,
    /// The current native turn took some other input from the inbox.
    foreign: bool,
    withdrawal: Withdrawal,
}

impl Input {
    /// Follow the prompt submitted with this native request id.
    pub(super) fn new(request: &str) -> Self {
        Self {
            request: request.to_owned(),
            place: None,
            claimed: false,
            foreign: false,
            withdrawal: Withdrawal::Cancelled,
        }
    }

    /// Start observing a new native turn.
    pub(super) fn turn_started(&mut self) {
        self.claimed = false;
        self.foreign = false;
    }

    /// Record a `user/message`, which proves the current turn runs this prompt when it matches.
    pub(super) fn admitted(&mut self, data: &Value) {
        if data["source"]["rpcId"] == self.request.as_str() {
            self.claimed = true;
            self.place = None;
        }
    }

    /// Apply one `agent/inbox/spliced` event. Returns whether it took this prompt out of the inbox.
    ///
    /// # Errors
    /// Returns `Failed` for a malformed splice.
    pub(super) fn spliced(&mut self, data: &Value) -> Result<bool, AgentSessionError> {
        let target = text(data, "target")?;
        let start = data["start"].as_u64().ok_or(AgentSessionError::Failed)?;
        let removed = data
            .get("removedCount")
            .map_or(Some(0), Value::as_u64)
            .ok_or(AgentSessionError::Failed)?;
        let inserted = data["inserted"]
            .as_array()
            .ok_or(AgentSessionError::Failed)?;
        let mut taken = false;
        if let Some(place) = self.place.as_mut().filter(|place| place.target == target)
            && place.index >= start
        {
            if place.index - start < removed {
                taken = true;
            } else {
                let count = u64::try_from(inserted.len()).map_err(|_| AgentSessionError::Failed)?;
                place.index = (place.index - removed)
                    .checked_add(count)
                    .ok_or(AgentSessionError::Failed)?;
            }
        }
        if taken {
            self.place = None;
            self.claimed = true;
        } else if removed > 0 {
            self.foreign = true;
        }
        for (index, item) in (start..).zip(inserted) {
            if item["source"]["rpcId"] == self.request.as_str() {
                self.place = Some(Place {
                    item: text(item, "id")?.to_owned(),
                    target: target.to_owned(),
                    index,
                });
                taken = false;
            }
        }
        Ok(taken)
    }

    /// Whether the native turn that is ending ran other input than this prompt.
    ///
    /// Without any inbox evidence the turn counts as the prompt's own.
    pub(super) fn is_foreign_turn(&self) -> bool {
        !self.claimed && (self.foreign || self.place.is_some())
    }

    /// Give up on a waiting prompt with this result. Returns the inbox item to remove, or
    /// `None` when the prompt is not waiting.
    pub(super) fn withdraw(&mut self, withdrawal: Withdrawal) -> Option<&str> {
        let place = self.place.as_ref()?;
        self.withdrawal = withdrawal;
        Some(&place.item)
    }

    /// Result to report once the prompt left the inbox without running.
    pub(super) fn withdrawal(&self) -> Withdrawal {
        self.withdrawal
    }
}

#[cfg(test)]
mod tests;
