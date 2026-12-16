//! Recorded outputs from the real Paseo projection and paging test suite.

use super::page::select;
use super::*;
use crate::protocol::timeline::Direction;
use provider_core::protocol::timeline::NativeItem;

#[test]
fn complete_process_arguments_replace_a_partial_file_card_in_the_same_lifecycle() {
    for field in ["path", "file_path", "filePath"] {
        let mut input = json!({"content":null});
        input[field] = json!("proc://collector/kill");
        let completed = json!({"type":"tool_call","callId":"process","name":"write",
            "status":"completed","error":null,"detail":{"type":"unknown",
            "input":input,"output":"Stopped"}});
        let source = rows(&json!({"rows":[
            {"seq":1,"turnId":"turn","timestamp":"2026-11-03T00:00:00Z",
                "item":{"type":"tool_call","callId":"process","name":"write",
                "status":"running","error":null,"detail":{"type":"write","filePath":"proc"}}},
            {"seq":2,"turnId":"turn","timestamp":"2026-11-03T00:00:01Z","item":completed}
        ]}));
        let projected = project(&source);
        assert_eq!(projected.len(), 1);
        assert_eq!(projected[0].item, completed);
        assert_eq!(
            projected[0].source_seq_ranges,
            [Range {
                start_seq: 1,
                end_seq: 2
            }]
        );
        assert_eq!(source[0].entry.item["detail"]["type"], "write");
    }
}

#[test]
fn legacy_tool_details_match_the_strict_protocol_fixtures() {
    let cases: Vec<Value> = serde_json::from_str(include_str!(
        "../../tests/fixtures/legacy_tool_details.json"
    ))
    .unwrap();
    for case in cases {
        assert_eq!(
            normalize_item(case["item"].clone()),
            case["expected"],
            "{}",
            case["name"]
        );
    }
}

#[test]
fn legacy_null_write_is_normalized_in_source_and_cached_views_only() {
    for detail in [
        json!({"type":"write","filePath":"file.rs","content":null}),
        json!({"type":"write","filePath":"proc://collector/kill","content":null}),
        json!({"type":"shell","command":"pwd","output":null,"cwd":null}),
    ] {
        let source = rows(&json!({"rows":[{"seq":319,"turnId":"turn",
            "timestamp":"2026-11-03T00:00:00Z","item":{"type":"tool_call",
            "callId":"call","name":"write","status":"completed","detail":detail}}]}));
        let raw = source[0].entry.item.clone();
        let projected = Entry::from(&source[0]);
        let mut cached = serde_json::to_value(&projected).unwrap();
        cached["item"] = raw.clone();
        let decoded: Entry = serde_json::from_value(cached).unwrap();
        assert_eq!(decoded, projected);
        assert_eq!(source[0].entry.item, raw);
        assert_eq!(projected.seq_start, 319);
        assert_eq!(projected.seq_end, 319);
        assert_eq!(
            projected.source_seq_ranges,
            [Range {
                start_seq: 319,
                end_seq: 319
            }]
        );
        if detail["filePath"] == "proc://collector/kill" {
            assert_eq!(
                projected.item["detail"],
                json!({"type":"unknown","input":detail,"output":null})
            );
        } else {
            assert!(projected.item["detail"].get("content").is_none());
            assert!(projected.item["detail"].get("output").is_none());
            assert!(projected.item["detail"].get("cwd").is_none());
        }
    }
}

#[test]
fn history_compatibility_preserves_strings_and_does_not_coerce_invalid_values() {
    for content in [json!(""), json!("text"), json!({"invalid":true})] {
        let item = json!({"type":"tool_call","detail":{"type":"write","filePath":"file.rs","content":content}});
        assert_eq!(normalize_item(item.clone()), item);
    }
    let unrelated = json!({"type":"plugin","detail":{"type":"write","content":null}});
    assert_eq!(normalize_item(unrelated.clone()), unrelated);
}

#[test]
fn shell_compatibility_preserves_valid_output_errors_and_unknown_tool_payloads() {
    for item in [
        json!({"type":"tool_call","status":"completed","error":null,
            "detail":{"type":"shell","command":"true","cwd":"/workspace","output":""}}),
        json!({"type":"tool_call","status":"failed","error":{"message":"denied"},
            "detail":{"type":"unknown","input":null,"output":null}}),
        json!({"type":"assistant_message","text":"unchanged"}),
    ] {
        assert_eq!(normalize_item(item.clone()), item);
    }
}

#[test]
fn assistant_messages_keep_distinct_messages_and_merge_only_their_fragments() {
    let source = rows(&json!({"rows":[
        {"seq":1,"turnId":"turn","timestamp":"2026-11-03T00:00:00Z","item":
            {"type":"assistant_message","messageId":"first","text":"hello"}},
        {"seq":2,"turnId":"turn","timestamp":"2026-11-03T00:00:01Z","item":
            {"type":"assistant_message","messageId":"first","text":" world"}},
        {"seq":3,"turnId":"turn","timestamp":"2026-11-03T00:00:02Z","item":
            {"type":"tool_call","callId":"call","status":"completed","detail":{"type":"shell"}}},
        {"seq":4,"turnId":"turn","timestamp":"2026-11-03T00:00:03Z","item":
            {"type":"assistant_message","messageId":"first","text":"!"}},
        {"seq":5,"turnId":"turn","timestamp":"2026-11-03T00:00:04Z","item":
            {"type":"assistant_message","messageId":"second","text":"next"}},
        {"seq":6,"turnId":"turn","timestamp":"2026-11-03T00:00:05Z","item":
            {"type":"assistant_message","messageId":"second","text":" message"}},
        {"seq":7,"turnId":"turn","timestamp":"2026-11-03T00:00:06Z","item":
            {"type":"assistant_message","messageId":"first","text":" again"}}
    ]}));

    assert_eq!(
        assistant_messages(&source, 0),
        vec![
            ("first".to_owned(), "hello world! again".to_owned()),
            ("second".to_owned(), "next message".to_owned()),
        ]
    );
    assert_eq!(
        assistant_messages(&source, 4),
        vec![
            ("second".to_owned(), "next message".to_owned()),
            ("first".to_owned(), " again".to_owned()),
        ]
    );
}

fn rows(input: &Value) -> Vec<Row> {
    input["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| Row {
            seq: value["seq"].as_u64().unwrap(),
            provider: "codex".to_owned(),
            entry: NativeItem {
                key: value["seq"].to_string(),
                turn_id: value["turnId"].as_str().map(str::to_owned),
                timestamp: value["timestamp"].as_str().unwrap().to_owned(),
                item: value["item"].clone(),
            },
        })
        .collect()
}

fn cases() -> Vec<Value> {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../tests/fixtures/paseo-timeline-projection.json"
    ))
    .unwrap();
    assert_eq!(
        fixture["source"]["revision"],
        "30178c4f58b67f8472901356e1484022bd835de0"
    );
    fixture["cases"].as_array().unwrap().clone()
}

fn strip_provider(entries: &mut Value) {
    for entry in entries.as_array_mut().unwrap() {
        entry.as_object_mut().unwrap().remove("provider");
    }
}

#[test]
fn projection_matches_all_recorded_paseo_cases() {
    let mut count = 0;
    for case in cases()
        .into_iter()
        .filter(|case| case["operation"] == "projectTimelineRows")
    {
        let rows = rows(&case["input"]);
        let entries = if case["input"]["mode"] == "canonical" {
            rows.iter().map(Entry::from).collect()
        } else {
            project(&rows)
        };
        let mut actual = serde_json::to_value(entries).unwrap();
        strip_provider(&mut actual);
        assert_eq!(actual, case["expected"], "{}", case["name"]);
        count += 1;
    }
    assert_eq!(count, 7);
}

#[test]
fn pagination_matches_all_recorded_paseo_cases() {
    let mut count = 0;
    for case in cases()
        .into_iter()
        .filter(|case| case["operation"] == "selectProjectedTimelinePage")
    {
        let input = &case["input"];
        let direction: Direction = serde_json::from_value(input["direction"].clone()).unwrap();
        let page = select(
            &rows(input),
            direction,
            input["cursorSeq"].as_u64(),
            usize::try_from(input["limit"].as_u64().unwrap_or(0)).unwrap(),
        );
        let mut actual = serde_json::to_value(page).unwrap();
        strip_provider(&mut actual["entries"]);
        assert_eq!(actual, case["expected"], "{}", case["name"]);
        count += 1;
    }
    assert_eq!(count, 11);
}

#[test]
fn ait_inputs_display_their_message_text_and_origin() {
    let scheduled = input_envelope::schedule("s1", "r1", None, "Run </b> report");
    let source = rows(&json!({"rows":[
        {"seq":1,"turnId":"turn","timestamp":"2026-11-13T00:00:00Z",
            "item":{"type":"user_message","text":scheduled,"messageId":"m1"}},
        {"seq":2,"turnId":"turn","timestamp":"2026-11-13T00:00:01Z",
            "item":{"type":"user_message","text":"<ait-input kind=\"schedule\"> quoted"}}
    ]}));

    let projected = project(&source);

    assert_eq!(
        projected[0].item,
        json!({"type":"user_message","text":"Run </b> report","messageId":"m1",
            "origin":{"kind":"schedule","scheduleId":"s1","runId":"r1"}})
    );
    assert_eq!(projected[1].item, source[1].entry.item);
    assert_eq!(
        ait_input(&json!({"type":"assistant_message","text":scheduled})),
        None
    );
}

#[test]
fn newer_origins_are_hidden_from_clients_that_do_not_know_them() {
    let mut page = json!({"entries":[
        {"item":{"type":"user_message","text":"Review","origin":{"kind":"ticket_pull",
            "ticketId":"t","pull":12}}},
        {"item":{"type":"user_message","text":"Answer","origin":{"kind":"ticket_answer",
            "ticketId":"t"}}},
        {"item":{"type":"user_message","text":"Nightly","origin":{"kind":"schedule",
            "scheduleId":"s","runId":"r"}}},
        {"item":{"type":"assistant_message","text":"Done"}},
        {"item":{"type":"user_message","text":"Finished","origin":{"kind":"agent_notice"}}}
    ]});

    hide_newer_origins(&mut page);

    let origins: Vec<_> = page["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["item"].get("origin").cloned())
        .collect();
    assert_eq!(
        origins,
        [
            None,
            None,
            Some(json!({"kind":"schedule","scheduleId":"s","runId":"r"})),
            None,
            None
        ]
    );
    assert_eq!(page["entries"][0]["item"]["text"], "Review");
}

/// Rows of one turn at successive positions from 1, one per item.
fn turn(items: &[Value]) -> Vec<Row> {
    let source: Vec<Value> = items
        .iter()
        .zip(1_u64..)
        .map(|(item, seq)| {
            json!({"seq":seq,"turnId":"turn","timestamp":"2026-12-16T00:00:00Z","item":item})
        })
        .collect();
    rows(&json!({"rows":source}))
}

fn fragment(message: &str, text: &str) -> Value {
    json!({"type":"assistant_message","messageId":message,"text":text})
}

/// The projected items of `rows`, each with its source coverage as `(start, end)` pairs.
fn projected(rows: &[Row]) -> Vec<(Value, Vec<(u64, u64)>)> {
    project(rows)
        .into_iter()
        .map(|entry| {
            let coverage = entry
                .source_seq_ranges
                .iter()
                .map(|range| (range.start_seq, range.end_seq))
                .collect();
            (entry.item, coverage)
        })
        .collect()
}

#[test]
fn a_reply_stays_whole_across_rows_recorded_while_it_streams() {
    let plugin = json!({"type":"plugin","pluginId":"demo","id":"notice","kind":"notice","version":1,"data":{}});
    let interruptions = [
        plugin.clone(),
        json!({"type":"notification","level":"info","message":"switched session"}),
    ];
    for interruption in &interruptions {
        let source = turn(&[
            fragment("reply", "First half"),
            interruption.clone(),
            fragment("reply", " and second half"),
            fragment("reply", "."),
        ]);

        assert_eq!(
            projected(&source),
            [
                (
                    fragment("reply", "First half and second half."),
                    vec![(1, 1), (3, 4)]
                ),
                (interruption.clone(), vec![(2, 2)]),
            ],
            "{interruption}"
        );
    }
    // A record updated in place while the reply streams collapses into its first row.
    let source = turn(&[
        plugin.clone(),
        fragment("reply", "First"),
        plugin.clone(),
        fragment("reply", " second"),
    ]);
    assert_eq!(
        projected(&source),
        [
            (plugin, vec![(1, 1), (3, 3)]),
            (fragment("reply", "First second"), vec![(2, 2), (4, 4)]),
        ]
    );
}

#[test]
fn only_fragments_of_one_message_join_across_an_interruption() {
    let notice = json!({"type":"notification","level":"info","message":"notice"});
    let unrelated = [
        // Another message, and a fragment that names none.
        fragment("other", " second"),
        json!({"type":"assistant_message","text":" second"}),
    ];
    for second in unrelated {
        let source = turn(&[fragment("reply", "First"), notice.clone(), second.clone()]);
        assert_eq!(project(&source).len(), 3, "{second}");
    }
    // Provider output between the fragments keeps the provider's order, and so does input.
    for between in [
        json!({"type":"user_message","text":"also check the tests","messageId":"steer"}),
        json!({"type":"reasoning","text":"thinking"}),
        json!({"type":"tool_call","callId":"call","status":"running"}),
        json!({"type":"error","message":"failed"}),
    ] {
        let source = turn(&[
            fragment("reply", "First"),
            between.clone(),
            fragment("reply", " second"),
        ]);
        assert_eq!(project(&source).len(), 3, "{between}");
    }
    // The same message identity in another turn is another reply.
    let mut source = turn(&[
        fragment("reply", "First"),
        notice.clone(),
        fragment("reply", " second"),
    ]);
    source[2].entry.turn_id = Some("next".to_owned());
    assert_eq!(project(&source).len(), 3);
}

#[test]
fn a_reply_continues_across_a_bounded_run_of_interruptions() {
    let notice = json!({"type":"notification","level":"info","message":"notice"});
    for (interruptions, groups) in [
        (MAX_INTERRUPTIONS, MAX_INTERRUPTIONS + 1),
        (MAX_INTERRUPTIONS + 1, MAX_INTERRUPTIONS + 3),
    ] {
        let mut items = vec![fragment("reply", "First")];
        items.extend(std::iter::repeat_n(notice.clone(), interruptions));
        items.push(fragment("reply", " second"));

        assert_eq!(project(&turn(&items)).len(), groups, "{interruptions}");
    }
}

#[test]
fn only_rows_that_interrupt_a_reply_may_lie_between_its_fragments() {
    let notice = json!({"type":"notification","level":"info","message":"notice"});
    let texts = |rows: &[Row]| -> Vec<Value> {
        projected(rows)
            .into_iter()
            .filter(|(item, _)| item["type"] == "assistant_message")
            .map(|(item, _)| item["text"].clone())
            .collect()
    };

    // A source row is missing between the fragments, alone or beside a notice.
    let mut gap = turn(&[
        fragment("reply", "First"),
        notice.clone(),
        fragment("reply", " second"),
    ]);
    gap.remove(1);
    assert_eq!(texts(&gap), ["First", " second"]);
    let mut beside = turn(&[
        fragment("reply", "First"),
        notice.clone(),
        notice,
        fragment("reply", " second"),
    ]);
    beside.remove(2);
    assert_eq!(texts(&beside), ["First", " second"]);
}

#[test]
fn a_fragment_without_identity_still_joins_the_reply_it_directly_follows() {
    let notice = json!({"type":"notification","level":"info","message":"notice"});
    let anonymous = json!({"type":"assistant_message","text":" third"});
    let joined = turn(&[
        fragment("reply", "First"),
        notice.clone(),
        fragment("reply", " second"),
        anonymous.clone(),
    ]);
    assert_eq!(
        projected(&joined)[0],
        (
            fragment("reply", "First second third"),
            vec![(1, 1), (3, 4)]
        )
    );

    // Not across the interruption itself: nothing says it is the same message.
    let apart = turn(&[fragment("reply", "First"), notice, anonymous]);
    assert_eq!(project(&apart).len(), 3);
}
