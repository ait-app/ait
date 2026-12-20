use super::*;

#[test]
fn legacy_editors_return_desktop_migration_without_opening_paths() {
    assert_eq!(
        execute(&"editor.available.list.request".into(), json!({})).unwrap(),
        json!({"editors":[],"error":MOVED})
    );
    assert_eq!(
        execute(
            &"editor.open.request".into(),
            json!({"path":"/missing","editorId":"code","mode":"reveal"})
        )
        .unwrap(),
        json!({"error":MOVED})
    );
    for params in [
        json!({}),
        json!({"path":"/x","editorId":" "}),
        json!({"path":"/x","editorId":"code","mode":"execute"}),
    ] {
        assert_eq!(
            execute(&"editor.open.request".into(), params),
            Err(ErrorCode::InvalidMessage)
        );
    }
    assert_eq!(
        execute(&"editor.available.list.request".into(), Value::Null),
        Err(ErrorCode::InvalidMessage)
    );
    assert_eq!(
        execute(&"unknown".into(), json!({})),
        Err(ErrorCode::MethodNotFound)
    );
}
