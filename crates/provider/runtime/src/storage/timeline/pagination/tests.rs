use super::*;
use serde_json::json;

fn page(key: &str, older: Option<&str>) -> HistoryPage {
    HistoryPage {
        entries: vec![NativeItem {
            key: key.to_owned(),
            turn_id: Some("t".into()),
            timestamp: "2026-12-15T00:00:00Z".into(),
            item: json!({"type":"user_message","text":key}),
        }],
        older: older.map(str::to_owned),
    }
}

fn seed(timeline: &Timeline) -> Checkpoint {
    let saved = timeline.checkpoint("agent").unwrap();
    timeline
        .cache_tail("agent", "codex", &saved, &page("tail", Some("older")))
        .unwrap();
    timeline.checkpoint("agent").unwrap()
}

#[test]
fn backfill_preserves_concurrent_appends_and_rejects_a_stale_continuation() {
    let timeline = Timeline::memory().unwrap();
    let saved = seed(&timeline);
    let live = timeline
        .append("agent", "codex", &page("live", None).entries)
        .unwrap();
    let older = page("older", Some("first"));
    timeline
        .cache_older("agent", "codex", &saved, &older)
        .unwrap();
    assert_eq!(
        timeline.cache_older("agent", "codex", &saved, &older),
        Err(ErrorCode::CatalogBusy)
    );
    let (epoch, rows) = timeline.read("agent").unwrap();
    assert_eq!(epoch, saved.epoch);
    assert_eq!(rows[0].entry.key, "older");
    assert_eq!(rows[1].seq, saved.first);
    assert_eq!(rows[2].seq, live.1[0]);
    assert_eq!(rows[2].entry.key, "live");
    let refreshed = timeline.checkpoint("agent").unwrap();
    timeline
        .cache_tail("agent", "codex", &refreshed, &page("tail", Some("older")))
        .unwrap();
    assert_eq!(
        timeline.checkpoint("agent").unwrap().older.as_deref(),
        Some("first")
    );
}

#[test]
fn an_oversized_row_rolls_back_the_page_and_the_same_cursor_can_retry() {
    let timeline = Timeline::memory().unwrap();
    let saved = seed(&timeline);
    let mut older = page("older", None);
    let mut invalid = page("large", None).entries.remove(0);
    invalid.item["text"] = json!("x".repeat(super::super::MAX_ENTRY_BYTES));
    older.entries.push(invalid);
    assert_eq!(
        timeline.cache_older("agent", "codex", &saved, &older),
        Err(ErrorCode::ResourceExhausted)
    );
    assert_eq!(timeline.size("agent").unwrap(), 1);
    assert!(timeline.checkpoint("agent").unwrap() == saved);
    older.entries.pop();
    timeline
        .cache_older("agent", "codex", &saved, &older)
        .unwrap();
    assert!(timeline.checkpoint("agent").unwrap().older.is_none());
    assert_eq!(timeline.size("agent").unwrap(), 2);
}

#[test]
fn a_replacement_invalidates_an_in_flight_native_window() {
    let timeline = Timeline::memory().unwrap();
    let saved = seed(&timeline);
    let epoch = timeline
        .reconcile("agent", "codex", &page("rewritten", None).entries)
        .unwrap();
    assert_ne!(epoch, saved.epoch);
    let late = page("older", None);
    assert_eq!(
        timeline.cache_older("agent", "codex", &saved, &late),
        Err(ErrorCode::CatalogBusy)
    );
    assert_eq!(
        timeline.cache_tail("agent", "codex", &saved, &late),
        Err(ErrorCode::CatalogBusy)
    );
    assert_eq!(timeline.read("agent").unwrap().1[0].entry.key, "rewritten");
    assert!(timeline.checkpoint("agent").unwrap().older.is_none());
}

#[test]
fn an_identical_annotation_on_two_pages_occupies_one_sequence() {
    let timeline = Timeline::memory().unwrap();
    let saved = seed(&timeline);
    let mut older = page("older", None);
    older.entries.extend(page("tail", None).entries);
    timeline
        .cache_older("agent", "codex", &saved, &older)
        .unwrap();
    let (_, rows) = timeline.prompt_rows("agent").unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].seq, saved.first - 1);
    assert_eq!(rows[1].seq, saved.first);
}

#[test]
fn turn_changes_stay_with_matching_turns_when_the_latest_window_is_replaced() {
    let timeline = Timeline::memory().unwrap();
    seed(&timeline);
    let snapshot = |turn: &str| NativeItem {
        key: format!("host:turn-changes:{turn}"),
        turn_id: Some(turn.into()),
        item: json!({"type":"plugin","kind":"turn-changes","data":{"files":[]}}),
        ..page("snapshot", None).entries.remove(0)
    };
    timeline
        .append("agent", "codex", &[snapshot("t"), snapshot("lost")])
        .unwrap();
    let saved = timeline.checkpoint("agent").unwrap();
    let mut replacement = page("rewritten", Some("older"));
    let mut latest = page("latest", None).entries.remove(0);
    latest.turn_id = Some("new".into());
    replacement.entries.push(latest);
    timeline
        .cache_tail("agent", "codex", &saved, &replacement)
        .unwrap();
    let (_, rows) = timeline.read("agent").unwrap();
    let keys: Vec<_> = rows.iter().map(|row| row.entry.key.as_str()).collect();
    assert_eq!(keys, ["rewritten", "host:turn-changes:t", "latest"]);
}
