use std::path::Path;

use domain::agent_runtime::{StoredAgentConfig, StoredAgentRuntimeInfo};
use serde_json::{Value, json};

use provider_native::acp_config::{choices, option, text};

use super::PROVIDER;
use super::catalog::{self, Outcomes, Probe, Selection};
use provider_core::ports::agent_session::{AgentSessionError, AgentSessionSpec};
use provider_core::protocol::provider::Details;
use provider_native::acp_transport::Transport;

/// Default native tool permission for new sessions when the host advertises `auto`.
const DEFAULT_PERMISSION: &str = "auto";
/// Toggle between the reasoning and the non-reasoning variant of the selected native model.
const THINKING_MODE: &str = "thinking_mode";

/// Native session that [`apply`] configures.
pub(super) struct Native<'a> {
    /// Connection to the native agent.
    pub(super) transport: &'a mut Transport,
    /// Native session identity.
    pub(super) id: &'a str,
    /// Native catalog, replaced by each acknowledged state.
    pub(super) options: &'a mut Value,
    /// Record of the model variants the native agent accepted or refused.
    pub(super) outcomes: &'a Outcomes,
}

/// Validate bounded host settings before native admission; unsupported fields are rejected.
pub(super) fn validate(config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
    if config
        .tool_policy
        .as_ref()
        .is_some_and(|value| !value.is_null())
        || config
            .provider_options
            .as_ref()
            .is_some_and(|options| !options.is_empty())
        || config.feature_values.as_ref().is_some_and(|features| {
            features.iter().any(|(key, value)| match key.as_str() {
                "permissionMode" => !matches!(
                    value.as_str(),
                    Some("default" | "auto" | "bypassPermissions")
                ),
                THINKING_MODE => !value.is_boolean(),
                _ => true,
            })
        })
        || [&config.model, &config.thinking_option_id, &config.mode_id]
            .into_iter()
            .flatten()
            .any(|value| value.len() > 1024 || value.chars().any(char::is_control))
        || [&config.model, &config.thinking_option_id, &config.mode_id]
            .into_iter()
            .flatten()
            .any(String::is_empty)
    {
        return Err(AgentSessionError::Rejected);
    }
    provider_native::configuration::validate(config, PROVIDER)?;
    if config.mcp_servers.iter().flatten().any(|(_, server)| {
        server["type"] == "stdio"
            && server["command"]
                .as_str()
                .is_none_or(|command| !Path::new(command).is_absolute())
    }) {
        return Err(AgentSessionError::Rejected);
    }
    Ok(())
}

/// Validate provider identity and an existing absolute working directory; invalid specs reject.
pub(super) fn validate_spec(spec: &AgentSessionSpec) -> Result<(), AgentSessionError> {
    if spec.provider != PROVIDER
        || !Path::new(&spec.cwd).is_absolute()
        || !Path::new(&spec.cwd).is_dir()
    {
        return Err(AgentSessionError::Rejected);
    }
    validate(&spec.config)
}

/// Project probed native models, plus mode and feature choices from `options`.
///
/// `options` is the native catalog before probing and `probes` records each advertised model
/// choice; a model lists the native efforts of its variants as thinking levels. `outcomes`
/// decides whether the thinking toggle is offered, as in [`features`].
///
/// # Errors
///
/// Returns `AgentSessionError::Failed` for malformed catalogs.
pub(super) fn details(
    options: &Value,
    probes: &[Probe],
    outcomes: &Outcomes,
) -> Result<Details, AgentSessionError> {
    let models = match option(options, "model") {
        Some(native) => catalog::models(text(native, "currentValue")?, probes)?,
        None => Vec::new(),
    };
    Ok(Details {
        models,
        modes: modes(options)?,
        features: features(options, outcomes, &StoredAgentConfig::default())?,
    })
}

/// Return confirmed native selections and modes for the supplied session identity.
pub(super) fn runtime(id: &str, options: &Value) -> StoredAgentRuntimeInfo {
    let selection =
        |category| option(options, category).and_then(|option| option["currentValue"].as_str());
    StoredAgentRuntimeInfo {
        provider: PROVIDER.to_owned(),
        session_id: Some(id.to_owned()),
        model: selection("model").map(|model| catalog::split(model).0.to_owned()),
        thinking_option_id: selection("thought_level").map(str::to_owned),
        mode_id: selection("mode").map(str::to_owned),
        extra: Some(std::collections::BTreeMap::from([(
            "availableModes".into(),
            json!(modes(options).unwrap_or_default()),
        )])),
    }
}

/// Apply selected ACP options and verify their confirmed values; an unsupported model, mode or
/// permission rejects.
/// Updates the catalog of `native` with acknowledged `config` and records every model variant
/// the native agent accepted or refused.
/// The host model, thinking toggle and thinking level resolve to native model variants and an
/// effort first; the effort is skipped when the confirmed variant has reasoning switched off or
/// does not offer it, so a level carried over from another model does not refuse the session.
/// When `apply_defaults` is true and no `permissionMode` is specified, selects `auto` if offered.
/// Returns a transport/protocol error if native acknowledgement fails.
pub(super) async fn apply(
    native: Native<'_>,
    config: &StoredAgentConfig,
    apply_defaults: bool,
) -> Result<(), AgentSessionError> {
    validate(config)?;
    let Native {
        transport,
        id,
        options,
        outcomes,
    } = native;
    let model = config.model.as_deref();
    let level = config.thinking_option_id.as_deref();
    let thinking = thinking(config);
    let mut selection = match option(options, "model") {
        Some(native) => catalog::resolve(native, model, level, thinking)?,
        None if model.is_some() => return Err(AgentSessionError::Rejected),
        None => Selection {
            models: Vec::new(),
            effort: level.map(str::to_owned),
        },
    };
    // A variant the native agent already refused is asked again only as the last resort.
    selection
        .models
        .sort_by_key(|value| outcomes.accepted(value) == Some(false));
    let last = selection.models.len().saturating_sub(1);
    for (index, value) in selection.models.iter().enumerate() {
        let result = select(transport, id, options, "model", value).await;
        if matches!(result, Ok(()) | Err(AgentSessionError::Rejected)) {
            outcomes.record(value, result.is_ok());
        }
        match result {
            Err(AgentSessionError::Rejected) if index < last => {}
            result => {
                result?;
                break;
            }
        }
    }
    let permission = feature(config, "permissionMode")
        .and_then(Value::as_str)
        .or_else(|| {
            apply_defaults
                .then(|| default_permission(options))
                .flatten()
        });
    let effort = selection
        .effort
        .as_deref()
        .filter(|_| current_model(options).is_none_or(|model| !catalog::disabled(model)));
    // An effort the confirmed variant does not offer stays at the variant's own level.
    let effort = match effort {
        Some(effort) if !offers(options, "thought_level", effort)? => None,
        effort => effort,
    };
    for (category, selected) in [
        ("thought_level", effort),
        ("mode", config.mode_id.as_deref()),
        ("_permission", permission),
    ] {
        if let Some(value) = selected {
            select(transport, id, options, category, value).await?;
        }
    }
    Ok(())
}

/// Value `config` stores for the feature `name`.
fn feature<'a>(config: &'a StoredAgentConfig, name: &str) -> Option<&'a Value> {
    config.feature_values.as_ref()?.get(name)
}

/// Thinking toggle stored in `config`; `None` leaves the variant to the model's default.
fn thinking(config: &StoredAgentConfig) -> Option<bool> {
    feature(config, THINKING_MODE).and_then(Value::as_bool)
}

/// Native model value confirmed for the session, when the agent offers a model select.
fn current_model(options: &Value) -> Option<&str> {
    option(options, "model")?["currentValue"].as_str()
}

/// Whether the session's current options advertise `value` for `category`.
fn offers(options: &Value, category: &str, value: &str) -> Result<bool, AgentSessionError> {
    let Some(native) = option(options, category) else {
        return Ok(false);
    };
    Ok(choices(native)?
        .iter()
        .any(|choice| choice["value"] == value))
}

fn default_permission(options: &Value) -> Option<&'static str> {
    let permission = option(options, "_permission")?;
    choices(permission)
        .ok()?
        .into_iter()
        .any(|choice| choice["value"] == DEFAULT_PERMISSION)
        .then_some(DEFAULT_PERMISSION)
}

/// Select native `value` for the option in `category` and verify the acknowledgement.
/// Unknown choices reject without a native request; `options` takes the confirmed state.
async fn select(
    transport: &mut Transport,
    id: &str,
    options: &mut Value,
    category: &str,
    value: &str,
) -> Result<(), AgentSessionError> {
    let selected_option = option(options, category).ok_or(AgentSessionError::Rejected)?;
    if !choices(selected_option)?
        .iter()
        .any(|choice| choice["value"] == *value)
    {
        return Err(AgentSessionError::Rejected);
    }
    if selected_option["currentValue"] == *value {
        return Ok(());
    }
    if category == "mode" {
        transport
            .request("session/set_mode", json!({"sessionId":id,"modeId":value}))
            .await?;
        return update_mode(options, value);
    }
    let result = transport
        .request(
            "session/set_config_option",
            json!({"sessionId":id,"configId":text(selected_option, "id")?,"value":value}),
        )
        .await?;
    *options = state(&result, Some(options))?;
    if option(options, category).is_none_or(|option| option["currentValue"] != *value) {
        return Err(AgentSessionError::Failed);
    }
    Ok(())
}

/// Project modes from the native ACP config options without inventing permission scopes.
/// Returns protocol failure for malformed choices.
pub(super) fn modes(options: &Value) -> Result<Vec<Value>, AgentSessionError> {
    let Some(mode) = option(options, "mode") else {
        return Ok(Vec::new());
    };
    choices(mode)?
        .into_iter()
        .map(|choice| {
            Ok(json!({
                "id": choice["value"], "label": choice["name"],
                "description": choice.get("description").and_then(Value::as_str).unwrap_or(""),
                "isDefault": choice["value"] == mode["currentValue"],
            "icon": if choice["value"] == "plan" {"ShieldCheck"} else {"Bot"},
            "colorTier": if choice["value"] == "plan" {"planning"} else {"moderate"}
            }))
        })
        .collect()
}

/// Normalize ACP's separate modes and configOptions, preserving modes on config-only updates.
/// Returns failure for malformed catalogs or native mode identities.
pub(super) fn state(
    response: &Value,
    previous: Option<&Value>,
) -> Result<Value, AgentSessionError> {
    let mut options = provider_native::acp_config::state(response)?;
    let modes = if response["modes"].is_object() {
        let modes = &response["modes"];
        let choices = modes["availableModes"]
            .as_array()
            .filter(|choices| choices.len() <= 128)
            .ok_or(AgentSessionError::Failed)?;
        let current = text(modes, "currentModeId")?;
        let choices = choices
            .iter()
            .map(|mode| {
                Ok(json!({
                    "value":text(mode,"id")?,
                    "name":text(mode,"name")?,
                    "description":mode.get("description").and_then(Value::as_str).unwrap_or("")
                }))
            })
            .collect::<Result<Vec<_>, AgentSessionError>>()?;
        if !choices.iter().any(|choice| choice["value"] == current) {
            return Err(AgentSessionError::Failed);
        }
        Some(json!({
            "id":"ait-native-mode","category":"mode","type":"select",
            "currentValue":current,"options":choices
        }))
    } else {
        previous
            .and_then(|previous| option(previous, "mode"))
            .cloned()
    };
    if let Some(modes) = modes {
        options
            .as_array_mut()
            .ok_or(AgentSessionError::Failed)?
            .push(modes);
    }
    Ok(options)
}

/// Apply a native mode acknowledgement to the existing catalog; unknown identities fail closed.
pub(super) fn update_mode(options: &mut Value, mode: &str) -> Result<(), AgentSessionError> {
    let option = options
        .as_array_mut()
        .and_then(|options| {
            options
                .iter_mut()
                .find(|option| option["category"] == "mode")
        })
        .ok_or(AgentSessionError::Failed)?;
    if !choices(option)?
        .iter()
        .any(|choice| choice["value"] == mode)
    {
        return Err(AgentSessionError::Failed);
    }
    option["currentValue"] = json!(mode);
    Ok(())
}

/// Expose native permission choices and the thinking toggle separately from ACP workflow modes.
///
/// The toggle is offered when the current model in `options` has a variant on its other side
/// that `outcomes` does not record as refused. Its value is the toggle stored in `config`,
/// which the next turn applies, or else whether reasoning is on.
///
/// # Errors
///
/// Returns `AgentSessionError::Failed` for malformed permission or model options.
pub(super) fn features(
    options: &Value,
    outcomes: &Outcomes,
    config: &StoredAgentConfig,
) -> Result<Vec<Value>, AgentSessionError> {
    let mut features = Vec::new();
    if let Some(permission) = option(options, "_permission") {
        let default = default_permission(options);
        let choices = choices(permission)?
            .into_iter()
            .map(|choice| {
                let is_default = default.map_or_else(
                    || choice["value"] == permission["currentValue"],
                    |default| choice["value"] == default,
                );
                json!({"id":choice["value"],"label":choice["name"],"isDefault":is_default})
            })
            .collect::<Vec<_>>();
        features.push(json!({
            "id":"permissionMode","type":"select","label":"Permissions",
            "tooltip":"MiniMax Code native tool permissions","icon":"shield-check",
            "value":permission["currentValue"],"options":choices
        }));
    }
    if let Some(native) = option(options, "model")
        && let Some(alternate) = catalog::alternate(native)?
        && outcomes.accepted(alternate) != Some(false)
    {
        let on = match thinking(config) {
            Some(on) => on,
            None => catalog::reasoning(text(native, "currentValue")?),
        };
        features.push(json!({
            "id":THINKING_MODE,"type":"toggle","label":"Thinking",
            "description":"Use the reasoning variant of the selected MiniMax Code model",
            "tooltip":"Toggle thinking","icon":"brain","value":on
        }));
    }
    Ok(features)
}

/// Report implemented controls with native choices; an empty catalog is valid before discovery.
/// `outcomes` and `config` shape the thinking toggle as in [`features`].
pub(super) fn settings(options: &Value, outcomes: &Outcomes, config: &StoredAgentConfig) -> Value {
    json!({
        "availableModes":modes(options).unwrap_or_default(),
        "features":features(options, outcomes, config).unwrap_or_default(),
        "capabilities":{
            "supportsStreaming":true,"supportsReasoningStream":true,
            "supportsMcpServers":true,"supportsDynamicModes":true,
            "supportsSessionListing":false,"supportsRewindConversation":false,
            "supportsRewindFiles":false,"supportsRewindBoth":false}})
}
