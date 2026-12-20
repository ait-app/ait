//! Initial Agent creation shares a Workspace receipt and preserves source-relative placement.

use std::path::Path;

use domain::creation::protocol::{Phase, Snapshot};
use domain::workspace::protocol::directory::WorkspaceCreateSource;
use serde::Deserialize;
use serde_json::Value;

use super::{CreateRequest, ErrorCode, ExecutionState, parse_creation};
use crate::service::agent_runtime::PARENT_AGENT_ID_LABEL;
use crate::support::rpc::decode;
use provider_core::protocol::prompt::AgentPrompt;

/// Validate an embedded Agent before Workspace side effects and return its secret-free intent.
/// # Errors
/// Rejects invalid Agent fields, nested placement/creation controls or unsupported providers.
pub fn validate(params: &Value) -> Result<Value, ErrorCode> {
    if [
        "workspaceId",
        "worktree",
        "worktreeName",
        "git",
        "idempotencyKey",
        "subscribe",
    ]
    .iter()
    .any(|field| params.get(field).is_some())
    {
        return Err(ErrorCode::InvalidMessage);
    }
    let (request, _, intent) = parse_creation(params.clone())?;
    if let Some(id) = request.agent_id {
        uuid::Uuid::parse_str(&id).map_err(|_| ErrorCode::InvalidMessage)?;
    }
    Ok(intent)
}

#[derive(Deserialize)]
struct Input {
    agent: Value,
    creation: Snapshot,
    source: WorkspaceCreateSource,
}

impl ExecutionState {
    pub(super) async fn create_workspace_agent(
        &mut self,
        params: Value,
    ) -> Result<Value, ErrorCode> {
        let input: Input = decode(params)?;
        let request = self.workspace_agent_request(&input);
        let result = match request {
            Ok((request, prompt, workspace, source_cwd)) => {
                Box::pin(self.register_creation(
                    request,
                    prompt,
                    &input.creation,
                    (workspace, false, Some(source_cwd)),
                ))
                .await
            }
            Err(error) => Err(error),
        };
        if let Err(error) = &result {
            let creations = self.manager.creations();
            if let Some(mut latest) =
                creations.snapshot(input.creation.kind, &input.creation.idempotency_key)?
            {
                if !latest.phase.is_terminal() {
                    latest =
                        creations.advance(&latest, Phase::Failed, None, Some(error.to_string()))?;
                }
                if let Some(id) = latest.agent_id.as_deref()
                    && latest.agent.is_none()
                    && self
                        .registry
                        .get(id)
                        .map_err(|_| ErrorCode::AgentIo)?
                        .is_none()
                    && self.manager.close(id).await.is_ok()
                {
                    creations.allow_initial_agent_retry(&latest)?;
                }
            }
        }
        result
    }

    fn workspace_agent_request(
        &self,
        input: &Input,
    ) -> Result<(CreateRequest, Option<AgentPrompt>, String, String), ErrorCode> {
        let (mut request, prompt, _) = parse_creation(input.agent.clone())?;
        let id = input
            .creation
            .workspace_id
            .as_ref()
            .ok_or(ErrorCode::InvalidMessage)?;
        let workspace = self
            .workspaces
            .get(id)
            .map_err(|_| ErrorCode::RegistryIo)?
            .ok_or(ErrorCode::InvalidMessage)?;
        self.workspace(Some(id), &workspace.cwd)?;
        let source = match &input.source {
            WorkspaceCreateSource::Directory { path, .. } => Some(path.clone()),
            WorkspaceCreateSource::Worktree(source) => Some(match &source.cwd {
                Some(cwd) => cwd.clone(),
                None => {
                    self.projects
                        .get(
                            source
                                .project_id
                                .as_deref()
                                .ok_or(ErrorCode::InvalidMessage)?,
                        )
                        .map_err(|_| ErrorCode::RegistryIo)?
                        .ok_or(ErrorCode::InvalidMessage)?
                        .root_path
                }
            }),
            // A super workspace has no source directory to map the draft from.
            WorkspaceCreateSource::SuperWorkspace(_) => None,
        };
        let preset_scope = if let Some(source) = source {
            let source = Path::new(&source)
                .canonicalize()
                .map_err(|_| ErrorCode::InvalidMessage)?;
            let draft = Path::new(&request.config.cwd)
                .canonicalize()
                .map_err(|_| ErrorCode::InvalidMessage)?;
            let relative = draft
                .strip_prefix(&source)
                .map_err(|_| ErrorCode::InvalidMessage)?;
            let target = Path::new(&workspace.cwd).join(relative);
            request.config.cwd =
                super::placement::directory(target.to_str().ok_or(ErrorCode::InvalidMessage)?)?;
            draft.to_string_lossy().into_owned()
        } else {
            // Its Agent starts in the new directory, whatever directory the draft named.
            request.config.cwd = super::placement::directory(&workspace.cwd)?;
            request.config.cwd.clone()
        };
        request.workspace_id = Some(id.clone());
        if let Some(parent) = &request.caller_agent_id {
            if request.labels.len() == 100 && !request.labels.contains_key(PARENT_AGENT_ID_LABEL) {
                return Err(ErrorCode::InvalidMessage);
            }
            let caller = self
                .registry
                .get(parent)
                .map_err(|_| ErrorCode::AgentIo)?
                .filter(|caller| caller.archived_at.is_none() && !caller.internal)
                .ok_or(ErrorCode::AgentNotFound)?;
            request
                .labels
                .insert(PARENT_AGENT_ID_LABEL.into(), caller.id);
        }
        Ok((request, prompt, id.clone(), preset_scope))
    }
}

#[cfg(test)]
mod tests;
