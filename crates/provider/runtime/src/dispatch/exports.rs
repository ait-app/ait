//! Typed saved-Timeline exports; the API only finishes existing download-grant composition.

use model::methods::{GuestTarget, Method, MethodSpec};
use model::outbound::QueueError;
use model::{Context, ErrorCode};

use crate::ports::timeline_export::{CancelRequest, Request};

use super::{Completion, State};

pub(crate) const METHODS: &[MethodSpec] = &[
    MethodSpec::request("agent.timeline.export.request").read(GuestTarget::AgentDownload),
    MethodSpec::request("agent.timeline.export.cancel.request").read(GuestTarget::Agent),
];

/// Export a saved Timeline, or release a generated export; `method` is positioned after
/// `agent.timeline`.
pub(super) async fn dispatch(
    method: Method,
    mut context: Context<'_>,
    state: &State,
) -> Result<Option<Completion>, QueueError> {
    let params = std::mem::take(&mut context.request.params);
    let result = if method.split() == ("export", "cancel") {
        serde_json::from_value::<CancelRequest>(params)
            .map(|request| Completion::ReleaseTimelineExport {
                request_id: context.request.id.clone(),
                agent_id: request.agent_id,
                token: request.token,
            })
            .map_err(|_| ErrorCode::InvalidMessage)
    } else {
        match serde_json::from_value::<Request>(params) {
            Ok(request) => match state.agent_execution.as_ref() {
                Some(execution) => execution.export_timeline(request).await.map(|export| {
                    Completion::TimelineExport {
                        request_id: context.request.id.clone(),
                        export,
                    }
                }),
                None => Err(ErrorCode::NotImplemented),
            },
            Err(_) => Err(ErrorCode::InvalidMessage),
        }
    };
    match result {
        Ok(completion) => Ok(Some(completion)),
        Err(error) => {
            context.respond(Err(error))?;
            Ok(None)
        }
    }
}
