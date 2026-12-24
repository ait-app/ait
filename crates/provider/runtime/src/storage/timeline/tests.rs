use super::*;
#[test]
fn first_user_text_reads_only_current_history_without_creating_a_generation() {
    let timeline = Timeline::memory().unwrap();
    assert_eq!(timeline.first_user_text("agent").unwrap(), None);
    let mut assistant = item("assistant", "Not a title");
    assistant.item["type"] = json!("assistant_message");
    let entries = [
        assistant,
        item("empty", "\n\t\0"),
        item("first", "Question"),
        item("second", "Later"),
    ];
    timeline.append("agent", "codex", &entries).unwrap();
    timeline
        .append("other", "codex", &[item("other", "Other agent")])
        .unwrap();
    assert_eq!(
        timeline.first_user_text("agent").unwrap().as_deref(),
        Some("Question")
    );
    timeline
        .reconcile("agent", "codex", &[item("replacement", "Replacement")])
        .unwrap();
    assert_eq!(
        timeline.first_user_text("agent").unwrap().as_deref(),
        Some("Replacement")
    );
}

fn item(key: &str, text: &str) -> NativeItem {
    NativeItem {
        key: key.to_owned(),
        turn_id: Some("turn".to_owned()),
        timestamp: "2026-09-25T00:00:00Z".to_owned(),
        item: json!({"type":"user_message","text":text}),
    }
}

#[test]
fn replay_uses_receipt_author_for_prefix_comparison_but_detects_changed_text() {
    let timeline = Timeline::memory().unwrap();
    let mut prompt = provider_core::protocol::prompt::AgentPrompt::text("hello");
    prompt.author = Some(Box::new(model::share::MessageAuthor::Owner));
    prompt.client_message_id = Some("m".into());
    timeline
        .claim_immediate("agent", "m", &prompt, "creation")
        .unwrap();
    timeline
        .finish_input("agent", "m", inbox::Receipt::Accepted)
        .unwrap();
    let mut row = item("one", "hello");
    row.item["clientMessageId"] = json!("m");
    let replay = |entry| timeline.reconcile("agent", "codex", &[entry]).unwrap();
    let epoch = replay(row.clone());
    assert_eq!(replay(row.clone()), epoch);
    row.item["author"] = json!({"kind":"agent","shortId":"spoofed"});
    assert_eq!(replay(row.clone()), epoch);
    assert_eq!(
        timeline.read("agent").unwrap().1[0].entry.item["author"]["kind"],
        "owner"
    );
    row.item["text"] = json!("rewritten");
    assert_ne!(replay(row), epoch);
}

#[test]
fn host_failure_notices_survive_append_rewrite_and_restart_at_their_turn_boundary() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("timeline.sqlite3");
    let timeline = Timeline::open(&path).unwrap();
    let first = item("one", "first");
    let mut failure = item("host:provider-failure:test", "");
    failure.item = json!({"type":"error","message":"Provider execution failed"});
    let mut next = item("two", "next");
    next.turn_id = Some("next-turn".to_owned());
    let (epoch, _) = timeline
        .append("agent", "claude", &[first.clone(), failure.clone()])
        .unwrap();
    assert_eq!(
        timeline
            .reconcile("agent", "claude", &[first.clone(), next.clone()])
            .unwrap(),
        epoch
    );
    let mut rewritten = first;
    rewritten.item["text"] = json!("rewritten");
    let changed = timeline
        .reconcile("agent", "claude", &[rewritten.clone(), next.clone()])
        .unwrap();
    assert_ne!(changed, epoch);
    let rows = timeline.read("agent").unwrap().1;
    assert_eq!(
        rows.iter()
            .map(|row| row.entry.key.as_str())
            .collect::<Vec<_>>(),
        ["one", "host:provider-failure:test", "two"]
    );
    assert_eq!(rows[1].entry, failure);
    drop(timeline);
    let timeline = Timeline::open(&path).unwrap();
    assert_eq!(
        timeline
            .reconcile("agent", "claude", &[rewritten, next])
            .unwrap(),
        changed
    );
    assert_eq!(timeline.read("agent").unwrap().1.len(), 3);
    assert_eq!(timeline.read("agent").unwrap().1[1].entry, failure);
}

#[test]
fn orphan_and_admission_failure_notices_are_retained_without_a_native_turn() {
    let timeline = Timeline::memory().unwrap();
    let mut failure = item("host:provider-failure:admission", "");
    failure.turn_id = None;
    failure.item = json!({"type":"error","message":"Provider unavailable"});
    timeline
        .append("agent", "opencode", &[item("one", "old"), failure.clone()])
        .unwrap();
    timeline
        .reconcile("agent", "opencode", &[item("new", "replacement")])
        .unwrap();
    assert_eq!(timeline.read("agent").unwrap().1[1].entry, failure);
    timeline.reconcile("agent", "opencode", &[]).unwrap();
    assert_eq!(timeline.read("agent").unwrap().1[0].entry, failure);
}

#[test]
fn committed_rows_and_epoch_survive_restart_and_replay_is_immutable() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("timeline.sqlite3");
    let timeline = Timeline::open(&path).unwrap();
    let (epoch, seq) = timeline
        .append(
            "agent",
            "codex",
            &[item("one", "hello"), item("two", "world")],
        )
        .unwrap();
    assert_eq!(seq, vec![1, 2]);
    let mut replay = item("one", "hello");
    replay.timestamp = "later".to_owned();
    assert_eq!(
        timeline.append("agent", "codex", &[replay]).unwrap(),
        (epoch.clone(), vec![1])
    );
    assert_eq!(
        timeline.append(
            "agent",
            "codex",
            &[item("three", "uncommitted"), item("one", "changed")]
        ),
        Err(ErrorCode::IdempotencyConflict)
    );
    drop(timeline);
    let timeline = Timeline::open(&path).unwrap();
    let (loaded, rows) = timeline.read("agent").unwrap();
    assert_eq!(loaded, epoch);
    assert_eq!(rows.len(), 2);
    assert_eq!((rows[0].seq, rows[1].seq), (1, 2));
    assert_eq!(timeline.read("other").unwrap().1, [] as [Row; 0]);
}

#[test]
fn live_events_show_ait_inputs_by_origin_while_rows_keep_the_sent_text() {
    let timeline = Timeline::memory().unwrap();
    let (outbound, mut receiver) = model::outbound::Outbound::new();
    let subscription = timeline.events().subscribe(
        "sub".to_owned(),
        std::collections::BTreeSet::from(["agent".to_owned()]),
        outbound,
    );
    subscription.activate().unwrap();
    let sent = domain::input_envelope::bot_wake("- agent_finished at t: done");

    timeline
        .append("agent", "codex", &[item("wake", &sent)])
        .unwrap();

    let frame = receiver.try_recv().unwrap();
    let model::outbound::Frame::Text(text) = &frame.message else {
        panic!("JSON event");
    };
    let event: serde_json::Value = serde_json::from_str(text).unwrap();
    assert_eq!(
        event["params"]["event"]["item"],
        json!({"type":"user_message","text":"- agent_finished at t: done",
            "origin":{"kind":"bot_wake"}})
    );
    assert_eq!(
        timeline.read("agent").unwrap().1[0].entry.item["text"],
        sent
    );
}

#[test]
fn storage_errors_and_oversized_items_do_not_publish_uncommitted_rows() {
    let timeline = Timeline::memory().unwrap();
    let (outbound, mut receiver) = model::outbound::Outbound::new();
    let subscription = timeline.events().subscribe(
        "sub".to_owned(),
        std::collections::BTreeSet::from(["agent".to_owned()]),
        outbound,
    );
    subscription.activate().unwrap();
    assert_eq!(
        timeline.append(
            "agent",
            "codex",
            &[item("large", &"x".repeat(MAX_ENTRY_BYTES))]
        ),
        Err(ErrorCode::ResourceExhausted)
    );
    assert!(receiver.try_recv().is_err());
    timeline
        .append("agent", "codex", &[item("one", "ok")])
        .unwrap();
    assert!(receiver.try_recv().is_ok());
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("bad");
    std::fs::write(&path, b"invalid").unwrap();
    assert!(Timeline::open(&path).is_err());
    let future = root.path().join("future");
    Connection::open(&future)
        .unwrap()
        .execute_batch("PRAGMA user_version=99")
        .unwrap();
    assert!(matches!(
        Timeline::open(&future),
        Err(ErrorCode::UnsupportedFormat)
    ));
}

#[test]
fn foreign_sqlite_and_linked_files_are_not_mutated() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("foreign");
    let connection = Connection::open(&path).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE foreign_data(value TEXT); INSERT INTO foreign_data VALUES('keep');",
        )
        .unwrap();
    drop(connection);
    assert!(matches!(
        Timeline::open(&path),
        Err(ErrorCode::UnsupportedFormat)
    ));
    let connection = Connection::open(&path).unwrap();
    assert_eq!(
        connection
            .query_row("SELECT value FROM foreign_data", [], |row| row
                .get::<_, String>(0))
            .unwrap(),
        "keep"
    );
    #[cfg(unix)]
    {
        let link = root.path().join("linked");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(Timeline::open(&link).is_err());
        let clean = root.path().join("clean");
        std::os::unix::fs::symlink(&path, root.path().join("clean-wal")).unwrap();
        assert!(Timeline::open(&clean).is_err());
    }
}

#[test]
fn refresh_preserves_prefix_cursors_and_retires_rewritten_history_atomically() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("timeline.sqlite3");
    let timeline = Timeline::open(&path).unwrap();
    let first = item("one", "first");
    let second = item("two", "second");
    let epoch = timeline
        .reconcile("agent", "codex", std::slice::from_ref(&first))
        .unwrap();
    let mut plugin = item("plugin:card", "");
    plugin.item = json!({"type":"plugin","data":{"keep":true}});
    timeline.append("agent", "codex", &[plugin]).unwrap();
    assert_eq!(
        timeline
            .reconcile("agent", "codex", &[first, second])
            .unwrap(),
        epoch
    );
    let (outbound, mut receiver) = model::outbound::Outbound::new();
    let observer = timeline.events().subscribe(
        "sub".to_owned(),
        std::collections::BTreeSet::from(["agent".to_owned()]),
        outbound,
    );
    observer.activate().unwrap();
    assert_eq!(
        timeline.reconcile(
            "agent",
            "codex",
            &[item("large", &"x".repeat(MAX_ENTRY_BYTES))]
        ),
        Err(ErrorCode::ResourceExhausted)
    );
    assert_eq!(timeline.read("agent").unwrap().0, epoch);
    assert!(receiver.try_recv().is_err());
    let replacement = timeline
        .reconcile("agent", "codex", &[item("one", "rewritten")])
        .unwrap();
    assert_ne!(replacement, epoch);
    assert!(receiver.try_recv().is_ok());
    let (_, rows) = timeline.read("agent").unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].entry.item["text"], "rewritten");
    assert_eq!(rows[1].entry.item["data"]["keep"], true);
    let count: usize = timeline
        .database
        .lock()
        .unwrap()
        .query_row(
            "SELECT count(*) FROM retired_entries WHERE epoch=?",
            [epoch],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 3);
    drop(timeline);
    let timeline = Timeline::open(&path).unwrap();
    assert_eq!(timeline.read("agent").unwrap().0, replacement);
    let empty = timeline.reconcile("agent", "codex", &[]).unwrap();
    assert_ne!(empty, replacement);
    assert_eq!(timeline.read("agent").unwrap().1.len(), 1);
    assert_eq!(timeline.reconcile("agent", "codex", &[]).unwrap(), empty);
}

#[test]
fn serialized_entry_at_768_kib_is_persisted_and_one_byte_more_is_rejected() {
    let timeline = Timeline::memory().unwrap();
    let mut maximum = item("maximum", "");
    let overhead = serde_json::to_vec(&maximum).unwrap().len();
    maximum.item["text"] = json!("x".repeat(MAX_ENTRY_BYTES - overhead));
    assert_eq!(serde_json::to_vec(&maximum).unwrap().len(), 768 * 1024);
    timeline
        .append("agent", "codex", std::slice::from_ref(&maximum))
        .unwrap();
    assert_eq!(timeline.read("agent").unwrap().1[0].entry, maximum);

    assert_eq!(
        timeline.append(
            "other",
            "codex",
            &[item("maximum", &"x".repeat(MAX_ENTRY_BYTES - overhead + 1))]
        ),
        Err(ErrorCode::ResourceExhausted)
    );
    assert_eq!(timeline.read("other").unwrap().1, [] as [Row; 0]);
}

#[test]
fn version_one_migration_keeps_existing_rows_and_epoch() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("timeline.sqlite3");
    let database = Connection::open(&path).unwrap();
    database.execute_batch("CREATE TABLE timelines(agent TEXT PRIMARY KEY, epoch TEXT NOT NULL);
        CREATE TABLE entries(agent TEXT NOT NULL, seq INTEGER NOT NULL, identity TEXT NOT NULL,
        provider TEXT NOT NULL, entry TEXT NOT NULL, PRIMARY KEY(agent,seq), UNIQUE(agent,identity));
        INSERT INTO timelines VALUES('agent','original'); PRAGMA user_version=1;
        PRAGMA application_id=1096045644;").unwrap();
    database
        .execute(
            "INSERT INTO entries VALUES('agent',1,'one','codex',?)",
            [serde_json::to_string(&item("one", "original")).unwrap()],
        )
        .unwrap();
    drop(database);
    let migrated = Timeline::open(&path).unwrap();
    let (epoch, rows) = migrated.read("agent").unwrap();
    assert_eq!(epoch, "original");
    assert_eq!(rows[0].entry.item["text"], "original");
    assert_ne!(migrated.reconcile("agent", "codex", &[]).unwrap(), epoch);
}

#[test]
fn forget_removes_every_row_of_one_agent_and_keeps_other_agents() {
    let timeline = Timeline::memory().unwrap();
    let prompt = provider_core::protocol::prompt::AgentPrompt::text("hello");
    for agent in ["agent", "other"] {
        timeline
            .append(agent, "codex", &[item("one", "first")])
            .unwrap();
        timeline
            .reserve_input(agent, "message", &prompt, "queue")
            .unwrap();
    }
    let epoch = timeline
        .reconcile("agent", "codex", &[item("two", "rewritten")])
        .unwrap();

    timeline.forget("agent").unwrap();

    assert!(!timeline.has_entries("agent").unwrap());
    assert_eq!(
        timeline
            .input_receipt("agent", "message", &prompt, "queue")
            .unwrap(),
        None
    );
    assert_ne!(timeline.generation("agent").unwrap(), epoch);
    let retired: u64 = timeline
        .database
        .lock()
        .unwrap()
        .query_row(
            "SELECT count(*) FROM retired_entries WHERE agent='agent'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(retired, 0);
    assert!(timeline.has_entries("other").unwrap());
    assert!(
        timeline
            .input_receipt("other", "message", &prompt, "queue")
            .unwrap()
            .is_some()
    );
}

#[test]
fn retraction_withdraws_streamed_and_completed_rows_in_a_new_generation() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("timeline.sqlite3");
    let timeline = Timeline::open(&path).unwrap();
    let reply = |key: &str, text: &str| {
        let mut entry = item(key, text);
        entry.item = json!({"type":"assistant_message","messageId":key,"text":text});
        entry
    };
    timeline
        .append("agent", "claude", &[item("question", "Question")])
        .unwrap();
    timeline
        .progress(
            "agent",
            "claude",
            "draft",
            &reply("native:discarded", "Fabri"),
        )
        .unwrap();
    timeline
        .append(
            "agent",
            "claude",
            &[reply("native:discarded", "Fabricated")],
        )
        .unwrap();
    let (epoch, _) = timeline
        .append("agent", "claude", &[reply("native:retry", "Retried")])
        .unwrap();
    timeline
        .progress("agent", "claude", "cut", &reply("native:partial", "Cut"))
        .unwrap();
    let (outbound, mut receiver) = model::outbound::Outbound::new();
    let observer = timeline.events().subscribe(
        "sub".to_owned(),
        std::collections::BTreeSet::from(["agent".to_owned()]),
        outbound,
    );
    observer.activate().unwrap();

    timeline
        .retract("agent", &["native:unknown".to_owned()])
        .unwrap();
    assert_eq!(timeline.read("agent").unwrap().0, epoch);
    assert!(receiver.try_recv().is_err());
    let keys = ["native:discarded", "native:partial", "native:unknown"].map(str::to_owned);
    timeline.retract("agent", &keys).unwrap();

    let frame = receiver.try_recv().expect("replacement event");
    let model::outbound::Frame::Text(text) = &frame.message else {
        panic!("JSON event");
    };
    let value: serde_json::Value = serde_json::from_str(text).unwrap();
    assert_eq!(value["method"], "agent.timeline.replacement");
    drop(timeline);
    let timeline = Timeline::open(&path).unwrap();
    let (replacement, rows) = timeline.read("agent").unwrap();
    assert_ne!(replacement, epoch);
    assert_eq!(value["params"]["epoch"], replacement.as_str());
    assert_eq!(
        rows.iter()
            .map(|row| (row.seq, row.entry.key.as_str()))
            .collect::<Vec<_>>(),
        [(1, "question"), (4, "native:retry")]
    );
    let retired: usize = timeline
        .database
        .lock()
        .unwrap()
        .query_row(
            "SELECT count(*) FROM retired_entries WHERE epoch=?",
            [&epoch],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(retired, 5);
    let projected = crate::timeline_projection::project(&rows);
    assert_eq!(projected.len(), 2);
}

#[test]
fn turn_changes_follow_their_native_turn_across_history_replacement() {
    let timeline = Timeline::memory().unwrap();
    let mut snapshot = item("host:turn-changes:1", "");
    snapshot.item = json!({"type":"plugin","kind":"turn-changes","data":{"files":[]}});
    let mut second = item("second", "next");
    second.turn_id = Some("other".to_owned());
    timeline
        .append(
            "a",
            "codex",
            &[item("first", "old"), snapshot.clone(), second.clone()],
        )
        .unwrap();
    timeline
        .reconcile("a", "codex", &[item("first", "new"), second.clone()])
        .unwrap();
    let (_, rows) = timeline.read("a").unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[1].entry, snapshot);
    timeline.reconcile("a", "codex", &[second]).unwrap();
    assert_eq!(timeline.read("a").unwrap().1.len(), 1);
}

#[test]
fn pull_request_notification_survives_replay_without_duplication() {
    let timeline = Timeline::memory().unwrap();
    for _ in 0..2 {
        timeline
            .notify_pull_request(
                "agent",
                "codex",
                "head",
                "2026-02-01T01:00:00Z",
                "CI failed",
            )
            .unwrap();
    }
    let (_, rows) = timeline.read("agent").unwrap();
    assert_eq!(rows.len(), 1);
    let entries = retain_host_entries(Vec::new(), &rows);
    assert_eq!(entries[0].item["message"], "CI failed");
}
