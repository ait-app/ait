use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::data_layout;
use anyhow::Context;
use bot::mcp::Scopes;
use bot::ports::{Credentials, GITHUB_KEY_BYTES};
use bot::service::{Bots, Dependencies};
use domain::ChannelId;
use model::ErrorCode;
use model::workspace::registry::{ProjectRegistry, WorkspaceRegistry};
use model::workspace::worktrees::WorktreeProvisioning;
use persistence::storage::bot::{FileStore, SecretFiles};
use provider::service::agent_execution::AgentExecution;
use secrecy::{ExposeSecret, SecretString};

/// Daemon-injected environment references and the daemon's own per-channel secret files.
#[derive(Debug)]
struct HostCredentials {
    secrets: SecretFiles,
    github_keys: PathBuf,
}

impl HostCredentials {
    fn github_keys(&self, channel: ChannelId) -> SecretFiles {
        SecretFiles::with_limit(
            self.github_keys.join(channel.to_string()),
            GITHUB_KEY_BYTES as u64,
        )
    }
}

/// Longest credential value accepted from any host source.
const CREDENTIAL_LIMIT: usize = 4096;

fn checked_credential(value: String) -> Result<SecretString, ErrorCode> {
    if value.is_empty() || value.len() > CREDENTIAL_LIMIT || value.chars().any(char::is_control) {
        return Err(ErrorCode::BotIo);
    }
    Ok(SecretString::from(value))
}

/// A multi-line key such as a PEM private key: line breaks are its format, other control
/// characters are still refused.
fn checked_key(value: String) -> Result<SecretString, ErrorCode> {
    let line_break = |c: char| c == '\n' || c == '\r';
    if value.trim().is_empty()
        || value.len() > GITHUB_KEY_BYTES
        || value.chars().any(|c| c.is_control() && !line_break(c))
    {
        return Err(ErrorCode::BotIo);
    }
    Ok(SecretString::from(value))
}

/// The value of the environment variable an `env:AIT_SERVER_CREDENTIAL_*` reference names.
fn environment_value(reference: &str) -> Result<String, ErrorCode> {
    if !bot::ports::valid_credential_reference(reference) {
        return Err(ErrorCode::InvalidMessage);
    }
    let name = reference
        .strip_prefix("env:")
        .ok_or(ErrorCode::InvalidMessage)?;
    std::env::var(name).map_err(|_| ErrorCode::BotIo)
}

impl Credentials for HostCredentials {
    fn store(&self, channel: ChannelId, secret: &SecretString) -> Result<(), ErrorCode> {
        self.secrets
            .save(channel, secret.expose_secret())
            .map_err(|_| ErrorCode::BotIo)
    }

    fn store_github_key(
        &self,
        channel: ChannelId,
        version: ChannelId,
        secret: &SecretString,
    ) -> Result<(), ErrorCode> {
        self.github_keys(channel)
            .save(version, secret.expose_secret())
            .map_err(|_| ErrorCode::BotIo)
    }

    fn delete_github_key(&self, channel: ChannelId, version: ChannelId) -> Result<(), ErrorCode> {
        self.github_keys(channel)
            .delete(version)
            .map_err(|_| ErrorCode::BotIo)
    }

    fn delete(&self, channel: ChannelId) -> Result<(), ErrorCode> {
        let webhook = self.secrets.delete(channel).map_err(|_| ErrorCode::BotIo);
        let keys = match std::fs::remove_dir_all(self.github_keys.join(channel.to_string())) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(ErrorCode::BotIo),
        };
        webhook.and(keys)
    }

    fn resolve(&self, reference: &str) -> Result<SecretString, ErrorCode> {
        if let Some(channel) = bot::ports::stored_credential_channel(reference) {
            let value = self.secrets.load(channel).map_err(|_| ErrorCode::BotIo)?;
            return checked_credential(value);
        }
        checked_credential(environment_value(reference)?)
    }

    fn resolve_key(&self, reference: &str) -> Result<SecretString, ErrorCode> {
        if let Some((channel, version)) = bot::ports::stored_github_key(reference) {
            let value = self
                .github_keys(channel)
                .load(version)
                .map_err(|_| ErrorCode::BotIo)?;
            return checked_key(value);
        }
        if bot::ports::stored_credential_channel(reference).is_some() {
            return self.resolve(reference);
        }
        checked_key(environment_value(reference)?)
    }
}

pub(super) fn compose<
    W: WorkspaceRegistry + Clone + 'static,
    P: ProjectRegistry + Clone + 'static,
>(
    data: &Path,
    workspaces: &W,
    projects: &P,
    execution: AgentExecution,
    scopes: Arc<Scopes>,
    worktrees: Arc<dyn WorktreeProvisioning>,
) -> anyhow::Result<Bots> {
    let root = data_layout::workspace_bots(data);
    let bots = Bots::spawn(Dependencies {
        store: Arc::new(FileStore::new(root.clone())),
        workspaces: Arc::new(workspaces.clone()),
        projects: Arc::new(projects.clone()),
        executor: Arc::new(execution.clone()),
        credentials: Arc::new(HostCredentials {
            secrets: SecretFiles::new(root.join("credentials")),
            github_keys: root.join("github-keys"),
        }),
        scopes,
        image_directory: Some(data_layout::provider_images(data)),
        worktrees,
    })
    .context("start Bot service")?;
    if let Ok(runtime) = tokio::runtime::Handle::try_current() {
        // Removed in 0.4.0 with `bot::legacy` (docs/plans/README.md, compatibility cleanup).
        let legacy = data_layout::legacy_bots(data);
        runtime.spawn(async move {
            bot::legacy::discard(&legacy, &execution).await;
        });
    } else {
        tracing::warn!("no async runtime; skipped discarding the legacy Bot store");
    }
    Ok(bots)
}

#[cfg(test)]
mod tests;
