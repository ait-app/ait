//! Protect owner-managed configuration and bind remote reads to the shared checkout.

use std::path::{Path, PathBuf};

use domain::workspace::provisioning::{LEGACY_PROJECT_CONFIG_FILE_NAME, PROJECT_CONFIG_FILE_NAME};
use domain::workspace::records::PersistedWorkspaceRecord;
use model::ErrorCode;
use model::share::ResourceKind;
use serde_json::Value;

use super::{Session, inside, notepad_workspace};
use crate::Shared;
use crate::guest::Reach;
use crate::shares::rpc::{active_project, active_workspace, all_workspaces};

/// Check additional owner-only effects of otherwise scoped requests.
/// # Errors
/// Returns `Forbidden` for owner-only effects or unverified paths/repositories, and service errors.
pub(super) async fn check(
    session: &Session,
    state: &Shared,
    method: &str,
    params: &Value,
) -> Result<(), ErrorCode> {
    match method {
        "workspace.archive.request" | "workspace.worktree.archive.request" => {
            archive(session, state, method, params).await
        }
        "fs.file.write.request"
        | "fs.file.edit.request"
        | "fs.entry.create.request"
        | "fs.entry.rename.request"
        | "fs.entry.duplicate.request"
        | "fs.entry.delete.request" => configuration(session, state, method, params).await,
        "checkout.pr.timeline.request"
        | "checkout.forge.get_check_details.request"
        | "checkout.github.get_check_details.request" => repository(session, state, params).await,
        _ => Ok(()),
    }
}

async fn archive(
    session: &Session,
    state: &Shared,
    method: &str,
    params: &Value,
) -> Result<(), ErrorCode> {
    let Some(project) = session.project_id() else {
        return Ok(());
    };
    let workspace = params["workspaceId"].as_str();
    let workspaces = all_workspaces(state).await?;
    let recorded = workspace.and_then(|id| workspaces.iter().find(|item| item.workspace_id == id));
    // The daemon archives by identity unless the scope is the whole worktree, and a request
    // without a scope means the workspace scope: the path it also carries is then ignored.
    // It reads other spellings of a scope too, so only the two plain ones are let through.
    let whole_worktree = match params.get("scope") {
        _ if method == "workspace.archive.request" => false,
        None => false,
        Some(Value::String(scope)) if scope == "workspace" => false,
        Some(Value::String(scope)) if scope == "worktree" => true,
        Some(_) => return Err(ErrorCode::Forbidden),
    };
    if method == "workspace.archive.request" || (!whole_worktree && workspace.is_some()) {
        if workspace.is_some_and(|id| state.shares.has_settings(ResourceKind::Workspace, id)) {
            return Err(ErrorCode::Forbidden);
        }
        if let Some(recorded) = recorded {
            outside_other_super_workspaces(project, &workspaces, &recorded.cwd).await?;
        }
        return Ok(());
    }
    // A worktree archive can retire multiple registrations, even from other projects.
    let explicit = params["worktreePath"]
        .as_str()
        .filter(|path| !path.trim().is_empty());
    if explicit.is_none()
        && params["branchName"]
            .as_str()
            .is_some_and(|name| !name.trim().is_empty())
    {
        return Err(ErrorCode::Forbidden);
    }
    let path = explicit
        .or_else(|| recorded.map(|item| item.cwd.as_str()))
        .ok_or(ErrorCode::Forbidden)?;
    if path != path.trim() {
        return Err(ErrorCode::Forbidden);
    }
    outside_other_super_workspaces(project, &workspaces, path).await?;
    let target = resolved(Path::new(path)).await?;
    for item in workspaces {
        if !state
            .shares
            .has_settings(ResourceKind::Workspace, &item.workspace_id)
        {
            continue;
        }
        let root = item.worktree_root.as_deref().unwrap_or(&item.cwd);
        if resolved(Path::new(&item.cwd)).await?.starts_with(&target)
            || resolved(Path::new(root)).await? == target
        {
            return Err(ErrorCode::Forbidden);
        }
    }
    Ok(())
}

/// Refuse `path` inside a super workspace directory of a project other than `project`.
///
/// Archiving the last Workspace inside such a directory removes it with every member, which
/// are checkouts of projects the guest does not reach, and runs their teardown.
async fn outside_other_super_workspaces(
    project: &str,
    workspaces: &[PersistedWorkspaceRecord],
    path: &str,
) -> Result<(), ErrorCode> {
    // A directory that is already gone keeps the path its record has.
    let located = async |path: &str| {
        tokio::fs::canonicalize(path)
            .await
            .unwrap_or_else(|_| PathBuf::from(path))
    };
    let target = located(path).await;
    for item in workspaces {
        if item.super_workspace.is_some()
            && item.project_id != project
            && target.starts_with(located(&item.cwd).await)
        {
            return Err(ErrorCode::Forbidden);
        }
    }
    Ok(())
}

async fn configuration(
    session: &Session,
    state: &Shared,
    method: &str,
    params: &Value,
) -> Result<(), ErrorCode> {
    let cwd = params["cwd"].as_str().ok_or(ErrorCode::Forbidden)?;
    // A notepad directory holds no project configuration; the method's rule checks its reach.
    if matches!(method, "fs.file.write.request" | "fs.file.edit.request")
        && notepad_workspace(state, cwd).await?.is_some()
    {
        return Ok(());
    }
    inside(session, state, cwd).await?;
    let project = match &session.reach {
        Reach::Project { id, .. } => id.clone(),
        Reach::Workspace { id, .. } => {
            active_workspace(state, id)
                .await?
                .ok_or(ErrorCode::Forbidden)?
                .project_id
        }
        Reach::Node => String::new(),
    };
    let protected = if project.is_empty() {
        let ids = all_workspaces(state)
            .await?
            .into_iter()
            .filter(|ws| !ws.is_archived())
            .map(|ws| ws.project_id)
            .collect::<std::collections::BTreeSet<_>>();
        let mut files = Vec::new();
        for id in ids {
            files.extend(configuration_files(state, &id).await?);
        }
        files
    } else {
        configuration_files(state, &project).await?
    };
    let name = || {
        params["name"]
            .as_str()
            // The file service trims names, so a padded name would bypass the comparison.
            .filter(|name| *name == name.trim())
            .ok_or(ErrorCode::Forbidden)
    };
    let path = if method == "fs.entry.create.request" {
        Path::new(cwd)
            .join(params["parentPath"].as_str().ok_or(ErrorCode::Forbidden)?)
            .join(name()?)
    } else {
        Path::new(cwd).join(params["path"].as_str().ok_or(ErrorCode::Forbidden)?)
    };
    let replaces = |target: &Path| protected.iter().any(|file| covers(target, file));
    if replaces(&resolved(&path).await?) {
        return Err(ErrorCode::Forbidden);
    }
    if method == "fs.entry.rename.request"
        && replaces(&resolved(&path.with_file_name(name()?)).await?)
    {
        return Err(ErrorCode::Forbidden);
    }
    Ok(())
}

/// Resolve the configuration files of `project`'s root, of each of its active workspaces and
/// of every super workspace member on the host.
///
/// Scripts read the configuration of the workspace directory, and setup reads the project
/// root; the store falls back to the legacy name, so both names steer commands. A super
/// workspace runs the setup and teardown of each member checkout. A guest can reach such a
/// checkout through a Workspace of another project, and its teardown still runs after the
/// super workspace is archived, so members count whatever their Workspace's project or state.
///
/// # Errors
/// Returns `Forbidden` for an unknown project and registry failures.
async fn configuration_files(state: &Shared, project: &str) -> Result<Vec<PathBuf>, ErrorCode> {
    let project = active_project(state, project)
        .await?
        .ok_or(ErrorCode::Forbidden)?;
    let workspaces = all_workspaces(state).await?;
    let members = workspaces
        .iter()
        .flat_map(|item| &item.super_workspace)
        .flat_map(|recorded| &recorded.members)
        .flat_map(|member| [member.cwd.as_str(), member.worktree_root.as_str()]);
    // Collected first: iterator adapters held across an await make the future not `Send`.
    let roots: Vec<&str> = workspaces
        .iter()
        .filter(|item| item.project_id == project.project_id && !item.is_archived())
        .flat_map(|item| [Some(item.cwd.as_str()), item.worktree_root.as_deref()])
        .flatten()
        .chain(members)
        .chain([project.root_path.as_str()])
        .collect();
    let mut files = Vec::with_capacity(roots.len() * 2);
    for root in roots {
        // A missing workspace directory holds no file to protect.
        let Ok(root) = tokio::fs::canonicalize(root).await else {
            continue;
        };
        for name in [PROJECT_CONFIG_FILE_NAME, LEGACY_PROJECT_CONFIG_FILE_NAME] {
            files.push(resolved(&root.join(name)).await?);
        }
    }
    files.sort_unstable();
    files.dedup();
    Ok(files)
}

/// Whether `target` names `file` or one of its ancestors, ignoring ASCII case the way the
/// default macOS and Windows file systems resolve names.
fn covers(target: &Path, file: &Path) -> bool {
    let mut file = file.components();
    target.components().all(|part| {
        file.next()
            .is_some_and(|own| own.as_os_str().eq_ignore_ascii_case(part.as_os_str()))
    })
}

/// Resolve existing files or a new leaf beneath an existing directory, following aliases.
async fn resolved(path: &Path) -> Result<PathBuf, ErrorCode> {
    match tokio::fs::canonicalize(path).await {
        Ok(path) => Ok(path),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let parent = path.parent().ok_or(ErrorCode::Forbidden)?;
            let name = path.file_name().ok_or(ErrorCode::Forbidden)?;
            tokio::fs::canonicalize(parent)
                .await
                .map(|parent| parent.join(name))
                .map_err(|_| ErrorCode::Forbidden)
        }
        Err(_) => Err(ErrorCode::Forbidden),
    }
}

async fn repository(session: &Session, state: &Shared, params: &Value) -> Result<(), ErrorCode> {
    let cwd = params["cwd"].as_str().ok_or(ErrorCode::Forbidden)?;
    inside(session, state, cwd).await?;
    let owner = params["repoOwner"].as_str().map(str::to_owned);
    let name = params["repoName"].as_str().map(str::to_owned);
    // GitLab uses the checkout's project identity directly; no override is required.
    if owner.is_none() && name.is_none() {
        return Ok(());
    }
    let (Some(owner), Some(name)) = (owner, name) else {
        return Err(ErrorCode::Forbidden);
    };
    let cwd = cwd.to_owned();
    let admitted = state
        .run(
            state.filesystem.forge.clone(),
            ErrorCode::Forbidden,
            move |forge| {
                forge
                    .admits_repository(&cwd, &owner, &name)
                    .map_err(|_| ErrorCode::Forbidden)
            },
        )
        .await?;
    if admitted {
        Ok(())
    } else {
        Err(ErrorCode::Forbidden)
    }
}
