/// Client methods implemented by this component; consumed by capability discovery.
pub(crate) const METHODS: &[MethodSpec] = &[
    MethodSpec::request("agent.create.request").write(GuestTarget::AgentCreate),
    MethodSpec::request("agent.resume.request").write(GuestTarget::Legacy),
    MethodSpec::request("agent.message.send.request").write(GuestTarget::Send),
    MethodSpec::request("agent.queue.update.request").write(GuestTarget::AgentDrive),
    MethodSpec::request("agent.cancel.request").write(GuestTarget::AgentDrive),
    MethodSpec::request("agent.statistics.get.request").read(GuestTarget::Agent),
    MethodSpec::request("agent.finish.wait.request").read(GuestTarget::Agent),
    MethodSpec::request("agent.model.set.request").write(GuestTarget::AgentDrive),
    MethodSpec::request("agent.model_preset.select.request").write(GuestTarget::Legacy),
    MethodSpec::request("agent.model_preset.context.request").read(GuestTarget::Legacy),
    MethodSpec::request("agent.thinking.set.request").write(GuestTarget::AgentDrive),
    MethodSpec::request("agent.config.apply.request").write(GuestTarget::Legacy),
    MethodSpec::request("provider.sessions.recent.list.request").read(GuestTarget::Legacy),
    MethodSpec::request("provider.sessions.preview.get.request").read(GuestTarget::Legacy),
    MethodSpec::request("agent.import.request").write(GuestTarget::Legacy),
    MethodSpec::request("agent.refresh.request").write(GuestTarget::Legacy),
    MethodSpec::request("agent.fork_context.request").write(GuestTarget::Legacy),
    MethodSpec::request("agent.context.compact.request").write(GuestTarget::AgentDrive),
    MethodSpec::request("agent.rewind.request").write(GuestTarget::AgentDrive),
    MethodSpec::request("agent.commands.list.request").read(GuestTarget::AgentCommands),
    MethodSpec::request("agent.commands.list.v2.request").read(GuestTarget::AgentCommands),
    MethodSpec::request("agent.mode.set.request").write(GuestTarget::AgentDrive),
    MethodSpec::request("agent.feature.set.request").write(GuestTarget::AgentDrive),
    MethodSpec::request("agent.permission.resolve.request").write(GuestTarget::Approve),
    MethodSpec::request("agent.provider_subagents.list.request").read(GuestTarget::ParentAgent),
    MethodSpec::request("agent.subagents.list.request").read(GuestTarget::Legacy),
    MethodSpec::request("agent.subagents.guide.request").write(GuestTarget::ParentAgentDrive),
    MethodSpec::request("agent.subagents.stop.request").write(GuestTarget::ParentAgentDrive),
    MethodSpec::request("agent.provider_subagents.timeline.get.request")
        .read(GuestTarget::ParentAgent),
    MethodSpec::request("provider.connection.request").read(GuestTarget::Legacy),
    MethodSpec::request("provider.diagnostic.request").read(GuestTarget::Legacy),
    MethodSpec::request("provider.mcp.list.request").read(GuestTarget::Legacy),
    MethodSpec::request("provider.presets.describe.request").read(GuestTarget::Legacy),
    MethodSpec::request("provider.presets.list.request").read(GuestTarget::Legacy),
    MethodSpec::request("provider.presets.save.request").write(GuestTarget::Legacy),
    MethodSpec::request("provider.presets.delete.request").write(GuestTarget::Legacy),
    MethodSpec::request("provider.usage.ledger.request").read(GuestTarget::Legacy),
    MethodSpec::request("agent.side_question.ask.request").write(GuestTarget::AgentDrive),
    MethodSpec::request("agent.side_question.cancel.request").write(GuestTarget::AgentDrive),
    MethodSpec::request("agent.side_question.history.request").read(GuestTarget::Agent),
    MethodSpec::request("agent.side_question.transfer.request").write(GuestTarget::Agent),
];

use model::ErrorCode;
use model::methods::{GuestTarget, MethodSpec};
use serde_json::Value;
use tokio_util::task::task_tracker::TaskTrackerToken;
use tracing::Instrument;

use crate::dispatch::State as Shared;
use crate::service::agent_execution::{AdmittedResponse, AgentExecution};
use model::Context;
use model::methods::Method;
use model::outbound::{Outbound, QueueError};

/// Admit ordered native work without holding the connection's capability worker.
/// Response ownership and task tracking remain bounded until delivery.
/// # Errors
/// Returns delivery failure; admission and execution errors use the original request ID.
pub(super) fn request(method: &Method, context: Context, state: &Shared) -> Result<(), QueueError> {
    respond_admitted(method, context, state, AgentExecution::admit_request, ())
}

/// Admit ordered native work like [`request`], then apply `project` to a successful result
/// before delivery, such as hiding origins the client did not negotiate.
/// # Errors
/// Returns delivery failure; admission and execution errors use the original request ID.
pub(super) fn request_projected(
    method: &Method,
    context: Context,
    state: &Shared,
    project: fn(&mut Value),
) -> Result<(), QueueError> {
    respond_projected(
        method,
        context,
        state,
        AgentExecution::admit_request,
        Some(project),
        (),
    )
}

/// Admit `context` through `admit` on the installed executor, then deliver its response from a
/// tracked task so the connection's capability worker is never held.
///
/// # Arguments
/// * `method` - Method admitted by name on the executor.
/// * `context` - Pending request whose parameters are admitted.
/// * `state` - Shared admission, cancellation, task tracking and the installed executor.
/// * `admit` - Executor lane that reserves a bounded response slot for the request.
/// * `retained` - Guard kept alive until the response is delivered, such as an operation
///   subscription whose inline events must keep flowing while the work runs.
///
/// # Errors
/// Returns delivery failure; admission and execution errors use the original request ID.
pub(crate) fn respond_admitted<R: Send + 'static>(
    method: &Method,
    context: Context,
    state: &Shared,
    admit: fn(&AgentExecution, &str, Value) -> Result<AdmittedResponse, crate::rpc::ErrorCode>,
    retained: R,
) -> Result<(), QueueError> {
    respond_projected(method, context, state, admit, None, retained)
}

/// [`respond_admitted`] that applies `project`, when given, to a successful result before delivery.
fn respond_projected<R: Send + 'static>(
    method: &Method,
    context: Context,
    state: &Shared,
    admit: fn(&AgentExecution, &str, Value) -> Result<AdmittedResponse, crate::rpc::ErrorCode>,
    project: Option<fn(&mut Value)>,
    retained: R,
) -> Result<(), QueueError> {
    let admission = state
        .admission
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if state.cancellation.is_cancelled() {
        return context.respond(Err(ErrorCode::ServerDraining));
    }
    let Some(execution) = &state.agent_execution else {
        return context.respond(Err(ErrorCode::UnsupportedCapability));
    };
    let mut response = match admit(execution, method.as_str(), context.request.params) {
        Ok(response) => response,
        Err(error) => {
            return context
                .outbound
                .respond(context.request.id, Err(error.into()));
        }
    };
    let outbound = context.outbound;
    let request_id = context.request.id;
    // Admission happens before spawn, and the response owner retains its permit until
    // outbound delivery. Dropping the socket cannot cancel accepted work, such as a catalog
    // cache or refresh update. `retained` stays alive with the response owner, so inline
    // events observe the whole admitted operation.
    state.tasks.spawn(
        async move {
            let mut result = response.receive().await.map_err(Into::into);
            if let (Some(project), Ok(value)) = (project, &mut result) {
                project(value);
            }
            let _ = outbound.respond(request_id, result);
            drop(response);
            drop(retained);
        }
        .instrument(tracing::Span::current()),
    );
    drop(admission);
    Ok(())
}

pub(crate) fn wait(
    request_id: String,
    params: Value,
    state: &Shared,
    outbound: &Outbound,
) -> Result<(), QueueError> {
    let admission = state
        .admission
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let permit = state.execution_waits.clone().try_acquire_owned();
    let error = if state.cancellation.is_cancelled() {
        Some(ErrorCode::ServerDraining)
    } else if state.agent_execution.is_none() {
        Some(ErrorCode::UnsupportedCapability)
    } else if permit.is_err() {
        Some(ErrorCode::ResourceExhausted)
    } else {
        None
    };
    if let Some(code) = error {
        return outbound.respond(request_id, Err(code));
    }
    let execution = state
        .agent_execution
        .clone()
        .expect("installed execution checked above");
    let outbound = outbound.clone();
    let cancellation = state.cancellation.clone();
    state.tasks.spawn(
        async move {
            let _permit = permit;
            let failure = outbound.failure();
            let result = tokio::select! {
                () = cancellation.cancelled() => return,
                () = failure.cancelled() => return,
                result = execution.execute("agent.finish.wait.request", params) => result,
            };
            let _ = outbound.respond(request_id, result.map_err(Into::into));
        }
        .instrument(tracing::Span::current()),
    );
    drop(admission);
    Ok(())
}

/// Summarize chat history for `agent.context.compact.request` with the isolated generator.
/// # Errors
/// Returns `ServerDraining` after shutdown begins, `InvalidMessage` for a malformed or oversized
/// request, and `UnsupportedCapability` when no generator is installed or generation fails.
pub(crate) async fn compact(params: Value, state: &Shared) -> Result<Value, ErrorCode> {
    let tracking = track(state)?;
    let request: crate::protocol::native_sessions::ContextCompactRequest =
        serde_json::from_value(params).map_err(|_| ErrorCode::InvalidMessage)?;
    if request.context.len() > 96 * 1024
        || request.cwd.trim().is_empty()
        || request.provider.trim().is_empty()
        || request
            .model
            .as_deref()
            .is_some_and(|model| model.trim().is_empty())
    {
        return Err(ErrorCode::InvalidMessage);
    }
    let source = state
        .summary_source
        .as_ref()
        .ok_or(ErrorCode::UnsupportedCapability)?;
    let summary = source
        .generate(domain::summary::SummaryRequest {
            kind: domain::summary::SummaryKind::ChatHistory,
            cwd: request.cwd,
            context: request.context,
            selection: Some(domain::summary::SummarySelection {
                provider: request.provider,
                model: request.model,
                thinking_option_id: request.thinking_option_id,
            }),
        })
        .await
        .map_err(|_| ErrorCode::UnsupportedCapability)?;
    drop(tracking);
    Ok(serde_json::json!({"summary":summary["summary"]}))
}

/// Execute `method` on the installed native executor while tracking it for shutdown.
/// # Errors
/// Returns `UnsupportedCapability` without an executor, `ServerDraining` after shutdown
/// begins, or the executor's failure.
pub(crate) async fn dispatch(
    method: &str,
    params: Value,
    state: &Shared,
) -> Result<Value, ErrorCode> {
    let execution = state
        .agent_execution
        .as_ref()
        .ok_or(ErrorCode::UnsupportedCapability)?;
    let tracking = track(state)?;
    let result = execution.execute(method, params).await.map_err(Into::into);
    drop(tracking);
    result
}

/// Track one foreground operation so shutdown drains it, unless the server is already draining.
/// # Errors
/// Returns `AgentIo` for a poisoned admission lock and `ServerDraining` after shutdown begins.
fn track(state: &Shared) -> Result<TaskTrackerToken, ErrorCode> {
    let _admission = state.admission.lock().map_err(|_| ErrorCode::AgentIo)?;
    if state.cancellation.is_cancelled() {
        return Err(ErrorCode::ServerDraining);
    }
    Ok(state.tasks.token())
}

#[cfg(test)]
mod tests;
