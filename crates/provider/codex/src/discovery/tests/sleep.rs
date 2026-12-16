use super::*;

#[test]
fn replayed_sleep_items_are_completed_duration_rows() {
    let native = json!({"type":"sleep","id":"nap","durationMs":30_000});
    let mapped = timeline_items(
        &native,
        "turn",
        "time",
        &provider_native::images::ImageStore::default(),
    )
    .unwrap();
    assert_eq!(mapped.len(), 1);
    assert_eq!(mapped[0].key, "native:turn:nap");
    assert_eq!(
        mapped[0].item,
        json!({"type":"tool_call","callId":"nap","name":"sleep","status":"completed",
            "error":null,"detail":{"type":"plain_text","label":"30s","text":"Sleep for 30s"}})
    );
}
