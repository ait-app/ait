//! Resource closure between metadata archive and owned checkout removal.

use domain::workspace::protocol::directory::{
    ArchiveWarning, ProjectRemoveRequest, ProjectRemoveResult, WorkspaceArchiveInspectEntry,
    WorkspaceArchiveInspectRequest, WorkspaceArchiveInspectResult, WorkspaceArchiveRequest,
    WorkspaceArchiveResult,
};
use metadata::worktrees::service::worktrees::{
    ArchiveScope, ArchiveWorktree, PendingArchive, WorktreesError,
};
use model::methods::{GuestTarget, MethodSpec};
use model::{Context, DispatchError, ErrorCode};
use serde_json::{Value, json};

use crate::Shared;

mod guard;

/// Client methods owned by the API's archive guard.
pub(crate) const METHODS: &[MethodSpec] =
    &[MethodSpec::request("workspace.archive.inspect.request").read(GuestTarget::WorkspaceManage)];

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
                | "workspace.archive.inspect.request"
        )
    }) else {
        return Err(DispatchError::NotImplemented);
    };
    let except_agent = match &context.actor {
        model::share::Actor::Agent(id) => Some(id.clone()),
        _ => None,
    };
    let result = match context.request.method.as_str() {
        "workspace.worktree.archive.request" => {
            worktree(
                state,
                std::mem::take(&mut context.request.params),
                except_agent,
            )
            .await
        }
        "workspace.archive.inspect.request" => {
            inspect(
                state,
                std::mem::take(&mut context.request.params),
                except_agent,
            )
            .await
        }
        _ => metadata(state, &mut context).await,
    };
    context.respond(result).map_err(Into::into)
}

async fn metadata(state: &Shared, context: &mut Context<'_>) -> Result<Value, ErrorCode> {
    let method = context.request.method.clone();
    let removes_project = method == "project.remove.request";
    let except_agent = match &context.actor {
        model::share::Actor::Agent(id) => Some(id.clone()),
        _ => None,
    };
    let params = std::mem::take(&mut context.request.params);
    let _archive = state.archive.lock().await;
    if let Some(blocked) = guard_metadata(state, &method, &params, except_agent).await? {
        return Ok(blocked);
    }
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
    if state.metadata.worktrees.is_some() {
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

async fn guard_metadata(
    state: &Shared,
    method: &str,
    params: &Value,
    except_agent: Option<String>,
) -> Result<Option<Value>, ErrorCode> {
    if method == "workspace.archive.request"
        && let Ok(request) = serde_json::from_value::<WorkspaceArchiveRequest>(params.clone())
    {
        let report = guard::report(
            state,
            std::slice::from_ref(&request.workspace_id),
            except_agent,
        )
        .await?;
        let warnings = report.flat();
        if !request.force
            && warnings
                .iter()
                .any(|risk| !request.confirmed_warnings.contains(risk))
        {
            let result = WorkspaceArchiveResult {
                workspace_id: request.workspace_id,
                archived_at: None,
                error: Some(guard::SUMMARY.to_owned()),
                warnings,
            };
            return serde_json::to_value(result)
                .map(Some)
                .map_err(|_| ErrorCode::RegistryIo);
        }
    } else if method == "project.remove.request" {
        let request: ProjectRemoveRequest =
            serde_json::from_value(params.clone()).map_err(|_| ErrorCode::InvalidMessage)?;
        let project_id = request.project_id.clone();
        let ids: Vec<String> = state
            .runtime
            .run_queued(
                state.metadata.directory.clone(),
                ErrorCode::RegistryIo,
                move |directory| {
                    Ok(directory
                        .list_workspaces()
                        .map_err(|_| ErrorCode::RegistryIo)?
                        .into_iter()
                        .filter(|workspace| workspace.project_id == project_id)
                        .map(|workspace| workspace.workspace_id)
                        .collect())
                },
            )
            .await?;
        let report = guard::report(state, &ids, except_agent).await?;
        if !request.force && report.blocks() {
            let result = ProjectRemoveResult {
                project_id: request.project_id,
                accepted: false,
                removed_workspace_ids: Vec::new(),
                error: Some(guard::SUMMARY.to_owned()),
                blocked: report.blocked(),
            };
            return serde_json::to_value(result)
                .map(Some)
                .map_err(|_| ErrorCode::RegistryIo);
        }
    }
    Ok(None)
}

async fn inspect(
    state: &Shared,
    params: Value,
    except_agent: Option<String>,
) -> Result<Value, ErrorCode> {
    let request: WorkspaceArchiveInspectRequest =
        serde_json::from_value(params).map_err(|_| ErrorCode::InvalidMessage)?;
    let _archive = state.archive.lock().await;
    let report = guard::report(state, &request.workspace_ids, except_agent).await?;
    let results = request
        .workspace_ids
        .into_iter()
        .map(|workspace_id| {
            if report.is_missing(&workspace_id) {
                WorkspaceArchiveInspectEntry {
                    error: Some(format!("Workspace not found: {workspace_id}")),
                    workspace_id,
                    warnings: Vec::new(),
                }
            } else {
                WorkspaceArchiveInspectEntry {
                    warnings: report.warnings_for(&workspace_id),
                    workspace_id,
                    error: None,
                }
            }
        })
        .collect();
    serde_json::to_value(WorkspaceArchiveInspectResult {
        results,
        error: None,
    })
    .map_err(|_| ErrorCode::RegistryIo)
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

async fn worktree(
    state: &Shared,
    params: Value,
    except_agent: Option<String>,
) -> Result<Value, ErrorCode> {
    let (input, force) = metadata::worktrees::rpc::worktrees::archive_input_from_params(params)?;
    let _archive = state.archive.lock().await;
    if state.metadata.worktrees.is_some() {
        let probe = input.clone();
        let guard = state
            .runtime
            .run_queued(
                state.metadata.worktrees.clone(),
                ErrorCode::RegistryIo,
                move |worktrees| Ok(worktrees.archive_guard_input(&probe)),
            )
            .await?;
        match guard {
            Ok(selection) => {
                let report = guard::report_from_selection(state, selection, except_agent).await?;
                if !force && report.blocks() {
                    return Ok(blocked_failure(&report.flat()));
                }
            }
            Err(error) => return Ok(failure(&error, &[])),
        }
    }
    let plan = match begin(state, input).await? {
        Ok(plan) => plan,
        Err(error) => return Ok(failure(&error, &[])),
    };
    let agents = retire(state, plan.workspace_ids.clone()).await?;
    let plan = teardown(state, plan).await?;
    match finish(state, plan).await? {
        Ok(()) => Ok(json!({"success":true,"removedAgents":agents,"error":null})),
        Err(error) => Ok(failure(&error, &[])),
    }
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

fn failure(error: &WorktreesError, warnings: &[ArchiveWarning]) -> Value {
    let mut value = json!({
        "success": false,
        "removedAgents": [],
        "error": metadata::worktrees::rpc::worktrees::checkout_error(error),
    });
    if !warnings.is_empty() {
        value["warnings"] = json!(warnings);
    }
    value
}

fn blocked_failure(warnings: &[ArchiveWarning]) -> Value {
    json!({
        "success": false,
        "removedAgents": [],
        "error": {"code": "NOT_ALLOWED", "message": guard::SUMMARY},
        "warnings": warnings,
    })
}

#[cfg(test)]
mod tests;
