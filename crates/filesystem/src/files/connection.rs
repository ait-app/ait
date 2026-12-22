//! Connection-owned observers and request integration.
//!
//! Connection-owned file observers and transfers.

/// Client methods implemented by this component; consumed by capability discovery.
pub const METHODS: &[MethodSpec] = &[
    MethodSpec::request("directory.suggestions.request").read(GuestTarget::Path),
    MethodSpec::request("fs.explorer.request").read(GuestTarget::File),
    MethodSpec::request("fs.file.subscribe.request").read(GuestTarget::File),
    MethodSpec::request("fs.file.unsubscribe.request").read(GuestTarget::Open),
    MethodSpec::request("fs.file.read.request").read(GuestTarget::File),
    MethodSpec::request("fs.file.write.request").write(GuestTarget::File),
    MethodSpec::request("fs.file.edit.request").write(GuestTarget::File),
    MethodSpec::request("fs.entry.create.request").write(GuestTarget::Edit),
    MethodSpec::request("fs.entry.rename.request").write(GuestTarget::Edit),
    MethodSpec::request("fs.entry.duplicate.request").write(GuestTarget::Edit),
    MethodSpec::request("fs.entry.delete.request").write(GuestTarget::Edit),
    MethodSpec::request("fs.file.download_token.request").read(GuestTarget::Download),
    MethodSpec::request("file.upload.request").write(GuestTarget::Legacy),
];

use crate::files::ports as port;
use crate::files::rpc::project_version;
use model::ErrorCode;
use model::methods::{GuestTarget, Method, MethodSpec};
use serde_json::Value;

use crate::dispatch::State as Shared;
pub(crate) mod state;
/// Binary preview and shared download chunk reading.
pub mod transfer;

async fn execute(method: Method, params: Value, state: &Shared) -> Result<Value, ErrorCode> {
    state
        .run(state.files.clone(), ErrorCode::ProjectIo, move |files| {
            crate::files::rpc::dispatch(files, &method, params).map_err(Into::into)
        })
        .await
}
