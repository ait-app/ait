use std::time::{Duration, Instant};

use tokio::sync::{mpsc, oneshot};

use super::operation::{Access, Operation};
use super::{Command, ErrorCode, ExecutionState, voice};

/// Drain cadence while a native turn may emit events that clients are waiting for.
const ACTIVE_POLL: Duration = Duration::from_millis(25);
/// Retry and audit cadence for idle sessions and lanes without native resources.
const IDLE_POLL: Duration = Duration::from_millis(250);
/// Lanes without native resources or queued work are reclaimed after this quiet period.
const IDLE_EXPIRY: Duration = Duration::from_secs(30);

pub(super) struct Fence {
    pub(super) ready: oneshot::Sender<()>,
    /// Ends the wait and names Workspaces whose native sessions the lane closes.
    pub(super) resume: oneshot::Receiver<Vec<String>>,
    pub(super) done: oneshot::Sender<Result<(), ErrorCode>>,
    pub(super) complete: oneshot::Receiver<()>,
}

pub(super) enum Message {
    Fence(Fence),
    Request(Command),
    Shutdown(oneshot::Sender<Result<(), ErrorCode>>),
}

pub(super) async fn serve(
    mut state: ExecutionState,
    mut commands: mpsc::Receiver<Message>,
    barriers: Vec<tokio_util::sync::CancellationToken>,
) {
    for barrier in barriers {
        barrier.cancelled().await;
    }
    let mut activity = Instant::now();
    // The first poll is immediate so a lane woken for queued input dispatches it at once.
    let mut next_poll = tokio::time::Instant::now();
    loop {
        let (step, polled) = tokio::select! {
            message = commands.recv() => (match message {
                Some(Message::Fence(fence)) => {
                    let _ = state.owners.pending(&state.manager.owned_agents());
                    let _ = fence.ready.send(());
                    let close = fence.resume.await.unwrap_or_default();
                    match reconcile(state, close).await {
                        Ok((next, result)) => {
                            let _ = fence.done.send(result);
                            let _ = fence.complete.await;
                            Ok(next)
                        }
                        Err(error) => { let _ = fence.done.send(Err(error)); Err(error) }
                    }
                }
                Some(Message::Request(command)) => {
                    activity = Instant::now();
                    request(state, command, true).await
                }
                Some(Message::Shutdown(reply)) => {
                    let result = close(state).await;
                    let _ = reply.send(result);
                    break;
                }
                None => { let _ = close(state).await; break; }
            }, false),
            () = tokio::time::sleep_until(next_poll) => {
                if commands.is_empty() && !state.manager.has_sessions()
                    && state.preset_lookups.is_empty() && state.pending_voices.is_empty()
                    && state.pending_creations.is_empty() && state.pending_preparations.is_empty()
                    && state.child_controls.is_empty()
                    && activity.elapsed() > IDLE_EXPIRY {
                    commands.close();
                    let _ = close(state).await;
                    break;
                }
                (poll(state, commands.is_empty()).await, true)
            }
        };
        match step {
            Ok(next) => state = next,
            Err(_) => break,
        }
        let cadence = if state.manager.has_active_turns()
            || !state.preset_lookups.is_empty()
            || !state.pending_voices.is_empty()
            || !state.pending_creations.is_empty()
            || !state.pending_preparations.is_empty()
            || !state.child_controls.is_empty()
        {
            ACTIVE_POLL
        } else {
            IDLE_POLL
        };
        // A request that starts a turn brings the next drain forward; it never postpones one.
        let due = tokio::time::Instant::now() + cadence;
        next_poll = if polled { due } else { next_poll.min(due) };
    }
}

async fn reconcile(
    mut state: ExecutionState,
    close: Vec<String>,
) -> Result<(ExecutionState, Result<(), ErrorCode>), ErrorCode> {
    let handle = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || {
        handle.block_on(async move {
            state.manager.hold_events();
            state.observe_messages();
            let result = async {
                state.manager.reconcile().await?;
                state.manager.close_workspaces(&close).await
            }
            .await
            .map_err(|_| ErrorCode::AgentIo);
            let _ = state.commit();
            (state, result)
        })
    })
    .await
    .map_err(|_| ErrorCode::AgentIo)
}

pub(super) async fn request(
    mut state: ExecutionState,
    command: Command,
    owned: bool,
) -> Result<ExecutionState, ErrorCode> {
    let handle = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || {
        handle.block_on(async move {
            if let Command::Request {
                method,
                params,
                reply,
                cancel,
                realtime,
                permit,
                queued,
            } = command
            {
                let _permit = permit;
                // A request can change anything an observation shows.
                state.observed = None;
                let started = Instant::now();
                let queue_ms = queued.elapsed().as_millis();
                if owned {
                    let _ = state.owners.pending(&state.manager.owned_agents());
                    state.observe_messages();
                    let prepared = async {
                        state.manager.reconcile().await?;
                        state.manager.poll().await
                    }
                    .await;
                    if prepared.is_err() {
                        let _ = state.publish();
                        let _ = reply.send(Err(ErrorCode::AgentIo));
                        return state;
                    }
                }
                Box::pin(voice::dispatch(
                    &mut state,
                    method,
                    params,
                    (reply, cancel, realtime),
                ))
                .await;
                state.settle_preset_selections();
                if !state.child_controls.is_empty() {
                    state.observe_messages();
                    let _ = state.manager.poll().await;
                    state.settle_child_controls();
                }
                tracing::debug!(
                    method = method.as_str(),
                    class = class(method, owned),
                    queue_ms,
                    execution_ms = started.elapsed().as_millis(),
                    "provider.request.completed"
                );
            }
            state
        })
    })
    .await
    .map_err(|_| ErrorCode::AgentIo)
}

async fn poll(
    mut state: ExecutionState,
    commands_empty: bool,
) -> Result<ExecutionState, ErrorCode> {
    let handle = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || {
        handle.block_on(async move {
            let started = Instant::now();
            // Events of this drain wait until its observations are published below.
            state.manager.hold_events();
            state.observe_messages();
            // A background drain never fails the lane, so its errors are logged instead of dropped.
            if let Err(error) = state.manager.reconcile().await {
                tracing::warn!(error = ?error, "Agent reconcile failed");
            }
            if let Err(error) = state.manager.poll().await {
                tracing::warn!(error = ?error, "Agent poll failed");
            }
            state.settle_preset_selections();
            Box::pin(voice::settle(&mut state)).await;
            voice::settle_creations(&mut state);
            Box::pin(voice::settle_preparations(&mut state)).await;
            state.settle_child_controls();
            // Fence queued recovery admission before native I/O, just like foreground requests.
            let pending = state
                .manager
                .owned_agents()
                .into_iter()
                .filter_map(|id| match state.manager.has_pending_input(&id) {
                    Ok(true) => Some(id),
                    Ok(false) => None,
                    Err(error) => {
                        tracing::warn!(agent_id = %id, error = ?error, "Agent admission state failed");
                        None
                    }
                })
                .collect::<Vec<_>>();
            if let Err(error) = state.owners.pending(&pending) {
                tracing::warn!(error = ?error, "Agent admission observation failed");
            }
            if let Err(error) = state.manager.dispatch_pending_inputs().await {
                tracing::warn!(error = ?error, "Queued Agent input dispatch failed");
            }
            if commands_empty
                && state.preset_lookups.is_empty()
                && state.pending_voices.is_empty()
                && state.pending_creations.is_empty()
                && state.pending_preparations.is_empty()
                && state.child_controls.is_empty()
                && let Err(error) = state.manager.release_idle_sessions().await
            {
                tracing::warn!(error = ?error, "Idle Agent transport release failed");
            }
            if let Err(error) = state.commit_drain(!pending.is_empty()) {
                tracing::warn!(error = ?error, "Agent state publication failed");
            }
            if state.manager.has_sessions() {
                tracing::debug!(
                    elapsed_ms = started.elapsed().as_millis(),
                    "provider.events.committed"
                );
            }
            state
        })
    })
    .await
    .map_err(|_| ErrorCode::AgentIo)
}

fn class(method: Operation, owned: bool) -> &'static str {
    if matches!(method.access(), Access::Catalog | Access::Discovery) {
        return "catalog";
    }
    if method.access() == Access::Timeline && owned {
        return "history";
    }
    if !owned {
        return "read";
    }
    if matches!(
        method,
        Operation::Create
            | Operation::Resume
            | Operation::Refresh
            | Operation::Rewind
            | Operation::WorkspaceCreate
    ) {
        return "lifecycle";
    }
    "foreground"
}

async fn close(mut state: ExecutionState) -> Result<(), ErrorCode> {
    let handle = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || {
        handle.block_on(async move {
            state.manager.hold_events();
            state.observe_messages();
            let result = state
                .manager
                .close_all()
                .await
                .map_err(|_| ErrorCode::AgentIo);
            let _ = state.commit();
            state.manager.release_owner();
            result
        })
    })
    .await
    .map_err(|_| ErrorCode::AgentIo)?
}
