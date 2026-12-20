//! Mutable daemon configuration reload values and safe persistence failures.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// One Git subcommand in the position normally occupied by `worktree`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String")]
pub struct GitWorktreeSubcommand(String);

impl Default for GitWorktreeSubcommand {
    fn default() -> Self {
        Self("worktree".to_owned())
    }
}

impl TryFrom<String> for GitWorktreeSubcommand {
    type Error = DaemonConfigStoreError;

    fn try_from(name: String) -> Result<Self, Self::Error> {
        if !name.starts_with(|c: char| c.is_ascii_alphanumeric())
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
        {
            return Err(DaemonConfigStoreError::Invalid);
        }
        Ok(Self(name))
    }
}

impl GitWorktreeSubcommand {
    /// Read the Host's subcommand from `config`, defaulting to `worktree` for older files.
    ///
    /// # Errors
    /// Returns `Invalid` for a value that is not a single subcommand name.
    pub fn from_config(config: &Value) -> Result<Self, DaemonConfigStoreError> {
        match config.get("gitWorktreeSubcommand") {
            None => Ok(Self::default()),
            Some(value) => Self::deserialize(value).map_err(|_| DaemonConfigStoreError::Invalid),
        }
    }

    /// Return the name to pass to Git as a single argument.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// Configuration paths classified while rereading the persisted file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DaemonConfigReload {
    /// New normalized mutable configuration.
    pub config: Value,
    /// Paths applied to live owners.
    pub applied_paths: Vec<String>,
    /// Paths requiring restart.
    pub restart_required_paths: Vec<String>,
    /// Paths controlled by launch overrides.
    pub override_controlled_paths: Vec<String>,
}

/// Safe configuration storage failures.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum DaemonConfigStoreError {
    /// The persisted document is not a supported JSON configuration.
    #[error("invalid daemon configuration")]
    Invalid,
    /// The configuration file could not be read or atomically replaced.
    #[error("daemon configuration I/O failed")]
    Io,
}

#[cfg(test)]
mod tests;
