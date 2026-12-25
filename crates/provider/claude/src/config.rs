use std::path::Path;

use domain::agent_runtime::StoredAgentConfig;
use serde_json::{Value, json};

use provider_core::ports::agent_session::{AgentSessionError, AgentSessionSpec};

pub(super) use super::roles::{is_key as is_role_key, valid as valid_role};

pub(super) fn validate_spec(spec: &AgentSessionSpec) -> Result<(), AgentSessionError> {
    if spec.provider != "claude"
        || !Path::new(&spec.cwd).is_absolute()
        || !Path::new(&spec.cwd).is_dir()
    {
        return Err(AgentSessionError::Unavailable);
    }
    validate_shape(&spec.config)
}

/// Check `config` against what its model supports; see [`Capabilities`] for where that comes from.
///
/// # Errors
/// Returns [`AgentSessionError::Rejected`] for a malformed configuration, or one that asks for
/// fast mode or disabled thinking on a model without it.
pub(super) fn validate(
    config: &StoredAgentConfig,
    capabilities: Capabilities,
) -> Result<(), AgentSessionError> {
    validate_shape(config)?;
    super::roles::check_size(config)?;
    if (config
        .feature_values
        .as_ref()
        .and_then(|values| values.get("fast_mode"))
        == Some(&Value::Bool(true))
        && !capabilities.fast)
        || (config.thinking_option_id.as_deref() == Some("off") && !capabilities.thinking_off)
    {
        return Err(AgentSessionError::Rejected);
    }
    Ok(())
}

pub(super) fn validate_shape(config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
    if config.model.as_ref().is_some_and(|model| {
        model.trim().is_empty() || model.len() > 256 || model.chars().any(char::is_control)
    }) || !matches!(
        config.mode_id.as_deref(),
        None | Some("default" | "plan" | "acceptEdits" | "auto" | "bypassPermissions")
    ) || !matches!(
        config.thinking_option_id.as_deref(),
        None | Some("off" | "low" | "medium" | "high" | "xhigh" | "max" | "ultracode")
    ) || config.feature_values.as_ref().is_some_and(|values| {
        values.iter().any(|(key, value)| {
            if key == "fast_mode" {
                !value.is_boolean()
            } else {
                // Role assignments are opaque native selections; their shape is checked here
                // and their names against the discovered role set in `validate`.
                !is_role_key(key) || !valid_role(key, value)
            }
        })
    }) || config
        .system_prompt
        .as_ref()
        .is_some_and(|prompt| prompt.len() > 65536 || prompt.contains('\0'))
    {
        return Err(AgentSessionError::Rejected);
    }
    provider_native::configuration::validate(config, "claude")
}

pub(super) fn modes() -> Vec<Value> {
    [
        ("default", "Always Ask", "Shield", "safe"),
        ("plan", "Plan Mode", "ShieldEllipsis", "planning"),
        ("acceptEdits", "Accept File Edits", "ShieldPlus", "moderate"),
        ("auto", "Auto mode", "ShieldCheck", "moderate"),
        ("bypassPermissions", "Bypass", "ShieldOff", "dangerous"),
    ]
    .into_iter()
    .map(|(id, label, icon, tier)| {
        json!({"id":id,"label":label,"icon":icon,
        "colorTier":tier,"isDefault":id=="auto","isUnattended":id=="bypassPermissions"})
    })
    .collect()
}

pub(super) fn features(
    config: &StoredAgentConfig,
    capabilities: Capabilities,
    models: &[Value],
) -> Vec<Value> {
    if !capabilities.fast {
        return super::roles::features(config, models);
    }
    let mut features = vec![json!({"id":"fast_mode","type":"toggle","label":"Fast mode",
        "description":"Use Claude Code fast mode on a supported model",
        "value":config.feature_values.as_ref().and_then(|values|values.get("fast_mode")) == Some(&Value::Bool(true))})];
    features.extend(super::roles::features(config, models));
    features
}

/// The controls a model offers beyond its effort levels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Capabilities {
    fast: bool,
    thinking_off: bool,
}

impl Capabilities {
    /// Read one entry of the CLI's model list, whose own answer follows model releases.
    /// The CLI leaves `supportsFastMode` out when it is false. One that reports
    /// `supportsThinkingOff` knows both; anything an older CLI leaves out comes from the model id.
    pub(super) fn reported(model: &Value) -> Self {
        let known = Self::of_model(
            model["resolvedModel"]
                .as_str()
                .or_else(|| model["value"].as_str()),
        );
        let thinking_off = model["supportsThinkingOff"].as_bool();
        Self {
            fast: model["supportsFastMode"]
                .as_bool()
                .unwrap_or(thinking_off.is_none() && known.fast),
            thinking_off: thinking_off.unwrap_or(known.thinking_off),
        }
    }

    /// Look up a first-party model id. Custom gateway aliases do not inherit first-party
    /// billing or thinking guarantees merely by containing a model name.
    pub(super) fn of_model(model: Option<&str>) -> Self {
        let normalized = model
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .replace(['_', ' ', '.'], "-");
        let normalized = normalized
            .strip_prefix("claude-")
            .unwrap_or(&normalized)
            .replace("[1m]", "");
        let normalized = normalized
            .rsplit_once('-')
            .filter(|(_, suffix)| {
                suffix.len() == 8 && suffix.bytes().all(|value| value.is_ascii_digit())
            })
            .map_or(normalized.as_str(), |(base, _)| base);
        let (fast, thinking_off) = match normalized {
            "opus-5" | "opus-4-8" | "opus-4-7" | "opus-4-6" => (true, true),
            "opus-5-5" | "fable-5-2" => (true, false),
            "sonnet-5" | "sonnet-4-6" => (false, true),
            _ => (false, false),
        };
        Self { fast, thinking_off }
    }
}

pub(super) fn models(response: &Value) -> Result<Vec<Value>, AgentSessionError> {
    let models = response["models"]
        .as_array()
        .filter(|models| !models.is_empty() && models.len() <= 4096)
        .ok_or(AgentSessionError::Failed)?;
    models
        .iter()
        .map(|model| {
            let id = text(model, "value")?;
            let label = text(model, "displayName")?;
            let efforts = model.get("supportedEffortLevels").and_then(Value::as_array);
            let mut options = efforts
                .into_iter()
                .flatten()
                .map(|effort| {
                    let id = effort.as_str().ok_or(AgentSessionError::Failed)?;
                    if !matches!(id, "low" | "medium" | "high" | "xhigh" | "max") {
                        return Err(AgentSessionError::Failed);
                    }
                    Ok(json!({"id":id,"label":id}))
                })
                .collect::<Result<Vec<_>, AgentSessionError>>()?;
            let capabilities = Capabilities::reported(model);
            if capabilities.thinking_off {
                options.insert(0, json!({"id":"off","label":"Off"}));
            }
            if options.iter().any(|option| option["id"] == "xhigh") {
                options.push(json!({"id":"ultracode","label":"Ultra Code"}));
            }
            Ok(json!({"provider":"claude","id":id,"label":label,
            "description":model["description"].as_str().unwrap_or(""),"isSelectable":true,
            "isDefault":id=="default","thinkingOptions":options,"supportsFastMode":capabilities.fast}))
        })
        .collect()
}

/// Whether the CLI listed effort levels for `model`, beyond the "off" that Ait adds.
pub(super) fn has_efforts(model: &Value) -> bool {
    model["thinkingOptions"]
        .as_array()
        .is_some_and(|options| options.iter().any(|option| option["id"] != "off"))
}

/// Mark the effort Claude Code would pick for `model` as its default. `settings` is the CLI's
/// `get_settings` answer while that model is selected; an effort the model does not list is
/// ignored.
pub(super) fn set_default_effort(model: &mut Value, settings: &Value) {
    let effort = &settings["applied"]["effort"];
    if model["thinkingOptions"]
        .as_array()
        .is_some_and(|options| options.iter().any(|option| option["id"] == *effort))
    {
        model["defaultThinkingOptionId"] = effort.clone();
    }
}

pub(super) fn commands(response: &Value) -> Result<Vec<Value>, AgentSessionError> {
    let mut commands = response["commands"].as_array().filter(|values| values.len() <= 4096)
        .ok_or(AgentSessionError::Failed)?.iter().map(|command| {
            Ok(json!({"name":text(command,"name")?,"description":command["description"].as_str().unwrap_or(""),
                "argumentHint":command["argumentHint"].as_str().unwrap_or("")}))
        }).collect::<Result<Vec<_>, AgentSessionError>>()?;
    if !commands.iter().any(|command| command["name"] == "rewind") {
        commands.push(json!({"name":"rewind","description":"Restore files to a previous user checkpoint","argumentHint":"[message-id]"}));
    }
    Ok(commands)
}

pub(super) fn text<'a>(value: &'a Value, key: &str) -> Result<&'a str, AgentSessionError> {
    value[key]
        .as_str()
        .filter(|text| !text.is_empty() && text.len() <= 1024)
        .ok_or(AgentSessionError::Failed)
}

/// The servers in an `mcp_status` answer as `{name, url, type, product}`; `type` is the
/// transport (`claudeai-proxy` for claude.ai connectors).
pub(super) fn mcp_servers(status: &Value) -> Vec<Value> {
    status["mcpServers"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|server| {
            let name = server["name"].as_str()?;
            let url = server["config"]["url"]
                .as_str()
                .filter(|url| !url.is_empty());
            Some(json!({
                "name": name,
                "url": url,
                "type": server["config"]["type"],
                "product": server["serverInfo"]["name"],
            }))
        })
        .collect()
}
