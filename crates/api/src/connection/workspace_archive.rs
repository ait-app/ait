//! Resource closure between metadata archive and owned checkout removal.

use domain::workspace::records::PersistedWorkspaceRecord;
use metadata::worktrees::service::worktrees::{
    ArchiveScope, ArchiveWorktree, PendingArchive, WorktreesError,
};
use model::methods::Method;
use model::outbound::QueueError;
use model::{Context, ErrorCode};
use serde_json::{Value, json};

use crate::Shared;

/// Archive a Workspace, Project or worktree, closing its resources before checkout removal.
///
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn request(
    method: Method,
    mut context: Context,
    state: &Shared,
) -> Result<(), QueueError> {
    let result = if method.split() == ("workspace", "worktree.archive") {
        worktree(state, std::mem::take(&mut context.request.params)).await
    } else {
        metadata(state, method, &mut context).await
    };
    context.respond(result)
}

async fn metadata(
    state: &Shared,
    method: Method,
    context: &mut Context,
) -> Result<Value, ErrorCode> {
    let removes_project = method.split().0 == "project";
    let params = std::mem::take(&mut context.request.params);
    let (value, workspace_ids) = state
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
    for workspace_id in &workspace_ids {
        let input = ArchiveWorktree {
            workspace_id: Some(workspace_id.clone()),
            scope: ArchiveScope::Workspace,
            worktree_path: None,
            repo_root: None,
            worktree_slug: None,
            branch_name: None,
        };
        plans.push(
            begin(state, input)
                .await?
                .map_err(|_| ErrorCode::RegistryIo)?,
        );
    }
    retire(state, workspace_ids).await?;
    for plan in plans {
        let plan = teardown(state, plan).await?;
        finish(state, plan)
            .await?
            .map_err(|_| ErrorCode::RegistryIo)?;
    }
    Ok(value)
}

fn prepare_metadata(
    directory: &mut metadata::directory::service::directory::Directory,
    method: &Method,
    params: Value,
) -> Result<(Value, Vec<String>), ErrorCode> {
    let mut ids = if method.split().0 == "project" {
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
    if method.split() == ("workspace", "archive")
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
        Err(error) => return Ok(failure(&error)),
    };
    match complete(state, plan).await? {
        Ok(agents) => Ok(json!({"success":true,"removedAgents":agents,"error":null})),
        Err(error) => Ok(failure(&error)),
    }
}

impl crate::Api {
    /// Archive `workspace` after the host observed the merge of `url` and its grace period.
    /// Completes the same Agent, Bot and checkout cleanup as a manual worktree archive.
    ///
    /// # Errors
    /// Returns a runtime, stale target, registry or resource cleanup failure.
    pub async fn archive_merged_workspace(
        &self,
        workspace: String,
        url: String,
    ) -> Result<(), ErrorCode> {
        let state = &self.shared;
        let plan = state
            .runtime
            .run_queued(
                state.metadata.worktrees.clone(),
                ErrorCode::RegistryIo,
                move |worktrees| {
                    worktrees
                        .begin_merged_archive(&workspace, &url, chrono::Utc::now())
                        .map_err(|_| ErrorCode::RegistryIo)
                },
            )
            .await?;
        complete(state, plan)
            .await?
            .map(|_| ())
            .map_err(|_| ErrorCode::RegistryIo)
    }
}

async fn complete(
    state: &Shared,
    plan: PendingArchive,
) -> Result<Result<Vec<String>, WorktreesError>, ErrorCode> {
    let agents = retire(state, plan.workspace_ids.clone()).await?;
    let plan = teardown(state, plan).await?;
    Ok(finish(state, plan).await?.map(|()| agents))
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
) -> Result<Result<(), WorktreesError>, ErrorCode> {
    state
        .runtime
        .run_queued(
            state.metadata.worktrees.clone(),
            ErrorCode::RegistryIo,
            move |worktrees| Ok(worktrees.finish_archive(plan).map(|_| ())),
        )
        .await
}

/// Run `worktree.teardown` of a checkout the plan will remove, after its processes are retired.
///
/// Teardown is best effort: a configuration error or failing command is logged and the
/// archive continues, so a broken teardown can never pin a worktree on disk.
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
    run_teardown(&state.metadata, workspace).await?;
    Ok(plan)
}

/// Run `worktree.teardown` in the checkouts of `workspace` on a blocking thread, without
/// holding the worktree or automation service. A failure is logged only.
/// # Errors
/// Returns runtime admission failures while preparing the teardown.
pub(super) async fn run_teardown(
    metadata: &metadata::dispatch::State,
    workspace: PersistedWorkspaceRecord,
) -> Result<(), ErrorCode> {
    let workspace_id = workspace.workspace_id.clone();
    let job = metadata
        .runtime
        .run_queued(
            metadata.workspace_automation.clone(),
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
    Ok(())
}

async fn retire(state: &Shared, workspace_ids: Vec<String>) -> Result<Vec<String>, ErrorCode> {
    if workspace_ids.is_empty() {
        return Ok(Vec::new());
    }
    // Retired workspaces are no longer shared; their guests leave before resources close.
    state
        .shares
        .forget(model::share::ResourceKind::Workspace, &workspace_ids);
    state.bot.bots.retire(&workspace_ids).await?;
    let agents =
        provider::dispatch::retire_workspaces(&state.provider, workspace_ids.clone()).await?;
    terminal::dispatch::reconcile_workspaces(&state.terminal, workspace_ids.clone()).await?;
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
    Ok(agents)
}

fn failure(error: &WorktreesError) -> Value {
    json!({"success":false,"removedAgents":[],"error":metadata::worktrees::rpc::worktrees::checkout_error(error)})
}

#[cfg(test)]
mod tests;
