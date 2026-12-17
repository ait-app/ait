//! Whole-node grants manage the Host, reserving account authority and automation writes.

use model::{ErrorCode, Request};

use super::{Decision, Private, Session, agents};
use crate::Shared;

/// Preserve attribution and private download/terminal accounting for a whole-node request.
pub(super) async fn request(session: &Session, state: &Shared, mut request: Request) -> Decision {
    if agents::touches_waiters(&request.params) {
        return Decision::Refuse(request, ErrorCode::Forbidden);
    }
    match request.method.as_str() {
        "terminal.create.request" => Decision::Private(request, Private::TerminalCreate),
        "fs.file.download_token.request" | "agent.timeline.export.request" => {
            if session.take_download(std::time::Instant::now()) {
                Decision::Private(request, Private::Download)
            } else {
                Decision::Refuse(request, ErrorCode::ResourceExhausted)
            }
        }
        "agent.create.request" => match agents::create(session, state, &mut request.params).await {
            Ok(()) => Decision::Private(request, Private::AgentCreate),
            Err(code) => Decision::Refuse(request, code),
        },
        "workspace.create.request" => {
            if let Some(agent) = request
                .params
                .get_mut("agent")
                .filter(|agent| !agent.is_null())
                && let Err(code) = agents::create(session, state, agent).await
            {
                return Decision::Refuse(request, code);
            }
            if request
                .params
                .get("agent")
                .is_some_and(|agent| !agent.is_null())
            {
                Decision::Private(request, Private::AgentCreate)
            } else {
                Decision::Forward(request)
            }
        }
        _ => Decision::Forward(request),
    }
}
