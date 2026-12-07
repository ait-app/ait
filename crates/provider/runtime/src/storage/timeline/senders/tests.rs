use std::collections::BTreeSet;

use serde_json::{Value, json};

use crate::protocol::timeline::FetchRequest;
use crate::rpc::timeline::fetch_stored;
use provider_core::protocol::timeline::NativeItem;

use model::hub::TurnSenders as _;

use super::*;

fn message(key: &str, ids: &Value) -> NativeItem {
    let mut item = json!({"type":"user_message","text":key});
    for (name, id) in ids.as_object().expect("IDs are an object") {
        item[name.as_str()] = id.clone();
    }
    NativeItem {
        key: key.to_owned(),
        turn_id: Some("turn".to_owned()),
        timestamp: "2026-12-08T00:00:00Z".to_owned(),
        item,
    }
}

fn guest() -> Value {
    json!({"kind":"guest","userId":"0195e6a0-0000-7000-8000-000000000001","username":"vera",
        "displayName":"Vera","groupId":"0195e6a0-0000-7000-8000-000000000002","groupName":"Team"})
}

/// The display items of `agent`, oldest first, as a client pages them.
fn page(timeline: &Timeline, agent: &str) -> Vec<Value> {
    let request: FetchRequest =
        serde_json::from_value(json!({"agentId":agent,"direction":"tail","limit":40})).unwrap();
    let response = fetch_stored(&request, timeline, agent, &Value::Null, None).unwrap();
    response["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["item"].clone())
        .collect()
}

#[test]
fn a_recorded_sender_reaches_pages_and_live_events_but_never_the_stored_row() {
    let timeline = Timeline::memory().unwrap();
    let (outbound, mut receiver) = model::outbound::Outbound::new();
    let subscription = timeline.events().subscribe(
        "sub".to_owned(),
        BTreeSet::from(["agent".to_owned()]),
        outbound,
    );
    subscription.activate().unwrap();
    timeline
        .attribute_input("agent", "client-1", &guest())
        .unwrap();
    let sent = message(
        "one",
        &json!({"clientMessageId":"client-1","messageId":"native-1"}),
    );
    let unsigned = message("two", &json!({"clientMessageId":"client-2"}));
    let (epoch, _) = timeline
        .append("agent", "codex", &[sent.clone(), unsigned.clone()])
        .unwrap();

    let frame = receiver.try_recv().unwrap();
    let model::outbound::Frame::Text(text) = &frame.message else {
        panic!("JSON event");
    };
    let event: Value = serde_json::from_str(text).unwrap();
    assert_eq!(event["params"]["event"]["item"]["sender"], guest());
    let items = page(&timeline, "agent");
    assert_eq!(items[0]["sender"], guest());
    assert_eq!(items[0]["text"], "one");
    assert!(items[1].get("sender").is_none());
    // The canonical rows are the provider's, so unchanged native history keeps its generation.
    let (_, rows) = timeline.read("agent").unwrap();
    assert_eq!(rows[0].entry.item, sent.item);
    assert_eq!(
        timeline
            .reconcile("agent", "codex", &[sent, unsigned])
            .unwrap(),
        epoch
    );
}

#[test]
fn rebuilt_history_keeps_a_sender_by_either_message_id() {
    let timeline = Timeline::memory().unwrap();
    timeline
        .attribute_input("agent", "client-1", &guest())
        .unwrap();
    let (epoch, _) = timeline
        .append(
            "agent",
            "claude",
            &[message(
                "one",
                &json!({"clientMessageId":"client-1","messageId":"native-1"}),
            )],
        )
        .unwrap();
    // Native history that lost the client ID, as beyond an adapter's bounded ID map.
    let rebuilt = timeline
        .reconcile(
            "agent",
            "claude",
            &[
                message("rewritten", &json!({"messageId":"native-1"})),
                message("other", &json!({"messageId":"native-2"})),
            ],
        )
        .unwrap();
    assert_ne!(rebuilt, epoch);
    let items = page(&timeline, "agent");
    assert_eq!(items[0]["sender"], guest());
    assert!(items[1].get("sender").is_none());
    // A cleared display index is rebuilt with the same senders.
    timeline
        .database
        .lock()
        .unwrap()
        .execute_batch("DELETE FROM projection_heads")
        .unwrap();
    assert_eq!(page(&timeline, "agent")[0]["sender"], guest());
}

#[test]
fn the_first_sender_of_an_input_stands_within_its_agent() {
    let timeline = Timeline::memory().unwrap();
    let owner = json!({"kind":"owner"});
    timeline
        .attribute_input("agent", "client-1", &owner)
        .unwrap();
    timeline
        .attribute_input("agent", "client-1", &guest())
        .unwrap();
    let sent = message("one", &json!({"clientMessageId":"client-1"}));
    for agent in ["agent", "other"] {
        timeline
            .append(agent, "codex", std::slice::from_ref(&sent))
            .unwrap();
    }
    assert_eq!(page(&timeline, "agent")[0]["sender"], owner);
    // The same client ID under another Agent is another input.
    assert!(page(&timeline, "other")[0].get("sender").is_none());
}

#[test]
fn senders_are_bounded_objects() {
    let timeline = Timeline::memory().unwrap();
    for sender in [
        json!("vera"),
        Value::Null,
        json!({"kind":"guest","displayName":"x".repeat(MAX_SENDER_BYTES)}),
    ] {
        assert_eq!(
            timeline.attribute_input("agent", "client-1", &sender),
            Err(ErrorCode::InvalidMessage)
        );
    }
}

#[test]
fn forgetting_an_agent_forgets_who_wrote_to_it() {
    let timeline = Timeline::memory().unwrap();
    timeline
        .attribute_input("agent", "client-1", &guest())
        .unwrap();
    timeline.forget("agent").unwrap();
    timeline
        .append(
            "agent",
            "codex",
            &[message("one", &json!({"clientMessageId":"client-1"}))],
        )
        .unwrap();
    assert!(page(&timeline, "agent")[0].get("sender").is_none());
}

#[test]
fn rows_without_a_client_id_take_the_inputs_of_their_turn_in_order() {
    let timeline = Timeline::memory().unwrap();
    let owner = json!({"kind":"owner"});
    for (message, sender) in [("first", &owner), ("steered", &guest())] {
        timeline.attribute_input("agent", message, sender).unwrap();
        timeline
            .admit_input("agent", Some(message), "turn")
            .unwrap();
    }
    let rows = [
        message("one", &json!({"messageId":"native-1"})),
        // Somebody else's input in the same turn names itself and takes nobody's sender.
        message("scheduled", &json!({"clientMessageId":"schedule-run"})),
        message("two", &json!({})),
        message("three", &json!({"messageId":"native-3"})),
    ];
    timeline.append("agent", "codex", &rows).unwrap();
    let senders = |timeline: &Timeline| -> Vec<Value> {
        page(timeline, "agent")
            .into_iter()
            .map(|item| item.get("sender").cloned().unwrap_or(Value::Null))
            .collect()
    };
    let expected = vec![owner, Value::Null, guest(), Value::Null];
    assert_eq!(senders(&timeline), expected);
    // History rebuilt under another turn still knows the rows it has shown.
    let mut rebuilt = rows.to_vec();
    for row in &mut rebuilt {
        row.turn_id = Some("rebuilt".to_owned());
    }
    timeline.reconcile("agent", "codex", &rebuilt).unwrap();
    assert_eq!(senders(&timeline), expected);
}

#[test]
fn an_agent_turn_is_owed_to_whoever_sent_its_latest_input() {
    let timeline = Timeline::memory().unwrap();
    assert_eq!(timeline.turn_sender("agent"), None);
    timeline
        .attribute_input("agent", "signed", &guest())
        .unwrap();
    timeline
        .admit_input("agent", Some("signed"), "turn")
        .unwrap();
    assert_eq!(timeline.turn_sender("agent"), Some(guest()));
    assert_eq!(timeline.turn_sender("other"), None);
    // Input nobody signed, with or without an ID, ends what the turn owes its last sender.
    for unsigned in [Some("scheduled"), None] {
        timeline
            .admit_input("agent", Some("signed"), "turn")
            .unwrap();
        timeline.admit_input("agent", unsigned, "next").unwrap();
        assert_eq!(timeline.turn_sender("agent"), None);
    }
    timeline
        .admit_input("agent", Some("signed"), "turn")
        .unwrap();
    timeline.forget("agent").unwrap();
    assert_eq!(timeline.turn_sender("agent"), None);
}
