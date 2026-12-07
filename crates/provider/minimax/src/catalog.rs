//! Model, thinking toggle and thinking level over `MiniMax` Code's combined model catalog.
//!
//! Native ACP lists each model once per reasoning variant (`m:minimax:MiniMax-M3:v:thinking`,
//! or `m:minimax:MiniMax-M3:v:` without reasoning) and exposes an effort select only for some
//! variants. AIT shows the model once, switches between the variants with a thinking toggle and
//! offers the native efforts as the model's thinking levels. Values without a variant marker
//! have no toggle and keep native effort identities unchanged.

use std::collections::HashMap;
use std::sync::{Arc, RwLock};

use serde_json::{Value, json};

use provider_core::ports::agent_session::AgentSessionError;
use provider_native::acp_config::{choices, text};

use super::PROVIDER;

/// Native separator between a model and its reasoning variant.
const VARIANT: &str = ":v:";
/// Stored thinking identity that named the native empty (non-reasoning) variant.
const OFF: &str = "off";
/// Separator between a model's name and its variant in native labels.
const LABEL_SEPARATOR: &str = " \u{b7} ";

/// One advertised native model choice and what selecting it in discovery confirmed.
#[derive(Debug)]
pub(super) struct Probe {
    /// Native choice as advertised before probing.
    pub(super) choice: Value,
    /// Whether the native agent accepted the choice.
    pub(super) accepted: bool,
    /// Native effort select confirmed for the choice, when it offers one.
    pub(super) efforts: Option<Value>,
}

impl Probe {
    fn value(&self) -> &str {
        self.choice["value"].as_str().unwrap_or_default()
    }
}

/// Native model values the native agent accepted or refused when AIT selected them alone.
///
/// Clones share one record, so every session of a client sees what discovery confirmed.
#[derive(Debug, Clone, Default)]
pub(super) struct Outcomes(Arc<RwLock<HashMap<String, bool>>>);

impl Outcomes {
    /// Remember whether the native agent `accepted` the native model `value`.
    pub(super) fn record(&self, value: &str, accepted: bool) {
        if let Ok(mut outcomes) = self.0.write() {
            outcomes.insert(value.to_owned(), accepted);
        }
    }

    /// Whether the native agent accepted `value`; `None` while nothing has selected it.
    pub(super) fn accepted(&self, value: &str) -> Option<bool> {
        self.0.read().ok()?.get(value).copied()
    }
}

/// Native model choices to try, in preference order, plus the effort to apply afterwards.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Selection {
    /// Candidate native model values; empty keeps the current model.
    pub(super) models: Vec<String>,
    /// Native effort value to select once a reasoning model is confirmed.
    pub(super) effort: Option<String>,
}

/// Split a native model value into the AIT model identity and its reasoning variant.
pub(super) fn split(value: &str) -> (&str, Option<&str>) {
    value
        .rsplit_once(VARIANT)
        .map_or((value, None), |(model, variant)| (model, Some(variant)))
}

/// Whether the native model `value` is a reasoning variant.
pub(super) fn reasoning(value: &str) -> bool {
    split(value).1.is_some_and(|variant| !variant.is_empty())
}

/// Whether the native model `value` is the variant with reasoning switched off.
pub(super) fn disabled(value: &str) -> bool {
    split(value).1 == Some("")
}

/// The variant of the current `native` model on the other side of the thinking toggle.
///
/// # Errors
///
/// Returns `AgentSessionError::Failed` for a malformed native catalog.
pub(super) fn alternate(native: &Value) -> Result<Option<&str>, AgentSessionError> {
    let current = text(native, "currentValue")?;
    let (model, variant) = split(current);
    if variant.is_none() {
        return Ok(None);
    }
    for choice in choices(native)? {
        let value = text(choice, "value")?;
        if split(value).0 == model && reasoning(value) == disabled(current) {
            return Ok(Some(value));
        }
    }
    Ok(None)
}

/// Split a thinking identity stored before the toggle existed (`off`, `<variant>` or
/// `<variant>:<effort>`) into the variant it names among `members` and its effort. Any other
/// identity is a native effort.
fn legacy<'a>(members: &[&str], level: &'a str) -> (Option<&'a str>, Option<&'a str>) {
    let named = |token: &'a str| {
        let variant = if token == OFF { "" } else { token };
        (!token.is_empty() && members.iter().any(|value| split(value).1 == Some(variant)))
            .then_some(variant)
    };
    if let Some(variant) = named(level) {
        return (Some(variant), None);
    }
    if let Some((token, effort)) = level.rsplit_once(':')
        && let Some(variant) = named(token)
    {
        return (Some(variant), Some(effort));
    }
    (None, Some(level))
}

/// Resolve a host `model`, thinking `level` and `thinking` toggle against the native model
/// select `native`.
///
/// The toggle prefers the reasoning or the non-reasoning variant of the model; without it a
/// stored thinking identity that names a variant does, and otherwise the current value and
/// then its variant come first. Every other variant of the model stays a candidate, so one the
/// native agent refuses falls back to the next. A complete native value without a preference
/// is the only candidate, so configurations stored before the split keep working.
///
/// # Errors
///
/// Returns `AgentSessionError::Rejected` for an unknown model and `AgentSessionError::Failed`
/// for a malformed native catalog.
pub(super) fn resolve(
    native: &Value,
    model: Option<&str>,
    level: Option<&str>,
    thinking: Option<bool>,
) -> Result<Selection, AgentSessionError> {
    if model.is_none() && level.is_none() && thinking.is_none() {
        return Ok(Selection::default());
    }
    let values = choices(native)?
        .into_iter()
        .map(|choice| text(choice, "value"))
        .collect::<Result<Vec<_>, _>>()?;
    let current = text(native, "currentValue")?;
    let (current_model, current_variant) = split(current);
    let exact = model.filter(|model| values.contains(model));
    let identity = exact.map_or(model.unwrap_or(current_model), |value| split(value).0);
    let mut members = values
        .into_iter()
        .filter(|value| split(value).0 == identity)
        .collect::<Vec<_>>();
    if members.is_empty() {
        return Err(AgentSessionError::Rejected);
    }
    let (variant, effort) = level.map_or((None, None), |level| legacy(&members, level));
    let effort = effort.map(str::to_owned);
    if let (Some(value), None, None) = (exact, thinking, variant) {
        return Ok(Selection {
            models: vec![value.to_owned()],
            effort,
        });
    }
    members.sort_by_key(|value| {
        let unwanted = thinking.map_or_else(
            || variant.is_some_and(|variant| split(value).1 != Some(variant)),
            |thinking| reasoning(value) != thinking,
        );
        (
            unwanted,
            Some(*value) != exact,
            *value != current,
            split(value).1 != current_variant,
        )
    });
    Ok(Selection {
        models: members.into_iter().map(str::to_owned).collect(),
        effort,
    })
}

/// Project probed native choices as one model per identity with its native thinking levels.
///
/// `current` is the native default value before probing. A model is selectable when the native
/// agent accepted at least one of its variants; its levels are the efforts those variants
/// confirmed, defaulting to the effort of the variant a selection would prefer.
///
/// # Errors
///
/// Returns `AgentSessionError::Failed` for malformed native choices or effort selects.
pub(super) fn models(current: &str, probes: &[Probe]) -> Result<Vec<Value>, AgentSessionError> {
    let mut groups: Vec<(&str, Vec<&Probe>)> = Vec::new();
    let mut index = HashMap::with_capacity(probes.len());
    for probe in probes {
        let model = split(probe.value()).0;
        let position = *index.entry(model).or_insert_with(|| {
            groups.push((model, Vec::new()));
            groups.len() - 1
        });
        groups[position].1.push(probe);
    }
    groups
        .into_iter()
        .map(|(model, members)| project(model, &members, current))
        .collect()
}

/// Project one model identity from its native `members`, given the native `current` value.
fn project(model: &str, members: &[&Probe], current: &str) -> Result<Value, AgentSessionError> {
    let first = members.first().ok_or(AgentSessionError::Failed)?;
    let name = text(&first.choice, "name")?;
    let label = match split(first.value()).1 {
        Some(variant) if !variant.is_empty() => name
            .rsplit_once(LABEL_SEPARATOR)
            .map_or(name, |(model, _)| model),
        _ => name,
    };
    let mut accepted = members
        .iter()
        .filter(|probe| probe.accepted)
        .collect::<Vec<_>>();
    let current_variant = split(current).1;
    accepted.sort_by_key(|probe| {
        (
            probe.value() != current,
            split(probe.value()).1 != current_variant,
        )
    });
    let default = accepted
        .iter()
        .find_map(|probe| probe.efforts.as_ref()?["currentValue"].as_str());
    let mut options: Vec<Value> = Vec::new();
    for efforts in accepted.iter().filter_map(|probe| probe.efforts.as_ref()) {
        for choice in choices(efforts)? {
            let id = text(choice, "value")?;
            if options.iter().all(|option| option["id"] != id) {
                options.push(json!({"id":id,"label":text(choice, "name")?,
                    "isDefault":default == Some(id)}));
            }
        }
    }
    let mut projected = json!({"provider":PROVIDER,"id":model,"label":label,
        "isDefault":accepted.iter().any(|probe| probe.value() == current),
        "isSelectable":!accepted.is_empty(),"thinkingOptions":options});
    if let Some(description) = first.choice["description"].as_str() {
        projected["description"] = json!(description);
    }
    if let Some(default) = default {
        projected["defaultThinkingOptionId"] = json!(default);
    }
    Ok(projected)
}
