//! Schedule request dispatch with bounded, connection-independent execution.
use domain::storage::schedule::Error;
use model::methods::Method;
use model::outbound::QueueError;
use model::{Context, ErrorCode};

use crate::service::Schedules;

/// Host-composed schedule service.
#[derive(Debug)]
pub struct State {
    /// Persistent scheduler, absent in capability-limited hosts.
    pub schedules: Option<Schedules>,
}
/// Execute a request routed to this crate by its `schedule` namespace; run-once waits do not
/// block subsequent connection messages.
///
/// # Arguments
/// * `method` - The request's method, split on entry, positioned after its namespace.
/// * `context` - Request payload whose namespace belongs to this crate.
/// * `state` - Installed services and resources used to execute the request.
///
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
/// Business failures use the stable schedule RPC error code.
pub async fn dispatch(
    method: Method,
    mut context: Context<'_>,
    state: &State,
) -> Result<(), QueueError> {
    let Some(schedules) = &state.schedules else {
        return context.respond(Err(ErrorCode::UnsupportedCapability));
    };
    let admission = context
        .runtime
        .admission
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if context.runtime.cancellation.is_cancelled() {
        return context.respond(Err(ErrorCode::ServerDraining));
    }
    if method.split() == ("run_once", "") {
        let Ok(permit) = context.runtime.execution_waits.clone().try_acquire_owned() else {
            return context.respond(Err(ErrorCode::ResourceExhausted));
        };
        let schedules = schedules.clone();
        let outbound = context.outbound.clone();
        let failure = outbound.failure();
        let cancel = context.runtime.cancellation.clone();
        let request = context.request;
        context.runtime.tasks.spawn(async move {
            let _permit = permit;
            tokio::select! {
                () = cancel.cancelled() => {},
                () = failure.cancelled() => {},
                result = schedules.execute(method.as_str(), request.params) => {
                    let _ = outbound.respond(request.id, result.map_err(error_code));
                }
            }
        });
        drop(admission);
        return Ok(());
    }
    drop(admission);
    let params = std::mem::take(&mut context.request.params);
    let result = schedules.execute(method.as_str(), params).await;
    context.respond(result.map_err(error_code))
}

fn error_code(error: Error) -> ErrorCode {
    match error {
        Error::Running => ErrorCode::ScheduleRunning,
        Error::Invalid | Error::NotFound | Error::Conflict | Error::Storage => {
            ErrorCode::ScheduleRequestFailed
        }
    }
}

#[cfg(test)]
mod tests;
