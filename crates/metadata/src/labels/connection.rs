//! Connection-owned request integration.
use std::sync::Arc;

use crate::labels::rpc::{DeliveryError, Dispatch};
use model::methods::Method;
use model::{ErrorCode, ServerMessage};
use serde_json::Value;

use crate::dispatch::State as Shared;
use model::outbound::Outbound;

pub(crate) async fn dispatch(
    method: Method,
    params: Value,
    state: &Shared,
    outbound: Outbound,
) -> Result<Dispatch, ErrorCode> {
    let sink = Arc::new(move |params| {
        outbound
            .send(&ServerMessage::Event {
                method: "workspace.label.update".to_owned(),
                params,
            })
            .map_err(|_| DeliveryError::Closed)
    });
    state
        .run_queued(
            Some(state.workspace_labels.clone()),
            ErrorCode::RegistryIo,
            move |labels| {
                crate::labels::rpc::execute(labels, &method, params, sink).map_err(Into::into)
            },
        )
        .await
}
