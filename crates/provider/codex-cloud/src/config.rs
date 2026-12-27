//! Environment and model are chosen once, before the first Cloud thread starts.

use std::collections::HashSet;

use domain::agent_runtime::StoredAgentConfig;
use provider_core::ports::agent_session::AgentSessionError;
use provider_core::protocol::provider::Details;
use serde_json::{Value, json};

use crate::PROVIDER;

const ENVIRONMENT: &str = "environmentId";
const DEFAULT_MODEL: &str = "default";
// Bound the Cloud contribution to the shared provider snapshot, including escaped labels.
const MAX_MODELS: usize = 512;
const LEVELS: [&str; 3] = ["low", "medium", "high"];

pub(super) fn environment(config: &StoredAgentConfig) -> Option<&str> {
    config
        .feature_values
        .as_ref()?
        .get(ENVIRONMENT)?
        .as_str()
        .filter(|id| *id != "auto")
}

pub(super) fn model(config: &StoredAgentConfig) -> Option<&str> {
    config.model.as_deref().filter(|id| *id != DEFAULT_MODEL)
}

pub(super) fn environment_feature(config: &StoredAgentConfig) -> Value {
    let saved = environment(config);
    let mut options = vec![json!({"id":"auto","label":"GitHub (auto)"})];
    if let Some(id) = saved {
        options.push(json!({"id":id,"label":id}));
    }
    json!({
        "id":ENVIRONMENT, "type":"select", "label":"Cloud environment",
        "value":saved.unwrap_or("auto"), "options":options
    })
}

/// Project the CLI catalog into Cloud choices. Only Cloud itself can choose the default.
/// Expose reasoning levels only when `exec` accepts the effort flag.
pub(super) fn details(catalog: &Value, effort: bool) -> Details {
    let mut models = vec![model_entry(DEFAULT_MODEL, "Cloud default", None, effort)];
    let mut seen = HashSet::from([DEFAULT_MODEL]);
    for model in catalog["models"].as_array().into_iter().flatten() {
        if models.len() == MAX_MODELS {
            break;
        }
        let Some(id) = model["slug"].as_str() else {
            continue;
        };
        if model["visibility"] != "list" || !identifier(id) || !seen.insert(id) {
            continue;
        }
        let label = model["display_name"]
            .as_str()
            .map(str::trim)
            .filter(|label| {
                !label.is_empty() && label.len() <= 256 && !label.chars().any(char::is_control)
            })
            .unwrap_or(id);
        models.push(model_entry(id, label, Some(model), effort));
    }
    Details {
        models,
        ..Details::default()
    }
}

fn model_entry(id: &str, label: &str, native: Option<&Value>, effort: bool) -> Value {
    let mut entry = json!({
        "id":id, "label":label, "provider":PROVIDER, "isDefault":native.is_none()
    });
    if !effort {
        return entry;
    }
    let mut options = Vec::with_capacity(LEVELS.len());
    for level in LEVELS {
        if let Some(model) = native {
            if !model["supported_reasoning_levels"]
                .as_array()
                .is_some_and(|levels| levels.iter().any(|item| item["effort"] == level))
            {
                continue;
            }
            if model["default_reasoning_level"] == level {
                entry["defaultThinkingOptionId"] = json!(level);
            }
        }
        options.push(json!({"id":level,"label":level}));
    }
    if !options.is_empty() {
        entry["thinkingOptions"] = Value::Array(options);
    }
    entry
}

fn identifier(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 256
        && !id.starts_with('-')
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

pub(super) fn validate(config: &StoredAgentConfig) -> Result<(), AgentSessionError> {
    provider_native::configuration::validate(config, PROVIDER)?;
    if config.mode_id.is_some()
        || config.system_prompt.is_some()
        || config.tool_policy.is_some()
        || config
            .mcp_servers
            .as_ref()
            .is_some_and(|map| !map.is_empty())
        || config
            .provider_options
            .as_ref()
            .is_some_and(|map| !map.is_empty())
        || config.model.as_deref().is_some_and(|id| !identifier(id))
        || config
            .thinking_option_id
            .as_deref()
            .is_some_and(|id| !LEVELS.contains(&id))
        || config.feature_values.iter().flatten().any(|(key, value)| {
            key != ENVIRONMENT
                || !value
                    .as_str()
                    .is_some_and(|id| identifier(id) && id != "__enter__")
        })
    {
        return Err(AgentSessionError::Rejected);
    }
    Ok(())
}
