use super::*;
use serde_json::json;
use std::collections::BTreeSet;

mod paseo;

#[test]
fn realtime_snapshots_replace_partial_text_and_survive_reopen_and_reconcile() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("timeline.sqlite");
    let timeline = Timeline::open(&path).unwrap();
    let mut item = NativeItem {
        key: "native:voice:call:u".into(),
        turn_id: None,
        timestamp: "2026-10-25T00:00:00Z".into(),
        item: json!({"type":"voice","kind":"transcript","id":"u","sessionId":"call","role":"user","text":"hel","status":"streaming"}),
    };
    timeline.progress("agent", "codex", "one", &item).unwrap();
    item.item["text"] = json!("hello");
    timeline.progress("agent", "codex", "two", &item).unwrap();
    item.item["text"] = json!("Hello!");
    item.item["status"] = json!("completed");
    let (epoch, _) = timeline.append("agent", "codex", &[item.clone()]).unwrap();
    drop(timeline);
    let timeline = Timeline::open(&path).unwrap();
    let (_, rows) = timeline.read("agent").unwrap();
    let projected = crate::timeline_projection::project(&rows);
    assert_eq!(projected.len(), 1);
    assert_eq!(projected[0].item, item.item);
    assert_eq!(
        timeline.reconcile("agent", "codex", &[item]).unwrap(),
        epoch
    );
}

fn entry(text: &str) -> NativeItem {
    NativeItem {
        key: "native:t:a".into(),
        turn_id: Some("t".into()),
        timestamp: "2026-09-25T00:00:00Z".into(),
        item: json!({"type":"assistant_message","messageId":"a","text":text}),
    }
}

#[test]
fn durable_deltas_share_cursors_and_completion_publishes_only_suffix() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("timeline.sqlite");
    let timeline = Timeline::open(&path).unwrap();
    timeline
        .progress("agent", "codex", "one", &entry("Hello "))
        .unwrap();
    timeline
        .progress("agent", "codex", "one", &entry("Hello "))
        .unwrap();
    assert_eq!(
        timeline.progress("agent", "codex", "one", &entry("changed")),
        Err(ErrorCode::IdempotencyConflict)
    );
    timeline
        .progress("agent", "codex", "two", &entry("world"))
        .unwrap();
    let (epoch, seq) = timeline
        .append("agent", "codex", &[entry("Hello world!")])
        .unwrap();
    assert_eq!(seq, [3]);
    drop(timeline);
    let timeline = Timeline::open(&path).unwrap();
    let (_, rows) = timeline.read("agent").unwrap();
    assert_eq!(
        rows.iter()
            .map(|row| row.entry.item["text"].as_str().unwrap())
            .collect::<String>(),
        "Hello world!"
    );
    assert_eq!(
        rows.iter().map(|row| row.seq).collect::<Vec<_>>(),
        [1, 2, 3]
    );
    assert_eq!(
        timeline
            .append("agent", "codex", &[entry("Hello world!")])
            .unwrap()
            .1,
        [3]
    );
    assert_eq!(
        timeline
            .reconcile("agent", "codex", &[entry("Hello world!")])
            .unwrap(),
        epoch
    );
    assert_eq!(
        timeline.progress("agent", "codex", "late", &entry("late")),
        Err(ErrorCode::IdempotencyConflict)
    );
    let replacement = timeline
        .reconcile("agent", "codex", &[entry("corrected")])
        .unwrap();
    assert_ne!(replacement, epoch);
    let (_, rows) = timeline.read("agent").unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].entry.item["text"], "corrected");
    let database = timeline.database.lock().unwrap();
    assert_eq!(
        database
            .query_row("SELECT count(*) FROM retired_entries", [], |row| row
                .get::<_, u64>(0))
            .unwrap(),
        3
    );
}

#[test]
fn partial_recovery_and_native_divergence_do_not_silently_duplicate_text() {
    let timeline = Timeline::memory().unwrap();
    timeline
        .progress("a", "codex", "partial", &entry("old"))
        .unwrap();
    assert_eq!(
        timeline.append("a", "codex", &[entry("changed")]),
        Err(ErrorCode::IdempotencyConflict)
    );
    assert_eq!(timeline.read("a").unwrap().1.len(), 1);
    timeline
        .reconcile("a", "codex", &[entry("changed")])
        .unwrap();
    assert_eq!(
        timeline.read("a").unwrap().1[0].entry.item["text"],
        "changed"
    );
    // A native history that omits an interrupted partial item retires the provisional rows.
    timeline.reconcile("a", "codex", &[]).unwrap();
    assert_eq!(timeline.read("a").unwrap().1, [] as [Row; 0]);
    timeline
        .progress("a", "codex", "next", &entry("partial"))
        .unwrap();
    timeline
        .append("a", "codex", &[entry("partial recovered")])
        .unwrap();
    assert_eq!(
        timeline.read("a").unwrap().1[1].entry.item["text"],
        " recovered"
    );
}

#[test]
fn replay_inserts_the_native_prompt_before_already_observed_assistant_progress() {
    let timeline = Timeline::memory().unwrap();
    timeline
        .progress("a", "opencode", "partial", &entry("reply"))
        .unwrap();
    let before = timeline.read("a").unwrap().0;
    let user = NativeItem {
        key: "native:t:user".into(),
        item: json!({"type":"user_message","text":"prompt","messageId":"user"}),
        ..entry("")
    };
    let history = [user, entry("reply complete")];
    let after = timeline.reconcile("a", "opencode", &history).unwrap();
    assert_ne!(before, after);
    assert_eq!(
        timeline
            .read("a")
            .unwrap()
            .1
            .into_iter()
            .map(|row| row.entry)
            .collect::<Vec<_>>(),
        history
    );
    assert_eq!(
        timeline.reconcile("a", "opencode", &history).unwrap(),
        after
    );
}

#[test]
fn replacement_retains_submitted_input_and_first_live_output_timestamps() {
    let timeline = Timeline::memory().unwrap();
    let submitted = NativeItem {
        key: "native:t:submitted".into(),
        item: json!({"type":"user_message","text":"prompt","clientMessageId":"client"}),
        ..entry("")
    };
    timeline
        .append("a", "opencode", std::slice::from_ref(&submitted))
        .unwrap();
    timeline
        .progress("a", "opencode", "partial", &entry("reply"))
        .unwrap();
    let mut user = submitted.clone();
    user.key = "native:t:user".into();
    user.timestamp = "2026-09-26T00:00:00Z".into();
    let mut answer = entry("reply complete");
    answer.timestamp.clone_from(&user.timestamp);
    timeline
        .reconcile("a", "opencode", &[user, answer])
        .unwrap();
    let (_, rows) = timeline.read("a").unwrap();
    assert!(
        rows.iter()
            .all(|row| row.entry.timestamp == submitted.timestamp)
    );
    let mut refreshed = rows.iter().map(|row| row.entry.clone()).collect::<Vec<_>>();
    refreshed[1].item["text"] = json!("native correction");
    for entry in &mut refreshed {
        entry.timestamp = "2026-09-27T00:00:00Z".into();
    }
    timeline.reconcile("a", "opencode", &refreshed).unwrap();
    assert!(
        timeline
            .read("a")
            .unwrap()
            .1
            .iter()
            .all(|row| row.entry.timestamp == submitted.timestamp)
    );
}

#[test]
fn version_two_migration_preserves_data_and_progress_failure_is_atomic() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("timeline.sqlite");
    let timeline = Timeline::open(&path).unwrap();
    let (original, _) = timeline.append("a", "codex", &[entry("old")]).unwrap();
    timeline
        .database
        .lock()
        .unwrap()
        .execute_batch("DROP TABLE input_senders; DROP TABLE progress; DROP TABLE input_receipts; DROP TABLE provider_subagents; DROP TABLE projection_heads; DROP TABLE display_entries; DROP TABLE display_ranges; DROP TABLE display_sources; PRAGMA user_version=2;")
        .unwrap();
    drop(timeline);
    let timeline = Timeline::open(&path).unwrap();
    assert_eq!(timeline.read("a").unwrap().0, original);
    let (outbound, mut receiver) = model::outbound::Outbound::new();
    let observer =
        timeline
            .events()
            .subscribe("sub".to_owned(), BTreeSet::from(["b".to_owned()]), outbound);
    observer.activate().unwrap();
    timeline.database.lock().unwrap().execute_batch(
        "CREATE TRIGGER fail_progress BEFORE INSERT ON progress BEGIN SELECT RAISE(ABORT,'fixture'); END;"
    ).unwrap();
    assert_eq!(
        timeline.progress("b", "codex", "one", &entry("new")),
        Err(ErrorCode::AgentIo)
    );
    assert!(receiver.try_recv().is_err());
    assert_eq!(timeline.read("b").unwrap().1, [] as [Row; 0]);
    timeline
        .database
        .lock()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_progress")
        .unwrap();
    timeline
        .progress("b", "codex", "one", &entry("new"))
        .unwrap();
    assert!(receiver.try_recv().is_ok());
    timeline
        .progress("b", "codex", "one", &entry("new"))
        .unwrap();
    assert!(receiver.try_recv().is_err());
    assert_eq!(timeline.read("b").unwrap().1[0].seq, 1);
}

#[test]
fn invalid_progress_and_oversized_fragments_are_rejected() {
    let timeline = Timeline::memory().unwrap();
    let mut invalid = entry("bad");
    invalid.item["type"] = json!("user_message");
    assert_eq!(
        timeline.progress("a", "codex", "id", &invalid),
        Err(ErrorCode::InvalidMessage)
    );
    assert_eq!(
        timeline.progress("a", "codex", "", &entry("x")),
        Err(ErrorCode::InvalidMessage)
    );
    assert_eq!(
        timeline.progress("a", "codex", "large", &entry(&"x".repeat(MAX_ENTRY_BYTES))),
        Err(ErrorCode::ResourceExhausted)
    );
}

#[test]
fn text_less_deltas_and_completions_are_invalid_rather_than_storage_failures() {
    let timeline = Timeline::memory().unwrap();
    let mut textless = entry("unused");
    textless.item.as_object_mut().unwrap().remove("text");
    assert_eq!(
        timeline.progress("a", "codex", "one", &textless),
        Err(ErrorCode::InvalidMessage)
    );
    assert_eq!(
        timeline.append("a", "codex", std::slice::from_ref(&textless)),
        Err(ErrorCode::InvalidMessage)
    );
    timeline
        .progress("a", "codex", "one", &entry("Hello"))
        .unwrap();
    assert_eq!(timeline.read("a").unwrap().1.len(), 1);
}

#[test]
fn large_progress_and_accumulated_unicode_text_survive_completion() {
    let timeline = Timeline::memory().unwrap();
    let text = "界".repeat(100 * 1024);
    timeline
        .progress("a", "codex", "one", &entry(&text))
        .unwrap();
    timeline
        .progress("a", "codex", "two", &entry(&text))
        .unwrap();
    let complete = format!("{text}{text}!");
    timeline.append("a", "codex", &[entry(&complete)]).unwrap();
    let (_, rows) = timeline.read("a").unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[2].entry.item["text"], "!");
    assert_eq!(
        rows.iter()
            .map(|row| row.entry.item["text"].as_str().unwrap())
            .collect::<String>(),
        complete
    );
}

#[test]
fn progress_uses_the_serialized_768_kib_boundary_and_rejects_larger_accumulation() {
    let timeline = Timeline::memory().unwrap();
    let overhead = serde_json::to_vec(&entry("")).unwrap().len();
    let text = "x".repeat(MAX_ENTRY_BYTES - overhead);
    timeline
        .progress("a", "codex", "one", &entry(&text))
        .unwrap();
    assert_eq!(
        timeline.progress("b", "codex", "oversized", &entry(&format!("{text}x"))),
        Err(ErrorCode::ResourceExhausted)
    );
    timeline
        .progress("a", "codex", "two", &entry(&"x".repeat(overhead + 1)))
        .unwrap();
    assert!(matches!(
        timeline.read("a"),
        Err(ErrorCode::ResourceExhausted)
    ));
}
