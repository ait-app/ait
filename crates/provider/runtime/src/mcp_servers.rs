//! Management of the MCP servers already configured for the agent CLIs on this Host.
//!
//! Each CLI's own configuration files are the source of truth; the host keeps no library of
//! definitions. The only host-owned state is the entries set aside for a CLI that cannot disable a
//! server itself.

mod files;
mod inventory;
mod plan;
mod protocol;
pub mod service;
