//! Ports that native adapters implement and the provider runtime drives.

pub mod account_usage;
pub mod agent_session;
pub mod bot_session;
pub mod catalog;
pub mod controls;
pub mod diagnostics;
pub mod environment;
pub mod harness_evidence;
/// Native history discovery and inspection facts.
pub mod native_history;
/// Reading and editing the MCP servers in a CLI's own user-level configuration.
pub mod native_mcp;
pub mod preset;
/// Request usage that adapters report to the harness usage ledger.
pub mod usage_ledger;

/// Provider-independent auxiliary side conversations.
pub mod side_questions;
