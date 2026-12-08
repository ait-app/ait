use super::*;
use provider_core::ports::diagnostics::Category;
use serde_json::json;

#[test]
fn native_explanation_preserves_reason_status_and_retry_outcome() {
    let mut failure = Failure::default();
    let error = json!({"message":"unexpected status 403 Forbidden: insufficient balance"});
    let mut diagnostic = Diagnostic::new(Category::Quota, "notification");
    diagnostic.http_status = Some(403);
    diagnostic.native_code = Some(-32000);
    diagnostic.will_retry = Some(true);

    failure.observe("Codex", &error, diagnostic);
    assert_eq!(failure.message(), None);
    diagnostic.will_retry = Some(false);
    failure.observe("Codex", &error, diagnostic);
    let expected = "Codex (HTTP 403) (RPC -32000): unexpected status 403 Forbidden: insufficient balance\nCodex retries did not recover the request.";
    assert_eq!(failure.message(), Some(expected));
    assert_eq!(failure.take_message().as_deref(), Some(expected));
    assert_eq!(failure.message(), None);

    failure.clear();
    failure.observe("Codex", &error, diagnostic);
    assert!(
        failure
            .message()
            .unwrap()
            .ends_with("Codex will not retry automatically.")
    );
    diagnostic.will_retry = None;
    failure.observe("Codex", &error, diagnostic);
    assert!(
        failure
            .message()
            .unwrap()
            .ends_with("Codex will not retry automatically.")
    );
    failure.clear();
    assert_eq!(failure.message(), None);
    assert!(!failure.retried);
    assert!(!failure.stopped_retrying);
}

#[test]
fn missing_or_blank_message_uses_classification_without_erasing_a_previous_reason() {
    for error in [json!({}), json!({"message":"\0\t\n "})] {
        let mut failure = Failure::default();
        let diagnostic = Diagnostic::new(Category::ContextLimit, "result");

        failure.observe("Codex", &error, diagnostic);
        assert_eq!(
            failure.message(),
            Some(format!("Codex: {}", Category::ContextLimit.message()).as_str())
        );
        failure.observe(
            "Codex",
            &json!({"message":"specific upstream explanation"}),
            diagnostic,
        );
        failure.observe("Codex", &error, diagnostic);
        assert_eq!(
            failure.message(),
            Some("Codex: specific upstream explanation")
        );
    }
}

#[test]
fn response_credentials_are_redacted_while_the_error_and_service_origin_remain_visible() {
    let message = concat!(
        "upstream rejected request; token=plain-secret; api_key='quoted secret'; ",
        "\"refresh_token\":\"json secret\"; authorization: Bearer bearer-secret; ",
        "Bearer standalone-secret; sk-proj-very-private-key; ghp_veryprivatetoken; ",
        "github_pat_veryprivatetoken; eyJhbGciOiJIUzI1NiJ9.cGF5bG9hZA.signature; ",
        "url: https://user:password@example.invalid/private-path?api_key=url-secret#fragment\0\n",
        "Cookie: session=cookie-secret; another=second-cookie-secret\n",
        "upstream request id: safe-request-id"
    );

    let sanitized = redact_text(message).unwrap();

    assert!(sanitized.contains("upstream rejected request"));
    assert!(sanitized.contains("https://example.invalid"));
    assert!(sanitized.contains("[redacted]"));
    assert!(sanitized.contains("safe-request-id"));
    for private in [
        "plain-secret",
        "quoted secret",
        "json secret",
        "bearer-secret",
        "standalone-secret",
        "very-private-key",
        "veryprivatetoken",
        "cGF5bG9hZA",
        "user:",
        "password@",
        "private-path",
        "url-secret",
        "fragment",
        "cookie-secret",
        "\0",
    ] {
        assert!(!sanitized.contains(private), "{private}");
    }
}

#[test]
fn serialized_api_errors_show_only_the_inner_explanation() {
    let mut failure = Failure::default();
    let nested = json!({"error":{"message":"Encrypted reasoning content could not be verified", "code":"invalid_encrypted_content"}, "request":{"prompt":"private prompt"}});

    failure.observe(
        "Codex",
        &json!({"message":nested.to_string(), "additionalDetails":"private diagnostics"}),
        Diagnostic::new(Category::Unknown, "result"),
    );

    assert_eq!(
        failure.message(),
        Some("Codex: Encrypted reasoning content could not be verified")
    );
    assert!(!format!("{failure:?}").contains("private"));
    assert_eq!(
        native_message(&json!("plain native error")).unwrap(),
        "plain native error"
    );
    assert_eq!(
        native_message(&json!({"error":{"message":"nested native error"}})).unwrap(),
        "nested native error"
    );
}

#[test]
fn oversized_multibyte_errors_are_bounded_and_truncation_is_explicit() {
    let mut failure = Failure::default();
    let message = format!(
        "token={} {}",
        "s".repeat(MAX_NATIVE_BYTES),
        "界".repeat(MAX_NATIVE_BYTES)
    );
    let diagnostic = Diagnostic::new(Category::Unknown, "result");

    failure.observe("Codex", &json!({"message":message}), diagnostic);
    let sanitized = failure.message().unwrap();
    assert!(sanitized.len() <= 4096);
    assert!(sanitized.ends_with("[truncated]"));
    assert!(!sanitized.contains("ssss"));

    failure.clear();
    failure.observe(
        "Codex",
        &json!({"message":"界".repeat(MAX_NATIVE_BYTES)}),
        diagnostic,
    );
    let sanitized = failure.message().unwrap();
    assert!(sanitized.len() <= 4096);
    assert!(sanitized.ends_with("[truncated]"));
}

#[test]
fn serialized_payloads_without_an_error_message_do_not_expose_other_fields() {
    let error = json!({"message":json!({"request":{"prompt":"private prompt"},"headers":{"authorization":"secret"}}).to_string()});
    let mut failure = Failure::default();
    failure.observe(
        "Test provider",
        &error,
        Diagnostic::new(Category::Unknown, "rpc"),
    );
    assert_eq!(
        failure.message(),
        Some("Test provider: Provider execution failed")
    );
}

#[test]
fn oversized_or_malformed_json_messages_never_fall_back_to_a_raw_payload() {
    for message in [
        format!(
            "{{\"request\":\"{}\"}}",
            "private prompt".repeat(MAX_NATIVE_BYTES)
        ),
        "{\"request\":\"private prompt".to_owned(),
    ] {
        let mut failure = Failure::default();
        failure.observe(
            "Test",
            &json!({"message":message}),
            Diagnostic::new(Category::Unknown, "rpc"),
        );
        assert_eq!(failure.message(), Some("Test: Provider execution failed"));
    }
}

#[test]
fn retry_notice_names_the_recognized_cause_without_claiming_failure() {
    let mut diagnostic = Diagnostic::new(Category::Capacity, "notification");
    diagnostic.will_retry = Some(true);
    assert_eq!(
        retry_notice(
            "Codex",
            &json!({"message":"Reconnecting... 2/5","additionalDetails":"private payload"}),
            diagnostic
        ),
        format!(
            "Codex: Reconnecting... 2/5\n{}\nCodex is retrying automatically.",
            Category::Capacity.message()
        )
    );

    diagnostic.http_status = Some(503);
    assert_eq!(
        retry_notice(
            "Codex",
            &json!({"message":Category::Capacity.message()}),
            diagnostic
        ),
        format!(
            "Codex (HTTP 503): {}\nCodex is retrying automatically.",
            Category::Capacity.message()
        )
    );
}

#[test]
fn retry_notice_sanitizes_an_unrecognized_reason_and_falls_back_without_one() {
    let diagnostic = Diagnostic::new(Category::Unknown, "notification");

    assert_eq!(
        retry_notice(
            "Codex",
            &json!({"message":"upstream shard moved token=fixture-secret"}),
            diagnostic
        ),
        "Codex: upstream shard moved token=[redacted]\nCodex is retrying automatically."
    );
    assert_eq!(
        retry_notice("Codex", &json!({}), diagnostic),
        "Codex: Provider execution failed\nCodex is retrying automatically."
    );
}
