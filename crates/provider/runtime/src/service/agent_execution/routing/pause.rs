//! Holding all Agent work in some Workspaces while the host replaces their files.

use std::collections::BTreeSet;

use domain::agent_runtime::{AgentRuntimeStatus, PersistedAgentRuntimeRecord};
use tokio::sync::{OwnedSemaphorePermit, oneshot};

use super::mutation::ParkedLanes;
use super::{ErrorCode, ExecutionState, Router};
use crate::service::agent_manager::ownership::Barrier;

/// No Agent of the paused Workspaces runs, starts, or has a native process until this is dropped.
#[derive(Debug)]
pub struct WorkspacePause {
    _lanes: Vec<oneshot::Sender<()>>,
    _barrier: Barrier,
}

impl Router {
    /// Pause `workspaces` and answer `reply`, without waiting for busy lanes here.
    pub(super) async fn pause(
        &mut self,
        workspaces: Vec<String>,
        reply: oneshot::Sender<Result<Option<WorkspacePause>, ErrorCode>>,
        permit: OwnedSemaphorePermit,
    ) {
        let template = self.template.clone();
        let placed = workspaces.clone();
        let prepared = tokio::task::spawn_blocking(move || {
            let state = template.lock().map_err(|_| ErrorCode::AgentIo)?.fork(None);
            let scopes = scopes(&state, &placed)?;
            Ok((state, scopes))
        })
        .await
        .unwrap_or(Err(ErrorCode::AgentIo))
        .and_then(|(state, scopes)| {
            let (barrier, pending) = self.fences(&state, scopes)?;
            Ok((state, barrier, pending))
        });
        let (state, barrier, pending) = match prepared {
            Ok(prepared) => prepared,
            Err(error) => {
                let _ = reply.send(Err(error));
                return;
            }
        };
        self.tasks.spawn(async move {
            let _permit = permit;
            let (parked, ready) = ParkedLanes::park(pending).await;
            let result = async {
                ready?;
                let checked = workspaces.clone();
                let busy = tokio::task::spawn_blocking(move || is_busy(&state, &checked))
                    .await
                    .map_err(|_| ErrorCode::AgentIo)??;
                if busy {
                    return Ok(None);
                }
                let (lanes, closed) = parked.settle(&workspaces).await;
                closed?;
                Ok(Some(WorkspacePause {
                    _lanes: lanes,
                    _barrier: barrier,
                }))
            }
            .await;
            let _ = reply.send(result);
        });
    }
}

/// Every existing and future lane with an Agent of `workspaces`. Unlike an archive, a pause
/// leaves children in other Workspaces alone.
fn scopes(state: &ExecutionState, workspaces: &[String]) -> Result<BTreeSet<String>, ErrorCode> {
    let mut scopes: BTreeSet<_> = workspaces
        .iter()
        .map(|workspace| format!("workspace:{workspace}"))
        .collect();
    for record in state.registry.list().map_err(|_| ErrorCode::AgentIo)? {
        if is_placed(&record, workspaces) {
            scopes.insert(format!("lane:{}", state.owners.agent(&record.id)?));
            scopes.insert(format!("agent:{}", record.id));
        }
    }
    Ok(scopes)
}

fn is_busy(state: &ExecutionState, workspaces: &[String]) -> Result<bool, ErrorCode> {
    let records = state.registry.list().map_err(|_| ErrorCode::AgentIo)?;
    Ok(records.iter().any(|record| {
        is_placed(record, workspaces)
            && record.archived_at.is_none()
            && matches!(
                record.last_status,
                AgentRuntimeStatus::Running | AgentRuntimeStatus::Initializing
            )
    }))
}

fn is_placed(record: &PersistedAgentRuntimeRecord, workspaces: &[String]) -> bool {
    record
        .workspace_id
        .as_ref()
        .is_some_and(|workspace| workspaces.contains(workspace))
}
