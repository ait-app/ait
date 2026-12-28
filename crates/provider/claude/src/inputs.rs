//! Host correlation IDs are independent of the UUID required by the Claude SDK.

use provider_core::ports::agent_session::AgentSessionError;
use provider_core::protocol::timeline::NativeItem;
use serde_json::Value;
use std::collections::{BTreeMap, VecDeque};
use uuid::Uuid;

#[derive(Debug, Default)]
pub(super) struct Inputs {
    mappings: BTreeMap<String, String>,
    order: VecDeque<String>,
}

impl Inputs {
    pub(super) fn restore(saved: Option<&Value>) -> Result<Self, AgentSessionError> {
        let Some(saved) = saved else {
            return Ok(Self::default());
        };
        let entries: BTreeMap<String, String> =
            serde_json::from_value(saved.clone()).map_err(|_| AgentSessionError::Failed)?;
        let inputs = Self {
            order: entries.keys().cloned().collect(),
            mappings: entries,
        };
        inputs.validate()?;
        Ok(inputs)
    }

    fn validate(&self) -> Result<(), AgentSessionError> {
        if self.mappings.len() > 512
            || self.mappings.iter().any(|(native, host)| {
                Uuid::parse_str(native).is_err()
                    || host.is_empty()
                    || host.len() > 128
                    || host.chars().any(char::is_control)
            })
        {
            return Err(AgentSessionError::Rejected);
        }
        Ok(())
    }

    pub(super) fn admit(&mut self, client: Option<&str>) -> Result<String, AgentSessionError> {
        let id = client
            .and_then(|id| Uuid::parse_str(id).ok())
            .unwrap_or_else(Uuid::new_v4)
            .to_string();
        if let Some(client) = client.filter(|client| *client != id) {
            if client.is_empty() || client.len() > 128 || client.chars().any(char::is_control) {
                return Err(AgentSessionError::Rejected);
            }
            if self.mappings.len() >= 512
                && let Some(oldest) = self.order.pop_front()
            {
                self.mappings.remove(&oldest);
            }
            self.mappings.insert(id.clone(), client.to_owned());
            self.order.push_back(id.clone());
        }
        Ok(id)
    }

    /// Protect recently replayed IDs when a legacy map has no insertion order.
    pub(super) fn recent(&mut self, record: &Value) {
        let id = if record["type"] == "user" {
            record["uuid"].as_str()
        } else {
            super::synthetic::queued_user_prompt(record).map(|(id, _)| id)
        };
        if let Some(id) = id
            && self.mappings.contains_key(id)
        {
            self.order.retain(|key| key != id);
            self.order.push_back(id.to_owned());
        }
    }

    pub(super) fn saved(&self) -> Option<Value> {
        (!self.mappings.is_empty()).then(|| serde_json::json!(self.mappings))
    }

    pub(super) fn decorate(&self, item: &mut NativeItem) {
        if item.item["type"] != "user_message" {
            return;
        }
        if let Some(id) = item.item["messageId"].as_str() {
            item.item["clientMessageId"] =
                serde_json::json!(self.mappings.get(id).map_or(id, String::as_str));
        }
    }
}

#[cfg(test)]
mod tests;
