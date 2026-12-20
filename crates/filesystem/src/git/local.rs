//! Local process and filesystem adapters.

pub mod checkout;
pub mod git_fetch;
pub mod provisioning;
pub mod turn_changes;
pub mod worktrees;

use domain::storage::daemon_config::{DaemonConfigStoreError, GitWorktreeSubcommand};
use model::storage::daemon_config::DaemonConfigStore;

/// Resolve once per operation so a live Host edit cannot change the command during cleanup.
fn worktree_subcommand(
    config: Option<&dyn DaemonConfigStore>,
) -> Result<GitWorktreeSubcommand, DaemonConfigStoreError> {
    match config {
        Some(store) => GitWorktreeSubcommand::from_config(&store.get()?),
        None => Ok(GitWorktreeSubcommand::default()),
    }
}
