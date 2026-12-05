//! Resource closure between metadata archive and owned checkout removal.

use metadata::worktrees::rpc::worktrees::{archive_result, retained_checkout};
use metadata::worktrees::service::worktrees::{
    ArchiveScope, ArchiveWorktree, ArchivedWorktree, PendingArchive, WorktreesError,
};
use model::{Context, DispatchError, ErrorCode};
use serde_json::Value;

use crate::Shared;

pub(super) async fn request(
    context: &mut Option<Context<'_>>,
    state: &Shared,
) -> Result<(), DispatchError> {
    if context.is_none() {
        return Ok(());
    }
    let Some(mut context) = context.take_if(|context| {
        matches!(
            context.request.method.as_str(),
            "workspace.archive.request"
                | "project.remove.request"
                | "workspace.worktree.archive.request"
        )
    }) else {
        return Err(DispatchError::NotImplemented);
    };
    let result = if context.request.method == "workspace.worktree.archive.request" {
        worktree(state, std::mem::take(&mut context.request.params)).await
    } else {
        metadata(state, &mut context).await
    };
    context.respond(result).map_err(Into::into)
}

async fn metadata(state: &Shared, context: &mut Context<'_>) -> Result<Value, ErrorCode> {
    let method = context.request.method.clone();
    let removes_project = method == "project.remove.request";
    let mut params = std::mem::take(&mut context.request.params);
    // Only a person archiving one Workspace can confirm losing its unsaved work; the directory
    // request type does not know the field.
    let discard_unsaved = params
        .as_object_mut()
        .and_then(|params| params.remove("discardUnsaved"))
        .and_then(|discard| discard.as_bool())
        .unwrap_or(false)
        && !removes_project;
    let (mut value, workspace_ids) = state
        .runtime
        .run_queued(
            state.metadata.directory.clone(),
            ErrorCode::RegistryIo,
            move |directory| prepare_metadata(directory, &method, params),
        )
        .await?;
    if removes_project
        && value["accepted"] == true
        && let Some(project_id) = value["projectId"].as_str()
    {
        // A removed project is no longer shared; its workspaces follow through `retire`.
        state.shares.forget(
            model::share::ResourceKind::Project,
            &[project_id.to_owned()],
        );
    }
    let mut plans = Vec::new();
    if state.metadata.worktrees.is_some() {
        for workspace_id in &workspace_ids {
            let input = ArchiveWorktree {
                workspace_id: Some(workspace_id.clone()),
                scope: ArchiveScope::Workspace,
                worktree_path: None,
                repo_root: None,
                worktree_slug: None,
                branch_name: None,
                discard_unsaved,
            };
            plans.push(
                begin(state, input)
                    .await?
                    .map_err(|_| ErrorCode::RegistryIo)?,
            );
        }
    }
    retire(state, workspace_ids).await?;
    for plan in plans {
        let plan = teardown(state, plan).await?;
        let archived = finish(state, plan)
            .await?
            .map_err(|_| ErrorCode::RegistryIo)?;
        if !removes_project && let Some(retained) = archived.retained_checkout() {
            value["retainedCheckout"] = retained_checkout(retained)?;
        }
    }
    Ok(value)
}

fn prepare_metadata(
    directory: &mut metadata::directory::service::directory::Directory,
    method: &str,
    params: Value,
) -> Result<(Value, Vec<String>), ErrorCode> {
    let mut ids = if method == "project.remove.request" {
        let project = params["projectId"]
            .as_str()
            .ok_or(ErrorCode::InvalidMessage)?;
        // Include archived records so a retry can finish native cleanup after partial failure.
        directory
            .list_workspaces()
            .map_err(|_| ErrorCode::RegistryIo)?
            .into_iter()
            .filter(|workspace| workspace.project_id == project)
            .map(|workspace| workspace.workspace_id)
            .collect()
    } else {
        Vec::new()
    };
    let value = metadata::directory::rpc::directory::execute(directory, method, params)?;
    if method == "workspace.archive.request"
        && value["archivedAt"].is_string()
        && let Some(id) = value["workspaceId"].as_str()
    {
        ids.push(id.to_owned());
    }
    Ok((value, ids))
}

async fn worktree(state: &Shared, params: Value) -> Result<Value, ErrorCode> {
    let request = serde_json::from_value(params).map_err(|_| ErrorCode::InvalidMessage)?;
    let plan = match begin(
        state,
        metadata::worktrees::rpc::worktrees::archive_input(request),
    )
    .await?
    {
        Ok(plan) => plan,
        Err(error) => return archive_result(Err(&error), Vec::new()),
    };
    let agents = retire(state, plan.workspace_ids.clone()).await?;
    let plan = teardown(state, plan).await?;
    archive_result(finish(state, plan).await?.as_ref(), agents)
}

async fn begin(
    state: &Shared,
    input: ArchiveWorktree,
) -> Result<Result<PendingArchive, WorktreesError>, ErrorCode> {
    state
        .runtime
        .run_queued(
            state.metadata.worktrees.clone(),
            ErrorCode::RegistryIo,
            move |worktrees| Ok(worktrees.begin_archive(&input, &chrono::Utc::now().to_rfc3339())),
        )
        .await
}

async fn finish(
    state: &Shared,
    plan: PendingArchive,
) -> Result<Result<ArchivedWorktree, WorktreesError>, ErrorCode> {
    state
        .runtime
        .run_queued(
            state.metadata.worktrees.clone(),
            ErrorCode::RegistryIo,
            move |worktrees| Ok(worktrees.finish_archive(plan)),
        )
        .await
}

/// Run `worktree.teardown` of a checkout the plan will remove, after its processes are retired.
///
/// Teardown is best effort: a configuration error or failing command is logged and the
/// archive continues, so a broken teardown can never pin a worktree on disk. Commands run on
/// a blocking thread without holding the worktree or automation service.
/// # Errors
/// Returns runtime admission failures while selecting or preparing the teardown.
async fn teardown(state: &Shared, plan: PendingArchive) -> Result<PendingArchive, ErrorCode> {
    let (target, plan) = state
        .runtime
        .run_queued(
            state.metadata.worktrees.clone(),
            ErrorCode::RegistryIo,
            move |worktrees| Ok((worktrees.teardown_workspace(&plan), plan)),
        )
        .await?;
    let workspace = match target {
        Ok(Some(workspace)) => workspace,
        Ok(None) => return Ok(plan),
        Err(error) => {
            tracing::warn!(%error, "could not select the Workspace for worktree teardown");
            return Ok(plan);
        }
    };
    if state.metadata.workspace_automation.is_none() {
        return Ok(plan);
    }
    let workspace_id = workspace.workspace_id.clone();
    let job = state
        .runtime
        .run_queued(
            state.metadata.workspace_automation.clone(),
            ErrorCode::RegistryIo,
            move |automation| Ok(automation.prepare_teardown(&workspace)),
        )
        .await?;
    let result = match job {
        Ok(Some(job)) => {
            tokio::task::spawn_blocking(move || job.run().map_err(|error| error.to_string()))
                .await
                .unwrap_or_else(|_| Err("teardown thread panicked".to_owned()))
        }
        Ok(None) => Ok(()),
        Err(error) => Err(error.to_string()),
    };
    if let Err(error) = result {
        tracing::warn!(
            workspace_id = %workspace_id,
            %error,
            "Worktree teardown failed; removing the checkout anyway"
        );
    }
    Ok(plan)
}

async fn retire(state: &Shared, workspace_ids: Vec<String>) -> Result<Vec<String>, ErrorCode> {
    if workspace_ids.is_empty() {
        return Ok(Vec::new());
    }
    // Retired workspaces are no longer shared; their guests leave before resources close.
    state
        .shares
        .forget(model::share::ResourceKind::Workspace, &workspace_ids);
    if let Some(bots) = &state.bot.bots {
        bots.retire(&workspace_ids).await?;
    }
    let agents =
        provider::dispatch::retire_workspaces(&state.provider, workspace_ids.clone()).await?;
    terminal::dispatch::reconcile_workspaces(&state.terminal, workspace_ids.clone()).await?;
    if state.metadata.workspace_automation.is_some() {
        state
            .runtime
            .run_queued(
                state.metadata.workspace_automation.clone(),
                ErrorCode::RegistryIo,
                move |automation| {
                    automation
                        .close_workspaces(&workspace_ids)
                        .map_err(|_| ErrorCode::RegistryIo)
                },
            )
            .await?;
    }
    Ok(agents)
}

#[cfg(test)]
mod tests;
