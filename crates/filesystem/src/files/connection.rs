//! Connection-owned observers and request integration.
//!
//! Connection-owned file observers and transfers.

/// Client methods implemented by this component; consumed by capability discovery.
pub const METHODS: &[MethodSpec] = &[
    MethodSpec::request("directory.suggestions.request").read(),
    MethodSpec::request("fs.explorer.request").read(),
    MethodSpec::request("fs.file.subscribe.request").read(),
    MethodSpec::request("fs.file.unsubscribe.request").read(),
    MethodSpec::request("fs.file.write.request").write(),
    MethodSpec::request("fs.entry.create.request").write(),
    MethodSpec::request("fs.entry.rename.request").write(),
    MethodSpec::request("fs.entry.duplicate.request").write(),
    MethodSpec::request("fs.entry.delete.request").write(),
    MethodSpec::request("fs.file.download_token.request").read(),
    MethodSpec::request("file.upload.request"),
];

use crate::files::ports as port;
use crate::files::rpc::project_version;
use model::ErrorCode;
use model::methods::MethodSpec;
use serde_json::Value;

use crate::dispatch::State as Shared;
pub(crate) mod state;
/// Binary preview and shared download chunk reading.
pub mod transfer;

async fn execute(method: String, params: Value, state: &Shared) -> Result<Value, ErrorCode> {
    state
        .run(state.files.clone(), ErrorCode::ProjectIo, move |files| {
            crate::files::rpc::dispatch(files, &method, params).map_err(Into::into)
        })
        .await
}
