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
fn json_rpc_error_data_follows_the_reason_redacted() {
    let mut failure = Failure::default();
    let mut diagnostic = Diagnostic::new(Category::Unknown, "rpc");
    diagnostic.native_code = Some(-32603);
    let error = json!({"code":-32603,"message":"Internal error","data":{
        "details":"Model not found: local/missing",
        "headers":{"authorization":"Bearer private-secret"},
        "url":"https://user:password@example.invalid/private-path?key=private-query"}});

    failure.observe("OpenCode", &error, diagnostic);

    let message = failure.message().unwrap();
    assert!(
        message.starts_with("OpenCode (RPC -32603): Internal error\ndata: {"),
        "{message}"
    );
    assert!(message.contains(r#""details":"Model not found: local/missing""#));
    assert!(message.contains("https://example.invalid"));
    for private in [
        "private-secret",
        "password",
        "private-path",
        "private-query",
    ] {
        assert!(!message.contains(private), "{private}: {message}");
    }
    assert!(!format!("{failure:?}").contains("Model not found"));

    failure.clear();
    failure.observe(
        "OpenCode",
        &json!({"code":-32603,"message":"Internal error","data":"plain \"detail\"\n"}),
        diagnostic,
    );
    assert_eq!(
        failure.message(),
        Some("OpenCode (RPC -32603): Internal error\ndata: plain \"detail\"")
    );
}

#[test]
fn json_rpc_error_data_explains_an_error_without_a_message() {
    let mut failure = Failure::default();
    let diagnostic = Diagnostic::new(Category::Unknown, "rpc");
    failure.observe("Test", &json!({"message":"earlier reason"}), diagnostic);

    failure.observe(
        "Test",
        &json!({"code":-32000,"data":{"details":"later cause"}}),
        diagnostic,
    );

    assert_eq!(
        failure.message(),
        Some("Test: Provider execution failed\ndata: {\"details\":\"later cause\"}")
    );
}

#[test]
fn data_is_read_only_from_json_rpc_error_objects() {
    for error in [
        json!({"name":"APIError","data":{"responseBody":"private body"}}),
        json!({"code":"E_FAIL","message":"failed","data":"private body"}),
        json!({"code":-32603,"message":"failed"}),
        json!({"code":-32603,"message":"failed","data":null}),
        json!({"code":-32603,"message":"failed","data":" \n"}),
        json!("data"),
    ] {
        assert_eq!(rpc_data(&error), None, "{error}");
        let mut failure = Failure::default();
        failure.observe("Test", &error, Diagnostic::new(Category::Unknown, "rpc"));
        assert!(!failure.message().unwrap().contains("data:"), "{error}");
    }
    assert_eq!(
        rpc_data(&json!({"code":-32603,"data":[1,true]})).as_deref(),
        Some("[1,true]")
    );
}

#[test]
fn oversized_json_rpc_error_data_shares_the_reason_budget() {
    let diagnostic = Diagnostic::new(Category::Unknown, "rpc");
    let items = vec!["界".repeat(1024); 4 * MAX_NATIVE_BYTES / 1024];
    for data in [json!({"items":items}), json!("界".repeat(MAX_NATIVE_BYTES))] {
        let error = json!({"code":-32603,"message":"Internal error","data":data});
        let logged = rpc_data(&error).unwrap();
        assert!(logged.len() <= MAX_REASON_BYTES + " [truncated]".len());
        assert!(logged.ends_with("[truncated]"));

        let mut failure = Failure::default();
        failure.observe("Test", &error, diagnostic);
        let message = failure.message().unwrap();
        assert!(message.len() <= MAX_REASON_BYTES + 64, "{}", message.len());
        assert!(message.ends_with("[truncated]"));
    }

    let mut failure = Failure::default();
    failure.observe(
        "Test",
        &json!({"code":-32603,"message":"m".repeat(MAX_REASON_BYTES),"data":"dropped"}),
        diagnostic,
    );
    let message = failure.message().unwrap();
    assert!(message.len() < 4096);
    assert!(!message.contains("dropped"));
}
