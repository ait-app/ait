use super::*;
use serde_json::json;

#[test]
fn arbitrary_client_ids_keep_native_uuid_and_survive_replay() {
    let mut inputs = Inputs::default();
    let id = inputs.admit(Some("desktop-message-1")).unwrap();
    assert!(Uuid::parse_str(&id).is_ok());
    let restored = Inputs::restore(inputs.saved().as_ref()).unwrap();
    let mut item = super::super::streaming::entry(
        &id,
        json!({"type":"user_message","messageId":id,"text":"Hello"}),
        &Value::Null,
    );
    restored.decorate(&mut item);
    assert_eq!(item.item["clientMessageId"], "desktop-message-1");
    assert_eq!(inputs.admit(Some(&id)).unwrap(), id);
    assert!(Inputs::restore(Some(&json!({"invalid":"id"}))).is_err());
}

#[test]
fn full_correlation_map_keeps_recent_inputs_and_admits_another() {
    let mut inputs = Inputs::default();
    let first = inputs.admit(Some("first")).unwrap();
    for index in 1..512 {
        inputs.admit(Some(&format!("prompt-{index}"))).unwrap();
    }
    inputs.recent(&json!({"type":"user","uuid":first}));
    assert!(inputs.admit(Some("")).is_err());
    let latest = inputs.admit(Some("latest")).unwrap();
    let restored = Inputs::restore(inputs.saved().as_ref()).unwrap();
    assert_eq!(restored.mappings.len(), 512);
    assert_eq!(restored.mappings[&first], "first");
    assert_eq!(restored.mappings[&latest], "latest");
}
