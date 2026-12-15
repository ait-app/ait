//! Translate Pi failures to fixed AIT diagnostics before dropping native error bodies.

use pi_ai::AssistantMessage;
use provider_core::ports::diagnostics::{Category, Diagnostic};

use super::PROVIDER;

/// Pi's Chat Completions transport formats unsuccessful HTTP responses this way.
/// Never interpret arbitrary status-like numbers in model or gateway error text.
fn status(text: &str) -> Option<u16> {
    let prefix = text.strip_prefix("Provider HTTP ")?;
    let code = prefix.split_once(':').map_or(prefix, |(code, _)| code);
    code.parse().ok().filter(|n| (400..600).contains(n))
}

/// Turn a failed reply into a bounded diagnostic. A billing rejection can use
/// the same HTTP 429 as rate limiting, even without a machine-readable code.
pub(super) fn classify(reply: &AssistantMessage) -> Diagnostic {
    let text = reply.error_message.as_deref().unwrap_or_default();
    let status = status(text);
    let inferred = provider_native::diagnostics::classify(text);
    let category = match status {
        Some(401) => Category::Authentication,
        Some(402) => Category::Quota,
        Some(413) => Category::ContextLimit,
        _ if inferred == Category::Quota
            || text.contains("余额不足")
            || text.contains("insufficient_balance")
            || text.contains("exceeded your current quota") =>
        {
            Category::Quota
        }
        Some(429) => Category::RateLimit,
        _ if pi_ai::is_context_overflow(reply, None) => Category::ContextLimit,
        _ if inferred != Category::Unknown => inferred,
        Some(403) => Category::Permission,
        Some(408 | 504) => Category::Timeout,
        _ if text.starts_with("Request failed:") => Category::Network,
        _ => Category::Unknown,
    };
    Diagnostic {
        http_status: status,
        ..Diagnostic::new(category, PROVIDER)
    }
}

/// Keep the hint useful for an API key connection, without echoing upstream payloads.
pub(super) fn message(category: Category) -> &'static str {
    match category {
        Category::Authentication => {
            "Authentication failed. Check the API key for this model connection."
        }
        Category::Quota => {
            "Model quota or credits exhausted. Check your provider's usage and balance."
        }
        Category::ContextLimit => {
            "Context limit exceeded. Shorten your message, run /compact or start a new conversation."
        }
        _ => category.message(),
    }
}

#[cfg(test)]
mod tests;
