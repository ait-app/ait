//! Completion waits observe committed state rather than consuming session commands.

use tokio::sync::watch;

use super::{AgentExecution, Duration, ErrorCode, Value, json};
use crate::protocol::agent_execution::WaitRequest;
use crate::rpc::agent_execution::{ExecutionState, only};
use crate::service::agent_execution::waiters::Registration;

/// What the blocking registry read decided before any waiting.
enum Observation {
    /// The answer is known at once: the target is gone, or a waiter that can be woken was
    /// registered or found the target stopped.
    Settled(Value),
    /// Block on the target's committed snapshots.
    Watch(watch::Receiver<Value>),
}

impl AgentExecution {
    pub(super) async fn wait(&self, params: Value) -> Result<Value, ErrorCode> {
        only(&params, &["agentId", "timeoutMs", "waiterAgentId"])?;
        let request: WaitRequest =
            serde_json::from_value(params).map_err(|_| ErrorCode::InvalidMessage)?;
        if request
            .timeout_ms
            .is_some_and(|timeout| timeout == 0 || timeout > 9_007_199_254_740_991)
        {
            return Err(ErrorCode::InvalidMessage);
        }
        let deadline = request
            .timeout_ms
            .map(|timeout| {
                tokio::time::Instant::now()
                    .checked_add(Duration::from_millis(timeout))
                    .ok_or(ErrorCode::InvalidMessage)
            })
            .transpose()?;
        if self.0.cancellation.is_cancelled() {
            return Err(ErrorCode::AgentIo);
        }
        let waiting = request.waiter_agent_id.is_some();
        let template = self.0.template.clone();
        let observation = tokio::task::spawn_blocking(move || {
            let state = template.lock().map_err(|_| ErrorCode::AgentIo)?.fork(None);
            observe(&state, &request)
        })
        .await
        .map_err(|_| ErrorCode::AgentIo)?;
        let mut result = match observation {
            Ok(Observation::Settled(result)) => return Ok(result),
            Ok(Observation::Watch(observed)) => self.block(observed, deadline).await?,
            Err(ErrorCode::AgentNotFound) => {
                json!({"status":"error","final":null,"error":"Agent not found","lastMessage":null})
            }
            Err(error) => return Err(error),
        };
        if waiting {
            result["notifies"] = json!(false);
        }
        Ok(result)
    }

    /// Wait until the observed target stops, the deadline passes or the worker shuts down.
    async fn block(
        &self,
        mut observed: watch::Receiver<Value>,
        deadline: Option<tokio::time::Instant>,
    ) -> Result<Value, ErrorCode> {
        let retain_text = observed.borrow()["live"] == true;
        loop {
            let result = observed.borrow_and_update().clone();
            if !running(&result) {
                return Ok(finish(result, retain_text));
            }
            let expire = async {
                if let Some(deadline) = deadline {
                    tokio::time::sleep_until(deadline).await;
                } else {
                    std::future::pending::<()>().await;
                }
            };
            tokio::select! {
                () = self.0.cancellation.cancelled() => return Err(ErrorCode::AgentIo),
                () = expire => {
                    let mut result = finish(observed.borrow().clone(), false);
                    result["status"] = json!("timeout");
                    result["lastMessage"] = Value::Null;
                    result["error"] = Value::Null;
                    return Ok(result);
                }
                result = observed.changed() => result.map_err(|_| ErrorCode::AgentIo)?,
            }
        }
    }
}

/// Resolve the wait's target and, for a waiter that can be woken, decide without blocking.
///
/// A waiter is registered on a target whose turn runs or waits for approval and is answered
/// `waiting` at once; a stopped target is answered with its snapshot. A target that is only
/// marked busy, by an admission fence, its placeholder or a closing turn, is left to the
/// blocking path.
///
/// # Errors
///
/// Returns `InvalidMessage` when the waiter is the target itself, and resolution, observation
/// or registry errors.
fn observe(state: &ExecutionState, request: &WaitRequest) -> Result<Observation, ErrorCode> {
    let id = state.resolve(&request.agent_id)?;
    state
        .manager
        .require_managed(&id)
        .map_err(|_| ErrorCode::UnsupportedCapability)?;
    let waiter = match request.waiter_agent_id.as_deref() {
        Some(waiter) if waiter == id => return Err(ErrorCode::InvalidMessage),
        Some(waiter) if state.notifiable_waiter(waiter, &id)? => Some(waiter),
        Some(_) | None => None,
    };
    let observed = state.owners.observe(&id, state.wait_result(&id)?)?;
    let Some(waiter) = waiter else {
        return Ok(Observation::Watch(observed));
    };
    if mid_turn(&observed.borrow()) {
        let registration = state.add_waiter(&id, waiter)?;
        if !registration.registered() {
            // Full waiters leave nobody to wake this caller, so it keeps blocking.
            return Ok(Observation::Watch(observed));
        }
        let current = observed.borrow().clone();
        if mid_turn(&current) {
            let mut result = finish(current, false);
            result["status"] = json!("waiting");
            result["notifies"] = json!(true);
            result["lastMessage"] = Value::Null;
            result["error"] = Value::Null;
            return Ok(Observation::Settled(result));
        }
        // The turn ended while registering: answer with its outcome instead. A registration
        // that an earlier call made belongs to that call's notification.
        if registration == Registration::Added {
            state.release_waiter(&id, waiter)?;
        }
    }
    if running(&observed.borrow()) {
        // Busy without a turn in progress: block until the fence or the closing turn settles.
        return Ok(Observation::Watch(observed));
    }
    let retain_text = observed.borrow()["live"] == true;
    let mut result = finish(observed.borrow().clone(), retain_text);
    result["notifies"] = json!(false);
    Ok(Observation::Settled(result))
}

/// Whether the observed target has not settled: a turn runs, or it is marked busy.
fn running(result: &Value) -> bool {
    result["status"] == "running" || result["busy"] == true
}

/// Whether the observed target's turn is in progress by its committed status: it runs or waits
/// for approval. `busy` alone is not a turn: an admission fence sets it on an idle Agent, and
/// marks an Agent nobody observed yet with a `running` placeholder that has no snapshot in
/// `final`. A blocking wait still answers `permission`, so only a registered waiter treats
/// approval as mid-turn.
fn mid_turn(result: &Value) -> bool {
    (result["status"] == "running" || result["status"] == "permission")
        && !result["final"].is_null()
}

fn finish(mut result: Value, retain_text: bool) -> Value {
    if retain_text && result["lastMessage"].is_null() && result["final"]["archivedAt"].is_string() {
        result["lastMessage"] = result["completionText"].clone();
    }
    if let Some(object) = result.as_object_mut() {
        object.remove("completionText");
        object.remove("live");
        object.remove("busy");
    }
    result
}
