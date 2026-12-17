//! Exact grants for Bot and subtree MCP calls. The owner supplies all session settings.

use std::collections::BTreeMap;

use domain::bot::permissions::{AgentConfig, BotPermissions};
use model::ErrorCode;
use serde_json::{Value, json};

use super::creation;

/// Fill omitted settings from exactly one matching entry. Never pick the first of several
/// matches: identical model names can represent very different permission levels.
/// # Errors
/// Rejects malformed provider/model pairs and unlisted or ambiguous requests.
pub(super) fn apply(configs: &[AgentConfig], arguments: &mut Value) -> Result<(), ErrorCode> {
    let (provider, model) = creation::provider_model(&arguments["provider"], true)?;
    let settings = &arguments["settings"];
    let mut matching = configs.iter().filter(|entry| {
        entry.provider == provider
            && Some(entry.model.as_str()) == model
            && settings
                .get("modeId")
                .is_none_or(|mode| mode == &entry.mode_id)
            && settings
                .get("thinkingOptionId")
                .is_none_or(|thinking| thinking.as_str() == entry.thinking_option_id.as_deref())
            && settings.get("features").is_none_or(|features| {
                features.as_object().is_some_and(|values| {
                    values.len() == entry.feature_values.len()
                        && values
                            .iter()
                            .all(|(id, value)| entry.feature_values.get(id) == Some(value))
                })
            })
    });
    let entry = matching.next().ok_or(ErrorCode::Forbidden)?;
    if matching.next().is_some() {
        return Err(ErrorCode::Forbidden);
    }
    let mut pinned = json!({"modeId":entry.mode_id});
    if let Some(thinking) = &entry.thinking_option_id {
        pinned["thinkingOptionId"] = json!(thinking);
    }
    if !entry.feature_values.is_empty() {
        pinned["features"] = json!(entry.feature_values);
    }
    arguments["settings"] = pinned;
    Ok(())
}

/// Feature updates merge with existing values. Include those that a patch leaves in place.
/// # Errors
/// Returns `InvalidMessage` for a patch that is not a feature map.
fn updated_features<'a>(
    agent: &'a Value,
    settings: &'a Value,
) -> Result<BTreeMap<&'a str, &'a Value>, ErrorCode> {
    let mut values = BTreeMap::new();
    for feature in agent["features"].as_array().into_iter().flatten() {
        if let Some(id) = feature["id"].as_str()
            && !feature["value"].is_null()
        {
            values.insert(id, &feature["value"]);
        }
    }
    if let Some(features) = settings.get("features") {
        for (id, value) in features.as_object().ok_or(ErrorCode::InvalidMessage)? {
            values.insert(id.as_str(), value);
        }
    }
    Ok(values)
}

/// Check the resulting session, including unchanged settings read from the Agent snapshot.
/// # Errors
/// Returns `Forbidden` if a settings change would leave the launch list.
pub(super) fn check_update(
    configs: &[AgentConfig],
    agent: &Value,
    settings: &Value,
) -> Result<(), ErrorCode> {
    if !["modeId", "model", "thinkingOptionId", "features"]
        .iter()
        .any(|key| settings.get(key).is_some())
    {
        return Ok(());
    }
    let model = settings.get("model").unwrap_or(&agent["model"]);
    let mode = settings.get("modeId").unwrap_or(&agent["currentModeId"]);
    let thinking = settings
        .get("thinkingOptionId")
        .unwrap_or(&agent["thinkingOptionId"]);
    let features = updated_features(agent, settings)?;
    let allowed = configs.iter().any(|entry| {
        agent["provider"] == entry.provider
            && model == &entry.model
            && mode == &entry.mode_id
            && thinking.as_str() == entry.thinking_option_id.as_deref()
            && entry.feature_values.len() == features.len()
            && features
                .iter()
                .all(|(id, value)| entry.feature_values.get(*id) == Some(*value))
    });
    allowed.then_some(()).ok_or(ErrorCode::Forbidden)
}

/// Check the full configuration a schedule patch will leave behind.
/// # Errors
/// Returns `Forbidden` if the effective target is no longer approved, or `InvalidMessage`
/// for malformed provider/model pairs.
pub(super) fn check_schedule_patch(
    permissions: &BotPermissions,
    schedule: &Value,
    arguments: &Value,
) -> Result<bool, ErrorCode> {
    if !["provider", "model", "modeId"]
        .iter()
        .any(|key| arguments.get(key).is_some())
    {
        return Ok(false);
    }
    let mut config = schedule["target"]["config"].clone();
    if let Some(patch) = arguments.get("provider") {
        let (provider, model) = creation::provider_model(patch, false)?;
        config["provider"] = json!(provider);
        if let Some(model) = model {
            config["model"] = json!(model);
        }
    }
    for key in ["model", "modeId"] {
        if let Some(value) = arguments.get(key) {
            config[key] = value.clone();
        }
    }
    permissions
        .schedule_mode(&config)
        .map(|_| true)
        .map_err(|_| ErrorCode::Forbidden)
}
