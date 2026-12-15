//! Minimal execution facts used to project a collaborator's read state.
use std::collections::{BTreeMap, BTreeSet};

use domain::agent_runtime::{
    AgentRuntimeStatus, PersistedAgentRuntimeRecord, SharedAttention, labels,
};

use super::{AgentExecution, ErrorCode};

/// The API has already confined these identifiers to the visiting account's share.
pub enum Selection {
    /// Exact IDs in a previously admitted response.
    Agents(BTreeSet<String>),
    /// Active Agents in these Workspaces.
    Workspaces(BTreeSet<String>),
}

/// Public activity facts without messages, provider settings or owner read receipts.
pub struct Activity {
    /// Workspace at the time of the snapshot.
    pub workspace: String,
    /// Only root Agents contribute idle attention to their Workspace.
    pub root: bool,
    /// Whether manual mark-unread can select this Agent.
    pub finished: bool,
    /// Used to select the latest finished root.
    pub updated_at: String,
    /// Effective attention time for the viewer.
    pub timestamp: String,
    /// Execution state before the owner's manual changes.
    pub attention: SharedAttention,
}

impl Activity {
    fn from_record(record: &PersistedAgentRuntimeRecord) -> Option<Self> {
        if record.internal
            || record.observation.is_some()
            || matches!(
                record.last_status,
                AgentRuntimeStatus::Running | AgentRuntimeStatus::Initializing
            )
        {
            return None;
        }
        let attention = record.execution_attention();
        Some(Self {
            workspace: record.workspace_id.clone()?,
            root: record
                .labels
                .get(labels::PARENT_AGENT_ID)
                .is_none_or(String::is_empty),
            finished: matches!(
                record.last_status,
                AgentRuntimeStatus::Closed | AgentRuntimeStatus::Idle
            ),
            updated_at: record
                .last_activity_at
                .as_ref()
                .unwrap_or(&record.updated_at)
                .clone(),
            timestamp: attention.generation.clone(),
            attention,
        })
    }
}

impl AgentExecution {
    /// Read execution facts for this selection without materializing full directory pages.
    ///
    /// # Errors
    /// Returns an Agent I/O error when a snapshot or the blocking worker fails.
    pub async fn shared_activity(
        &self,
        selection: Selection,
    ) -> Result<BTreeMap<String, Activity>, ErrorCode> {
        let registry = self.0.registry.clone();
        tokio::task::spawn_blocking(move || {
            let mut result = BTreeMap::new();
            match selection {
                Selection::Agents(ids) => {
                    for id in ids {
                        if let Some(record) =
                            registry.get_shared(&id).map_err(|_| ErrorCode::AgentIo)?
                            && let Some(activity) = Activity::from_record(&record)
                        {
                            result.insert(id, activity);
                        }
                    }
                }
                Selection::Workspaces(ids) => {
                    let snapshot = registry.snapshot().map_err(|_| ErrorCode::AgentIo)?;
                    for record in snapshot.iter() {
                        if record.archived_at.as_deref().is_none_or(str::is_empty)
                            && record
                                .workspace_id
                                .as_ref()
                                .is_some_and(|id| ids.contains(id))
                            && let Some(activity) = Activity::from_record(record)
                        {
                            result.insert(record.id.clone(), activity);
                        }
                    }
                }
            }
            Ok(result)
        })
        .await
        .map_err(|_| ErrorCode::AgentIo)?
    }
}
