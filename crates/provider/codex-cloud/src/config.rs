//! Environment and model are chosen once, before the first Cloud thread starts.

use domain::agent_runtime::StoredAgentConfig;
use provider_core::ports::agent_session::AgentSessionError;
use provider_core::protocol::provider::Details;
use serde_json::{Value, json};

use crate::PROVIDER;

const ENVIRONMENT: &str = "environmentId";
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
    config.model.as_deref().filter(|id| *id != "default")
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

pub(super) fn details(effort: bool) -> Details {
    let mut model = json!({
        "id":"default", "label":"Cloud default", "provider":PROVIDER, "isDefault":true
    });
    if effort {
        model["thinkingOptions"] = Value::Array(
            LEVELS
                .iter()
                .map(|level| json!({"id":level,"label":level}))
                .collect(),
        );
    }
    Details {
        models: vec![model],
        ..Details::default()
    }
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
