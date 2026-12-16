use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use domain::bot::notification::SkipReason;
use domain::bot::permissions::ChannelAccess;
use domain::bot::{
    BOT_WORKSPACES, Bot, BotState, Catalog, Channel, ChannelConfig, ExecutionConfig, PauseReason,
};
use domain::{BotId, ChannelId};
use model::ErrorCode;
use secrecy::SecretString;
use serde_json::{Value, json};

use super::{GithubSave, State, StoredChannel};
use crate::ports::Credentials;
use crate::protocol::{
    ChannelCreate, ChannelRequest, ChannelUpdate, PermissionsUpdate, Setup, Update,
    WorkspaceRequest,
};

/// Access of a new external Channel that does not name one: chat Channels start read-only so
/// that whoever can message the account does not get the owner's permissions (ADR-1076); a
/// GitHub review Channel already admits only its listed senders and keeps the Bot's grant.
fn new_channel_access(config: &ChannelConfig) -> ChannelAccess {
    if matches!(config, ChannelConfig::Github { .. }) {
        ChannelAccess::Same
    } else {
        ChannelAccess::Observe
    }
}

/// Most undeleted Channels one Bot may own.
const MAX_CHANNELS: usize = 16;
/// Most Bots that are not retired.
const LIVE_BOTS: usize = 128;
/// Most undeleted Channels owned by Bots that are not retired.
const LIVE_CHANNELS: usize = 256;
/// Hard cap on stored Bots; retired Bots keep their history, so it exceeds the live limit.
const STORED_BOTS: usize = 4096;
/// Hard cap on stored Channels; deleted Channels keep their history, so it exceeds the live limit.
const STORED_CHANNELS: usize = 8192;

fn validate_capacity(catalog: &Catalog) -> Result<(), ErrorCode> {
    if catalog.bots.len() > STORED_BOTS || catalog.channels.len() > STORED_CHANNELS {
        return Err(ErrorCode::ResourceExhausted);
    }
    let retired_bots: BTreeSet<_> = catalog
        .bots
        .iter()
        .filter(|bot| retired(bot))
        .map(|bot| bot.id)
        .collect();
    let live_channels = catalog
        .channels
        .iter()
        .filter(|channel| !channel.deleted && !retired_bots.contains(&channel.bot_id))
        .count();
    let live_bots = catalog.bots.len() - retired_bots.len();
    if live_bots > LIVE_BOTS || live_channels > LIVE_CHANNELS {
        return Err(ErrorCode::ResourceExhausted);
    }
    Ok(())
}

pub(super) fn validate(catalog: &Catalog) -> Result<(), ErrorCode> {
    validate_capacity(catalog)?;
    let mut bots = BTreeMap::new();
    let mut workspaces = BTreeSet::new();
    for bot in &catalog.bots {
        validate_execution(&bot.execution)?;
        bot.permissions
            .clone()
            .normalized()
            .map_err(|_| ErrorCode::InvalidMessage)?;
        if !model::valid_id(&bot.workspace_id)
            || bots.insert(bot.id, bot).is_some()
            || (!retired(bot) && !workspaces.insert(bot.workspace_id.as_str()))
        {
            return Err(ErrorCode::InvalidMessage);
        }
    }
    let mut channels = BTreeSet::new();
    let mut accounts = BTreeSet::new();
    let mut builtin = 0;
    for channel in &catalog.channels {
        let bot = bots.get(&channel.bot_id).ok_or(ErrorCode::InvalidMessage)?;
        validate_channel(channel.id, &channel.config)?;
        if !channels.insert(channel.id) {
            return Err(ErrorCode::InvalidMessage);
        }
        if matches!(channel.config, ChannelConfig::Builtin) {
            if channel.id != bot.builtin_channel_id || channel.deleted {
                return Err(ErrorCode::InvalidMessage);
            }
            builtin += 1;
        }
        if !channel.deleted
            && let Some(account) = account(&channel.config)
            && !accounts.insert(account)
        {
            return Err(ErrorCode::BotConflict);
        }
    }
    // Builtin channel IDs are unique and equal their Bot's, so equal counts mean one per Bot.
    if builtin != bots.len() {
        return Err(ErrorCode::InvalidMessage);
    }
    let mut chats = BTreeSet::new();
    if catalog.chats.len() > 4096 || catalog.contexts.keys().any(|bot| !bots.contains_key(bot)) {
        return Err(ErrorCode::InvalidMessage);
    }
    for chat in &catalog.chats {
        let channel = catalog
            .channels
            .iter()
            .find(|c| c.id == chat.channel_id)
            .ok_or(ErrorCode::InvalidMessage)?;
        if !matches!(
            channel.config,
            ChannelConfig::Feishu { .. } | ChannelConfig::Lark { .. }
        ) || !model::valid_id(&chat.peer)
            || (!chat.group && chat.listen_all_messages)
            || !chats.insert((chat.channel_id, chat.peer.as_str()))
        {
            return Err(ErrorCode::InvalidMessage);
        }
    }
    Ok(())
}

fn retired(bot: &Bot) -> bool {
    matches!(bot.state, BotState::Retired { .. })
}

fn validate_execution(execution: &ExecutionConfig) -> Result<(), ErrorCode> {
    if !model::valid_id(&execution.provider)
        || [&execution.model, &execution.mode_id, &execution.thinking]
            .into_iter()
            .flatten()
            .any(|value| !model::valid_id(value))
    {
        return Err(ErrorCode::InvalidMessage);
    }
    Ok(())
}

/// Validate `execution` and drop the mode: a Bot's native mode is chosen by the server.
fn normalized_execution(mut execution: ExecutionConfig) -> Result<ExecutionConfig, ErrorCode> {
    validate_execution(&execution)?;
    execution.mode_id = None;
    Ok(execution)
}

pub(crate) fn validate_channel(id: ChannelId, config: &ChannelConfig) -> Result<(), ErrorCode> {
    let reference = match config {
        ChannelConfig::Builtin => return Ok(()),
        ChannelConfig::Webhook { endpoint_id, url } => {
            return if model::valid_id(endpoint_id) && valid_webhook_url(url) {
                Ok(())
            } else {
                Err(ErrorCode::InvalidMessage)
            };
        }
        ChannelConfig::Telegram { token_ref, .. } => token_ref,
        ChannelConfig::Feishu {
            app_id, secret_ref, ..
        }
        | ChannelConfig::Lark {
            app_id, secret_ref, ..
        }
        | ChannelConfig::Qq {
            app_id, secret_ref, ..
        } => {
            if !model::valid_id(app_id) {
                return Err(ErrorCode::InvalidMessage);
            }
            secret_ref
        }
        ChannelConfig::Weixin {
            account_id,
            base_url,
            token_ref,
            ..
        } => {
            // The base URL receives the bot token, so it must stay on WeChat's own hosts.
            if !model::valid_id(account_id) || !crate::channels::weixin::trusted_base(base_url) {
                return Err(ErrorCode::InvalidMessage);
            }
            token_ref
        }
        ChannelConfig::PhotonImessage {
            project_id,
            key_ref,
            ..
        } => {
            // The project ID is interpolated into request paths that carry the API key.
            if !crate::channels::photon::valid_project_id(project_id) {
                return Err(ErrorCode::InvalidMessage);
            }
            key_ref
        }
        ChannelConfig::Github {
            app_id,
            private_key_ref,
            webhook_secret_ref,
            installation_id,
            mention,
            repositories,
            ..
        } => {
            validate_github(
                app_id,
                private_key_ref,
                webhook_secret_ref,
                installation_id,
                mention,
                repositories,
            )?;
            if crate::ports::stored_github_key(private_key_ref)
                .is_some_and(|(owner, _)| owner != id)
                || crate::ports::stored_credential_channel(private_key_ref)
                    .is_some_and(|owner| owner != id)
                || crate::ports::stored_credential_channel(webhook_secret_ref)
                    .is_some_and(|owner| owner != id)
            {
                return Err(ErrorCode::InvalidMessage);
            }
            return Ok(());
        }
    };
    // A stored reference names only its own channel, so no client can borrow another's secret.
    let reference_allowed = match crate::ports::stored_credential_channel(reference) {
        Some(owner) => owner == id,
        None => crate::ports::valid_credential_reference(reference),
    };
    if !reference_allowed {
        return Err(ErrorCode::InvalidMessage);
    }
    Ok(())
}

fn valid_github_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 32
        && value.bytes().all(|byte| byte.is_ascii_digit())
        && value != "0"
}

fn valid_github_login(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 100
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

fn validate_github(
    app_id: &str,
    private_key_ref: &str,
    webhook_secret_ref: &str,
    installation_id: &str,
    mention: &str,
    repositories: &[domain::bot::GithubRepositoryBinding],
) -> Result<(), ErrorCode> {
    if !valid_github_id(installation_id)
        || !valid_github_login(mention)
        || !crate::ports::valid_credential_reference(private_key_ref)
        || !crate::ports::valid_credential_reference(webhook_secret_ref)
    {
        return Err(ErrorCode::InvalidMessage);
    }
    validate_github_setup(app_id, repositories)
}

/// Validate the JWT issuer and repository paths before sending a request to GitHub.
pub(crate) fn validate_github_setup(
    app_id: &str,
    repositories: &[domain::bot::GithubRepositoryBinding],
) -> Result<(), ErrorCode> {
    let mut names = BTreeSet::new();
    let valid_repositories = !repositories.is_empty()
        && repositories.len() <= 100
        && repositories.iter().all(|binding| {
            let parts = binding.full_name.split_once('/');
            parts.is_some_and(|(owner, repository)| {
                [owner, repository].iter().all(|part| {
                    !part.is_empty()
                        && !matches!(*part, "." | "..")
                        && part.len() <= 100
                        && part
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
                })
            }) && names.insert(binding.full_name.to_ascii_lowercase())
                && model::valid_id(&binding.project_id)
                && !binding.allowed_senders.is_empty()
                && binding.allowed_senders.len() <= 256
                && binding
                    .allowed_senders
                    .iter()
                    .all(|sender| valid_github_login(sender))
        });
    let issuer = valid_github_id(app_id)
        || (!app_id.is_empty()
            && app_id.len() <= 128
            && app_id.bytes().any(|byte| byte.is_ascii_alphabetic())
            && app_id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte)));
    if !issuer || !valid_repositories {
        return Err(ErrorCode::InvalidMessage);
    }
    Ok(())
}

/// The center's public endpoint: shown to the owner and copied into other systems, so
/// only `https`, or `http` on loopback for a local center.
fn valid_webhook_url(url: &str) -> bool {
    if url.len() > 2048 {
        return false;
    }
    let Ok(url) = url::Url::parse(url) else {
        return false;
    };
    match (url.scheme(), url.host()) {
        ("https", Some(_)) => true,
        ("http", Some(url::Host::Domain(host))) => host == "localhost",
        ("http", Some(url::Host::Ipv4(ip))) => ip.is_loopback(),
        ("http", Some(url::Host::Ipv6(ip))) => ip.is_loopback(),
        _ => false,
    }
}

fn account(config: &ChannelConfig) -> Option<(&'static str, &str)> {
    match config {
        ChannelConfig::Builtin => None,
        ChannelConfig::Webhook { endpoint_id, .. } => Some(("webhook", endpoint_id)),
        ChannelConfig::Telegram { token_ref, .. } => Some(("telegram", token_ref)),
        ChannelConfig::Feishu { app_id, .. } => Some(("feishu", app_id)),
        ChannelConfig::Lark { app_id, .. } => Some(("lark", app_id)),
        ChannelConfig::Weixin { account_id, .. } => Some(("weixin", account_id)),
        ChannelConfig::Qq { app_id, .. } => Some(("qq", app_id)),
        ChannelConfig::PhotonImessage { project_id, .. } => Some(("photon", project_id)),
        ChannelConfig::Github {
            installation_id, ..
        } => Some(("github", installation_id)),
    }
}

impl State {
    pub(super) fn setup(&mut self, request: Setup) -> Result<Value, ErrorCode> {
        self.active_workspace(&request.workspace_id)?;
        let execution = normalized_execution(request.execution)?;
        let permissions = request
            .permissions
            .unwrap_or_default()
            .normalized()
            .map_err(|_| ErrorCode::InvalidMessage)?;
        let wake_scope = request.wake_scope.unwrap_or_default();
        if let Ok(bot) = self.current(&request.workspace_id) {
            if bot.execution == execution
                && bot.permissions == permissions
                && bot.wake_scope == wake_scope
            {
                return Ok(json!({"bot":super::view(bot),"created":false}));
            }
            return Err(ErrorCode::BotConflict);
        }
        let bot = Bot {
            id: BotId::generate(),
            workspace_id: request.workspace_id,
            execution,
            builtin_channel_id: ChannelId::generate(),
            state: BotState::Active,
            created_at: chrono::Utc::now().to_rfc3339(),
            permissions,
            workspaces: BTreeSet::new(),
            wake_scope,
        };
        let mut catalog = self.catalog.clone();
        catalog.channels.push(Channel {
            id: bot.builtin_channel_id,
            bot_id: bot.id,
            config: ChannelConfig::Builtin,
            enabled: true,
            cursor: None,
            sync_token: None,
            deleted: false,
            access: ChannelAccess::Same,
        });
        let view = super::view(&bot);
        let workspace_id = bot.workspace_id.clone();
        catalog.bots.push(bot);
        self.save_catalog(catalog)?;
        // Memory is cleared only once the new Bot is durable, so a refused setup keeps it.
        if request.clear_memory && self.store.delete_memory(&workspace_id).is_err() {
            self.frozen = true;
            return Err(ErrorCode::BotIo);
        }
        Ok(json!({"bot":view,"created":true}))
    }
    pub(super) fn update(&mut self, request: Update) -> Result<Value, ErrorCode> {
        let id = self.current(&request.workspace_id)?.id;
        self.active_workspace(&request.workspace_id)?;
        let mut catalog = self.catalog.clone();
        let bot = catalog
            .bots
            .iter_mut()
            .find(|entry| entry.id == id)
            .ok_or(ErrorCode::BotNotFound)?;
        if let Some(execution) = request.execution {
            bot.execution = normalized_execution(execution)?;
        }
        if let Some(wake_scope) = request.wake_scope {
            bot.wake_scope = wake_scope;
        }
        let view = super::view(bot);
        self.save_catalog(catalog)?;
        Ok(json!({"bot":view,"configurationAppliesToNewSessions":true}))
    }
    /// Replace the current Bot's tool groups and Agent launch grants for the next turn.
    pub(super) fn update_permissions(
        &mut self,
        request: PermissionsUpdate,
    ) -> Result<Value, ErrorCode> {
        let current = self.current(&request.workspace_id)?;
        // An older client must not replace an exact list with broader mode grants.
        if current.permissions.agent_configs.is_some()
            && request.permissions.agent_configs.is_none()
        {
            return Err(ErrorCode::InvalidMessage);
        }
        let id = current.id;
        let permissions = request
            .permissions
            .normalized()
            .map_err(|_| ErrorCode::InvalidMessage)?;
        let mut catalog = self.catalog.clone();
        let bot = catalog
            .bots
            .iter_mut()
            .find(|entry| entry.id == id)
            .ok_or(ErrorCode::BotNotFound)?;
        bot.permissions = permissions;
        let view = super::view(bot);
        self.save_catalog(catalog)?;
        Ok(json!({"bot":view,"appliesToNextTurn":true}))
    }
    /// Record a worktree Workspace created by the Workspace's current Bot; returns `null`.
    ///
    /// # Errors
    /// `BotNotFound` without a current Bot, `ResourceExhausted` beyond `BOT_WORKSPACES`
    /// recorded Workspaces, or a persistence failure.
    pub(crate) fn record_workspace(
        &mut self,
        origin: &str,
        created: &str,
    ) -> Result<Value, ErrorCode> {
        let id = self.current(origin)?.id;
        let mut catalog = self.catalog.clone();
        let bot = catalog
            .bots
            .iter_mut()
            .find(|entry| entry.id == id)
            .ok_or(ErrorCode::BotNotFound)?;
        if bot.workspaces.contains(created) {
            return Ok(Value::Null);
        }
        if bot.workspaces.len() >= BOT_WORKSPACES {
            return Err(ErrorCode::ResourceExhausted);
        }
        bot.workspaces.insert(created.to_owned());
        self.save_catalog(catalog).map(|()| Value::Null)
    }
    /// Pause the Workspace's active Bot at the user's request.
    pub(super) fn pause(&mut self, request: &WorkspaceRequest) -> Result<Value, ErrorCode> {
        let bot = self.current(&request.workspace_id)?;
        if !matches!(bot.state, BotState::Active) {
            return Err(ErrorCode::BotConflict);
        }
        let view = self.pause_bot(bot.id, PauseReason::User)?;
        Ok(json!({"bot":view}))
    }
    /// Reactivate a paused Bot once its Workspace is active and its directory exists.
    pub(super) fn resume(&mut self, request: &WorkspaceRequest) -> Result<Value, ErrorCode> {
        let bot = self.current(&request.workspace_id)?;
        if !matches!(bot.state, BotState::Paused { .. }) {
            return Err(ErrorCode::BotConflict);
        }
        let id = bot.id;
        let cwd = self.active_workspace(&request.workspace_id)?;
        if !Path::new(&cwd).is_dir() {
            return Err(ErrorCode::WorkspaceNotFound);
        }
        let view = self.set_state(id, BotState::Active)?;
        Ok(json!({"bot":view}))
    }
    /// Retire the Workspace's Bot at the user's request; its memory is kept for a later setup.
    pub(super) fn remove(&mut self, request: &WorkspaceRequest) -> Result<Value, ErrorCode> {
        let id = self.current(&request.workspace_id)?.id;
        self.retire_bots(self.catalog.clone(), &BTreeSet::from([id]))?;
        Ok(json!({"bot":super::view(self.bot(id)?)}))
    }
    /// Persist `reason` as the Bot's pause cause, then cancel its queued work and release
    /// its hidden Agents.
    pub(super) fn pause_bot(&mut self, id: BotId, reason: PauseReason) -> Result<Value, ErrorCode> {
        let cancellation = match reason {
            PauseReason::DirectoryMissing => Some("Workspace directory missing; Bot paused"),
            PauseReason::User => None,
        };
        let view = self.set_state(id, BotState::Paused { reason })?;
        self.stop_bot(id, false, cancellation)?;
        self.skip_pending(id, SkipReason::Paused)?;
        Ok(view)
    }
    /// Save `catalog` with `bots` retired and their external channel accounts released, then
    /// close their hidden Agents. Builtin channels stay so retired history keeps its routing.
    pub(super) fn retire_bots(
        &mut self,
        mut catalog: Catalog,
        bots: &BTreeSet<BotId>,
    ) -> Result<(), ErrorCode> {
        let at = chrono::Utc::now().to_rfc3339();
        for bot in catalog.bots.iter_mut().filter(|bot| bots.contains(&bot.id)) {
            bot.state = BotState::Retired { at: at.clone() };
        }
        let mut released = Vec::new();
        let mut webhooks = Vec::new();
        let mut github = Vec::new();
        for channel in catalog.channels.iter_mut().filter(|channel| {
            bots.contains(&channel.bot_id) && !matches!(channel.config, ChannelConfig::Builtin)
        }) {
            if !channel.deleted && matches!(channel.config, ChannelConfig::Webhook { .. }) {
                webhooks.push(channel.id);
            }
            if !channel.deleted && matches!(channel.config, ChannelConfig::Github { .. }) {
                github.push(channel.id);
            }
            channel.enabled = false;
            channel.deleted = true;
            released.push(channel.id);
        }
        self.save_catalog(catalog)?;
        self.released_credentials.extend(released);
        self.released_webhooks.extend(webhooks);
        self.released_github.extend(github);
        for bot in bots {
            self.stop_bot(*bot, true, None)?;
            self.delete_notifications(*bot)?;
            self.delete_tickets(*bot)?;
        }
        Ok(())
    }
    fn set_state(&mut self, id: BotId, state: BotState) -> Result<Value, ErrorCode> {
        let mut catalog = self.catalog.clone();
        let bot = catalog
            .bots
            .iter_mut()
            .find(|entry| entry.id == id)
            .ok_or(ErrorCode::BotNotFound)?;
        bot.state = state;
        let view = super::view(bot);
        self.save_catalog(catalog)?;
        Ok(view)
    }
    pub(super) fn create_channel(&mut self, request: ChannelCreate) -> Result<Value, ErrorCode> {
        let bot = self.current(&request.workspace_id)?;
        self.workspace(bot)?;
        let bot = bot.id;
        if matches!(request.config, ChannelConfig::Builtin) {
            return Err(ErrorCode::BotConflict);
        }
        if let Some(channel) = self
            .catalog
            .channels
            .iter()
            .find(|channel| channel.id == request.channel_id)
        {
            if channel.bot_id == bot
                && channel.config == request.config
                && channel.enabled == request.enabled
                && !channel.deleted
            {
                return Ok(json!({"channel":super::project_channel(channel),"created":false}));
            }
            return Err(ErrorCode::IdempotencyConflict);
        }
        self.under_channel_limit(bot)?;
        // New external Channels start read-only; the owner widens them in Ait (ADR-1076).
        let access = request
            .access
            .unwrap_or_else(|| new_channel_access(&request.config));
        let channel = Channel {
            id: request.channel_id,
            bot_id: bot,
            config: request.config,
            enabled: request.enabled,
            cursor: None,
            sync_token: None,
            deleted: false,
            access,
        };
        let mut catalog = self.catalog.clone();
        catalog.channels.push(channel.clone());
        self.save_catalog(catalog)?;
        Ok(json!({"channel":super::project_channel(&channel),"created":true}))
    }
    fn under_channel_limit(&self, bot: BotId) -> Result<(), ErrorCode> {
        let channels = self
            .catalog
            .channels
            .iter()
            .filter(|channel| channel.bot_id == bot && !channel.deleted)
            .count();
        if channels >= MAX_CHANNELS {
            return Err(ErrorCode::ResourceExhausted);
        }
        Ok(())
    }
    /// Refuse before an external account is created for a channel the Bot could not keep.
    pub(crate) fn check_channel_admission(&self, workspace: &str) -> Result<(), ErrorCode> {
        let bot = self.current(workspace)?;
        self.workspace(bot)?;
        self.under_channel_limit(bot.id)
    }
    /// Refuse a GitHub Channel whose identity already belongs to a catalog entry.
    pub(crate) fn check_github_channel_admission(
        &self,
        workspace: &str,
        id: ChannelId,
    ) -> Result<(), ErrorCode> {
        if self.catalog.channels.iter().any(|channel| channel.id == id) {
            return Err(ErrorCode::BotConflict);
        }
        self.check_channel_admission(workspace)
    }

    /// Store `secret`, then enable the channel that references it. A retry of an existing
    /// channel never rewrites its secret; a refused new channel leaves no secret behind.
    pub(crate) fn create_stored_channel(
        &mut self,
        channel: StoredChannel,
        secret: &SecretString,
        credentials: &dyn Credentials,
    ) -> Result<Value, ErrorCode> {
        let id = channel.channel_id;
        let request = ChannelCreate {
            workspace_id: channel.workspace_id,
            channel_id: id,
            config: channel.config,
            enabled: true,
            access: None,
        };
        if self.catalog.channels.iter().any(|entry| entry.id == id) {
            return self.create_channel(request);
        }
        credentials.store(id, secret)?;
        let created = self.create_channel(request);
        // A frozen state means the catalog write may have reached disk with this channel in it.
        if created.is_err()
            && !self.frozen
            && let Err(error) = credentials.delete(id)
        {
            tracing::warn!(channel = %id, ?error, "could not remove a refused channel's secret");
        }
        created
    }
    /// Save a verified GitHub setup, keeping credentials needed by any catalog that may have committed.
    pub(crate) fn save_github_channel(
        &mut self,
        setup: GithubSave,
        credentials: &dyn Credentials,
    ) -> Result<Value, ErrorCode> {
        let GithubSave {
            channel,
            previous,
            private_key,
            webhook_secret,
            enabled,
        } = setup;
        let id = channel.channel_id;
        self.ensure_writable()?;
        validate_channel(id, &channel.config)?;
        if let Some(previous) = &previous {
            if self.github_channel_for_edit(&channel.workspace_id, id)? != *previous {
                return Err(ErrorCode::BotConflict);
            }
        } else {
            self.check_github_channel_admission(&channel.workspace_id, id)?;
        }
        let ChannelConfig::Github {
            private_key_ref, ..
        } = &channel.config
        else {
            return Err(ErrorCode::InvalidMessage);
        };
        let version = if let Some(key) = &private_key {
            let (_, version) = crate::ports::stored_github_key(private_key_ref)
                .ok_or(ErrorCode::InvalidMessage)?;
            credentials.store_github_key(id, version, key)?;
            Some(version)
        } else {
            None
        };

        let saved = if let Some(secret) = webhook_secret {
            self.create_stored_channel(channel, &secret, credentials)
        } else {
            self.update_channel(ChannelUpdate {
                workspace_id: channel.workspace_id,
                channel_id: id,
                enabled,
                config: Some(channel.config),
                access: None,
            })
        };
        let unused = if saved.is_err() && !self.frozen {
            version
        } else if saved.is_ok() && version.is_some() {
            previous.and_then(|channel| match channel.config {
                ChannelConfig::Github {
                    private_key_ref, ..
                } => crate::ports::stored_github_key(&private_key_ref).map(|(_, key)| key),
                _ => None,
            })
        } else {
            None
        };
        if let Some(unused) = unused
            && let Err(error) = credentials.delete_github_key(id, unused)
        {
            tracing::warn!(channel = %id, ?error, "could not remove a GitHub key version");
        }
        saved
    }

    pub(super) fn update_channel(&mut self, request: ChannelUpdate) -> Result<Value, ErrorCode> {
        let bot = self.current(&request.workspace_id)?;
        self.workspace(bot)?;
        let mut channel = self.channel(bot.id, request.channel_id)?.clone();
        if matches!(channel.config, ChannelConfig::Builtin) || channel.deleted {
            return Err(ErrorCode::BotConflict);
        }
        if let Some(config) = request.config {
            // A webhook channel's endpoint is the center's; only its toggle changes here.
            if matches!(channel.config, ChannelConfig::Webhook { .. }) && config != channel.config {
                return Err(ErrorCode::BotConflict);
            }
            if std::mem::discriminant(&config) != std::mem::discriminant(&channel.config)
                || account(&config) != account(&channel.config)
            {
                return Err(ErrorCode::BotConflict);
            }
            channel.config = config;
        }
        channel.enabled = request.enabled;
        if let Some(access) = request.access {
            channel.access = access;
        }
        let mut catalog = self.catalog.clone();
        *catalog
            .channels
            .iter_mut()
            .find(|entry| entry.id == channel.id)
            .ok_or(ErrorCode::BotNotFound)? = channel.clone();
        self.save_catalog(catalog)?;
        Ok(json!({"channel":super::project_channel(&channel)}))
    }
    pub(super) fn delete_channel(&mut self, request: &ChannelRequest) -> Result<Value, ErrorCode> {
        let bot = self.current(&request.workspace_id)?.id;
        let channel = self.channel(bot, request.channel_id)?;
        if matches!(channel.config, ChannelConfig::Builtin) {
            return Err(ErrorCode::BotConflict);
        }
        let mut catalog = self.catalog.clone();
        let channel = catalog
            .channels
            .iter_mut()
            .find(|entry| entry.id == request.channel_id)
            .ok_or(ErrorCode::BotNotFound)?;
        channel.enabled = false;
        channel.deleted = true;
        let webhook = matches!(channel.config, ChannelConfig::Webhook { .. });
        let github = matches!(channel.config, ChannelConfig::Github { .. });
        self.save_catalog(catalog)?;
        self.released_credentials.push(request.channel_id);
        if webhook {
            self.released_webhooks.push(request.channel_id);
        }
        if github {
            self.released_github.push(request.channel_id);
            self.review_status_released(request.channel_id);
        }
        Ok(json!({"deleted":true,"channelId":request.channel_id}))
    }
    /// Save a webhook channel for an endpoint the center issued; clients cannot create one.
    pub(crate) fn create_webhook_channel(
        &mut self,
        request: ChannelCreate,
    ) -> Result<Value, ErrorCode> {
        if !matches!(request.config, ChannelConfig::Webhook { .. }) {
            return Err(ErrorCode::InvalidMessage);
        }
        self.create_channel(request)
    }
    /// Refuse unless `channel` is a live webhook channel of the Workspace's current Bot.
    pub(crate) fn check_webhook_channel(
        &self,
        workspace: &str,
        channel: ChannelId,
    ) -> Result<(), ErrorCode> {
        let bot = self.current(workspace)?;
        self.workspace(bot)?;
        let channel = self.channel(bot.id, channel)?;
        if channel.deleted || !matches!(channel.config, ChannelConfig::Webhook { .. }) {
            return Err(ErrorCode::BotConflict);
        }
        Ok(())
    }

    /// Return one enabled GitHub channel owned by the Workspace's current Bot.
    pub(crate) fn github_channel(
        &self,
        workspace: &str,
        channel: ChannelId,
    ) -> Result<Channel, ErrorCode> {
        let channel = self.github_channel_for_edit(workspace, channel)?;
        if !channel.enabled {
            return Err(ErrorCode::BotNotFound);
        }
        Ok(channel)
    }

    /// Return a GitHub channel owned by the Workspace's Bot, including a disabled channel.
    pub(crate) fn github_channel_for_edit(
        &self,
        workspace: &str,
        channel: ChannelId,
    ) -> Result<Channel, ErrorCode> {
        let bot = self.current(workspace)?;
        self.workspace(bot)?;
        let channel = self.channel(bot.id, channel)?;
        if channel.deleted || !matches!(channel.config, ChannelConfig::Github { .. }) {
            return Err(ErrorCode::BotNotFound);
        }
        Ok(channel.clone())
    }
}
