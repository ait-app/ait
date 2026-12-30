//! Workspace storage request decoding and projection.

use model::methods::{GuestTarget, Method, MethodSpec};
use model::rpc::{decode, encode};
use model::{ErrorCode, Runtime};
use serde_json::Value;

use crate::worktrees::protocol::storage::{StorageRequest, StoreMaintenanceRequest};
use crate::worktrees::service::storage::{StorageError, WorkspaceStorage};

/// Client methods implemented by this component; consumed by capability discovery.
pub(crate) const METHODS: &[MethodSpec] = &[
    MethodSpec::request("workspace.storage.get.request").read(GuestTarget::HostOperator),
    MethodSpec::request("workspace.storage.scan.request").write(GuestTarget::HostOperator),
    MethodSpec::request("workspace.storage.compact.request").write(GuestTarget::HostOperator),
    MethodSpec::request("workspace.storage.doctor.request").read(GuestTarget::HostOperator),
];

/// Read or start the Workspace storage scan, or run `LayerFS` Store compaction / health checks.
///
/// # Arguments
/// * `storage` - Scan and `LayerFS` maintenance service.
/// * `runtime` - Tracks and cancels the walks of a scan started here.
/// * `method` - The request's method, with nothing consumed.
/// * `params` - An empty object for `get`/`scan`, or `{ store?: string }` for `compact`/`doctor`.
///
/// # Errors
/// Returns `InvalidMessage` for a non-object or invalid fields, `MethodNotFound` for another
/// method, `RegistryIo` when Workspaces cannot be listed, `ProjectIo` when `LayerFS` maintenance
/// fails, and `ServerDraining` when the daemon no longer starts work.
pub(crate) fn execute(
    storage: &WorkspaceStorage,
    runtime: &Runtime,
    method: &Method,
    params: Value,
) -> Result<Value, ErrorCode> {
    // An empty struct also decodes from an empty array.
    if !params.is_object() {
        return Err(ErrorCode::InvalidMessage);
    }
    match method.split() {
        ("workspace", "storage.get") => {
            let StorageRequest {} = decode(params)?;
            encode(storage.snapshot(), ErrorCode::RegistryIo)
        }
        ("workspace", "storage.scan") => {
            let StorageRequest {} = decode(params)?;
            let snapshot = storage.scan(runtime).map_err(map_error)?;
            encode(snapshot, ErrorCode::RegistryIo)
        }
        ("workspace", "storage.compact") => {
            let store = decode_store_filter(params)?;
            let response = storage.compact(store.as_deref()).map_err(map_error)?;
            encode(response, ErrorCode::ProjectIo)
        }
        ("workspace", "storage.doctor") => {
            let store = decode_store_filter(params)?;
            let response = storage.doctor(store.as_deref()).map_err(map_error)?;
            encode(response, ErrorCode::ProjectIo)
        }
        _ => Err(ErrorCode::MethodNotFound),
    }
}

fn decode_store_filter(params: Value) -> Result<Option<String>, ErrorCode> {
    let StoreMaintenanceRequest { store } = decode(params)?;
    if let Some(name) = &store
        && name.trim().is_empty()
    {
        return Err(ErrorCode::InvalidMessage);
    }
    Ok(store)
}

fn map_error(error: StorageError) -> ErrorCode {
    match error {
        StorageError::Registry => ErrorCode::RegistryIo,
        StorageError::Draining => ErrorCode::ServerDraining,
        StorageError::LayerFs(message) => {
            tracing::warn!(%message, "layerfs storage maintenance failed");
            ErrorCode::ProjectIo
        }
    }
}

#[cfg(test)]
mod tests;
