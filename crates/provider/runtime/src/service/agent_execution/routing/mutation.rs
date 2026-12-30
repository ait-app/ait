use std::collections::BTreeSet;

use serde_json::Value;
use tokio::sync::oneshot;

use super::{Command, ErrorCode, ExecutionState, Router};
use crate::service::agent_execution::lane::{Fence, Message};
use crate::service::agent_execution::operation::{Access, Operation};
use crate::service::agent_manager::auto_archive::Retirement;
use crate::service::agent_manager::ownership::Barrier;
use crate::service::agent_runtime::PARENT_AGENT_ID_LABEL;

pub(super) struct PendingFence {
    ready: oneshot::Receiver<()>,
    release: oneshot::Sender<Vec<String>>,
    done: oneshot::Receiver<Result<(), ErrorCode>>,
    finish: oneshot::Sender<()>,
}

/// Lanes that reached their fence and wait there.
pub(super) struct ParkedLanes(Vec<PendingFence>);

impl ParkedLanes {
    /// Wait until every lane has reached its fence. A lane that ended before is an error, and
    /// the others stay parked.
    pub(super) async fn park(mut pending: Vec<PendingFence>) -> (Self, Result<(), ErrorCode>) {
        let mut result = Ok(());
        for fence in &mut pending {
            if (&mut fence.ready).await.is_err() {
                result = Err(ErrorCode::AgentIo);
            }
        }
        (Self(pending), result)
    }

    /// Let every lane adopt committed records and close its native sessions of `workspaces`.
    ///
    /// # Returns
    /// The locks that hold the lanes until they are dropped, and the first failure.
    pub(super) async fn settle(
        self,
        workspaces: &[String],
    ) -> (Vec<oneshot::Sender<()>>, Result<(), ErrorCode>) {
        let mut waiting = Vec::with_capacity(self.0.len());
        for fence in self.0 {
            let _ = fence.release.send(workspaces.to_vec());
            waiting.push((fence.done, fence.finish));
        }
        let mut result = Ok(());
        let mut holds = Vec::with_capacity(waiting.len());
        for (done, finish) in waiting {
            let closed = done.await.unwrap_or(Err(ErrorCode::AgentIo));
            result = result.and(closed);
            holds.push(finish);
        }
        (holds, result)
    }
}

pub(super) fn is_mutation(method: Operation) -> bool {
    method.access() == Access::Mutation
}

pub(super) fn scopes(
    state: &ExecutionState,
    method: Operation,
    params: &Value,
) -> Result<BTreeSet<String>, ErrorCode> {
    let records = state.registry.list().map_err(|_| ErrorCode::AgentIo)?;
    let mut scopes = BTreeSet::new();
    let mut pending = Vec::new();
    if method == Operation::RetireWorkspaces {
        let workspaces: Vec<String> =
            serde_json::from_value(params.clone()).map_err(|_| ErrorCode::InvalidMessage)?;
        for workspace in &workspaces {
            scopes.insert(format!("workspace:{workspace}"));
        }
        pending.extend(
            records
                .iter()
                .filter(|record| {
                    record
                        .workspace_id
                        .as_ref()
                        .is_some_and(|workspace| workspaces.contains(workspace))
                })
                .map(|record| record.id.clone()),
        );
    } else if method == Operation::CloseItems {
        let ids: Vec<String> = params
            .get("agentIds")
            .map(|ids| serde_json::from_value(ids.clone()))
            .transpose()
            .map_err(|_| ErrorCode::InvalidMessage)?
            .unwrap_or_default();
        pending.extend(ids.iter().filter_map(|id| state.resolve(id).ok()));
    } else {
        pending.push(
            state.resolve(
                params["agentId"]
                    .as_str()
                    .ok_or(ErrorCode::InvalidMessage)?,
            )?,
        );
    }
    let cascade = method != Operation::Delete;
    let mut seen = BTreeSet::new();
    while let Some(id) = pending.pop() {
        if !seen.insert(id.clone()) {
            continue;
        }
        scopes.insert(format!("agent:{id}"));
        scopes.insert(format!("lane:{}", state.owners.agent(&id)?));
        if cascade {
            scopes.insert(format!("parent:{id}"));
            pending.extend(
                records
                    .iter()
                    .filter(|record| record.labels.get(PARENT_AGENT_ID_LABEL) == Some(&id))
                    .map(|record| record.id.clone()),
            );
        }
    }
    Ok(scopes)
}

impl Router {
    pub(in crate::service::agent_execution) async fn retirements(&mut self) {
        let template = self.template.clone();
        let prepared = tokio::task::spawn_blocking(move || {
            let state = template.lock().map_err(|_| ErrorCode::AgentIo)?.fork(None);
            let actions = state
                .owners
                .retirements()?
                .into_iter()
                .map(|action| {
                    let params = serde_json::json!({"agentId":action.id});
                    let scoped = scopes(&state, Operation::Archive, &params)
                        .or_else(|error| {
                            if error == ErrorCode::AgentNotFound {
                                Ok(BTreeSet::new())
                            } else {
                                Err(error)
                            }
                        })
                        .and_then(|mut scoped| {
                            if let Some(workspace) = action.workspace() {
                                scoped.extend(scopes(
                                    &state,
                                    Operation::RetireWorkspaces,
                                    &serde_json::json!([workspace]),
                                )?);
                            }
                            Ok(scoped)
                        });
                    (action, params, scoped)
                })
                .collect::<Vec<_>>();
            Ok::<_, ErrorCode>((state, actions))
        })
        .await;
        let Ok(Ok((state, actions))) = prepared else {
            return;
        };
        for (action, params, scoped) in actions {
            let permit = self.retirements.clone().try_acquire_owned();
            let (Ok(scoped), Ok(permit)) = (scoped, permit) else {
                state.owners.finish_retirement(&action.id, false);
                continue;
            };
            let (reply, _) = oneshot::channel();
            self.mutate_inner(
                state.fork(None),
                Command::Request {
                    method: Operation::Archive,
                    params,
                    reply,
                    cancel: None,
                    realtime: None,
                    permit,
                    queued: std::time::Instant::now(),
                },
                scoped,
                Some(action),
            );
        }
    }

    pub(super) fn mutate(
        &mut self,
        state: ExecutionState,
        command: Command,
        scopes: BTreeSet<String>,
    ) {
        self.mutate_inner(state, command, scopes, None);
    }

    fn mutate_inner(
        &mut self,
        state: ExecutionState,
        command: Command,
        scopes: BTreeSet<String>,
        retirement: Option<Retirement>,
    ) {
        let prepared = self.fences(&state, scopes);
        let (barrier, pending) = match prepared {
            Ok(prepared) => prepared,
            Err(error) => {
                if let Some(action) = retirement {
                    state.owners.finish_retirement(&action.id, false);
                }
                super::reject(command, error);
                return;
            }
        };
        self.tasks.spawn(async move {
            let _barrier = barrier;
            let Command::Request {
                method,
                params,
                reply,
                permit,
                queued,
                ..
            } = command
            else {
                return;
            };
            let _permit = permit;
            let (parked, ready) = ParkedLanes::park(pending).await;
            let started = std::time::Instant::now();
            let queue_ms = queued.elapsed().as_millis();
            let measured_method = method.as_str();
            let owners = state.owners.clone();
            let (state, result) = match ready {
                Err(error) => (Some(state), Err(error)),
                Ok(()) => execute_blocking(state, method, params, retirement.clone()).await,
            };
            let (holds, closed) = parked.settle(&[]).await;
            let mut result = result.and_then(|value| closed.map(|()| value));
            if method == Operation::Delete
                && let Some(state) = state
                && let Ok(value) = &result
            {
                forget_deleted(state, value).await;
            }
            result = cleanup(&owners, retirement, result).await;
            tracing::debug!(
                method = measured_method,
                class = "lifecycle",
                queue_ms,
                execution_ms = started.elapsed().as_millis(),
                "provider.request.completed"
            );
            drop(holds);
            let _ = reply.send(result);
        });
    }

    pub(super) fn fences(
        &self,
        state: &ExecutionState,
        scopes: BTreeSet<String>,
    ) -> Result<(Barrier, Vec<PendingFence>), ErrorCode> {
        let mut lanes = state.owners.related(&scopes)?;
        lanes.extend(
            scopes
                .iter()
                .filter_map(|scope| scope.strip_prefix("lane:").map(str::to_owned)),
        );
        let barrier = state.owners.freeze(scopes.into_iter().collect())?;
        let mut pending = Vec::new();
        for lane in lanes {
            let Some(handle) = self
                .lanes
                .get(&lane)
                .filter(|handle| !handle.sender.is_closed())
            else {
                continue;
            };
            // A newly admitted lane has no native resources until its earlier barrier opens.
            if handle.barriers.iter().any(|token| !token.is_cancelled()) {
                continue;
            }
            let (ready, waiting) = oneshot::channel();
            let (release, resume) = oneshot::channel();
            let (done, completion) = oneshot::channel();
            let (finish, complete) = oneshot::channel();
            handle
                .sender
                .try_send(Message::Fence(Fence {
                    ready,
                    resume,
                    done,
                    complete,
                }))
                .map_err(|_| ErrorCode::CatalogBusy)?;
            pending.push(PendingFence {
                ready: waiting,
                release,
                done: completion,
                finish,
            });
        }
        Ok((barrier, pending))
    }
}

/// Execute a fenced mutation on a blocking worker, returning its state for post-close work.
async fn execute_blocking(
    mut state: ExecutionState,
    method: Operation,
    params: Value,
    retirement: Option<Retirement>,
) -> (Option<ExecutionState>, Result<Value, ErrorCode>) {
    let handle = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || {
        handle.block_on(async move {
            let result = async {
                if let Some(workspace) = retirement.as_ref().and_then(Retirement::workspace) {
                    state
                        .manager
                        .archive_workspace_agents(&[workspace.to_owned()])
                        .map_err(|_| ErrorCode::AgentIo)?;
                }
                let result = state.execute(method, params).await;
                if retirement.is_some() && matches!(result, Err(ErrorCode::AgentNotFound)) {
                    return Ok(serde_json::json!({}));
                }
                result
            }
            .await;
            (Some(state), result)
        })
    })
    .await
    .unwrap_or((None, Err(ErrorCode::AgentIo)))
}

/// Forget a deleted Agent's history only after every fenced lane has closed its native writer,
/// so a closing writer cannot re-create rows for the deleted identity.
/// # Errors
/// Returns timeline storage failures.
/// Discard local state of an Agent whose durable record is already removed.
///
/// The delete has happened by now and a retry would only report `AgentNotFound`, so a
/// timeline failure is logged rather than reported; ownership is always released.
async fn forget_deleted(state: ExecutionState, deleted: &Value) {
    let Some(id) = deleted["agentId"].as_str().map(str::to_owned) else {
        return;
    };
    let forgotten = tokio::task::spawn_blocking(move || {
        state.owners.forget(&id);
        state.manager.forget(&id).map_err(|error| (id, error))
    })
    .await;
    match forgotten {
        Ok(Ok(())) => {}
        Ok(Err((agent_id, error))) => tracing::warn!(
            agent_id,
            ?error,
            "Deleted Agent timeline could not be discarded; orphaned rows remain"
        ),
        Err(error) => tracing::warn!(?error, "Deleted Agent cleanup task failed"),
    }
}

async fn cleanup(
    owners: &crate::service::agent_manager::ownership::Owners,
    action: Option<Retirement>,
    mut result: Result<Value, ErrorCode>,
) -> Result<Value, ErrorCode> {
    if let Some(action) = action {
        if result.is_ok() {
            let cleanup = action.clone();
            if let Err(error) = tokio::task::spawn_blocking(move || cleanup.cleanup())
                .await
                .unwrap_or(Err(ErrorCode::AgentIo))
            {
                result = Err(error);
            }
        }
        owners.finish_retirement(&action.id, result.is_ok());
    }
    result
}
