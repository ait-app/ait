//! Transport-independent request decoding and projection.
//!
//! Label request handling and ordered subscription delivery.

/// Client methods implemented by this component; consumed by capability discovery.
pub(crate) const METHODS: &[MethodSpec] = &[
    MethodSpec::request("workspace.label.list.request").read(GuestTarget::HostOperator),
    MethodSpec::request("workspace.label.assignment.set.request").write(GuestTarget::HostOperator),
    MethodSpec::request("workspace.label.update.request").write(GuestTarget::HostOperator),
    MethodSpec::request("workspace.label.delete.inspect.request").read(GuestTarget::HostOperator),
    MethodSpec::request("workspace.label.delete.request").write(GuestTarget::HostOperator),
];

use std::sync::{Arc, Mutex};

use domain::workspace::labels::{
    WorkspaceLabelColor as DomainColor, WorkspaceLabelDefinition as DomainDefinition,
};
use model::methods::{GuestTarget, Method, MethodSpec, split};
use serde::Serialize;
use serde_json::Value;
use uuid::Uuid;

use crate::labels::protocol::{
    WorkspaceLabelAffectedResult, WorkspaceLabelAssignmentSetRequest,
    WorkspaceLabelAssignmentSetResult, WorkspaceLabelColor, WorkspaceLabelDefinition,
    WorkspaceLabelDeleteRequest, WorkspaceLabelListRequest, WorkspaceLabelListResult,
    WorkspaceLabelLiveUpdate, WorkspaceLabelRemoval, WorkspaceLabelSyncCursor,
    WorkspaceLabelSyncMetadata, WorkspaceLabelSyncMode as ProtocolSyncMode,
    WorkspaceLabelUpdateRequest, WorkspaceLabelUpdateResult,
};
use crate::labels::service::{
    JOURNAL_LIMIT, SequencedWorkspaceLabelChange, WorkspaceLabelChange, WorkspaceLabelCursor,
    WorkspaceLabelError, WorkspaceLabelSubscription, WorkspaceLabelSync, WorkspaceLabelSyncMode,
    WorkspaceLabels,
};
use crate::support::error::ErrorCode;
use crate::support::time::now_timestamp;
use model::rpc::{decode, encode};

/// Ephemeral delivery failure; the host closes a connection when its budget is exhausted.
#[derive(Debug, thiserror::Error)]
pub(crate) enum DeliveryError {
    /// An event could not be serialized.
    #[error("metadata event encoding failed")]
    Encode(#[from] serde_json::Error),
    /// The connection is closed or its send budget is exhausted.
    #[error("metadata event sink unavailable")]
    Closed,
}

/// Host-provided connection sink; metadata never owns a socket or transport task.
type EventSink = Arc<dyn Fn(Value) -> Result<(), DeliveryError> + Send + Sync>;

/// Result with a listener activated only after response admission.
pub(crate) struct Dispatch {
    /// Serialized business response.
    pub(crate) value: Value,
    /// Listener awaiting response admission.
    pub(crate) subscription: Option<PendingSubscription>,
}

/// Inactive listener and its buffered events, owned by one physical connection.
pub(crate) struct PendingSubscription {
    subscription_id: String,
    subscription: WorkspaceLabelSubscription,
    delivery: Arc<Mutex<Delivery>>,
    head_seq: u64,
}

struct Delivery {
    ready: bool,
    /// More than [`JOURNAL_LIMIT`] changes arrived before activation; the buffer was dropped
    /// and activation fails so the client resubscribes with its cursor.
    overflowed: bool,
    pending: Vec<SequencedWorkspaceLabelChange>,
    outbound: EventSink,
    subscription_id: String,
}

impl PendingSubscription {
    /// Activate after admitting the snapshot response into the host send queue.
    ///
    /// # Errors
    /// Returns a delivery error if an event cannot be sent, or [`DeliveryError::Closed`] when
    /// more changes arrived before activation than the subscription buffers.
    pub(crate) fn activate(self) -> Result<(String, WorkspaceLabelSubscription), DeliveryError> {
        let mut delivery = self
            .delivery
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if delivery.overflowed {
            return Err(DeliveryError::Closed);
        }
        delivery.ready = true;
        let pending = std::mem::take(&mut delivery.pending);
        for change in pending
            .into_iter()
            .filter(|change| change.seq > self.head_seq)
        {
            delivery.send(&change)?;
        }
        drop(delivery);
        Ok((self.subscription_id, self.subscription))
    }
}

impl Delivery {
    fn accept(&mut self, change: SequencedWorkspaceLabelChange) {
        if self.ready {
            let _ = self.send(&change);
        } else if !self.overflowed {
            if self.pending.len() >= JOURNAL_LIMIT {
                // Beyond the journal a cursor resync is as complete as replay; stop buffering.
                self.overflowed = true;
                self.pending = Vec::new();
            } else {
                // Keep every change in sequence order; a rename's previous name must survive
                // later edits.
                self.pending.push(change);
            }
        }
    }

    fn send(&self, change: &SequencedWorkspaceLabelChange) -> Result<(), DeliveryError> {
        let params = serde_json::to_value(live_update(&self.subscription_id, change))?;
        (self.outbound)(params)
    }
}

/// Decode and execute one label request using a connection-owned event sink.
///
/// # Errors
/// Returns validation, catalog, assignment or subscription errors.
pub(crate) fn execute(
    labels: &WorkspaceLabels,
    method: &Method,
    params: Value,
    outbound: EventSink,
) -> Result<Dispatch, ErrorCode> {
    let ("workspace", path) = method.split() else {
        return Err(ErrorCode::MethodNotFound);
    };
    let ("label", action) = split(path) else {
        return Err(ErrorCode::MethodNotFound);
    };
    match action {
        "list" => list(labels, &decode(params)?, outbound),
        "assignment.set" => assignment(labels, decode(params)?),
        "update" => update(labels, &decode(params)?),
        "delete.inspect" => inspect_delete(labels, &decode(params)?),
        "delete" => delete(labels, &decode(params)?),
        _ => Err(ErrorCode::MethodNotFound),
    }
}

fn list(
    labels: &WorkspaceLabels,
    request: &WorkspaceLabelListRequest,
    outbound: EventSink,
) -> Result<Dispatch, ErrorCode> {
    if request
        .subscribe
        .as_ref()
        .is_some_and(|subscribe| subscribe.subscription_id.is_some())
    {
        return Err(ErrorCode::InvalidMessage);
    }
    let cursor = request.sync.as_ref().map(application_cursor);
    if request.subscribe.is_none() {
        let sync = labels.list(cursor.as_ref()).map_err(map_error)?;
        return Ok(Dispatch {
            value: encode(list_result(None, sync), ErrorCode::InvalidMessage)?,
            subscription: None,
        });
    }
    let subscription_id = Uuid::new_v4().to_string();
    let delivery = Arc::new(Mutex::new(Delivery {
        ready: false,
        overflowed: false,
        pending: Vec::new(),
        outbound,
        subscription_id: subscription_id.clone(),
    }));
    let listener_delivery = delivery.clone();
    let (sync, subscription) = labels
        .subscribe(
            cursor.as_ref(),
            Arc::new(move |change| {
                listener_delivery
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .accept(change);
            }),
        )
        .map_err(map_error)?;
    let head_seq = sync.sync.head_seq;
    Ok(Dispatch {
        value: encode(
            list_result(Some(subscription_id.clone()), sync),
            ErrorCode::InvalidMessage,
        )?,
        subscription: Some(PendingSubscription {
            subscription_id,
            subscription,
            delivery,
            head_seq,
        }),
    })
}

fn assignment(
    labels: &WorkspaceLabels,
    request: WorkspaceLabelAssignmentSetRequest,
) -> Result<Dispatch, ErrorCode> {
    let result = labels
        .set_assignment(
            &request.workspace_id,
            &domain_definition(request.label),
            request.assigned,
            &now_timestamp(),
        )
        .map_err(map_error)?;
    value(WorkspaceLabelAssignmentSetResult {
        label: protocol_definition(result.label),
        workspace_labels: result.workspace_labels,
    })
}

fn update(
    labels: &WorkspaceLabels,
    request: &WorkspaceLabelUpdateRequest,
) -> Result<Dispatch, ErrorCode> {
    let result = labels
        .update(
            &request.name,
            request.new_name.as_deref(),
            request.color.map(domain_color),
            &now_timestamp(),
        )
        .map_err(map_error)?;
    value(WorkspaceLabelUpdateResult {
        label: protocol_definition(result.label),
        affected_workspace_count: result.affected_workspace_count,
    })
}

fn inspect_delete(
    labels: &WorkspaceLabels,
    request: &WorkspaceLabelDeleteRequest,
) -> Result<Dispatch, ErrorCode> {
    value(WorkspaceLabelAffectedResult {
        affected_workspace_count: labels.inspect_delete(&request.name).map_err(map_error)?,
    })
}

fn delete(
    labels: &WorkspaceLabels,
    request: &WorkspaceLabelDeleteRequest,
) -> Result<Dispatch, ErrorCode> {
    value(WorkspaceLabelAffectedResult {
        affected_workspace_count: labels
            .delete(&request.name, &now_timestamp())
            .map_err(map_error)?,
    })
}

fn value(value: impl Serialize) -> Result<Dispatch, ErrorCode> {
    Ok(Dispatch {
        value: encode(value, ErrorCode::InvalidMessage)?,
        subscription: None,
    })
}

fn list_result(
    subscription_id: Option<String>,
    sync: WorkspaceLabelSync,
) -> WorkspaceLabelListResult {
    WorkspaceLabelListResult {
        subscription_id,
        labels: sync.labels.into_iter().map(protocol_definition).collect(),
        sync: WorkspaceLabelSyncMetadata {
            mode: match sync.sync.mode {
                WorkspaceLabelSyncMode::Snapshot => ProtocolSyncMode::Snapshot,
                WorkspaceLabelSyncMode::Changes => ProtocolSyncMode::Changes,
            },
            generation: sync.sync.generation,
            head_seq: sync.sync.head_seq,
            removals: sync
                .sync
                .removals
                .into_iter()
                .map(|removal| WorkspaceLabelRemoval {
                    name: removal.name,
                    seq: removal.seq,
                })
                .collect(),
        },
    }
}

fn live_update(
    subscription_id: &str,
    update: &SequencedWorkspaceLabelChange,
) -> WorkspaceLabelLiveUpdate {
    match &update.change {
        WorkspaceLabelChange::Upsert {
            label,
            previous_name,
        } => WorkspaceLabelLiveUpdate::Upsert {
            subscription_id: subscription_id.to_owned(),
            label: protocol_definition(label.clone()),
            previous_name: previous_name.clone(),
            generation: update.generation.clone(),
            seq: update.seq,
        },
        WorkspaceLabelChange::Remove { name } => WorkspaceLabelLiveUpdate::Remove {
            subscription_id: subscription_id.to_owned(),
            name: name.clone(),
            generation: update.generation.clone(),
            seq: update.seq,
        },
    }
}

fn application_cursor(cursor: &WorkspaceLabelSyncCursor) -> WorkspaceLabelCursor {
    WorkspaceLabelCursor {
        generation: cursor.generation.clone(),
        after_seq: cursor.after_seq,
    }
}

fn domain_definition(definition: WorkspaceLabelDefinition) -> DomainDefinition {
    DomainDefinition {
        name: definition.name,
        color: domain_color(definition.color),
    }
}

fn protocol_definition(definition: DomainDefinition) -> WorkspaceLabelDefinition {
    WorkspaceLabelDefinition {
        name: definition.name,
        color: protocol_color(definition.color),
    }
}

const fn domain_color(color: WorkspaceLabelColor) -> DomainColor {
    match color {
        WorkspaceLabelColor::Violet => DomainColor::Violet,
        WorkspaceLabelColor::Sky => DomainColor::Sky,
        WorkspaceLabelColor::Emerald => DomainColor::Emerald,
        WorkspaceLabelColor::Orange => DomainColor::Orange,
        WorkspaceLabelColor::Pink => DomainColor::Pink,
        WorkspaceLabelColor::Indigo => DomainColor::Indigo,
        WorkspaceLabelColor::Teal => DomainColor::Teal,
        WorkspaceLabelColor::Red => DomainColor::Red,
        WorkspaceLabelColor::Amber => DomainColor::Amber,
        WorkspaceLabelColor::Blue => DomainColor::Blue,
    }
}

const fn protocol_color(color: DomainColor) -> WorkspaceLabelColor {
    match color {
        DomainColor::Violet => WorkspaceLabelColor::Violet,
        DomainColor::Sky => WorkspaceLabelColor::Sky,
        DomainColor::Emerald => WorkspaceLabelColor::Emerald,
        DomainColor::Orange => WorkspaceLabelColor::Orange,
        DomainColor::Pink => WorkspaceLabelColor::Pink,
        DomainColor::Indigo => WorkspaceLabelColor::Indigo,
        DomainColor::Teal => WorkspaceLabelColor::Teal,
        DomainColor::Red => WorkspaceLabelColor::Red,
        DomainColor::Amber => WorkspaceLabelColor::Amber,
        DomainColor::Blue => WorkspaceLabelColor::Blue,
    }
}

const fn map_error(error: WorkspaceLabelError) -> ErrorCode {
    match error {
        WorkspaceLabelError::NameEmpty => ErrorCode::LabelNameEmpty,
        WorkspaceLabelError::LabelNotFound => ErrorCode::LabelNotFound,
        WorkspaceLabelError::NameTaken => ErrorCode::LabelNameTaken,
        WorkspaceLabelError::WorkspaceNotFound => ErrorCode::WorkspaceNotFound,
        WorkspaceLabelError::Storage => ErrorCode::RegistryIo,
        WorkspaceLabelError::StorageUncertain => ErrorCode::WorkspaceLabelStorageUncertain,
    }
}

#[cfg(test)]
mod tests;
