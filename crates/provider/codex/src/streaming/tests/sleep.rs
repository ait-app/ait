use super::*;

#[test]
fn a_started_sleep_is_a_running_row_until_its_item_completes() {
    let mut stream = Stream::default();
    let native = json!({"type":"sleep","id":"nap","durationMs":90_000});
    let started = json!({"threadId":"thread","turnId":"turn","item":native});

    let running = item(stream.progress("item/started", &started).unwrap());
    assert_eq!(running.key, "native:turn:nap");
    assert_eq!(
        running.item,
        json!({"type":"tool_call","callId":"nap","name":"sleep","status":"running",
            "error":null,"detail":{"type":"plain_text","label":"1m 30s",
            "text":"Sleep for 1m 30s"}})
    );
    assert_eq!(stream.progress("item/started", &started).unwrap(), None);

    // Completion hands the row to the history projection, which replaces it under the same key.
    assert!(stream.complete(&native).unwrap());
    assert_eq!(stream.progress("item/started", &started).unwrap(), None);
}
