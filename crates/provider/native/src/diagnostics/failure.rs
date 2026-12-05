//! Bounded native turn/RPC explanations for the existing user-visible failure channel.

use std::borrow::Cow;
use std::fmt::Write as _;
use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use provider_core::ports::diagnostics::Diagnostic;

const MAX_NATIVE_BYTES: usize = 32 * 1024;
const MAX_REASON_BYTES: usize = 3072;

static URLS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)https?://[^\s<>"']+"#).expect("valid native error URL pattern")
});
static SECRETS: LazyLock<[(Regex, &str); 4]> = LazyLock::new(|| {
    [
        (
            Regex::new(r"(?im)\b(?:cookie|set-cookie)\s*:\s*[^\r\n]+")
                .expect("valid native error cookie pattern"),
            "Cookie: [redacted]",
        ),
        (
            Regex::new(concat!(
                r#"(?i)(["']?\b(?:authorization|proxy-authorization|api[_ -]?key|"#,
                r#"access[_ -]?token|refresh[_ -]?token|id[_ -]?token|token|"#,
                r#"client[_ -]?secret|secret|password|passwd|cookie|set-cookie)"#,
                r#"["']?\s*[:=]\s*)(?:"[^"\r\n]*"?|'[^'\r\n]*'?|"#,
                r"(?:bearer\s+)?[^\s,;\)\]\}>]+)",
            ))
            .expect("valid native error credential pattern"),
            "$1[redacted]",
        ),
        (
            Regex::new(r"(?i)\bbearer\s+[a-z0-9._~+/-]+=*")
                .expect("valid native error bearer pattern"),
            "Bearer [redacted]",
        ),
        (
            Regex::new(concat!(
                r"\b(?:(?:sk|pk|xox[baprs])-[A-Za-z0-9_-]{8,}|",
                r"gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|",
                r"eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b",
            ))
            .expect("valid native error token pattern"),
            "[redacted]",
        ),
    ]
});

/// User-facing failure state, separate from text-free diagnostic logs.
#[derive(Default)]
pub struct Failure {
    message: Option<String>,
    retried: bool,
    stopped_retrying: bool,
}

impl std::fmt::Debug for Failure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Failure")
            .field("has_message", &self.message.is_some())
            .field("retried", &self.retried)
            .field("stopped_retrying", &self.stopped_retrying)
            .finish()
    }
}

impl Failure {
    /// Read the sanitized final explanation, without treating retrying errors as failures.
    #[must_use]
    pub fn message(&self) -> Option<&str> {
        self.message.as_deref()
    }

    /// Transfer the explanation to its session before the native transport is discarded.
    pub fn take_message(&mut self) -> Option<String> {
        self.message.take()
    }

    /// Forget the previous turn's explanation and native retry observations.
    pub fn clear(&mut self) {
        self.message = None;
        self.retried = false;
        self.stopped_retrying = false;
    }

    /// Retain only a bounded, sanitized native message, numeric failure facts and the
    /// `data` of a JSON-RPC error, which shares the reason's byte budget.
    /// Retrying notifications record retry state without creating a final explanation.
    pub fn observe(&mut self, provider: &str, error: &Value, diagnostic: Diagnostic) {
        if diagnostic.will_retry == Some(true) {
            self.retried = true;
            return;
        }
        self.stopped_retrying |= diagnostic.will_retry == Some(false);
        let reason = native_message(error).and_then(|message| redact_text(&message));
        let data = rpc_data_within(
            error,
            MAX_REASON_BYTES.saturating_sub(reason.as_ref().map_or(0, String::len)),
        );
        if reason.is_none() && data.is_none() && self.message.is_some() {
            return;
        }
        let mut message = String::from(provider);
        if let Some(status) = diagnostic.http_status {
            let _ = write!(message, " (HTTP {status})");
        }
        if let Some(code) = diagnostic.native_code {
            let _ = write!(message, " (RPC {code})");
        }
        message.push_str(": ");
        message.push_str(reason.as_deref().unwrap_or(diagnostic.category.message()));
        if let Some(data) = data {
            let _ = write!(message, "\ndata: {data}");
        }
        if self.retried {
            let _ = write!(message, "\n{provider} retries did not recover the request.");
        } else if self.stopped_retrying {
            let _ = write!(message, "\n{provider} will not retry automatically.");
        }
        self.message = Some(message);
    }
}

pub(super) fn native_message(error: &Value) -> Option<Cow<'_, str>> {
    let message = error
        .as_str()
        .or_else(|| error.pointer("/data/error/message").and_then(Value::as_str))
        .or_else(|| error.pointer("/data/message").and_then(Value::as_str))
        .or_else(|| error.pointer("/error/message").and_then(Value::as_str))
        .or_else(|| error["message"].as_str())
        .or_else(|| error["error"].as_str())?;
    // Some Codex failures carry a serialized API error in their message. Select its
    // explanation rather than exposing the surrounding response or extra diagnostics.
    if message.trim_start().starts_with(['{', '[']) {
        if message.len() > MAX_NATIVE_BYTES {
            return None;
        }
        let nested = serde_json::from_str::<Value>(message).ok()?;
        return nested
            .pointer("/error/message")
            .and_then(Value::as_str)
            .or_else(|| nested["message"].as_str())
            .map(|reason| Cow::Owned(reason.to_owned()));
    }
    Some(Cow::Borrowed(message))
}

/// Render the `data` member of a JSON-RPC error object for the log and the explanation.
///
/// # Arguments
///
/// * `error` - Native error value. Only an object with an integer `code` is a JSON-RPC
///   error; other shapes also name unrelated payloads `data`.
///
/// # Returns
///
/// A string `data` as sent, any other value as compact JSON, bounded and redacted like
/// [`redact_text`]. `None` when `error` is not a JSON-RPC error or its `data` is absent,
/// null or blank.
pub(super) fn rpc_data(error: &Value) -> Option<String> {
    rpc_data_within(error, MAX_REASON_BYTES)
}

fn rpc_data_within(error: &Value, limit: usize) -> Option<String> {
    if limit == 0 || !error["code"].is_i64() {
        return None;
    }
    match error.get("data")? {
        Value::Null => None,
        Value::String(text) => redact_within(text, limit),
        data => redact_within(&json_prefix(data), limit),
    }
}

/// Serialize `value` as compact JSON, stopping one byte past what redaction inspects so an
/// oversized payload is neither built in full nor mistaken for a complete one.
fn json_prefix(value: &Value) -> String {
    struct Prefix(Vec<u8>);

    impl std::io::Write for Prefix {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            let room = (MAX_NATIVE_BYTES + 1).saturating_sub(self.0.len());
            if room == 0 {
                return Err(std::io::ErrorKind::WriteZero.into());
            }
            let count = room.min(bytes.len());
            self.0.extend_from_slice(&bytes[..count]);
            Ok(count)
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    let mut prefix = Prefix(Vec::new());
    // An error here only means the bound was reached; the prefix is what gets shown.
    let _ = serde_json::to_writer(&mut prefix, value);
    String::from_utf8_lossy(&prefix.0).into_owned()
}

/// Remove credentials, URL paths and control characters from an auxiliary failure.
///
/// Input and output are bounded on UTF-8 boundaries. Empty explanations return `None`.
#[must_use]
pub fn redact_text(message: &str) -> Option<String> {
    redact_within(message, MAX_REASON_BYTES)
}

fn redact_within(message: &str, limit: usize) -> Option<String> {
    let end = message.floor_char_boundary(message.len().min(MAX_NATIVE_BYTES));
    let origins = URLS.replace_all(&message[..end], |captures: &regex::Captures<'_>| {
        url::Url::parse(&captures[0]).map_or_else(
            |_| "[redacted URL]".to_owned(),
            |url| url.origin().ascii_serialization(),
        )
    });
    let mut sanitized = origins.into_owned();
    for (pattern, replacement) in SECRETS.iter() {
        if let Cow::Owned(redacted) = pattern.replace_all(&sanitized, *replacement) {
            sanitized = redacted;
        }
    }
    sanitized.retain(|character| !character.is_control() || matches!(character, '\n' | '\t'));
    let clipped = end < message.len() || sanitized.len() > limit;
    sanitized.truncate(sanitized.floor_char_boundary(sanitized.len().min(limit)));
    let mut sanitized = sanitized.trim().to_owned();
    if sanitized.is_empty() {
        return None;
    }
    if clipped {
        sanitized.push_str(" [truncated]");
    }
    Some(sanitized)
}

#[cfg(test)]
mod tests;
