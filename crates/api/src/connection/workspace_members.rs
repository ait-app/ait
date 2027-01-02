//! Composition of a super workspace member change with the member's setup or teardown.

use std::sync::Arc;

use metadata::dispatch::State;
use metadata::worktrees::rpc::worktrees::{member_request, workspace_reply};
use metadata::worktrees::service::worktrees::members::{MemberEdit, setup_in_progress};
use metadata::worktrees::service::worktrees::{Worktrees, WorktreesError};
use model::methods::Method;
use model::outbound::QueueError;
use model::{Context, ErrorCode, ServerMessage};
use serde_json::{Value, json};
use tracing::Instrument;

use crate::Shared;

/// The two member changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Change {
    Add,
    Remove,
}

/// Add a project to a super workspace or remove one from it.
///
/// The work is tracked apart from the connection: a checkout or a teardown may take minutes,
/// and a connection that closes meanwhile must not leave an added member without its setup.
///
/// # Errors
/// Returns an encoding or queue failure when a refusal cannot be delivered.
pub(super) fn request(
    method: &Method,
    mut context: Context,
    state: &Shared,
) -> Result<(), QueueError> {
    let change = match method.split() {
        ("workspace", "member.add") => Change::Add,
        ("workspace", "member.remove") => Change::Remove,
        _ => return context.respond(Err(ErrorCode::MethodNotFound)),
    };
    let params = std::mem::take(&mut context.request.params);
    let input = match member_request(params) {
        Ok(input) => input,
        Err(error) => return context.respond(Err(error.into())),
    };
    let outbound = context.outbound.clone();
    let request_id = context.request.id.clone();
    let metadata = state.metadata.clone();
    drop(context);
    state.tasks.spawn(
        async move {
            let result = execute(&metadata, change, input.workspace_id, input.project_id).await;
            let event = result
                .as_ref()
                .ok()
                .map(|value| &value["workspace"])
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

async fn execute(
    state: &State,
    change: Change,
    workspace_id: String,
    project_id: String,
) -> Result<Value, ErrorCode> {
    let outcome = match apply(state, change, workspace_id.clone(), project_id).await? {
        Ok(()) => describe(state, workspace_id).await?,
        Err(error) => Err(error),
    };
    workspace_reply(outcome).map_err(Into::into)
}

/// Change the members and run the setup or teardown of the one concerned.
///
/// The edit is held until the setup of an added member has started, so that a following
/// change finds it running.
async fn apply(
    state: &State,
    change: Change,
    workspace_id: String,
    project_id: String,
) -> Result<Result<(), WorktreesError>, ErrorCode> {
    let edit = match worktrees(state, move |worktrees| {
        worktrees.begin_member_edit(&workspace_id)
    })
    .await?
    {
        Ok(edit) => Arc::new(edit),
        Err(error) => return Ok(Err(error)),
    };
    if setup_running(state, &edit).await? {
        return Ok(Err(setup_in_progress()));
    }
    match change {
        Change::Add => add(state, edit, project_id).await,
        Change::Remove => remove(state, edit, project_id).await,
    }
}

async fn add(
    state: &State,
    edit: Arc<MemberEdit>,
    project_id: String,
) -> Result<Result<(), WorktreesError>, ErrorCode> {
    let (claimed, added) = (edit.clone(), project_id.clone());
    let stored = worktrees(state, move |worktrees| {
        worktrees.add_member(&claimed, &added, &now())
    })
    .await?;
    if let Err(error) = stored {
        return Ok(Err(error));
    }
    // Setup is a separate workspace resource; its failure does not undo the member.
    let started = state
        .runtime
        .run_queued(
            state.workspace_automation.clone(),
            ErrorCode::RegistryIo,
            move |automation| {
                let started = automation.start_member_setup(edit.workspace_id(), &project_id);
                Ok((edit, started))
            },
        )
        .await;
    match started {
        Ok((_, Ok(true))) => {}
        Ok((edit, Ok(false))) => tracing::warn!(
            workspace_id = edit.workspace_id(),
            "The setup of the added member did not run"
        ),
        Ok((edit, Err(error))) => tracing::warn!(
            workspace_id = edit.workspace_id(),
            %error,
            "The setup of the added member did not start"
        ),
        Err(error) => tracing::warn!(?error, "The setup of an added member did not start"),
    }
    Ok(Ok(()))
}

async fn remove(
    state: &State,
    edit: Arc<MemberEdit>,
    project_id: String,
) -> Result<Result<(), WorktreesError>, ErrorCode> {
    let (claimed, removed) = (edit.clone(), project_id.clone());
    let target = worktrees(state, move |worktrees| {
        worktrees.removable_member(&claimed, &removed)
    })
    .await?;
    match target {
        Ok(workspace) => super::workspace_archive::run_teardown(state, workspace).await?,
        Err(error) => return Ok(Err(error)),
    }
    let stored = worktrees(state, move |worktrees| {
        worktrees.remove_member(&edit, &project_id, &now())
    })
    .await?;
    Ok(stored.map(|_| ()))
}

/// The descriptor `workspace.get` gives, so that the update keeps the live status of a
/// Workspace whose Agents run on.
async fn describe(
    state: &State,
    workspace_id: String,
) -> Result<Result<Value, WorktreesError>, ErrorCode> {
    let params = json!({"workspaceId":workspace_id});
    let mut target = state
        .runtime
        .run_queued(
            state.directory.clone(),
            ErrorCode::RegistryIo,
            move |directory| {
                let method = Method::from("workspace.get.request");
                metadata::directory::rpc::directory::execute(directory, &method, params)
                    .map_err(Into::into)
            },
        )
        .await?;
    Ok(match target["workspace"].take() {
        // Archived since the change.
        Value::Null => Err(WorktreesError::UnknownWorkspace(workspace_id)),
        workspace => Ok(workspace),
    })
}

async fn setup_running(state: &State, edit: &Arc<MemberEdit>) -> Result<bool, ErrorCode> {
    let edit = edit.clone();
    state
        .runtime
        .run_queued(
            state.workspace_automation.clone(),
            ErrorCode::RegistryIo,
            move |automation| Ok(automation.setup_running(edit.workspace_id())),
        )
        .await
}

/// Run one call of the worktree service on the shared blocking budget.
pub(super) async fn worktrees<R: Send + 'static>(
    state: &State,
    call: impl FnOnce(&Worktrees) -> Result<R, WorktreesError> + Send + 'static,
) -> Result<Result<R, WorktreesError>, ErrorCode> {
    state
        .runtime
        .run_queued(
            state.worktrees.clone(),
            ErrorCode::RegistryIo,
            move |worktrees| Ok(call(worktrees)),
        )
        .await
}

pub(super) fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

#[cfg(test)]
mod tests;
