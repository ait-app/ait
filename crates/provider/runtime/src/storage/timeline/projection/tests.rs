use serde_json::{Value, json};

use crate::protocol::timeline::FetchRequest;
use crate::rpc::timeline::{fetch, fetch_stored};
use provider_core::protocol::timeline::NativeItem;

use super::*;

mod compatibility;
mod task_snapshots;

fn item(seq: u64, item: Value) -> NativeItem {
    NativeItem {
        key: format!("native:{seq}"),
        turn_id: Some("turn".to_owned()),
        timestamp: "2026-10-11T00:00:00Z".to_owned(),
        item,
    }
}

fn compare(timeline: &Timeline) {
    let (epoch, rows) = timeline.read("agent").unwrap();
    for direction in ["tail", "before", "after"] {
        for limit in [0, 1, 3, 40] {
            for cursor in [0, 1, 2, 4, rows.last().map_or(0, |row| row.seq)] {
                let request: FetchRequest = serde_json::from_value(json!({"agentId":"agent",
                    "direction":direction,"limit":limit,"cursor":{"epoch":epoch,"seq":cursor}}))
                .unwrap();
                assert_eq!(
                    fetch_stored(&request, timeline, "agent", &Value::Null, None),
                    fetch(&request, &epoch, &rows, &Value::Null),
                    "{direction}, {limit}, {cursor}"
                );
            }
        }
    }
}

#[test]
fn legacy_antigravity_null_shell_fields_are_omitted_from_cached_and_rebuilt_pages() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("timeline.sqlite");
    let timeline = Timeline::open(&path).unwrap();
    let legacy = item(
        1,
        json!({"type":"tool_call","callId":"command","name":"run_command",
            "status":"failed","error":{"message":"Permission denied"},
            "detail":{"type":"shell","command":"pwd","cwd":null,"output":null}}),
    );
    timeline
        .append("agent", "antigravity", std::slice::from_ref(&legacy))
        .unwrap();
    // Seed the exact pre-fix derived page, even once new projections omit these null fields.
    {
        let database = timeline.database.lock().unwrap();
        let encoded: String = database
            .query_row(
                "SELECT entry FROM display_entries WHERE agent='agent'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let mut cached: Value = serde_json::from_str(&encoded).unwrap();
        cached["item"] = legacy.item.clone();
        let encoded = serde_json::to_string(&cached).unwrap();
        database
            .execute(
                "UPDATE display_entries SET entry=?,bytes=? WHERE agent='agent'",
                params![encoded, encoded.len()],
            )
            .unwrap();
    }
    drop(timeline);
    let timeline = Timeline::open(&path).unwrap();
    let epoch = timeline.generation("agent").unwrap();
    for rebuild in [false, true] {
        if rebuild {
            clear(&timeline.database.lock().unwrap(), "agent").unwrap();
        }
        for direction in ["tail", "after", "before"] {
            let cursor = if direction == "before" { 2 } else { 0 };
            let request: FetchRequest = serde_json::from_value(json!({"agentId":"agent",
                "direction":direction,"cursor":{"epoch":epoch,"seq":cursor},"limit":20}))
            .unwrap();
            let page =
                fetch_stored(&request, &timeline, "agent", &Value::Null, Some(false)).unwrap();
            assert_eq!(page["entries"].as_array().unwrap().len(), 1);
            let projected = &page["entries"][0]["item"];
            assert_eq!(projected["detail"], json!({"type":"shell","command":"pwd"}));
            assert_eq!(projected["status"], legacy.item["status"]);
            assert_eq!(projected["error"], legacy.item["error"]);
        }
    }
    assert_eq!(timeline.read("agent").unwrap().1[0].entry, legacy);
    assert_eq!(timeline.generation("agent").unwrap(), epoch);
}

#[test]
fn incremental_groups_match_the_reference_through_progress_completion_and_replacement() {
    let timeline = Timeline::memory().unwrap();
    assert!(!timeline.has_entries("agent").unwrap());
    let entries = vec![
        item(
            1,
            json!({"type":"tool_call","callId":"one","status":"running"}),
        ),
        item(
            2,
            json!({"type":"assistant_message","text":"A","messageId":"message"}),
        ),
        item(3, json!({"type":"assistant_message","text":"B"})),
        item(
            4,
            json!({"type":"tool_call","callId":"two","status":"running"}),
        ),
        item(
            5,
            json!({"type":"tool_call","callId":"one","status":"completed","detail":{"type":"unknown","output":"done"}}),
        ),
        item(6, json!({"type":"reasoning","text":"R"})),
        item(7, json!({"type":"reasoning","text":"S"})),
        item(
            8,
            json!({"type":"tool_call","callId":"two","status":"failed","error":"failed"}),
        ),
    ];
    for entry in &entries {
        timeline
            .append("agent", "codex", std::slice::from_ref(entry))
            .unwrap();
        compare(&timeline);
    }
    assert!(timeline.has_entries("agent").unwrap());
    let text = item(9, json!({"type":"assistant_message","text":"partial"}));
    timeline
        .progress("agent", "codex", "observation", &text)
        .unwrap();
    compare(&timeline);
    timeline
        .append(
            "agent",
            "codex",
            &[NativeItem {
                item: json!({"type":"assistant_message","text":"partial final"}),
                ..text
            }],
        )
        .unwrap();
    compare(&timeline);
    timeline.reconcile("agent", "codex", &entries[..4]).unwrap();
    compare(&timeline);
    let stale: FetchRequest = serde_json::from_value(json!({"agentId":"agent",
        "direction":"after","cursor":{"epoch":"old","seq":1},"limit":2}))
    .unwrap();
    let (epoch, rows) = timeline.read("agent").unwrap();
    assert_eq!(
        fetch_stored(&stale, &timeline, "agent", &Value::Null, None),
        fetch(&stale, &epoch, &rows, &Value::Null)
    );
}

#[test]
fn incremental_groups_keep_a_reply_whole_across_a_record_made_before_it() {
    let timeline = Timeline::memory().unwrap();
    let fragment = |text: &str| json!({"type":"assistant_message","text":text,"messageId":"reply"});
    let plugin = json!({"type":"plugin","pluginId":"demo","id":"status","kind":"status",
        "version":1,"data":{}});
    // The record is updated in place while the reply streams, then once more after a notice.
    let entries = [
        item(1, plugin.clone()),
        item(2, fragment("First")),
        item(3, plugin.clone()),
        item(4, fragment(" second")),
        item(
            5,
            json!({"type":"notification","level":"info","message":"notice"}),
        ),
        item(6, fragment(" third")),
        item(7, plugin),
        item(8, fragment(" fourth")),
        // A fragment without a message identity joins the reply it directly follows.
        item(9, json!({"type":"assistant_message","text":" fifth"})),
    ];
    for entry in &entries {
        timeline
            .append("agent", "codex", std::slice::from_ref(entry))
            .unwrap();
        compare(&timeline);
    }

    let request: FetchRequest =
        serde_json::from_value(json!({"agentId":"agent","direction":"tail","limit":0})).unwrap();
    let page = fetch_stored(&request, &timeline, "agent", &Value::Null, None).unwrap();
    let texts: Vec<_> = page["entries"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entry| entry["item"]["type"] == "assistant_message")
        .map(|entry| entry["item"]["text"].clone())
        .collect();
    assert_eq!(texts, ["First second third fourth fifth"]);
}

#[test]
fn incremental_groups_keep_a_reply_whole_across_rows_recorded_while_it_streams() {
    let timeline = Timeline::memory().unwrap();
    let fragment = |text: &str| json!({"type":"assistant_message","text":text,"messageId":"reply"});
    let plugin = json!({"type":"plugin","pluginId":"demo","id":"notice","kind":"notice",
        "version":1,"data":{}});
    let entries = [
        item(1, fragment("First")),
        item(2, plugin.clone()),
        item(3, fragment(" half")),
        item(
            4,
            json!({"type":"notification","level":"info","message":"notice"}),
        ),
        // The plugin record is updated in place, then the reply goes on.
        item(5, plugin),
        item(6, fragment(" and second half")),
        item(7, fragment(".")),
        // Another message, then a tool call and an input, which the reply does not continue
        // across.
        item(
            8,
            json!({"type":"assistant_message","text":"Next","messageId":"next"}),
        ),
        item(
            9,
            json!({"type":"tool_call","callId":"call","status":"running"}),
        ),
        item(10, fragment("Later")),
        item(11, json!({"type":"user_message","text":"steer"})),
        item(12, fragment(" on")),
    ];
    for entry in &entries {
        timeline
            .append("agent", "codex", std::slice::from_ref(entry))
            .unwrap();
        compare(&timeline);
    }

    let request: FetchRequest =
        serde_json::from_value(json!({"agentId":"agent","direction":"tail","limit":0})).unwrap();
    let page = fetch_stored(&request, &timeline, "agent", &Value::Null, None).unwrap();
    let texts: Vec<_> = page["entries"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entry| entry["item"]["type"] == "assistant_message")
        .map(|entry| (entry["item"]["text"].clone(), entry["seqStart"].clone()))
        .collect();
    assert_eq!(
        texts,
        [
            (json!("First half and second half."), json!(1)),
            (json!("Next"), json!(8)),
            (json!("Later"), json!(10)),
            (json!(" on"), json!(12)),
        ]
    );
    // The derived index rebuilt from the source rows agrees with the incremental one.
    clear(&timeline.database.lock().unwrap(), "agent").unwrap();
    compare(&timeline);
    assert_eq!(
        fetch_stored(&request, &timeline, "agent", &Value::Null, None).unwrap(),
        page
    );
}

/// The assistant texts of the forward page after `cursor`, with their first source position.
fn texts_after(timeline: &Timeline, cursor: u64, limit: usize) -> Vec<(String, u64)> {
    let epoch = timeline.generation("agent").unwrap();
    let request: FetchRequest = serde_json::from_value(json!({"agentId":"agent",
        "direction":"after","limit":limit,"cursor":{"epoch":epoch,"seq":cursor}}))
    .unwrap();
    let page = fetch_stored(&request, timeline, "agent", &Value::Null, None).unwrap();
    page["entries"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entry| entry["item"]["type"] == "assistant_message")
        .map(|entry| {
            (
                entry["item"]["text"].as_str().unwrap().to_owned(),
                entry["seqStart"].as_u64().unwrap(),
            )
        })
        .collect()
}

#[test]
fn a_forward_page_never_repeats_the_part_of_an_interrupted_reply_before_it() {
    let timeline = Timeline::memory().unwrap();
    let fragment = |text: &str| json!({"type":"assistant_message","text":text,"messageId":"reply"});
    let entries = [
        item(1, fragment("First")),
        item(
            2,
            json!({"type":"notification","level":"info","message":"notice"}),
        ),
        item(3, fragment(" second")),
        item(4, fragment(" half")),
    ];
    timeline.append("agent", "codex", &entries).unwrap();
    compare(&timeline);
    let text = |text: &str, seq| (text.to_owned(), seq);

    // A client that holds nothing of the reply receives it whole.
    assert_eq!(texts_after(&timeline, 0, 0), [text("First second half", 1)]);
    // One that already holds its first part receives only what follows its cursor, as
    // appendable text: the whole reply would repeat what it holds.
    assert_eq!(texts_after(&timeline, 1, 0), [text(" second half", 3)]);
    assert_eq!(texts_after(&timeline, 2, 0), [text(" second half", 3)]);
    assert_eq!(texts_after(&timeline, 3, 0), [text(" half", 4)]);
    // A page that ends inside the reply holds only the rows of its own window.
    assert_eq!(texts_after(&timeline, 0, 1), [text("First", 1)]);
}

#[test]
fn durable_index_reads_only_the_requested_window_after_reopening() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("timeline.sqlite");
    let timeline = Timeline::open(&path).unwrap();
    let entries = (1..=5000)
        .map(|seq| item(seq, json!({"type":"user_message","text":seq.to_string()})))
        .collect::<Vec<_>>();
    timeline.append("agent", "codex", &entries).unwrap();
    let epoch = timeline.generation("agent").unwrap();
    {
        let database = timeline.database.lock().unwrap();
        database
            .execute(
                "UPDATE entries SET entry='invalid old source' WHERE seq<4900",
                [],
            )
            .unwrap();
        database
            .execute(
                "UPDATE display_sources SET entry='invalid old source' WHERE seq<4900",
                [],
            )
            .unwrap();
        database
            .execute(
                "UPDATE display_entries SET entry='invalid old projection' WHERE seq_start<4900",
                [],
            )
            .unwrap();
    }
    drop(timeline);
    let reopened = Timeline::open(&path).unwrap();
    for (direction, cursor, expected) in [
        ("tail", 5000, 4998),
        ("before", 4999, 4996),
        ("after", 4997, 4998),
    ] {
        let request: FetchRequest =
            serde_json::from_value(json!({"agentId":"agent","direction":direction,
            "limit":3,"cursor":{"epoch":epoch,"seq":cursor}}))
            .unwrap();
        let response = fetch_stored(&request, &reopened, "agent", &Value::Null, None).unwrap();
        assert_eq!(response["entries"][0]["seqStart"], expected);
        assert_eq!(response["entries"].as_array().unwrap().len(), 3);
        assert_eq!(response["window"]["maxSeq"], 5000);
    }
}

#[test]
fn byte_fallback_preserves_large_text_and_interleaved_tool_payloads() {
    for kind in ["reasoning", "tool_call"] {
        let timeline = Timeline::memory().unwrap();
        let entries = (1..=4).map(|seq| {
            let value = if kind == "reasoning" { json!({"type":kind,"text":"界".repeat(128*1024)}) }
                else { json!({"type":kind,"callId":if seq%2==1 {"one"} else {"two"},
                    "status":if seq<=2 {"running"} else {"completed"},
                    "detail":{"type":"unknown","output":if seq<=2 {String::new()} else {"x".repeat(700*1024)}}}) };
            item(seq,value)
        }).collect::<Vec<_>>();
        timeline.append("agent", "codex", &entries).unwrap();
        compare(&timeline);
    }
}

#[test]
fn version_five_builds_once_and_failed_appends_leave_the_index_unchanged() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("timeline.sqlite");
    let timeline = Timeline::open(&path).unwrap();
    timeline
        .append(
            "agent",
            "codex",
            &[item(1, json!({"type":"user_message","text":"first"}))],
        )
        .unwrap();
    timeline
        .database
        .lock()
        .unwrap()
        .execute_batch(
            "DROP TABLE projection_heads; DROP TABLE display_entries; DROP TABLE display_sources;
         DROP TABLE display_ranges; PRAGMA user_version=5;",
        )
        .unwrap();
    drop(timeline);
    let timeline = Timeline::open(&path).unwrap();
    compare(&timeline);
    let request: FetchRequest =
        serde_json::from_value(json!({"agentId":"agent","limit":3})).unwrap();
    let before = fetch_stored(&request, &timeline, "agent", &Value::Null, None).unwrap();
    assert_eq!(
        timeline.append(
            "agent",
            "codex",
            &[
                item(2, json!({"type":"user_message","text":"new"})),
                item(1, json!({"type":"user_message","text":"conflict"})),
            ]
        ),
        Err(ErrorCode::IdempotencyConflict)
    );
    assert_eq!(
        fetch_stored(&request, &timeline, "agent", &Value::Null, None).unwrap(),
        before
    );
}

/// The stored display groups of the fixture Agent, by first position.
fn groups(timeline: &Timeline) -> Vec<(u64, u64)> {
    let database = timeline.database.lock().unwrap();
    let mut query = database
        .prepare("SELECT seq_start,seq_end FROM display_entries ORDER BY seq_start")
        .unwrap();
    query
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

#[test]
fn streamed_deltas_are_projected_when_read_or_completed() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("timeline.sqlite");
    let mut timeline = Timeline::open(&path).unwrap();
    timeline
        .append(
            "agent",
            "codex",
            &[item(1, json!({"type":"user_message","text":"question"}))],
        )
        .unwrap();
    let reply = |text: &str| item(2, json!({"type":"assistant_message","text":text}));
    let stream = |timeline: &Timeline, name: &str| {
        for index in 0..3 {
            timeline
                .progress("agent", "codex", &format!("{name}:{index}"), &reply("ab"))
                .unwrap();
        }
    };
    stream(&timeline, "unread");
    assert_eq!(groups(&timeline), [(1, 1)]);
    // A read projects the whole run into one group, and a later one continues it.
    compare(&timeline);
    assert_eq!(groups(&timeline), [(1, 1), (2, 4)]);
    stream(&timeline, "reopened");
    drop(timeline);
    timeline = Timeline::open(&path).unwrap();
    compare(&timeline);
    assert_eq!(groups(&timeline), [(1, 1), (2, 7)]);
    // Rows of another item that interrupt an unread run keep their place.
    stream(&timeline, "interrupted");
    let tool = json!({"type":"tool_call","callId":"call","status":"running"});
    timeline
        .progress("agent", "codex", "tool", &item(3, tool))
        .unwrap();
    stream(&timeline, "completed");
    timeline
        .append("agent", "codex", &[reply(&format!("{}!", "ab".repeat(12)))])
        .unwrap();
    assert_eq!(groups(&timeline), [(1, 1), (2, 10), (11, 11), (12, 15)]);
    compare(&timeline);
}
