use super::*;

#[test]
fn browser_results_preserve_images_trees_dialogs_and_errors() {
    let screenshot = result(
        json!({"ok":true,"result":{"command":"screenshot","dataBase64":"aGVsbG8=","width":5,"height":1}}),
    );
    assert_eq!(
        screenshot["content"][1],
        json!({"type":"image","mimeType":"image/png","data":"aGVsbG8="})
    );
    assert!(
        screenshot["structuredContent"]["result"]
            .get("dataBase64")
            .is_none()
    );
    assert!(
        !screenshot["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("aGVsbG8=")
    );
    let tree = result(
        json!({"ok":true,"result":{"snapshot":"button @e1"},"dialogs":[{"message":"saved"}]}),
    );
    assert!(
        tree["content"][0]["text"]
            .as_str()
            .unwrap()
            .starts_with("button @e1\n")
    );
    assert!(
        tree["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("saved")
    );
    let failure = result(json!({"ok":false,"error":{"code":"browser_no_host"}}));
    assert_eq!(failure["isError"], true);
    assert_eq!(
        failure["structuredContent"]["error"]["code"],
        "browser_no_host"
    );
}

#[test]
fn page_loading_commands_get_a_longer_deadline_than_the_desktop_waits() {
    assert_eq!(
        reply_deadline("new_tab", &json!({})),
        Duration::from_secs(35)
    );
    assert_eq!(
        reply_deadline("navigate", &json!({"url":"https://example.com"})),
        Duration::from_secs(35)
    );
    assert_eq!(
        reply_deadline("snapshot", &json!({})),
        Duration::from_secs(15)
    );
    assert_eq!(
        reply_deadline("wait", &json!({"timeoutMs":30_000})),
        Duration::from_secs(35)
    );
    assert_eq!(
        reply_deadline("wait", &json!({"timeoutMs":u64::MAX})),
        Duration::from_millis(u64::MAX)
    );
}
