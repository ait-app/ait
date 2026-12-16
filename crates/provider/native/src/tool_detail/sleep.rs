//! Codex `clock.sleep` display. The thread item carries only its ID and `durationMs`.

use serde_json::{Value, json};

/// Project a `sleep` item into a text detail labelled with its duration.
///
/// `native` supplies `durationMs`. A missing, zero or non-integer duration yields a detail
/// without label or text, so the row still shows that the agent slept.
pub(super) fn detail(native: &Value) -> Value {
    let mut detail = json!({"type":"plain_text"});
    if let Some(duration) = native["durationMs"]
        .as_u64()
        .filter(|milliseconds| *milliseconds > 0)
        .map(duration)
    {
        detail["text"] = json!(format!("Sleep for {duration}"));
        detail["label"] = json!(duration);
    }
    detail
}

/// Render `milliseconds` with its two largest units, rounding down: `<1s`, `30s`, `1m 30s`, `2h`.
fn duration(milliseconds: u64) -> String {
    let seconds = milliseconds / 1000;
    match (seconds / 3600, seconds / 60 % 60, seconds % 60) {
        (0, 0, 0) => "<1s".to_owned(),
        (0, 0, seconds) => format!("{seconds}s"),
        (0, minutes, 0) => format!("{minutes}m"),
        (0, minutes, seconds) => format!("{minutes}m {seconds}s"),
        (hours, 0, _) => format!("{hours}h"),
        (hours, minutes, _) => format!("{hours}h {minutes}m"),
    }
}

#[cfg(test)]
mod tests;
