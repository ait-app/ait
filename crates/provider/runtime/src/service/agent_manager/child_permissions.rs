//! Approval display belongs to its verified requester; the original writer owns the reply.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use domain::agent_runtime::observation::ObservedStatus;
use domain::agent_runtime::registry::AgentRuntimeRegistry;
use domain::agent_runtime::{AgentAttentionReason, PersistedAgentRuntimeRecord};
use model::ErrorCode;
use provider_core::ports::agent_session::{AgentSessionError, AgentTurnEvent};
use provider_core::ports::controls::PermissionRequester;
use serde_json::{Value, json};
use tokio::time::Instant;

use super::{AgentManager, AgentManagerError, LiveAgent, map_registry};
use crate::support::time::now_timestamp;

const ATTRIBUTION_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Default)]
pub(super) struct Pending(BTreeMap<String, Request>);

#[derive(Debug)]
struct Request {
    value: Value,
    requester: Option<String>,
    native_id: Option<String>,
    first_seen: Instant,
    diagnostic: Option<provider_core::protocol::timeline::NativeItem>,
    diagnosed: bool,
    resolved: bool,
    resolution: Option<Value>,
}

pub(super) struct Context<'a> {
    registry: &'a dyn AgentRuntimeRegistry,
    timeline: Option<&'a crate::storage::timeline::Timeline>,
    events: &'a model::session::SessionEvents,
}

impl<'a> Context<'a> {
    pub(super) fn new(
        registry: &'a dyn AgentRuntimeRegistry,
        timeline: Option<&'a crate::storage::timeline::Timeline>,
        events: &'a model::session::SessionEvents,
    ) -> Self {
        Self {
            registry,
            timeline,
            events,
        }
    }

    /// Return whether this request is withheld from the managed session's approval view.
    pub(super) fn requested(
        &self,
        agent: &mut LiveAgent,
        value: &Value,
    ) -> Result<bool, AgentManagerError> {
        let id = value["id"]
            .as_str()
            .ok_or(AgentManagerError::SessionRejected)?;
        if is_session_request(agent, id) {
            return Ok(false);
        }
        agent
            .child_permissions
            .0
            .entry(id.to_owned())
            .or_insert_with(|| Request {
                value: value.clone(),
                requester: None,
                native_id: None,
                first_seen: Instant::now(),
                diagnostic: None,
                diagnosed: false,
                resolved: false,
                resolution: None,
            });
        self.reconcile(agent)?;
        Ok(true)
    }

    /// Resolve only a known descendant request; tombstones absorb duplicate native callbacks.
    pub(super) fn resolved(
        &self,
        agent: &mut LiveAgent,
        id: &str,
        response: &Value,
    ) -> Result<bool, AgentManagerError> {
        let Some(request) = agent.child_permissions.0.get_mut(id) else {
            return Ok(false);
        };
        if request.resolved {
            return Ok(true);
        }
        let response = request
            .resolution
            .get_or_insert_with(|| response.clone())
            .clone();
        let requester = request.requester.clone();
        if let Some(requester) = requester {
            self.finish(agent, &requester, id, &response)?;
        }
        if let Some(request) = agent.child_permissions.0.get_mut(id) {
            request.resolved = true;
            request.value = Value::Null;
            request.diagnostic = None;
            request.resolution = None;
            request.requester = None;
            request.native_id = None;
        }
        Ok(true)
    }

    pub(super) fn reconcile(&self, agent: &mut LiveAgent) -> Result<(), AgentManagerError> {
        if agent
            .child_permissions
            .0
            .values()
            .all(|request| request.resolved)
        {
            return Ok(());
        }
        let pending = agent
            .session
            .pending_permissions()
            .into_iter()
            .filter_map(|value| value["id"].as_str().map(str::to_owned))
            .collect::<BTreeSet<_>>();
        let ids = agent
            .child_permissions
            .0
            .iter()
            .filter(|(_, request)| !request.resolved)
            .map(|(id, _)| id.clone())
            .collect::<Vec<_>>();
        for id in ids {
            if let Some(response) = agent.child_permissions.0[&id].resolution.clone() {
                self.resolved(agent, &id, &response)?;
                continue;
            }
            if !pending.contains(&id) {
                self.resolved(agent, &id, &expired())?;
                continue;
            }
            let target = verified_requester(self.registry, agent, &id)?;
            let request = agent
                .child_permissions
                .0
                .get(&id)
                .expect("pending request retained");
            if let Some(previous) = &request.requester {
                if target.as_ref().is_none_or(|target| &target.id != previous) {
                    // Never move an already displayed approval to another requester.
                    self.resolved(agent, &id, &expired())?;
                }
                continue;
            }
            if let Some(target) = target {
                let value = attributed(&request.value, &agent.record.id, &target.id);
                super::controls::publish_permission(
                    self.registry,
                    self.timeline,
                    self.events,
                    &target,
                    &value,
                )?;
                let request = agent
                    .child_permissions
                    .0
                    .get_mut(&id)
                    .expect("pending request retained");
                request.native_id = target.observation.map(|source| source.native_id);
                request.requester = Some(target.id);
            } else {
                self.diagnose(agent, &id)?;
            }
        }
        Ok(())
    }

    pub(super) fn expire(&self, agent: &mut LiveAgent) -> Result<(), AgentManagerError> {
        let ids = agent
            .child_permissions
            .0
            .keys()
            .cloned()
            .collect::<Vec<_>>();
        for id in ids {
            self.resolved(agent, &id, &expired())?;
        }
        Ok(())
    }

    fn diagnose(&self, agent: &mut LiveAgent, id: &str) -> Result<(), AgentManagerError> {
        let request = agent
            .child_permissions
            .0
            .get_mut(id)
            .expect("pending request retained");
        if request.diagnosed || request.first_seen.elapsed() < ATTRIBUTION_TIMEOUT {
            return Ok(());
        }
        let entry = request.diagnostic.get_or_insert_with(|| provider_core::protocol::timeline::NativeItem {
            key: format!("host:permission-attribution:{}", uuid::Uuid::new_v4()),
            turn_id: agent.turn.clone(),
            timestamp: now_timestamp(),
            item: json!({"type":"error","message":
                "Cannot verify which native child requested approval. Approval remains blocked until its identity is verified."}),
        });
        if let Some(timeline) = self.timeline {
            timeline
                .append(
                    &agent.record.id,
                    &agent.record.provider,
                    std::slice::from_ref(entry),
                )
                .map_err(|_| AgentManagerError::Registry)?;
        }
        tracing::warn!(agent_id = %agent.record.id, "Native permission requester is unverified");
        request.diagnosed = true;
        Ok(())
    }

    fn finish(
        &self,
        agent: &LiveAgent,
        requester: &str,
        id: &str,
        response: &Value,
    ) -> Result<(), AgentManagerError> {
        let another = agent.child_permissions.0.iter().any(|(other_id, request)| {
            other_id != id
                && !request.resolved
                && request.resolution.is_none()
                && request.requester.as_deref() == Some(requester)
        });
        if !another {
            self.registry
                .update(requester, &|current| {
                    let mut next = current.clone();
                    if next.attention_reason == Some(AgentAttentionReason::Permission) {
                        next.requires_attention = false;
                        next.attention_reason = None;
                        next.attention_timestamp = None;
                    }
                    next
                })
                .map_err(map_registry)?;
        }
        let event = json!({"type":"permission_resolved","provider":agent.record.provider,
            "requestId":id,"resolution":response,"ownerAgentId":agent.record.id,
            "requestingAgentId":requester});
        if let Some(timeline) = self.timeline {
            timeline.events().publish(
                requester,
                "agent_stream",
                &json!({
                    "agentId":requester,"event":event,"timestamp":now_timestamp()
                }),
            );
        }
        self.events.publish(
            domain::session::protocol::SessionEventKind::AgentPermissionResolved,
            &json!({"agentId":requester,"requestId":id,"resolution":response,
                "ownerAgentId":agent.record.id,"requestingAgentId":requester}),
        );
        Ok(())
    }
}

pub(super) fn is_session_request(agent: &LiveAgent, id: &str) -> bool {
    !agent.child_permissions.0.contains_key(id)
        && agent.session.permission_requester(id) == PermissionRequester::Session
}

pub(super) fn session_permissions(agent: &LiveAgent) -> Vec<Value> {
    agent
        .session
        .pending_permissions()
        .into_iter()
        .filter(|request| {
            request["id"]
                .as_str()
                .is_some_and(|id| is_session_request(agent, id))
        })
        .collect()
}

fn verified_requester(
    registry: &dyn AgentRuntimeRegistry,
    agent: &LiveAgent,
    id: &str,
) -> Result<Option<PersistedAgentRuntimeRecord>, AgentManagerError> {
    let PermissionRequester::Child(native_id) = agent.session.permission_requester(id) else {
        return Ok(None);
    };
    let Some(owner) = registry.get(&agent.record.id).map_err(map_registry)? else {
        return Ok(None);
    };
    if !agent.registered
        || owner.internal
        || owner.archived_at.is_some()
        || owner.observation.is_some()
        || owner.provider != agent.record.provider
        || owner
            .persistence
            .as_ref()
            .map(|handle| (&handle.provider, &handle.session_id))
            != agent
                .record
                .persistence
                .as_ref()
                .map(|handle| (&handle.provider, &handle.session_id))
    {
        return Ok(None);
    }
    let Some(child) = locate_requester(registry, agent, id, &native_id)? else {
        return Ok(None);
    };
    if child
        .observation
        .as_ref()
        .is_none_or(|source| source.status != ObservedStatus::Running)
    {
        return Ok(None);
    }
    match super::child_controls::validate_child_ancestry(registry, &owner, child.clone()) {
        Ok(()) => Ok(Some(child)),
        Err(AgentManagerError::Registry) => Err(AgentManagerError::Registry),
        Err(_) => Ok(None),
    }
}

fn locate_requester(
    registry: &dyn AgentRuntimeRegistry,
    agent: &LiveAgent,
    id: &str,
    native_id: &str,
) -> Result<Option<PersistedAgentRuntimeRecord>, AgentManagerError> {
    let matches = |record: &PersistedAgentRuntimeRecord| {
        record.observation.as_ref().is_some_and(|source| {
            source.root_agent_id == agent.record.id && source.native_id == native_id
        })
    };
    if let Some(requester) = agent
        .child_permissions
        .0
        .get(id)
        .and_then(|request| request.requester.as_deref())
    {
        return registry
            .get(requester)
            .map(|record| record.filter(matches))
            .map_err(map_registry);
    }
    let candidates = registry.list().map_err(map_registry)?;
    let mut candidates = candidates.into_iter().filter(matches);
    let first = candidates.next();
    Ok(if candidates.next().is_some() {
        None
    } else {
        first
    })
}

fn attributed(value: &Value, owner: &str, requester: &str) -> Value {
    let mut value = value.clone();
    value["ownerAgentId"] = json!(owner);
    value["requestingAgentId"] = json!(requester);
    value
}

fn expired() -> Value {
    json!({"behavior":"deny","message":"Native approval is no longer available"})
}

impl AgentManager {
    /// Export only current child approvals from this manager's live writer for readonly forks.
    pub(crate) fn child_permission_snapshots(
        &self,
        owner: &str,
    ) -> Result<Vec<(PersistedAgentRuntimeRecord, Vec<Value>)>, ErrorCode> {
        let Some(agent) = self.live.get(owner) else {
            return Ok(Vec::new());
        };
        let children = agent
            .child_permissions
            .0
            .values()
            .filter(|request| !request.resolved && request.resolution.is_none())
            .filter_map(|request| request.requester.as_deref())
            .collect::<BTreeSet<_>>();
        children
            .into_iter()
            .filter_map(|id| match self.registry.get(id) {
                Ok(Some(record)) => {
                    let permissions = self.child_pending_permissions(&record);
                    (!permissions.is_empty()).then_some(Ok((record, permissions)))
                }
                Ok(None) => None,
                Err(_) => Some(Err(ErrorCode::AgentIo)),
            })
            .collect()
    }

    /// Verify the current observed chain before restoring an owner's shared approval projection.
    pub(crate) fn child_permission_readable(&self, record: &PersistedAgentRuntimeRecord) -> bool {
        let Some(source) = &record.observation else {
            return false;
        };
        let Ok(Some(owner)) = self.registry.get(&source.root_agent_id) else {
            return false;
        };
        !owner.internal
            && owner.archived_at.is_none()
            && owner.observation.is_none()
            && !matches!(
                owner.last_status,
                domain::agent_runtime::AgentRuntimeStatus::Closed
                    | domain::agent_runtime::AgentRuntimeStatus::Error
            )
            && source.status == ObservedStatus::Running
            && super::child_controls::validate_child_ancestry(
                self.registry.as_ref(),
                &owner,
                record.clone(),
            )
            .is_ok()
    }

    pub(super) fn child_pending_permissions(
        &self,
        record: &PersistedAgentRuntimeRecord,
    ) -> Vec<Value> {
        let Some(source) = &record.observation else {
            return Vec::new();
        };
        let Some(agent) = self.live.get(&source.root_agent_id) else {
            return Vec::new();
        };
        agent
            .session
            .pending_permissions()
            .into_iter()
            .filter_map(|value| {
                let id = value["id"].as_str()?;
                let request = agent.child_permissions.0.get(id)?;
                if request.resolved
                    || request.resolution.is_some()
                    || request.requester.as_deref() != Some(record.id.as_str())
                {
                    return None;
                }
                let target = verified_requester(self.registry.as_ref(), agent, id).ok()??;
                (target.id == record.id).then(|| attributed(&value, &agent.record.id, &record.id))
            })
            .collect()
    }

    pub(crate) async fn child_permission(
        &mut self,
        owner: &str,
        requester: &str,
        id: &str,
        response: &Value,
    ) -> Result<(), ErrorCode> {
        let agent = self.live.get_mut(owner).ok_or(ErrorCode::InvalidMessage)?;
        let target = verified_requester(self.registry.as_ref(), agent, id)
            .map_err(|_| ErrorCode::AgentIo)?
            .ok_or(ErrorCode::InvalidMessage)?;
        let request = agent
            .child_permissions
            .0
            .get(id)
            .ok_or(ErrorCode::InvalidMessage)?;
        if target.id != requester
            || request.resolved
            || request.resolution.is_some()
            || request.requester.as_deref() != Some(requester)
            || request.native_id.as_deref()
                != target
                    .observation
                    .as_ref()
                    .map(|source| source.native_id.as_str())
            || !agent
                .session
                .pending_permissions()
                .iter()
                .any(|value| value["id"] == id)
        {
            return Err(ErrorCode::InvalidMessage);
        }
        // Follow-up input or configuration would target the managed session, not this child.
        if agent
            .session
            .prepare_permission_response(id, response)
            .map_err(|_| ErrorCode::InvalidMessage)?
            .is_some()
            || agent
                .session
                .permission_config_patch(id, response)
                .map_err(|_| ErrorCode::InvalidMessage)?
                .is_some()
        {
            return Err(ErrorCode::UnsupportedCapability);
        }
        if let Err(error) = agent.session.respond_permission(id, response).await {
            if error == AgentSessionError::Rejected {
                return Err(ErrorCode::InvalidMessage);
            }
            if let Some(request) = agent.child_permissions.0.get_mut(id) {
                request.resolution = Some(expired());
            }
            agent.pending = Some(AgentTurnEvent::Failed);
            self.poll().await.map_err(|_| ErrorCode::AgentIo)?;
            return Err(ErrorCode::AgentIo);
        }
        // The reply has left the single writer. Retain a tombstone before fallible persistence
        // can be retried; neither a client retry nor a later native event may answer it again.
        Context::new(self.registry.as_ref(), self.timeline.as_ref(), &self.events)
            .resolved(agent, id, response)
            .map_err(|_| ErrorCode::AgentIo)?;
        super::streaming::persist_handle(self.registry.as_ref(), owner, agent)
            .map_err(|_| ErrorCode::AgentIo)?;
        Ok(())
    }
}
