//! Host event projection and notification preparation, without device tokens or foreground policy.

use domain::session::protocol::SessionEventKind;
use serde_json::{Value, json};
use uuid::Uuid;

use super::sources::Sources;

/// Committed Timeline append or replacement marker; carries no history content.
const TIMELINE: &str = "agent.timeline.update";

#[derive(Debug)]
pub(super) struct Event {
    pub(super) method: String,
    pub(super) params: Value,
    /// Who the center is told caused the event, when this Host knows and the center asks.
    pub(super) actor: Option<Actor>,
}

/// Who caused an event, as `hub.events.publish` names them. The center labels the event only
/// if it can vouch for the claim: the owner, or a visitor a share of this Host admits.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Actor {
    user: Uuid,
    group: Option<Uuid>,
}

impl Actor {
    /// Read the `sender` the API layer recorded for an input.
    ///
    /// # Arguments
    ///
    /// * `sender` - A recorded sender: the Host owner, or a visitor with the group they came by
    /// * `account` - The account that owns this Host, which the center names in its welcome
    ///
    /// # Returns
    ///
    /// The owner as `account`, a visitor by their own ID, and `None` for any other sender.
    pub(super) fn of(sender: &Value, account: Uuid) -> Option<Self> {
        let id = |key: &str| sender[key].as_str().and_then(|id| Uuid::parse_str(id).ok());
        match sender["kind"].as_str()? {
            "owner" => Some(Self {
                user: account,
                group: None,
            }),
            "guest" => Some(Self {
                user: id("userId")?,
                group: id("groupId"),
            }),
            _ => None,
        }
    }
}

impl Event {
    /// Project a committed session event, returning it with its encoded `params` length.
    pub(super) fn project(method: &str, params: &Value) -> Option<(Self, usize)> {
        let (method, params) = match method {
            "agent.create.update" | "workspace.create.update" => (
                "creation.update",
                json!({
                    "kind": params["kind"],
                    "idempotencyKey": params["idempotencyKey"],
                    "revision": params["revision"],
                    "phase": params["phase"],
                    "agentId": params["agentId"],
                    "workspaceId": params["workspaceId"],
                    "outcomeUnknown": params["outcomeUnknown"],
                    "error": params["error"]
                }),
            ),
            // Publish committed markers; clients fetch actual history from its Host.
            "agent_stream" if params["seq"].is_u64() && params["epoch"].is_string() => (
                TIMELINE,
                json!({"agentId":params["agentId"],"epoch":params["epoch"],"seq":params["seq"]}),
            ),
            "agent.timeline.replacement" => (
                TIMELINE,
                json!({"agentId":params["agentId"],"epoch":params["epoch"],"reset":true}),
            ),
            "agent_attention_required"
            | "terminal_attention_required"
            | "agent_permission_request"
            | "agent_permission_resolved"
            | "creation.update"
            | "workspace_setup_status"
            | "status.server_info" => (method, params.clone()),
            _ => return None,
        };
        if !params.is_object() {
            return None;
        }
        let size = serde_json::to_vec(&params).ok()?.len();
        if size > 64 * 1024 {
            return None;
        }
        Some((
            Self {
                method: method.to_owned(),
                params,
                actor: None,
            },
            size,
        ))
    }

    pub(super) fn publication(
        &self,
        sources: &Sources,
        server: &str,
        native: bool,
    ) -> anyhow::Result<Value> {
        let resource = self.params["agentId"]
            .as_str()
            .or_else(|| self.params["terminalId"].as_str());
        let mut publication =
            json!({"eventId":Uuid::new_v4(),"method":self.method,"params":self.params});
        if let Some(resource) = resource {
            publication["resourceId"] = json!(resource);
        }
        if let Some(actor) = self.actor {
            publication["userId"] = json!(actor.user);
            if let Some(group) = actor.group {
                publication["groupId"] = json!(group);
            }
        }
        if !native {
            return Ok(publication);
        }
        let kind = match self.method.as_str() {
            "agent_attention_required" => SessionEventKind::AgentAttention,
            "terminal_attention_required" => SessionEventKind::TerminalAttention,
            _ => return Ok(publication),
        };
        if let Some(notification) = metadata::push::delivery::prepare_notification(
            sources.agents.as_ref(),
            kind,
            &self.params,
            server,
        )
        .map_err(|_| anyhow::anyhow!("prepare Hub attention notification"))?
        {
            // Center injects source identifiers. Routing data excludes credentials.
            let data = json!({
                "agentId": notification.data["agentId"],
                "terminalId": notification.data["terminalId"],
                "workspaceId": notification.data["workspaceId"],
                "reason": notification.data["reason"]
            });
            publication["notification"] = json!({
                "title": truncate(&notification.title, 200),
                "body": truncate(&notification.body, 1000),
                "data": data
            });
        }
        Ok(publication)
    }

    /// Whether this is a Timeline marker, which is delivered from memory instead of the journal.
    pub(super) fn timeline(&self) -> bool {
        self.method == TIMELINE
    }

    /// Name who the event's turn is owed to, for a center that accepts it.
    ///
    /// # Arguments
    ///
    /// * `senders` - Who each Agent's turn is owed to, where the Host remembers
    /// * `account` - The account the center named in its welcome; a center that names none
    ///   predates the fields and would refuse them
    ///
    /// # Returns
    ///
    /// The event with its actor set, or cleared when there is nobody to name.
    pub(super) fn owed(
        mut self,
        senders: Option<&dyn model::hub::TurnSenders>,
        account: Option<Uuid>,
    ) -> Self {
        self.actor = account.and_then(|account| {
            let sender = senders?.turn_sender(self.turn_agent()?)?;
            Actor::of(&sender, account)
        });
        self
    }

    /// The Agent whose turn this event is owed to: its end, or a permission it asks for.
    pub(super) fn turn_agent(&self) -> Option<&str> {
        matches!(
            self.method.as_str(),
            "agent_attention_required" | "agent_permission_request"
        )
        .then(|| self.params["agentId"].as_str())
        .flatten()
    }

    pub(super) fn attention(&self) -> bool {
        matches!(
            self.method.as_str(),
            "agent_attention_required" | "terminal_attention_required"
        )
    }

    pub(super) fn current_notification(
        publication: &Value,
        sources: &Sources,
        server: &str,
    ) -> anyhow::Result<bool> {
        if !publication["notification"].is_object()
            || publication["method"] != "agent_attention_required"
        {
            return Ok(true);
        }
        metadata::push::delivery::prepare_notification(
            sources.agents.as_ref(),
            SessionEventKind::AgentAttention,
            &publication["params"],
            server,
        )
        .map(|notification| notification.is_some())
        .map_err(|_| anyhow::anyhow!("revalidate pending Hub attention notification"))
    }
}

fn truncate(value: &str, bytes: usize) -> &str {
    let mut end = value.len().min(bytes);
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    &value[..end]
}

#[cfg(test)]
mod tests;
