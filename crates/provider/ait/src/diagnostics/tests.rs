use super::*;
use pi_ai::StopReason;

#[test]
fn prioritizes_quota_over_throttling_and_only_parses_leading_statuses() {
    for (text, status, category) in [
        (
            "Provider HTTP 429: You exceeded your current quota",
            Some(429),
            Category::Quota,
        ),
        (
            "Provider HTTP 429: rejected (insufficient_balance)",
            Some(429),
            Category::Quota,
        ),
        ("Provider HTTP 401", Some(401), Category::Authentication),
        (
            "Provider HTTP 402: payment required",
            Some(402),
            Category::Quota,
        ),
        (
            "Provider HTTP 429: too many requests (insufficient_quota)",
            Some(429),
            Category::Quota,
        ),
        (
            "Provider HTTP 429: too many requests",
            Some(429),
            Category::RateLimit,
        ),
        (
            "Provider HTTP 400: maximum context length",
            Some(400),
            Category::ContextLimit,
        ),
        ("Provider HTTP 413", Some(413), Category::ContextLimit),
        ("Provider HTTP 403: 余额不足", Some(403), Category::Quota),
        ("Provider HTTP 403", Some(403), Category::Permission),
        ("Provider HTTP 504", Some(504), Category::Timeout),
        ("Request failed: transport", None, Category::Network),
        ("invalid_api_key", None, Category::Authentication),
        (
            "unrecognized diagnostic containing Provider HTTP 401",
            None,
            Category::Unknown,
        ),
    ] {
        let diagnostic = classify(&AssistantMessage {
            stop_reason: StopReason::Error,
            error_message: Some(text.into()),
            ..AssistantMessage::default()
        });
        assert_eq!(diagnostic.category, category, "{text}");
        assert_eq!(diagnostic.http_status, status);
        assert!(!message(category).contains(text));
    }
}
