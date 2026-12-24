use std::sync::Arc;

use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;

use crate::ports::usage_ledger::{NoopUsageLedger, UsageLedger};
use crate::service::agent_execution::AgentExecution;
use provider_codex::testing::Fixture;

pub(crate) mod usage_ledger;

/// Start a worker with `fixture` storage, shared `creations`, and the injected native `client`.
/// Returns the execution handle and its durable Agent registry; panics on fixture setup errors.
pub(crate) fn worker_with_client(
    fixture: &Fixture,
    creations: model::creation::Creations,
    client: Box<dyn provider_core::ports::agent_session::AgentClient>,
) -> (AgentExecution, FileBackedAgentRuntimeRegistry) {
    worker_with_ledger(fixture, creations, client, Arc::new(NoopUsageLedger))
}

/// [`worker_with_client`] whose Agent manager records provider calls in `ledger`.
pub(crate) fn worker_with_ledger(
    fixture: &Fixture,
    creations: model::creation::Creations,
    client: Box<dyn provider_core::ports::agent_session::AgentClient>,
    ledger: Arc<dyn UsageLedger>,
) -> (AgentExecution, FileBackedAgentRuntimeRegistry) {
    crate::testing::spawn(
        fixture.root.path(),
        &fixture.cwd,
        creations,
        client,
        |manager| manager.with_ledger(ledger),
    )
}

/// Dispatch state over `execution`, with skills under `root/skills` and no summary generator.
/// Panics when the skill directories cannot be created.
pub(crate) fn state(
    root: &std::path::Path,
    runtime: Arc<model::Runtime>,
    execution: AgentExecution,
) -> crate::dispatch::State {
    let skills = root.join("skills");
    let targets = ["a", "b", "c"].map(|name| skills.join(name));
    crate::dispatch::State {
        runtime,
        skills: Arc::new(std::sync::Mutex::new(crate::skills::service::Skills::new(
            Box::new(
                crate::skills::local::LocalSkills::new(
                    &skills.join("source"),
                    &targets,
                    &skills.join("state"),
                )
                .unwrap(),
            ),
        ))),
        mcp_servers: Arc::new(std::sync::Mutex::new(
            crate::mcp_servers::service::McpServers::new(Vec::new(), root),
        )),
        agent_execution: execution,
        summary_source: Arc::new(Unavailable),
        directory_changes: None,
    }
}

/// A summary source that never generates.
#[derive(Debug)]
struct Unavailable;

#[async_trait::async_trait]
impl model::summary::SummarySource for Unavailable {
    async fn generate(
        &self,
        _: domain::summary::SummaryRequest,
    ) -> Result<serde_json::Value, domain::summary::SummaryError> {
        Err(domain::summary::SummaryError::Unavailable)
    }

    fn shutdown(&self) {}
}
