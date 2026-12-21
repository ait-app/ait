//! Prepare private launch settings while retaining the user's durable configuration.

use std::borrow::Cow;

use domain::agent_runtime::{PersistedAgentRuntimeRecord, StoredAgentConfig};

use super::host_instructions::{self, HostInstructions};
use super::{AgentManager, AgentManagerError};
use crate::ports::mcp_scope::McpSubject;
use crate::service::agent_mcp::{AgentMcp, Binding};
use provider_core::ports::agent_session::{AgentResumePurpose, AgentSessionSpec};

/// What one session's launch layers over the Agent's durable configuration.
///
/// Decided when the session opens and re-applied to every effective configuration it later
/// receives (inputs, configuration updates), so the adapter sees the settings it was launched
/// with; never serialized or persisted.
#[derive(Debug, Default)]
pub(super) struct LaunchOverlay {
    /// The session's daemon MCP decision.
    mcp: Option<Binding>,
    /// The Host's instructions appended to the session's system prompt.
    instructions: Option<HostInstructions>,
}

impl LaunchOverlay {
    /// Apply this overlay to a session's `effective` configuration, never the stored one.
    pub(super) fn apply(&self, effective: &mut StoredAgentConfig) {
        if let Some(binding) = &self.mcp {
            binding.apply(effective);
        }
        if let Some(instructions) = &self.instructions {
            instructions.apply(effective);
        }
    }

    /// Whether the overlay holds a scoped credential that must be released with its session.
    fn holds_scoped_credential(&self) -> bool {
        self.mcp.as_ref().is_some_and(Binding::is_scoped)
    }
}

fn public_agent(record: &PersistedAgentRuntimeRecord) -> bool {
    !record.internal
        && record.owner.is_none()
        && record.archived_at.is_none()
        && record.observation.is_none()
}

impl AgentManager {
    pub(crate) fn share_binding(&self) -> Option<&AgentMcp> {
        self.mcp.as_ref()
    }

    pub(crate) fn supports_shared_input(&self, provider: &str) -> bool {
        self.mcp.is_some()
            && self
                .clients
                .get(provider)
                .is_some_and(|client| client.supports_mcp_isolation())
    }

    /// An owner session may predate its share. Reopen only an idle, resumable session
    /// and verify the actual binding. Never deliver to the old process on failure.
    pub(super) async fn prepare_shared_input(
        &mut self,
        record: &PersistedAgentRuntimeRecord,
        grant: model::share::VisitorGrant,
    ) -> Result<(), model::ErrorCode> {
        let id = &record.id;
        if !self.admits_writer(record, grant) || record.persistence.is_none() {
            return Err(model::ErrorCode::Forbidden);
        }
        if self.active_turn(id).is_some()
            || self.has_pending_input(id)?
            || self.live.get(id).is_some_and(|live| live.exclusive)
        {
            return Err(model::ErrorCode::CatalogBusy);
        }
        if !self.stripped(id) {
            self.close(id)
                .await
                .map_err(|_| model::ErrorCode::Forbidden)?;
            self.resume(id)
                .await
                .map_err(|_| model::ErrorCode::Forbidden)?;
        }
        if !self.stripped(id) || !self.admits_writer(record, grant) {
            return Err(model::ErrorCode::Forbidden);
        }
        Ok(())
    }

    fn stripped(&self, id: &str) -> bool {
        self.live
            .get(id)
            .is_some_and(|live| matches!(live.overlay.mcp, Some(Binding::Conversation)))
    }

    fn admits_writer(
        &self,
        record: &PersistedAgentRuntimeRecord,
        grant: model::share::VisitorGrant,
    ) -> bool {
        public_agent(record)
            && !record.labels.contains_key(domain::bot::BOT_SCOPE_LABEL)
            && self.supports_shared_input(&record.provider)
            && self
                .share_binding()
                .and_then(AgentMcp::shares)
                .is_some_and(|book| book.writable(&record.id, Some(grant)))
    }

    /// Whole-Host operators use the existing owner session, including after queue recovery.
    pub(super) fn allows_host_input(
        &self,
        record: &PersistedAgentRuntimeRecord,
        author: &model::share::GuestAuthor,
    ) -> bool {
        public_agent(record)
            && self
                .share_binding()
                .and_then(AgentMcp::shares)
                .is_some_and(|book| book.allows_host_input(author))
    }

    /// Check the live credential again at native input, including after durable queue recovery.
    pub(super) fn guest_input_allowed(
        &self,
        record: &PersistedAgentRuntimeRecord,
        author: &model::share::GuestAuthor,
    ) -> bool {
        if record
            .labels
            .contains_key(crate::service::agent_mcp::GUEST_SHARE_LABEL)
        {
            return self
                .live
                .get(&record.id)
                .is_some_and(|live| matches!(live.overlay.mcp, Some(Binding::Strip)));
        }
        self.allows_host_input(record, author)
            || (self.stripped(&record.id) && self.admits_writer(record, author.grant))
    }

    /// Bind the daemon MCP for an interactive session; guest-created Agents are stripped.
    ///
    /// The daemon MCP reaches every Workspace on this Host, so an Agent labelled with
    /// [`crate::service::agent_mcp::GUEST_SHARE_LABEL`] never receives it, and any `ait`
    /// entry it configured is removed. Bot and subtree sessions that cannot receive their
    /// scoped credential (history, or no HTTP MCP support) are stripped as well.
    ///
    /// The same launch asks the provider to predict prompts when the host shows them for
    /// this Agent ([`super::suggestions::launched`]) and appends the Host's own instructions
    /// to its system prompt ([`host_instructions::launched`]); history is read without a turn.
    pub(super) fn prepare_launch<'a>(
        &self,
        subject: &McpSubject<'_>,
        spec: &'a AgentSessionSpec,
        purpose: AgentResumePurpose,
    ) -> Result<(Cow<'a, AgentSessionSpec>, LaunchOverlay), AgentManagerError> {
        let client = self.clients.get(&spec.provider);
        let interactive = purpose == AgentResumePurpose::Interactive;
        let binding = if subject
            .labels
            .contains_key(crate::service::agent_mcp::GUEST_SHARE_LABEL)
        {
            Some(Binding::Strip)
        } else {
            let deliverable =
                interactive && client.is_some_and(|client| client.supports_agent_mcp());
            let additive = client.is_some_and(|client| client.additive_tool_preapproval());
            self.mcp
                .as_ref()
                .map(|mcp| mcp.bind(subject, &spec.config, deliverable, additive))
                .transpose()
                .map_err(|_| AgentManagerError::Registry)?
                .flatten()
        };
        let mut launch = Cow::Borrowed(spec);
        if let Some(binding) = &binding {
            binding.apply(&mut launch.to_mut().config);
        }
        let mut instructions = host_instructions::launched(
            self.daemon_config.as_deref(),
            subject,
            interactive && client.is_some_and(|client| client.supports_system_prompt()),
        );
        if instructions
            .as_ref()
            .is_some_and(|instructions| !instructions.apply(&mut launch.to_mut().config))
        {
            tracing::warn!(agent_id = subject.agent_id, provider = %spec.provider,
                "Host system prompt does not fit beside the Agent's own; \
                 the session is launched without it");
            instructions = None;
        }
        if interactive
            && super::suggestions::launched(self.daemon_config.as_deref(), subject, &spec.provider)
        {
            launch.to_mut().prompt_suggestions = true;
        }
        Ok((
            launch,
            LaunchOverlay {
                mcp: binding,
                instructions,
            },
        ))
    }

    /// Keep the overlay of a session that opened, or revoke its credential if opening failed.
    pub(super) fn retain_overlay(
        &mut self,
        agent_id: &str,
        opened: Result<PersistedAgentRuntimeRecord, AgentManagerError>,
        overlay: LaunchOverlay,
    ) -> Result<PersistedAgentRuntimeRecord, AgentManagerError> {
        match opened {
            Ok(record) => {
                self.live
                    .get_mut(agent_id)
                    .expect("successful registration retains the native session")
                    .overlay = overlay;
                Ok(record)
            }
            Err(error) => {
                if overlay.holds_scoped_credential() {
                    self.release_mcp(agent_id);
                }
                Err(error)
            }
        }
    }

    /// Forget a live session, revoking the scoped credential it was opened with.
    ///
    /// A ledger call still open for the session's turn finishes as interrupted.
    pub(super) fn drop_live(&mut self, agent_id: &str) {
        self.discard_preset_refresh(agent_id);
        let Some(mut agent) = self.live.remove(agent_id) else {
            return;
        };
        let had_steers = !agent.pending_steers.is_empty();
        agent.pending_steers.clear();
        super::ledger::interrupt(&mut agent);
        if agent.overlay.holds_scoped_credential() {
            self.release_mcp(agent_id);
        }
        if had_steers {
            self.publish_queue_updated(agent_id);
        }
    }

    fn release_mcp(&self, agent_id: &str) {
        if let Some(mcp) = &self.mcp {
            mcp.release(agent_id);
        }
    }
}
