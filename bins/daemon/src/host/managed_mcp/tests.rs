use serde_json::json;

use super::*;

#[test]
fn endpoints_exclude_paths_arguments_and_credentials_and_validate_transports() {
    assert_eq!(
        Local
            .endpoint(&json!({
                "type":"http", "url":"https://example.org/private-path?secret=private",
                "headers":{"Authorization":"private"}
            }))
            .as_deref(),
        Some("example.org")
    );
    assert_eq!(Local.endpoint(&json!({
        "type":"stdio", "command":"/private/node","args":["private"],"env":{"ACCESS":"private"}
    })).as_deref(),Some("node"));
    for invalid in [
        json!({"type":"http","url":"https://user:private@example.org"}),
        json!({"type":"http","url":"http://example.org","headers":{"X-Test":"a\nb"}}),
        json!({"type":"http","url":"https://example.org","headers":{"Host":"other"}}),
        json!({"type":"http","url":"https://example.org","headers":{"X-Key":"one","x-key":"two"}}),
        json!({"type":"http","url":"file:///etc"}),
        json!({"type":"stdio","command":"./local"}),
        json!({"type":"stdio","command":"node","env":{"a=b":"invalid"}}),
        json!({"type":"stdio","command":"node","args":[42]}),
        json!({"type":"stdio","command":"node","headers":{}}),
        json!({"type":"sse","url":"https://example.org"}),
    ] {
        assert_eq!(Local.endpoint(&invalid), None);
    }
}

#[test]
fn resolves_executables_without_running_them() {
    let binary = std::env::current_exe().unwrap();
    let path = binary.to_str().unwrap();
    assert_eq!(Local.executable(path).as_deref(), Some(path));
    assert_eq!(
        Local.executable(binary.parent().unwrap().to_str().unwrap()),
        None
    );
    assert_eq!(Local.executable("missing-ait-mcp-server-test-binary"), None);
}
