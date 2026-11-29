//! Owner-facing GitHub App setup and credential replacement.

use std::time::Duration;

use domain::ChannelId;
use domain::bot::ChannelConfig;
use model::ErrorCode;
use secrecy::SecretString;
use serde_json::{Value, json};

use super::{CREATE_METHOD, GithubClient, release};
use crate::ports::{
    Credentials, GITHUB_KEY_BYTES, github_key_reference, stored_credential_reference,
};
use crate::protocol::{ChannelCreate, GithubConfigure};
use crate::service::Bots;
use crate::state::{GithubSave, StoredChannel, validate_channel, validate_github_setup};

/// Keep the environment-based setup route available for clients without PEM import.
pub(crate) async fn create(bots: &Bots, request: ChannelCreate) -> Result<Value, ErrorCode> {
    let mut config = request.config;
    let ChannelConfig::Github {
        webhook_secret_ref, ..
    } = &mut config
    else {
        return Err(ErrorCode::InvalidMessage);
    };
    if !request.enabled {
        return Err(ErrorCode::InvalidMessage);
    }
    let _setup = bots.github_setup().await;
    bots.check_github_channel_admission(request.workspace_id.clone(), request.channel_id)
        .await?;
    *webhook_secret_ref = stored_credential_reference(request.channel_id);
    validate_channel(request.channel_id, &config)?;
    provision(
        bots,
        GithubSave {
            channel: StoredChannel {
                workspace_id: request.workspace_id,
                channel_id: request.channel_id,
                config,
            },
            previous: None,
            private_key: None,
            webhook_secret: None,
            enabled: true,
        },
    )
    .await
}

/// Validate the App and repository installation before saving any uploaded credential.
pub(crate) async fn configure(
    bots: &Bots,
    request: GithubConfigure,
    credentials: &dyn Credentials,
) -> Result<Value, ErrorCode> {
    let _setup = bots.github_setup().await;
    let previous = if request.editing {
        Some(
            bots.github_channel_for_edit(request.workspace_id.clone(), request.channel_id)
                .await?,
        )
    } else {
        if !request.enabled {
            return Err(ErrorCode::InvalidMessage);
        }
        bots.check_github_channel_admission(request.workspace_id.clone(), request.channel_id)
            .await?;
        None
    };
    validate_github_setup(&request.client_id, &request.repositories)?;
    let (mut config, check_installation) =
        configuration(&request, previous.as_ref().map(|channel| &channel.config))?;
    let private_key = request.private_key.map(SecretString::from);
    if check_installation
        && let Err(reason) = install(
            &mut config,
            private_key.as_ref(),
            credentials,
            request.editing,
        )
        .await
    {
        return Ok(failed(reason));
    }
    validate_channel(request.channel_id, &config)?;
    let setup = GithubSave {
        channel: StoredChannel {
            workspace_id: request.workspace_id,
            channel_id: request.channel_id,
            config,
        },
        previous,
        private_key,
        webhook_secret: None,
        enabled: request.enabled,
    };
    if request.editing {
        let result = bots.save_github_channel(setup).await?;
        Ok(json!({"state":"updated","channel":result["channel"]}))
    } else {
        provision(bots, setup).await
    }
}

fn configuration(
    request: &GithubConfigure,
    previous: Option<&ChannelConfig>,
) -> Result<(ChannelConfig, bool), ErrorCode> {
    let (private_key_ref, installation, webhook, previous_mention, same_binding) = match previous {
        Some(ChannelConfig::Github {
            app_id,
            private_key_ref,
            installation_id,
            webhook_secret_ref,
            mention,
            repositories,
            ..
        }) => {
            let same = request.client_id == *app_id
                && request.repositories.len() == repositories.len()
                && request.repositories.iter().all(|binding| {
                    repositories
                        .iter()
                        .any(|old| old.full_name.eq_ignore_ascii_case(&binding.full_name))
                });
            (
                Some(private_key_ref.clone()),
                installation_id.clone(),
                webhook_secret_ref.clone(),
                mention.as_str(),
                same,
            )
        }
        _ => (
            None,
            String::new(),
            stored_credential_reference(request.channel_id),
            "",
            false,
        ),
    };
    let private_key_ref = if let Some(key) = &request.private_key {
        if key.trim().is_empty() || key.len() > GITHUB_KEY_BYTES {
            return Err(ErrorCode::InvalidMessage);
        }
        github_key_reference(request.channel_id, ChannelId::generate())
    } else {
        private_key_ref.ok_or(ErrorCode::InvalidMessage)?
    };
    Ok((
        ChannelConfig::Github {
            app_id: request.client_id.clone(),
            private_key_ref,
            webhook_secret_ref: webhook,
            installation_id: installation,
            mention: request
                .mention
                .as_deref()
                .unwrap_or(previous_mention)
                .to_owned(),
            repositories: request.repositories.clone(),
            status_language: request.status_language,
        },
        !same_binding || request.private_key.is_some(),
    ))
}

async fn install(
    config: &mut ChannelConfig,
    uploaded: Option<&SecretString>,
    credentials: &dyn Credentials,
    editing: bool,
) -> Result<(), &'static str> {
    let ChannelConfig::Github {
        app_id,
        private_key_ref,
        installation_id,
        mention,
        repositories,
        ..
    } = config
    else {
        return Err("githubUnavailable");
    };
    let existing;
    let key = if let Some(key) = uploaded {
        key
    } else {
        existing = credentials
            .resolve_key(private_key_ref)
            .map_err(|_| "invalidPrivateKey")?;
        &existing
    };
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| "githubUnavailable")?;
    let github = GithubClient::new(http);
    let found = tokio::time::timeout(
        Duration::from_secs(20),
        github.discover_installation(app_id, key, repositories),
    )
    .await
    .map_err(|_| "githubUnavailable")??;
    let found_id = found.id.to_string();
    if editing && *installation_id != found_id {
        return Err("installationChanged");
    }
    *installation_id = found_id;
    if mention.is_empty() {
        *mention = found.app_slug;
    }
    Ok(())
}

async fn provision(bots: &Bots, mut setup: GithubSave) -> Result<Value, ErrorCode> {
    let Some(center) = bots.center() else {
        return Ok(failed("centerOffline"));
    };
    let channel = setup.channel.channel_id;
    let issued = match crate::channels::webhook::issue_at(
        &center,
        CREATE_METHOD,
        &setup.channel.workspace_id,
        channel,
    )
    .await
    {
        Ok(issued) => issued,
        Err(reason) => {
            if matches!(
                reason,
                crate::channels::webhook::FAILED_OFFLINE | crate::channels::webhook::FAILED_ERROR
            ) {
                release(bots.clone(), channel).await;
            }
            return Ok(failed(reason));
        }
    };
    setup.webhook_secret = Some(issued.secret.clone().into());
    match bots.save_github_channel(setup).await {
        Ok(created) => Ok(json!({
            "state":"created", "channel":created["channel"], "url":issued.url, "secret":issued.secret,
        })),
        Err(error) => {
            // An uncertain catalog write needs to retain the endpoint for restart recovery.
            if error != ErrorCode::BotIo {
                release(bots.clone(), channel).await;
            }
            Err(error)
        }
    }
}

fn failed(reason: &str) -> Value {
    json!({"state":"failed","reason":reason})
}
