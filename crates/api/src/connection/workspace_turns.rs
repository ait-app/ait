//! Composition of going back to the files of a turn with the Agents that use them.

use metadata::dispatch::State;
use metadata::worktrees::rpc::worktrees::{
    created_descriptor, fork_request, rewind_reply, rewind_request, workspace_reply,
};
use metadata::worktrees::service::worktrees::WorktreesError;
use metadata::worktrees::service::worktrees::turns::ForkWorkspace;
use model::methods::Method;
use model::outbound::QueueError;
use model::{Context, ErrorCode, ServerMessage};
use serde_json::{Value, json};
use tracing::Instrument;

use super::workspace_members::{now, worktrees};
use crate::Shared;

/// The two uses of a checkpoint.
#[derive(Debug, Clone)]
enum Change {
    Rewind {
        workspace_id: String,
        commit: String,
    },
    Fork(ForkWorkspace),
}

/// Rewind the files of a Workspace to a turn, or create a Workspace from them.
///
/// The work is tracked apart from the connection: one that closes meanwhile must neither leave
/// Agents paused nor a new Workspace without its setup.
///
/// # Errors
/// Returns an encoding or queue failure when a refusal cannot be delivered.
pub(super) fn request(
    method: &Method,
    mut context: Context,
    state: &Shared,
) -> Result<(), QueueError> {
    let params = std::mem::take(&mut context.request.params);
    let decoded = match method.split() {
        ("workspace", "turn.rewind") => rewind_request(params).map(|request| Change::Rewind {
            workspace_id: request.workspace_id,
            commit: request.commit,
        }),
        ("workspace", "turn.fork") => fork_request(params).map(Change::Fork),
        _ => return context.respond(Err(ErrorCode::MethodNotFound)),
    };
    let change = match decoded {
        Ok(change) => change,
        Err(error) => return context.respond(Err(error.into())),
    };
    let outbound = context.outbound.clone();
    let request_id = context.request.id.clone();
    let metadata = state.metadata.clone();
    let provider = state.provider.clone();
    drop(context);
    state.tasks.spawn(
        async move {
            let result = match change {
                Change::Rewind {
                    workspace_id,
                    commit,
                } => rewind(&metadata, &provider, workspace_id, commit).await,
                Change::Fork(input) => fork(&metadata, input).await,
            };
            let event = result
                .as_ref()
                .ok()
                .and_then(|value| value.get("workspace"))
                .filter(|workspace| !workspace.is_null())
                .map(|workspace| json!({"kind":"upsert","workspace":workspace}));
            let _ = outbound.respond(request_id, result);
            if let Some(params) = event {
                let _ = outbound.send(&ServerMessage::Event {
                    method: "workspace.update".to_owned(),
                    params,
                });
            }
        }
        .instrument(tracing::Span::current()),
    );
    Ok(())
}

async fn rewind(
    state: &State,
    provider: &provider::dispatch::State,
    workspace_id: String,
    commit: String,
) -> Result<Value, ErrorCode> {
    let outcome = replace_files(state, provider, workspace_id, commit.clone()).await?;
    rewind_reply(commit, outcome).map_err(Into::into)
}

/// Replace the files while no Agent uses them. The pause ends in every case, and the next
/// input resumes the sessions it closed.
async fn replace_files(
    state: &State,
    provider: &provider::dispatch::State,
    workspace_id: String,
    commit: String,
) -> Result<Result<(), WorktreesError>, ErrorCode> {
    let target = match worktrees(state, move |worktrees| {
        worktrees.rewind_target(&workspace_id)
    })
    .await?
    {
        Ok(target) => target,
        Err(error) => return Ok(Err(error)),
    };
    let paused =
        provider::dispatch::pause_workspaces(provider, target.workspace_ids.clone()).await?;
    let Some(_pause) = paused else {
        return Ok(Err(WorktreesError::WorkspaceBusy));
    };
    worktrees(state, move |worktrees| worktrees.rewind(&target, &commit)).await
}

async fn fork(state: &State, input: ForkWorkspace) -> Result<Value, ErrorCode> {
    let created = match worktrees(state, move |worktrees| worktrees.fork(&input, &now())).await? {
        Ok(created) => created,
        Err(error) => return workspace_reply(Err(error)).map_err(Into::into),
    };
    let workspace_id = created.workspace.workspace_id.clone();
    // Setup is a separate workspace resource; its failure does not undo the Workspace.
    let started = state
        .runtime
        .run_queued(
            state.workspace_automation.clone(),
            ErrorCode::RegistryIo,
            move |automation| Ok(automation.start_created_setup(&workspace_id).map(drop)),
        )
        .await;
    if !matches!(started, Ok(Ok(()))) {
        tracing::warn!(
            workspace_id = created.workspace.workspace_id,
            "The setup of a forked workspace did not start"
        );
    }
    let descriptor = created_descriptor(&created)?;
    workspace_reply(Ok(descriptor)).map_err(Into::into)
}

#[cfg(test)]
mod tests;
