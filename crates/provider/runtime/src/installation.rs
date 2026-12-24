//! Complete provider service; runtime metadata remains owned by native execution.

use std::sync::Arc;

use model::summary::SummaryGenerator;

use crate::mcp_servers::service::McpServers;
use crate::service::agent_execution::AgentExecution;
use crate::skills::service::Skills;

/// Required functional parts of the provider service.
#[derive(Debug)]
pub struct Dependencies {
    /// Host-wide orchestration skill selection and installation.
    pub skills: Skills,
    /// Management of the MCP servers configured for the agent CLIs.
    pub mcp_servers: McpServers,
    /// Native execution, runtime directory, provider catalog, and timeline.
    pub execution: AgentExecution,
    /// Shared model-backed wording generation used by other components.
    pub summary_generator: Arc<dyn SummaryGenerator>,
}

/// Complete provider service with independent skill installation and execution.
#[derive(Debug)]
pub struct Service {
    dependencies: Dependencies,
}

impl Service {
    /// Construct the service from all required `dependencies` after its worker has been started.
    /// # Returns
    /// A complete installation whose runtime methods are handled by native execution.
    #[must_use]
    pub fn new(dependencies: Dependencies) -> Self {
        Self { dependencies }
    }

    /// Transfer the complete service into the host's dispatch and lifecycle composition.
    /// # Returns
    /// All functional parts, retaining the execution worker and its runtime directory.
    #[must_use]
    pub fn into_dependencies(self) -> Dependencies {
        self.dependencies
    }
}
