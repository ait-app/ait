//! Model ids for adapters that front several model services (ADR-329).
//!
//! The id is `provider/model`, split at the first slash: a native provider name holds no
//! slash, a native model id may hold several. Ids stored before ADR-329 are the JSON array
//! `["provider","model"]`; they stay readable so saved agents, presets and schedules keep
//! their model.

/// Return the id of `model` served by the native `provider`.
#[must_use]
pub fn join(provider: &str, model: &str) -> String {
    format!("{provider}/{model}")
}

/// Split `id` into its native provider and model, reading the stored JSON-array form too.
///
/// Returns `None` when `id` has neither form or names a blank provider or model.
#[must_use]
pub fn split(id: &str) -> Option<[String; 2]> {
    let route = if id.starts_with('[') {
        serde_json::from_str::<[String; 2]>(id).ok()?
    } else {
        let (provider, model) = id.split_once('/')?;
        [provider.to_owned(), model.to_owned()]
    };
    route
        .iter()
        .all(|part| !part.trim().is_empty())
        .then_some(route)
}

/// Return `id` in its current form, converting a stored JSON-array id.
///
/// Returns `None` when [`split`] refuses `id`.
#[must_use]
pub fn canonical(id: &str) -> Option<String> {
    split(id).map(|[provider, model]| join(&provider, &model))
}

#[cfg(test)]
mod tests;
