//! Codex hook outcomes that end a turn before the model sees the prompt.

use serde_json::Value;

/// The failure a `hook/completed` notification reports for the user's prompt, if any.
///
/// A `userPromptSubmit` hook that blocks or stops the prompt makes Codex end the turn as
/// `completed` with no item at all, so this notification is the only sign that the prompt
/// never reached the model. The reason is the hook's own output, bounded and redacted like any
/// native failure reason (ADR-185). Every other hook outcome, such as added context or a hook
/// for another event, returns `None`.
pub(super) fn refusal(params: &Value) -> Option<String> {
    let run = &params["run"];
    if run["eventName"] != "userPromptSubmit" {
        return None;
    }
    let verb = match run["status"].as_str()? {
        "blocked" => "blocked",
        "stopped" => "stopped",
        _ => return None,
    };
    let output = run["entries"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| entry["text"].as_str())
        .chain(run["statusMessage"].as_str())
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    let summary =
        format!("A Codex UserPromptSubmit hook {verb} this prompt before it reached the model");
    Some(
        match provider_native::diagnostics::failure::redact_text(&output) {
            Some(reason) => format!("{summary}: {reason}"),
            None => format!("{summary}."),
        },
    )
}

#[cfg(test)]
mod tests;
