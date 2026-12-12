//! Host-specific discovery and verification for user-managed MCP servers.

use serde_json::Value;

/// Private definition read from a native CLI configuration, never a wire response.
pub struct Candidate {
    /// Stable identifier for the source application.
    pub source: String,
    /// Server name from the source file.
    pub name: String,
    /// Native transport normalized to a session MCP server.
    pub config: Value,
}

/// Host operations used by the inventory. Only an explicit probe may start a server.
#[async_trait::async_trait]
pub trait Host: std::fmt::Debug + Send + Sync {
    /// Read native settings on a blocking worker, returning definitions and safe diagnostics.
    fn scan(&self) -> (Vec<Candidate>, Vec<String>);

    /// Check a private transport and return just its executable basename or HTTP host.
    /// Returns none for invalid or unsupported definitions.
    fn endpoint(&self, config: &Value) -> Option<String>;

    /// Resolve a validated local command using trusted Host paths. Never consult the project.
    fn executable(&self, command: &str) -> Option<String>;

    /// Initialize a private server and count its tools, without invoking them.
    /// # Errors
    /// Returns a static diagnostic without server-controlled content on failure.
    async fn test(&self, config: &Value) -> Result<usize, &'static str>;
}
