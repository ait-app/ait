use domain::agent_runtime::PersistedAgentRuntimeRecord;

use super::{
    AgentManager, AgentManagerError, Registration, map_registry, map_session, mcp_subject,
    validate_identity,
};
use crate::protocol::resume::Overrides;
use provider_core::ports::agent_session::{AgentResumePurpose, AgentSessionSpec};
use provider_core::protocol::agent_config::NullableSetting;

impl AgentManager {
    /// Register unknown native history only after interactive restore succeeds.
    /// # Errors
    /// Rejects duplicate identity, exhausted capacity, invalid handles, or native/registry failures.
    pub(crate) async fn restore_new(
        &mut self,
        record: PersistedAgentRuntimeRecord,
    ) -> Result<PersistedAgentRuntimeRecord, AgentManagerError> {
        if record.observation.is_some() {
            return Err(AgentManagerError::Busy);
        }
        let id = record.id.clone();
        if self.live.len() >= 32 {
            return Err(AgentManagerError::Busy);
        }
        if self.live.contains_key(&id) || self.registry.get(&id).map_err(map_registry)?.is_some() {
            return Err(AgentManagerError::AlreadyExists(id));
        }
        validate_overrides(&record, &Overrides::default())?;
        if record.title.as_ref().is_some_and(|title| {
            title.trim().is_empty() || title.trim().encode_utf16().count() > 200
        }) {
            return Err(AgentManagerError::InvalidRequest);
        }
        let spec = AgentSessionSpec {
            provider: record.provider.clone(),
            cwd: record.cwd.clone(),
            config: record.config.clone().unwrap_or_default(),
            confinement: None,
            prompt_suggestions: false,
            workspace_id: None,
        };
        validate_identity(&id, &spec)?;
        if let Some(workspace) = &record.workspace_id {
            self.place_workspace(workspace)
                .map_err(|_| AgentManagerError::Busy)?;
        }
        let permit = self.reserve_session()?;
        let client = self.available_client(&spec.provider).await?;
        client
            .validate_selection(&spec)
            .await
            .map_err(super::map_selection)?;
        let handle = record
            .persistence
            .as_ref()
            .ok_or_else(|| AgentManagerError::MissingPersistence(id.clone()))?;
        let (launch, overlay) = self.prepare_launch(
            &mcp_subject(&record),
            &spec,
            AgentResumePurpose::Interactive,
        )?;
        let launch = self.confine(launch, record.workspace_id.as_deref())?;
        let session = super::execution::native(
            &spec.provider,
            "resume",
            client.resume_session(handle, &launch, AgentResumePurpose::Interactive),
        )
        .await
        .map_err(map_session);
        let opened = match session {
            Ok(session) => {
                self.register_session(&id, session, record, Registration::Create, permit)
                    .await
            }
            Err(error) => Err(error),
        };
        self.retain_overlay(&id, opened, overlay)
    }

    /// Restore an explicitly selected Agent for interactive use, including archived Agents.
    ///
    /// `overrides` changes only supplied fields. Native validation and session opening precede
    /// the atomic registry update; failed restore leaves the previous archive and settings intact.
    /// Existing in-flight input is never discarded to make room for a restore.
    ///
    /// # Errors
    /// Returns missing identity, busy input, invalid settings, provider or persistence failures.
    pub(crate) async fn restore(
        &mut self,
        agent_id: &str,
        overrides: &Overrides,
    ) -> Result<PersistedAgentRuntimeRecord, AgentManagerError> {
        self.require_managed(agent_id)?;
        if self.live.get(agent_id).is_some_and(|agent| {
            !agent.registered || agent.turn.is_some() || agent.pending.is_some()
        }) {
            return Err(AgentManagerError::Busy);
        }
        if !self.live.contains_key(agent_id) && self.live.len() >= 32 {
            return Err(AgentManagerError::Busy);
        }
        let original = self
            .registry
            .get(agent_id)
            .map_err(map_registry)?
            .ok_or_else(|| AgentManagerError::NotFound(agent_id.to_owned()))?;
        if original.archived_at.is_none()
            && *overrides == Overrides::default()
            && self.live.contains_key(agent_id)
        {
            return Ok(original);
        }
        validate_overrides(&original, overrides)?;
        let mut record = original;
        overrides.apply(&mut record);
        let spec = AgentSessionSpec {
            provider: record.provider.clone(),
            cwd: record.cwd.clone(),
            config: record.config.clone().unwrap_or_default(),
            confinement: None,
            prompt_suggestions: false,
            workspace_id: None,
        };
        validate_identity(agent_id, &spec)?;
        self.validate_restored(&spec, overrides).await?;
        self.close(agent_id).await?;
        let permit = self.reserve_session()?;
        // Closing may have saved a newer provider handle; resume exactly that history.
        record.persistence = self
            .registry
            .get(agent_id)
            .map_err(map_registry)?
            .ok_or_else(|| AgentManagerError::NotFound(agent_id.to_owned()))?
            .persistence;
        let handle = record
            .persistence
            .as_ref()
            .ok_or_else(|| AgentManagerError::MissingPersistence(agent_id.to_owned()))?;
        let client = self.available_client(&record.provider).await?;
        let (launch, overlay) = self.prepare_launch(
            &mcp_subject(&record),
            &spec,
            AgentResumePurpose::Interactive,
        )?;
        let launch = self.confine(launch, record.workspace_id.as_deref())?;
        let session = super::execution::native(
            &spec.provider,
            "restore",
            client.resume_session(handle, &launch, AgentResumePurpose::Interactive),
        )
        .await
        .map_err(map_session);
        let opened = match session {
            Ok(session) => {
                self.register_session(
                    agent_id,
                    session,
                    record,
                    Registration::Restore(overrides),
                    permit,
                )
                .await
            }
            Err(error) => Err(error),
        };
        self.retain_overlay(agent_id, opened, overlay)
    }
}

impl AgentManager {
    /// Check the selection an explicit restore resumes with.
    ///
    /// A stored thinking level the model no longer offers does not keep the Agent closed: the
    /// provider opens its session at the model's own level. A level `overrides` names is the
    /// caller's choice and is checked as given.
    ///
    /// # Errors
    /// Returns `InvalidRequest` for a refused selection and `ProviderUnavailable` without a
    /// usable adapter for the provider.
    async fn validate_restored(
        &self,
        spec: &AgentSessionSpec,
        overrides: &Overrides,
    ) -> Result<(), AgentManagerError> {
        let client = self.available_client(&spec.provider).await?;
        match client
            .validate_selection(spec)
            .await
            .map_err(super::map_selection)
        {
            Err(AgentManagerError::InvalidRequest) => {}
            settled => return settled,
        }
        if overrides.config.thinking_option_id.is_some() || spec.config.thinking_option_id.is_none()
        {
            return Err(AgentManagerError::InvalidRequest);
        }
        let mut defaulted = spec.clone();
        defaulted.config.thinking_option_id = None;
        client
            .validate_selection(&defaulted)
            .await
            .map_err(super::map_selection)
    }
}

fn validate_overrides(
    record: &PersistedAgentRuntimeRecord,
    overrides: &Overrides,
) -> Result<(), AgentManagerError> {
    let changes_config = overrides.cwd.is_some()
        || overrides.config != domain::agent_runtime::StoredAgentConfig::default();
    if changes_config
        && (record.config_revision == u64::MAX
            || record
                .model_preset
                .as_ref()
                .and_then(|state| state.selected.as_ref())
                .is_some())
    {
        return Err(AgentManagerError::InvalidRequest);
    }
    let handle = record
        .persistence
        .as_ref()
        .ok_or_else(|| AgentManagerError::MissingPersistence(record.id.clone()))?;
    if handle.provider != record.provider
        || overrides
            .provider
            .as_ref()
            .is_some_and(|provider| provider != &record.provider)
        || matches!(&overrides.title, NullableSetting::Set(title)
            if title.trim().is_empty() || title.trim().encode_utf16().count() > 200)
    {
        return Err(AgentManagerError::InvalidRequest);
    }
    Ok(())
}
