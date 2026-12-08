use provider_core::protocol::timeline::NativeItem;

use super::*;

const SESSION: &str = "019a0000-0000-7000-8000-000000000001";

fn row(message_id: &str) -> AgentTurnEvent {
    AgentTurnEvent::Timeline(NativeItem {
        key: "row".into(),
        turn_id: Some("turn".into()),
        timestamp: "2026-12-08T00:00:00Z".into(),
        item: json!({"type":"user_message","messageId":message_id,"text":"hello"}),
    })
}

fn message_id(event: &AgentTurnEvent) -> &Value {
    match event {
        AgentTurnEvent::Timeline(entry) => &entry.item["messageId"],
        _ => panic!("expected a timeline row"),
    }
}

#[test]
fn imported_rows_name_their_native_entry() {
    assert_eq!(
        target("native:pi:a1b2c3d4:user"),
        Ok(CutTarget::Entry("a1b2c3d4".into()))
    );
}

#[test]
fn anchored_live_rows_name_their_saved_offset() {
    let mut submitted = vec![row("native:pi:turn:user"), row("native:pi:turn:user:1")];
    anchor(&mut submitted, "turn", SESSION, 42);
    let anchored = message_id(&submitted[0]).as_str().unwrap();
    assert_eq!(anchored, format!("native:pi:turn:user@{SESSION}:42"));
    assert_eq!(message_id(&submitted[1]), "native:pi:turn:user:1");
    assert_eq!(
        target(anchored),
        Ok(CutTarget::Appended {
            session: SESSION.into(),
            offset: 42
        })
    );
}

#[test]
fn rows_that_name_no_user_entry_are_rejected() {
    for message_id in [
        "",
        "native:pi:",
        "native:pi::user",
        "native:pi:a1b2c3d4:user:1",
        "native:pi:a1b2c3d4:message:1:0",
        "native:omp:a1b2c3d4:user",
        "native:pi:turn:user@session",
        "native:pi:turn:user@session:-1",
        "native:pi:turn:user@session:offset",
    ] {
        assert_eq!(
            target(message_id),
            Err(AgentSessionError::Rejected),
            "{message_id}"
        );
    }
}

#[test]
fn native_refusals_after_validation_are_failures() {
    assert_eq!(
        native_failure(AgentSessionError::Rejected),
        AgentSessionError::Failed
    );
    assert_eq!(
        native_failure(AgentSessionError::Busy),
        AgentSessionError::Failed
    );
    assert_eq!(
        native_failure(AgentSessionError::Unavailable),
        AgentSessionError::Unavailable
    );
}
