//! Resolve Pi's reasoning capabilities without changing the user's endpoint or transport.

use std::collections::HashMap;
use std::sync::LazyLock;

use pi_ai::{Model, ThinkingLevel, models};
use serde_json::{Value, json};

use super::Error;

const DEFAULT: &str = "default";

// OpenAI's own catalog entries use Responses, but the effort names and mappings
// are also useful for compatible Chat Completions endpoints.
static CANDIDATES: LazyLock<HashMap<&str, Vec<&Model>>> = LazyLock::new(|| {
    let mut index = HashMap::new();
    for model in models::builtin_models() {
        if model.api == "openai-completions" || model.provider == "openai" {
            index
                .entry(model.id.as_str())
                .or_insert_with(Vec::new)
                .push(model);
        }
    }
    index
});

fn endpoint(url: &str) -> &str {
    let url = url.trim_end_matches('/');
    url.strip_suffix("/v1").unwrap_or(url)
}

fn profile(url: &str, id: &str) -> Option<&'static Model> {
    let candidates = CANDIDATES.get(id)?;
    let url = endpoint(url);
    if let Some(model) = candidates.iter().find(|m| endpoint(&m.base_url) == url) {
        return Some(model);
    }
    if let Some(model) = candidates.iter().find(|m| m.provider == "openai") {
        return Some(model);
    }
    // Do not guess which vendor's mapping a gateway uses for an ambiguous ID.
    let first = *candidates.first()?;
    candidates
        .iter()
        .all(|m| {
            m.thinking_level_map == first.thinking_level_map
                && supports_effort(m) == supports_effort(first)
        })
        .then_some(first)
}

fn supports_effort(profile: &Model) -> bool {
    profile.reasoning
        && profile.thinking_level_map.is_some()
        && !profile
            .compat
            .as_ref()
            .is_some_and(|c| c["supportsReasoningEffort"] == false)
}

fn levels(profile: &Model, url: &str) -> Vec<ThinkingLevel> {
    if !supports_effort(profile) {
        return Vec::new();
    }
    let native_switch = endpoint(url) == endpoint(&profile.base_url)
        && matches!(
            profile
                .compat
                .as_ref()
                .and_then(|c| c["thinkingFormat"].as_str()),
            Some("deepseek" | "qwen" | "zai" | "openrouter" | "together" | "string-thinking")
        );
    let mut levels = models::supported_thinking_levels(profile);
    // Omitting reasoning_effort leaves the choice to the server. Only offer Off
    // if the selected wire format actually has a way to request it.
    if !native_switch
        && profile
            .thinking_level_map
            .as_ref()
            .and_then(|map| map.get("off"))
            .is_none_or(Option::is_none)
    {
        levels.retain(|level| *level != ThinkingLevel::Off);
    }
    levels
}

/// Add only selectable efforts to a public model row. Never expose upstream routing metadata.
pub(super) fn describe(row: &mut Value, url: &str, id: &str) {
    let Some(profile) = profile(url, id) else {
        return;
    };
    let levels = levels(profile, url);
    if levels.is_empty() {
        return;
    }
    let mut options = vec![json!({"id": DEFAULT, "label":"Default", "isDefault":true})];
    for level in levels {
        let label = match level {
            ThinkingLevel::Off => "Off",
            ThinkingLevel::Minimal => "Minimal",
            ThinkingLevel::Low => "Low",
            ThinkingLevel::Medium => "Medium",
            ThinkingLevel::High => "High",
            ThinkingLevel::Xhigh => "XHigh",
            ThinkingLevel::Max => "Max",
        };
        options.push(json!({"id":level.as_str(),"label":label}));
    }
    row["thinkingOptions"] = Value::Array(options);
    row["defaultThinkingOptionId"] = json!(DEFAULT);
}

/// Parse a stored picker value, rejecting unrecognized IDs before opening a session.
pub(super) fn parse(id: Option<&str>) -> Result<Option<ThinkingLevel>, Error> {
    match id {
        None | Some(DEFAULT) => Ok(None),
        Some(id) => id.parse().map(Some).map_err(|_| Error::Rejected),
    }
}

/// Apply the same capability check as discovery before Pi can clamp an invalid
/// selection to a higher level. Copy only inference settings, never headers or URLs.
pub(super) fn configure(
    model: &mut Model,
    id: Option<&str>,
) -> Result<Option<ThinkingLevel>, Error> {
    let Some(level) = parse(id)? else {
        return Ok(None);
    };
    let profile = profile(&model.base_url, &model.id).ok_or(Error::Rejected)?;
    if !levels(profile, &model.base_url).contains(&level) {
        return Err(Error::Rejected);
    }
    model.reasoning = true;
    model
        .thinking_level_map
        .clone_from(&profile.thinking_level_map);
    if profile.api == model.api
        && endpoint(&profile.base_url) == endpoint(&model.base_url)
        && let Some(compat) = profile.compat.as_ref().and_then(Value::as_object)
    {
        // Keep the wire format and reasoning replay rules. Other catalog settings
        // can change request routing, caching or session affinity headers.
        let fields = [
            "thinkingFormat",
            "supportsReasoningEffort",
            "requiresReasoningContentOnAssistantMessages",
            "supportsDeveloperRole",
            "maxTokensField",
            "chatTemplateArgs",
            "chatTemplateKwargs",
        ];
        let settings = fields
            .into_iter()
            .filter_map(|key| compat.get(key).map(|value| (key.to_owned(), value.clone())))
            .collect::<serde_json::Map<_, _>>();
        if !settings.is_empty() {
            model.compat = Some(Value::Object(settings));
        }
    }
    Ok(Some(level))
}

#[cfg(test)]
mod tests;
