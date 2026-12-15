//! End what revoked guests started: their terminals and running Agent turns.
//!
//! Agent history is kept; only active turns and pending permission requests are cancelled.

use std::future::Future;
use std::sync::{Arc, Weak};

use provider::service::agent_execution::AgentExecution;
use provider::service::agent_mcp::{GUEST_SHARE_LABEL, GUEST_USER_LABEL};
use serde_json::{Value, json};
use uuid::Uuid;

use super::guests::Revoked;
use model::share::VisitorGrant as Grant;

/// Services that own guest-created resources. Held weakly: the provider's workspace
/// cleanup hook holds the share book, so strong references would form a cycle that
/// keeps application storage, and with it the data-directory lease, alive forever.
#[derive(Debug, Clone)]
pub(super) struct Owners {
    terminal: Weak<terminal::dispatch::State>,
    provider: Weak<provider::dispatch::State>,
}

impl Owners {
    pub(super) fn new(
        terminal: &Arc<terminal::dispatch::State>,
        provider: &Arc<provider::dispatch::State>,
    ) -> Self {
        Self {
            terminal: Arc::downgrade(terminal),
            provider: Arc::downgrade(provider),
        }
    }

    /// Run [`Owners::run`] on the provider's tracked tasks so shutdown waits for it and a
    /// dropped caller cannot abandon it after the grants were removed.
    ///
    /// # Returns
    ///
    /// The cleanup task, or `None` once the services shut down.
    pub(super) fn spawn(
        self,
        revoked: Vec<Revoked>,
        handle: &tokio::runtime::Handle,
    ) -> Option<tokio::task::JoinHandle<()>> {
        let provider = self.provider.upgrade()?;
        Some(provider.tasks.spawn_on(self.run(revoked), handle))
    }

    /// Kill the revoked grants' terminals and cancel their Agents' turns.
    /// Does nothing once the services shut down.
    async fn run(self, revoked: Vec<Revoked>) {
        let (Some(terminal), Some(provider)) = (self.terminal.upgrade(), self.provider.upgrade())
        else {
            return;
        };
        let terminals: Vec<String> = revoked
            .iter()
            .flat_map(|revoked| revoked.terminals.iter().cloned())
            .collect();
        if !terminals.is_empty()
            && terminal::dispatch::revoke(&terminal, terminals)
                .await
                .is_err()
        {
            tracing::error!("revoked guest terminals could not be closed");
        }
        if let Some(execution) = &provider.agent_execution {
            for revoked in &revoked {
                cancel_agents(execution, revoked.grant).await;
            }
        }
    }
}

async fn cancel_agents(execution: &AgentExecution, grant: Grant) {
    cancel_pages(|method, params| execution.execute(method, params), grant).await;
}

async fn cancel_pages<F, R>(mut execute: F, grant: Grant)
where
    F: FnMut(&'static str, Value) -> R,
    R: Future<Output = Result<Value, provider::rpc::ErrorCode>>,
{
    let mut params = json!({
        "filter": {"labels": {
            GUEST_SHARE_LABEL: grant.share_id.to_string(),
            GUEST_USER_LABEL: grant.user_id.to_string(),
        }},
        // Cancellation changes updated_at; use an immutable ordering across pages.
        "sort": [{"key": "created_at", "direction": "asc"}],
        "page": {"limit": 200},
    });
    loop {
        let listed = match execute("agent.list.request", params.clone()).await {
            Ok(listed) => listed,
            Err(code) => {
                tracing::error!(?code, "revoked guest Agents could not be listed");
                return;
            }
        };
        for id in agent_ids(&listed) {
            if let Err(code) = execute("agent.cancel.request", json!({"agentId": id})).await {
                tracing::warn!(?code, "revoked guest Agent turn could not be cancelled");
            }
        }
        let Some(cursor) = listed["pageInfo"]["nextCursor"].as_str() else {
            return;
        };
        if listed["pageInfo"]["hasMore"] != true || params["page"]["cursor"] == cursor {
            return;
        }
        params["page"]["cursor"] = json!(cursor);
    }
}

/// Directory pages read at most when restoring guest grants.
const MAX_PAGES: usize = 50;

impl Owners {
    /// Guest terminals still held by the terminal host, before the first publication.
    pub(super) async fn guest_terminals(&self) -> Vec<(Grant, String)> {
        let Some(state) = self.terminal.upgrade() else {
            return Vec::new();
        };
        let Some(terminals) = state.terminals.clone() else {
            return Vec::new();
        };
        match state
            .runtime
            .run_queued(Some(terminals), model::ErrorCode::TerminalIo, |service| {
                Ok(service.guest_terminals())
            })
            .await
        {
            Ok(entries) => entries,
            Err(code) => {
                tracing::error!(?code, "guest terminal ownership recovery failed");
                Vec::new()
            }
        }
    }

    /// Grants of every active Agent a guest created, read from their labels. Empty when
    /// the services are gone or Agents cannot be listed.
    pub(super) async fn guest_grants(&self) -> Vec<Grant> {
        let Some(provider) = self.provider.upgrade() else {
            return Vec::new();
        };
        let Some(execution) = &provider.agent_execution else {
            return Vec::new();
        };
        let mut grants = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let mut page = json!({"limit": 200});
            if let Some(cursor) = &cursor {
                page["cursor"] = json!(cursor);
            }
            let listed = match execution
                .execute("agent.list.request", json!({"page": page}))
                .await
            {
                Ok(listed) => listed,
                Err(code) => {
                    tracing::warn!(?code, "guest Agents could not be listed after restart");
                    break;
                }
            };
            grants.extend(labelled_grants(&listed));
            cursor = listed["pageInfo"]["nextCursor"].as_str().map(str::to_owned);
            if listed["pageInfo"]["hasMore"] != true || cursor.is_none() {
                break;
            }
        }
        grants.sort();
        grants.dedup();
        grants
    }
}

/// Grants named by the guest labels of the Agents in an `agent.list.request` result.
pub(super) fn labelled_grants(listed: &Value) -> Vec<Grant> {
    listed["entries"]
        .as_array()
        .map(|entries| {
            entries
                .iter()
                .filter_map(|entry| {
                    let labels = &entry["agent"]["labels"];
                    Some(Grant {
                        share_id: Uuid::parse_str(labels[GUEST_SHARE_LABEL].as_str()?).ok()?,
                        user_id: Uuid::parse_str(labels[GUEST_USER_LABEL].as_str()?).ok()?,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Agent identities of an `agent.list.request` result.
pub(super) fn agent_ids(listed: &Value) -> Vec<&str> {
    listed["entries"]
        .as_array()
        .map(|entries| {
            entries
                .iter()
                .filter_map(|entry| entry["agent"]["id"].as_str())
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests;
