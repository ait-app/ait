use super::*;
use provider_core::protocol::timeline::NativeItem;

const CHILD: &str = "00000000-0000-4000-8000-000000000002";
fn event(kind: &str) -> AgentTurnEvent {
    AgentTurnEvent::Timeline(NativeItem {
        key: "root-key".into(),
        turn_id: Some("root-turn".into()),
        timestamp: "2026-12-01T00:00:00Z".into(),
        item: json!({"type":kind,"callId":format!("{CHILD}:call_1"),
        "metadata":{"toolCallId":format!("{CHILD}:call_1")}}),
    })
}

#[test]
fn child_denial_waits_for_identity_and_never_publishes_under_parent() {
    let mut pending = Pending::default();
    assert!(
        pending
            .admit(event("notification"), |_| PermissionRequester::Unknown)
            .unwrap()
            .is_none()
    );
    assert!(pending.poll(|_| PermissionRequester::Unknown).is_none());
    let routed = pending
        .poll(|_| PermissionRequester::Child(CHILD.into()))
        .unwrap();
    let AgentTurnEvent::Subagent(SubagentEvent::Timeline { id, entry }) = routed else {
        panic!("child event")
    };
    assert_eq!(id, CHILD);
    assert!(entry.turn_id.is_none());
    assert_eq!(entry.item["metadata"]["toolCallId"], "call_1");
    assert!(
        pending
            .poll(|_| PermissionRequester::Child(CHILD.into()))
            .is_none()
    );
}

#[test]
fn unrelated_root_events_continue_and_unknown_queue_is_bounded() {
    let mut pending = Pending::default();
    for _ in 0..512 {
        assert!(
            pending
                .admit(event("notification"), |_| PermissionRequester::Unknown)
                .unwrap()
                .is_none()
        );
    }
    assert!(
        pending
            .admit(event("notification"), |_| PermissionRequester::Unknown)
            .is_err()
    );
    assert_eq!(
        pending
            .admit(AgentTurnEvent::Completed(None), |_| {
                PermissionRequester::Unknown
            })
            .unwrap(),
        Some(AgentTurnEvent::Completed(None))
    );
}

#[test]
fn native_tools_are_the_only_authority_even_after_late_acp_terminal_or_without_bridge() {
    let AgentTurnEvent::Timeline(entry) = event("tool_call") else {
        panic!("timeline")
    };
    let progress = AgentTurnEvent::Progress {
        entry,
        observation: "snapshot-one".into(),
    };
    for owner in [
        PermissionRequester::Unknown,
        PermissionRequester::Child(CHILD.into()),
    ] {
        let mut pending = Pending::default();
        assert!(
            pending
                .admit(progress.clone(), |_| owner.clone())
                .unwrap()
                .is_none()
        );
        assert!(
            pending
                .admit(event("tool_call"), |_| owner.clone())
                .unwrap()
                .is_none()
        );
        assert!(
            pending
                .poll(|_| PermissionRequester::Child(CHILD.into()))
                .is_none()
        );
    }
}

#[test]
fn both_transport_orders_append_one_immutable_native_tool_without_conflict() {
    for native_first in [true, false] {
        let timeline = provider::testing::memory_timeline().unwrap();
        let native = NativeItem {
            key: format!("native:antigravity:{CHILD}:step:2"),
            turn_id: Some("child-execution".into()),
            timestamp: "2026-12-01T00:00:00Z".into(),
            item: json!({"type":"tool_call","callId":"call_1","name":"pwd","status":"completed","detail":{"type":"unknown","input":{}}}),
        };
        let authoritative = AgentTurnEvent::Subagent(SubagentEvent::Timeline {
            id: CHILD.into(),
            entry: native,
        });
        let AgentTurnEvent::Timeline(entry) = event("tool_call") else {
            panic!("tool")
        };
        let acp_progress = AgentTurnEvent::Progress {
            entry,
            observation: "late-acp".into(),
        };
        let events = if native_first {
            vec![authoritative, acp_progress, event("tool_call")]
        } else {
            vec![acp_progress, event("tool_call"), authoritative]
        };
        let mut pending = Pending::default();
        for event in events {
            if let Some(event) = pending
                .admit(event, |_| PermissionRequester::Child(CHILD.into()))
                .unwrap()
            {
                let AgentTurnEvent::Subagent(SubagentEvent::Timeline { id, entry }) = event else {
                    panic!("only authoritative child record")
                };
                provider::testing::append_timeline(&timeline, &id, "antigravity", &[entry])
                    .unwrap();
            }
        }
        let (_, rows) = provider::testing::timeline_entries(&timeline, CHILD).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].item["callId"], "call_1");
    }
}
