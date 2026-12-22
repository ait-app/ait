//! Workspace storage request decoding and projection.

use model::methods::{GuestTarget, Method, MethodSpec};
use model::rpc::{decode, encode};
use model::{ErrorCode, Runtime};
use serde_json::Value;

use crate::worktrees::protocol::storage::StorageRequest;
use crate::worktrees::service::storage::{StorageError, WorkspaceStorage};

/// Client methods implemented by this component; consumed by capability discovery.
pub(crate) const METHODS: &[MethodSpec] = &[
    MethodSpec::request("workspace.storage.get.request").read(GuestTarget::HostOperator),
    MethodSpec::request("workspace.storage.scan.request").write(GuestTarget::HostOperator),
];

/// Read or start the Workspace storage scan; neither waits for a measurement.
///
/// # Arguments
/// * `storage` - Scan service.
/// * `runtime` - Tracks and cancels the walks of a scan started here.
/// * `method` - The request's method, with nothing consumed.
/// * `params` - An empty object.
///
/// # Errors
/// Returns `InvalidMessage` for a non-object or any field, `MethodNotFound` for another
/// method, `RegistryIo` when Workspaces cannot be listed and `ServerDraining` when the daemon
/// no longer starts work.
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
    let StorageRequest {} = decode(params)?;
    let snapshot = match method.split() {
        ("workspace", "storage.get") => storage.snapshot(),
        ("workspace", "storage.scan") => storage.scan(runtime).map_err(|error| match error {
            StorageError::Registry => ErrorCode::RegistryIo,
            StorageError::Draining => ErrorCode::ServerDraining,
        })?,
        _ => return Err(ErrorCode::MethodNotFound),
    };
    encode(snapshot, ErrorCode::RegistryIo)
}

#[cfg(test)]
mod tests;
