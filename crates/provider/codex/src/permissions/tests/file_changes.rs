//! File-change approvals name the files they change, not Codex's internal identifiers.

use super::paseo::session;
use super::*;

fn approval(item: &str, reason: &Value) -> Value {
    json!({"id":"approval","method":"item/fileChange/requestApproval","params":{
        "threadId":"thread","turnId":"turn","itemId":item,"reason":reason,"grantRoot":null}})
}

fn requested(session: &mut CodexSession, native: &Value) -> Value {
    let AgentTurnEvent::PermissionRequested(request) = session.capture_permission(native).unwrap()
    else {
        panic!("expected a permission request");
    };
    request
}

#[test]
fn a_file_change_approval_shows_the_changed_file_and_its_diff() {
    let mut session = session();
    let change = json!({"turnId":"turn","item":{"type":"fileChange","id":"patch","status":"inProgress",
        "changes":[{"path":"/repo/status.txt","kind":{"type":"update","move_path":null},
            "diff":"@@ -1 +1,2 @@\n pending\n+ready\n"}]}});
    session.stream.progress("item/started", &change).unwrap();

    let request = requested(&mut session, &approval("patch", &Value::Null));
    assert_eq!(request["title"], "Edit file");
    assert_eq!(request["description"], "/repo/status.txt");
    assert_eq!(request["detail"]["type"], "edit");
    assert_eq!(request["detail"]["filePath"], "/repo/status.txt");
    assert!(
        request["detail"]["unifiedDiff"]
            .as_str()
            .unwrap()
            .contains("+ready")
    );
    // Answering still reads the native request.
    assert_eq!(request["input"]["itemId"], "patch");
}

#[test]
fn a_multi_file_approval_lists_every_file_and_the_reason() {
    let mut session = session();
    let change = json!({"turnId":"turn","item":{"type":"fileChange","id":"patch","status":"inProgress",
        "changes":[{"path":"/repo/a.rs","diff":"+a"},{"path":"/repo/b.rs","diff":"+b"}]}});
    session.stream.progress("item/started", &change).unwrap();

    let request = requested(
        &mut session,
        &approval("patch", &json!("needs write access")),
    );
    assert_eq!(request["title"], "Edit 2 files");
    assert_eq!(
        request["description"],
        "/repo/a.rs\n/repo/b.rs\nneeds write access"
    );
    assert!(request.get("detail").is_none());
}

#[test]
fn an_approval_for_an_unseen_change_keeps_a_readable_title() {
    let mut session = session();
    let request = requested(
        &mut session,
        &approval("unknown", &json!("writes outside the workspace")),
    );
    assert_eq!(request["title"], "Edit files");
    assert_eq!(request["description"], "writes outside the workspace");
    assert!(request.get("detail").is_none());
}
