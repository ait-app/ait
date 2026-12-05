//! Workspace identity exported to native Agent processes.

use tokio::process::Command;

/// Environment variable that names the Workspace owning an Agent's native process.
pub const WORKSPACE_ID_VARIABLE: &str = "AIT_WORKSPACE_ID";

/// Export `workspace_id` to `command` as [`WORKSPACE_ID_VARIABLE`].
///
/// Without a Workspace the variable is removed, so a process never inherits another Agent's
/// Workspace from the daemon's own environment. Call it after applying environment overrides,
/// because the host-owned identity must win over them.
///
/// # Arguments
///
/// * `command` - Native Agent process command that has not been spawned yet.
/// * `workspace_id` - Workspace that owns the Agent, if any.
pub fn export(command: &mut Command, workspace_id: Option<&str>) {
    match workspace_id {
        Some(id) => command.env(WORKSPACE_ID_VARIABLE, id),
        None => command.env_remove(WORKSPACE_ID_VARIABLE),
    };
}

#[cfg(test)]
mod tests;
