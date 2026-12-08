use provider_core::ports::agent_session::AgentSessionError;
use serde_json::{Value, json};

use super::{cut, inherits};

/// Number contiguous native events from seq 0 as history page records.
fn log(events: Vec<(&str, Value)>) -> Vec<Value> {
    events
        .into_iter()
        .enumerate()
        .map(|(seq, (kind, data))| {
            json!({"type":"event","event":{"seq":seq,"type":kind,"time":1_700_000_000_000_u64,"data":data}})
        })
        .collect()
}

fn queued(id: &str) -> (&'static str, Value) {
    (
        "agent/inbox/spliced",
        json!({"target":"next-turn","start":0,"inserted":[{"id":id,"role":"user",
            "source":{"kind":"user"},"content":[{"type":"text","text":id}]}]}),
    )
}

fn claimed(count: u64) -> (&'static str, Value) {
    (
        "agent/inbox/spliced",
        json!({"target":"next-turn","start":0,"removedCount":count,"inserted":[]}),
    )
}

fn user(id: &str) -> (&'static str, Value) {
    (
        "user/message",
        json!({"id":id,"role":"user","source":{"kind":"user"},"content":[{"type":"text","text":id}]}),
    )
}

fn turn(kind: &'static str, turn: u64) -> (&'static str, Value) {
    if kind == "turn/start" {
        (kind, json!({"turn":turn}))
    } else {
        (kind, json!({"turn":turn,"reason":{"kind":"completed"}}))
    }
}

fn answer(turn: u64) -> (&'static str, Value) {
    (
        "assistant/message",
        json!({"turn":turn,"message":{"content":[{"type":"text","text":"OK"}]}}),
    )
}

/// The event order the installed DSH 0.2.0-rc.2 Host wrote for two queued prompts.
fn two_turns() -> Vec<(&'static str, Value)> {
    vec![
        ("permission/preset", json!({"preset":"workspace-write"})),
        queued("first"),
        turn("turn/start", 1),
        claimed(1),
        ("step/start", json!({"turn":1,"step":1})),
        user("first"),
        (
            "user/message",
            json!({"id":"context","source":{"kind":"runtime"},"content":[{"type":"text","text":"context"}]}),
        ),
        answer(1),
        turn("turn/end", 1),
        queued("second"),
        turn("turn/start", 2),
        claimed(1),
        user("second"),
        answer(2),
        turn("turn/end", 2),
    ]
}

#[test]
fn cuts_before_the_inbox_splice_that_queued_the_selected_message() {
    let records = log(two_turns());
    assert_eq!(cut(&records, "first"), Ok(0));
    assert_eq!(cut(&records, "second"), Ok(8));
}

#[test]
fn rejects_unknown_injected_and_ambiguous_targets() {
    let records = log(two_turns());
    assert_eq!(cut(&records, "missing"), Err(AgentSessionError::Rejected));
    assert_eq!(
        cut(&records, "context"),
        Err(AgentSessionError::Rejected),
        "injected runtime context is not a user row"
    );
    let mut events = two_turns();
    events.push(user("second"));
    assert_eq!(
        cut(&log(events), "second"),
        Err(AgentSessionError::Rejected)
    );
}

#[test]
fn rejects_a_message_whose_turn_has_no_prior_event_or_splice() {
    let records = log(vec![queued("first"), turn("turn/start", 1), user("first")]);
    assert_eq!(cut(&records, "first"), Err(AgentSessionError::Rejected));
    let records = log(vec![
        ("permission/preset", json!({})),
        turn("turn/start", 1),
        user("first"),
    ]);
    assert_eq!(cut(&records, "first"), Err(AgentSessionError::Rejected));
}

#[test]
fn rejects_messages_queued_or_steered_into_a_running_turn() {
    let mut events = two_turns();
    events.truncate(14);
    events.extend([
        (
            "agent/inbox/spliced",
            json!({"target":"next-step","start":0,"inserted":[{"id":"steer"}]}),
        ),
        (
            "agent/inbox/spliced",
            json!({"target":"next-step","start":0,"removedCount":1,"inserted":[]}),
        ),
        user("steer"),
        turn("turn/end", 2),
    ]);
    assert_eq!(cut(&log(events), "steer"), Err(AgentSessionError::Rejected));

    let mut events = two_turns();
    events.insert(7, queued("waiting"));
    events.extend([turn("turn/start", 3), claimed(1), user("waiting")]);
    assert_eq!(
        cut(&log(events), "waiting"),
        Err(AgentSessionError::Rejected),
        "a cut inside the earlier turn would need synthetic fork closers"
    );
}

#[test]
fn rejects_a_cut_that_would_leave_input_queued_or_drop_an_earlier_row() {
    let records = log(vec![
        ("permission/preset", json!({})),
        queued("first"),
        queued("second"),
        turn("turn/start", 1),
        claimed(2),
        user("first"),
        user("second"),
    ]);
    assert_eq!(cut(&records, "first"), Ok(0));
    assert_eq!(cut(&records, "second"), Err(AgentSessionError::Rejected));

    let records = log(vec![
        ("permission/preset", json!({})),
        queued("first"),
        turn("turn/start", 1),
        ("compaction/start", json!({"turn":1})),
        user("first"),
    ]);
    assert_eq!(cut(&records, "first"), Err(AgentSessionError::Rejected));
}

#[test]
fn malformed_inbox_splices_fail() {
    let records = log(vec![
        ("permission/preset", json!({})),
        claimed(1),
        queued("first"),
        user("first"),
    ]);
    assert_eq!(cut(&records, "first"), Err(AgentSessionError::Failed));
}

#[test]
fn a_fork_must_hold_exactly_the_inherited_prefix_and_its_seed_marker() {
    let source = log(two_turns());
    let seed = json!({"type":"event","event":{"seq":9,"type":"session/end-seed",
        "time":1_700_000_000_000_u64,"data":{"inherited":true}}});
    let mut child = source[..=8].to_vec();
    child.push(seed.clone());
    assert!(inherits(&source[..=8], &child));
    assert!(
        !inherits(&source[..=8], &source[..=8]),
        "missing seed marker"
    );
    let mut closed = child.clone();
    closed.push(source[14].clone());
    assert!(!inherits(&source[..=8], &closed), "later events");
    let mut diverged = source[..=7].to_vec();
    diverged.push(seed);
    assert!(
        !inherits(&source[..=8], &diverged),
        "lost an inherited event"
    );
}
