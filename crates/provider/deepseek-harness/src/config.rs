use std::borrow::Cow;
use std::path::Path;

use domain::agent_runtime::{StoredAgentConfig, StoredAgentRuntimeInfo};
use serde_json::{Value, json};

use super::PROVIDER;
use provider_core::ports::agent_session::{AgentSessionError, AgentSessionSpec};
use provider_core::protocol::provider::Details;
use provider_native::acp_config::{choices, option, state, text};
use provider_native::acp_transport::Transport;
use provider_native::model_route;

pub(super) fn validate(config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
    if config.mode_id.is_some()
        || config.system_prompt.is_some()
        || config
            .tool_policy
            .as_ref()
            .is_some_and(|value| !value.is_null())
        || config
            .provider_options
            .as_ref()
            .is_some_and(|options| !options.is_empty())
        || config
            .feature_values
            .as_ref()
            .is_some_and(|features| !features.is_empty())
        || [&config.model, &config.thinking_option_id]
            .into_iter()
            .flatten()
            .any(|value| value.len() > 1024 || value.chars().any(char::is_control))
        || config.model.as_ref().is_some_and(String::is_empty)
    {
        return Err(AgentSessionError::Rejected);
    }
    provider_native::configuration::validate(config, PROVIDER)?;
    for (_, server) in config.mcp_servers.iter().flatten() {
        if server["type"] == "sse"
            || (server["type"] == "stdio"
                && !server["command"]
                    .as_str()
                    .is_some_and(|command| Path::new(command).is_absolute()))
        {
            return Err(AgentSessionError::Rejected);
        }
    }
    Ok(())
}

pub(super) fn validate_spec(spec: &AgentSessionSpec) -> Result<(), AgentSessionError> {
    if spec.provider != PROVIDER
        || !Path::new(&spec.cwd).is_absolute()
        || !Path::new(&spec.cwd).is_dir()
    {
        return Err(AgentSessionError::Rejected);
    }
    validate(&spec.config)
}

/// Ait's id for the native model option `value`: the Harness names a model as a
/// `[provider, model]` JSON array, which becomes `provider/model` (ADR-329); any other value
/// stays as the Harness names it.
fn model_id(value: &str) -> Cow<'_, str> {
    value
        .starts_with('[')
        .then(|| model_route::canonical(value))
        .flatten()
        .map_or(Cow::Borrowed(value), Cow::Owned)
}

/// Ait's id for the native `value` of the option `category`; only a model's differs from it.
fn option_id<'a>(category: &str, value: &'a str) -> Cow<'a, str> {
    if category == "model" {
        model_id(value)
    } else {
        Cow::Borrowed(value)
    }
}

pub(super) fn details(options: &Value) -> Result<Details, AgentSessionError> {
    let Some(models) = option(options, "model") else {
        return Ok(Details::default());
    };
    let thinking = option(options, "thought_level");
    let thinking_options = thinking
        .map(|option| {
            choices(option).map(|choices| {
                choices
                    .into_iter()
                    .map(|choice| {
                        json!({"id":choice["value"],"label":choice["name"],
            "isDefault":choice["value"] == option["currentValue"]})
                    })
                    .collect::<Vec<_>>()
            })
        })
        .transpose()?
        .unwrap_or_default();
    Ok(Details {
        models: choices(models)?
            .into_iter()
            .map(|choice| {
                // A value that is not text has no Ait form and stays as the Harness gave it.
                let id = choice["value"]
                    .as_str()
                    .map_or_else(|| choice["value"].clone(), |value| json!(model_id(value)));
                let mut model = json!({"provider":PROVIDER,
                    "id":id,"label":choice["name"],
                    "isDefault":choice["value"] == models["currentValue"],"isSelectable":true,
                    "thinkingOptions":thinking_options});
                if let Some(description) = choice["description"].as_str() {
                    model["description"] = json!(description);
                }
                if let Some(default) = thinking.and_then(|option| option["currentValue"].as_str()) {
                    model["defaultThinkingOptionId"] = json!(default);
                }
                model
            })
            .collect(),
        ..Details::default()
    })
}

pub(super) fn runtime(id: &str, options: &Value) -> StoredAgentRuntimeInfo {
    let selection = |category| {
        option(options, category)
            .and_then(|option| option["currentValue"].as_str())
            .map(str::to_owned)
    };
    StoredAgentRuntimeInfo {
        provider: PROVIDER.to_owned(),
        session_id: Some(id.to_owned()),
        model: selection("model").map(|model| model_id(&model).into_owned()),
        thinking_option_id: selection("thought_level"),
        mode_id: None,
        extra: None,
    }
}

/// Select the configured model and thought level on the ACP session.
///
/// A thought level the selected model does not offer is left at the model's own level, so a
/// level carried over from another model does not refuse the session or the turn.
///
/// # Errors
///
/// Returns `AgentSessionError::Rejected` for a model the Harness does not offer, and the
/// transport or protocol error when the Harness does not acknowledge a selection.
pub(super) async fn apply(
    transport: &mut Transport,
    id: &str,
    options: &mut Value,
    config: &StoredAgentConfig,
) -> Result<(), AgentSessionError> {
    validate(config)?;
    for (category, selected) in [
        ("model", &config.model),
        ("thought_level", &config.thinking_option_id),
    ] {
        let Some(selected) = selected else { continue };
        let optional = category == "thought_level";
        let Some(option) = option(options, category) else {
            if optional {
                continue;
            }
            return Err(AgentSessionError::Rejected);
        };
        // A selection names Ait's id, for a model in either stored form; the Harness receives
        // its own value for it.
        let selected = option_id(category, selected);
        let value = choices(option)?
            .into_iter()
            .map(|choice| &choice["value"])
            .find(|value| {
                value
                    .as_str()
                    .map(|value| option_id(category, value))
                    .as_ref()
                    == Some(&selected)
            });
        let Some(value) = value else {
            if optional {
                continue;
            }
            return Err(AgentSessionError::Rejected);
        };
        if option["currentValue"] == *value {
            continue;
        }
        let result = transport
            .request(
                "session/set_config_option",
                json!({
            "sessionId":id,"configId":text(option, "id")?,"value":value}),
            )
            .await?;
        *options = state(&result)?;
    }
    Ok(())
}

/// Refuse a thought level of `config` that the session did not take, which [`apply`] leaves at
/// the model's own level; an explicit selection is checked with this after it is applied.
///
/// # Errors
///
/// Returns `AgentSessionError::Rejected` when `options` do not confirm the level.
pub(super) fn confirm_level(
    options: &Value,
    config: &StoredAgentConfig,
) -> Result<(), AgentSessionError> {
    let confirmed = option(options, "thought_level").map(|option| &option["currentValue"]);
    match &config.thinking_option_id {
        Some(level) if confirmed.is_none_or(|confirmed| confirmed != level) => {
            Err(AgentSessionError::Rejected)
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests;
