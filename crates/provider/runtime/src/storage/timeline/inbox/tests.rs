use super::*;
use base64::Engine;

#[test]
fn claimed_foreground_input_keeps_completion_pending_until_admission_or_recovery() {
    let timeline = Timeline::memory().unwrap();
    let prompt = AgentPrompt::text("continue work");
    assert!(!timeline.has_pending_admission("agent").unwrap());
    timeline
        .reserve_input("agent", "first", &prompt, "interrupt")
        .unwrap();
    assert!(timeline.has_pending_admission("agent").unwrap());
    timeline.claim_input("agent", "first").unwrap();
    assert!(!timeline.has_queued_input("agent").unwrap());
    assert!(timeline.has_pending_admission("agent").unwrap());
    timeline
        .finish_input("agent", "first", Receipt::Accepted)
        .unwrap();
    assert!(!timeline.has_pending_admission("agent").unwrap());
    timeline
        .reserve_input("agent", "uncertain", &prompt, "interrupt")
        .unwrap();
    timeline.claim_input("agent", "uncertain").unwrap();
    timeline.recover_inputs().unwrap();
    assert!(!timeline.has_pending_admission("agent").unwrap());
    timeline.claim_answer("agent", "answer", &prompt).unwrap();
    assert!(!timeline.has_pending_admission("agent").unwrap());
}

#[test]
fn screenshot_input_survives_restart_and_retries_without_duplicate_delivery() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("timeline.sqlite3");
    let timeline = Timeline::open(&path).unwrap();
    let prompt = AgentPrompt {
        text: "Inspect this screenshot".to_owned(),
        images: vec![provider_core::protocol::prompt::PromptImage {
            data: base64::engine::general_purpose::STANDARD.encode(vec![0; 3_886_681]),
            mime_type: "image/png".to_owned(),
        }],
        client_message_id: Some("screenshot".to_owned()),
        ..AgentPrompt::default()
    };
    prompt.validate().unwrap();
    assert!(serde_json::to_vec(&prompt).unwrap().len() > 4 * 1024 * 1024);
    assert_eq!(
        timeline.reserve_input("agent", "screenshot", &prompt, "interrupt"),
        Ok(Receipt::New)
    );
    drop(timeline);

    let timeline = Timeline::open(&path).unwrap();
    timeline.recover_inputs().unwrap();
    assert_eq!(
        timeline.reserve_input("agent", "screenshot", &prompt, "interrupt"),
        Ok(Receipt::Accepted)
    );
    let queued = timeline.queued_inputs().unwrap();
    assert_eq!(queued.len(), 1);
    assert_eq!(queued[0].prompt, prompt);
    timeline.claim_input("agent", "screenshot").unwrap();
    timeline
        .finish_input("agent", "screenshot", Receipt::Accepted)
        .unwrap();
    assert!(!timeline.has_queued_input("agent").unwrap());
    assert_eq!(
        timeline.reserve_input("agent", "screenshot", &prompt, "interrupt"),
        Ok(Receipt::Accepted)
    );
}

#[test]
fn maximum_valid_input_fits_and_queue_byte_budgets_are_released_after_delivery() {
    let timeline = Timeline::memory().unwrap();
    let mut prompt = AgentPrompt {
        text: "Inspect".to_owned(),
        images: vec![
            provider_core::protocol::prompt::PromptImage {
                data: "AAAA".repeat(8 * 1024 * 1024),
                mime_type: "image/png".to_owned(),
            },
            provider_core::protocol::prompt::PromptImage {
                data: "AAAA".repeat(7 * 1024 * 1024),
                mime_type: "image/png".to_owned(),
            },
        ],
        output_schema: Some(serde_json::json!({"padding":""})),
        ..AgentPrompt::default()
    };
    let encoded_size = serde_json::to_vec(&prompt).unwrap().len();
    prompt.output_schema = Some(serde_json::json!({
        "padding":"x".repeat(MAX_PROMPT_BYTES - encoded_size)
    }));
    assert_eq!(serde_json::to_vec(&prompt).unwrap().len(), MAX_PROMPT_BYTES);
    prompt.validate().unwrap();
    assert_eq!(
        timeline.reserve_input("one", "large", &prompt, "interrupt"),
        Ok(Receipt::New)
    );
    // Reuse the admitted payload to fill the global budget without repeatedly
    // decoding and serializing a maximum-size rich input during fixture setup.
    {
        let database = timeline.database.lock().unwrap();
        for agent in ["two", "three", "four"] {
            database
                .execute(
                    "INSERT INTO input_receipts(agent,message,fingerprint,prompt,state) \
                     SELECT ?,message,fingerprint,prompt,state FROM input_receipts WHERE agent='one'",
                    [agent],
                )
                .unwrap();
        }
    }
    // Duplicates do not consume capacity even when both byte budgets are full.
    assert_eq!(
        timeline.reserve_input("one", "large", &prompt, "interrupt"),
        Ok(Receipt::Accepted)
    );
    let small = AgentPrompt::text("next");
    for agent in ["one", "five"] {
        assert_eq!(
            timeline.reserve_input(agent, "small", &small, "interrupt"),
            Err(ErrorCode::ResourceExhausted)
        );
        assert_eq!(
            timeline.input_receipt(agent, "small", &small, "interrupt"),
            Ok(None)
        );
    }
    timeline.claim_input("one", "large").unwrap();
    timeline
        .finish_input("one", "large", Receipt::Accepted)
        .unwrap();
    for agent in ["one", "five"] {
        assert_eq!(
            timeline.reserve_input(agent, "small", &small, "interrupt"),
            Ok(Receipt::New)
        );
    }
}

#[test]
fn input_byte_budget_counts_utf8_bytes_in_existing_prompts() {
    let timeline = Timeline::memory().unwrap();
    let prompt = AgentPrompt::text("\u{754c}");
    let encoded = serde_json::to_string(&prompt).unwrap();
    // The next prompt exceeds the byte limit by one byte. SQLite's text length()
    // would undercount the multibyte body and incorrectly admit it.
    let small_size = encoded.len();
    let mut large = AgentPrompt {
        output_schema: Some(serde_json::json!({"padding":""})),
        ..AgentPrompt::text("\u{754c}")
    };
    let overhead = serde_json::to_vec(&large).unwrap().len();
    large.output_schema = Some(serde_json::json!({
        "padding":"x".repeat(MAX_PROMPT_BYTES - small_size - overhead + 1)
    }));
    timeline
        .reserve_input("agent", "large", &large, "interrupt")
        .unwrap();
    assert_eq!(
        timeline.reserve_input("agent", "small", &prompt, "interrupt"),
        Err(ErrorCode::ResourceExhausted)
    );
    timeline.cancel_inputs("agent").unwrap();
    assert_eq!(
        timeline.reserve_input("agent", "small", &prompt, "interrupt"),
        Ok(Receipt::New)
    );
}

#[test]
fn owner_queries_read_only_its_first_fifo_input_and_scheduler_reads_only_ids() {
    let timeline = Timeline::memory().unwrap();
    for (agent, message) in [("a", "one"), ("b", "other"), ("a", "two")] {
        timeline
            .reserve_input(agent, message, &AgentPrompt::text(message), "interrupt")
            .unwrap();
    }
    assert_eq!(timeline.queued_agents().unwrap(), vec!["a", "b"]);
    assert_eq!(
        timeline.queued_for_agent("a").unwrap().unwrap().message,
        "one"
    );
    timeline.claim_input("a", "one").unwrap();
    assert_eq!(
        timeline.queued_for_agent("a").unwrap().unwrap().message,
        "two"
    );
    // An unrelated corrupt body must not prevent owner b or the scheduler from reading.
    timeline
        .database
        .lock()
        .unwrap()
        .execute(
            "UPDATE input_receipts SET prompt='invalid-json' WHERE agent='a' AND message='two'",
            [],
        )
        .unwrap();
    assert_eq!(
        timeline.queued_for_agent("b").unwrap().unwrap().prompt.text,
        "other"
    );
    assert_eq!(timeline.queued_agents().unwrap(), vec!["a", "b"]);
    assert!(timeline.queued_for_agent("a").is_err());
    assert!(timeline.queued_for_agent("missing").unwrap().is_none());
}

#[test]
fn retries_match_payload_and_policy_and_claimed_inputs_never_replay_after_restart() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("timeline.sqlite3");
    let timeline = Timeline::open(&path).unwrap();
    let prompt = AgentPrompt::text("hello");
    assert_eq!(
        timeline.reserve_input("agent", "one", &prompt, "interrupt"),
        Ok(Receipt::New)
    );
    assert_eq!(
        timeline.reserve_input("agent", "one", &prompt, "interrupt"),
        Ok(Receipt::Accepted)
    );
    assert_eq!(
        timeline.reserve_input("agent", "one", &prompt, "steer"),
        Err(ErrorCode::IdempotencyConflict)
    );
    assert_eq!(
        timeline.reserve_input("agent", "one", &AgentPrompt::text("different"), "interrupt"),
        Err(ErrorCode::IdempotencyConflict)
    );
    timeline.claim_input("agent", "one").unwrap();
    assert_eq!(
        timeline.reserve_input("agent", "one", &prompt, "interrupt"),
        Ok(Receipt::Uncertain)
    );
    timeline
        .reserve_input("agent", "two", &prompt, "interrupt")
        .unwrap();
    drop(timeline);
    let timeline = Timeline::open(&path).unwrap();
    timeline.recover_inputs().unwrap();
    assert_eq!(
        timeline.reserve_input("agent", "one", &prompt, "interrupt"),
        Ok(Receipt::Uncertain)
    );
    let inputs = timeline.queued_inputs().unwrap();
    assert_eq!(inputs.len(), 1);
    assert_eq!(inputs[0].message, "two");
    assert!(timeline.claim_input("agent", "one").is_err());
    timeline.claim_input("agent", "two").unwrap();
    timeline
        .finish_input("agent", "two", Receipt::Accepted)
        .unwrap();
    assert_eq!(
        timeline.reserve_input("agent", "two", &prompt, "interrupt"),
        Ok(Receipt::Accepted)
    );
    assert!(!timeline.has_queued_input("agent").unwrap());
}

#[test]
fn rejection_fallback_is_explicit_and_cancellation_never_replays_inputs() {
    let timeline = Timeline::memory().unwrap();
    let prompt = AgentPrompt::text("hello");
    timeline
        .reserve_input("agent", "one", &prompt, "steer")
        .unwrap();
    assert!(timeline.requeue_input("agent", "one").is_err());
    timeline.claim_input("agent", "one").unwrap();
    timeline.requeue_input("agent", "one").unwrap();
    assert!(timeline.has_queued_input("agent").unwrap());
    timeline.cancel_inputs("agent").unwrap();
    assert!(!timeline.has_queued_input("agent").unwrap());
    assert_eq!(
        timeline.reserve_input("agent", "one", &prompt, "steer"),
        Ok(Receipt::Rejected)
    );
    assert!(
        timeline
            .finish_input("agent", "one", Receipt::Accepted)
            .is_err()
    );
    assert!(
        timeline
            .finish_input("agent", "missing", Receipt::New)
            .is_err()
    );
}

#[test]
fn bounded_fifo_preserves_distinct_agents_and_rejects_excess_before_admission() {
    let timeline = Timeline::memory().unwrap();
    let prompt = AgentPrompt::text("hello");
    for index in 0..32 {
        timeline
            .reserve_input("agent", &index.to_string(), &prompt, "interrupt")
            .unwrap();
    }
    assert_eq!(
        timeline.reserve_input("agent", "overflow", &prompt, "interrupt"),
        Err(ErrorCode::ResourceExhausted)
    );
    timeline
        .reserve_input("other", "0", &prompt, "interrupt")
        .unwrap();
    let inputs = timeline.queued_inputs().unwrap();
    assert_eq!(inputs.len(), 33);
    assert_eq!(inputs[31].message, "31");
    assert_eq!(inputs[32].agent, "other");
    timeline.cancel_inputs("agent").unwrap();
    assert_eq!(timeline.queued_inputs().unwrap().len(), 1);
}

#[test]
fn interrupted_creation_input_never_replays_but_claimed_is_uncertain() {
    let timeline = Timeline::memory().unwrap();
    let queued = "queued-client-id";
    let claimed = "claimed-client-id";
    let prompt = AgentPrompt::text("initial");
    timeline
        .reserve_creation_input("queued-agent", queued, &prompt)
        .unwrap();
    timeline
        .reserve_creation_input("claimed-agent", claimed, &prompt)
        .unwrap();
    timeline.claim_input("claimed-agent", claimed).unwrap();
    timeline
        .reserve_input("normal-agent", "normal", &prompt, "interrupt")
        .unwrap();
    timeline.recover_inputs().unwrap();
    assert_eq!(
        timeline
            .input_delivery_state("queued-agent", queued)
            .unwrap()
            .as_deref(),
        Some("cancelled")
    );
    assert_eq!(
        timeline
            .input_delivery_state("claimed-agent", claimed)
            .unwrap()
            .as_deref(),
        Some("uncertain")
    );
    assert_eq!(
        timeline
            .input_delivery_state("normal-agent", "normal")
            .unwrap()
            .as_deref(),
        Some("queued")
    );
}

#[test]
fn creation_and_later_message_share_client_id_receipt_while_queued_and_accepted() {
    let timeline = Timeline::memory().unwrap();
    let prompt = AgentPrompt {
        client_message_id: Some("client-1".into()),
        ..AgentPrompt::text("hello")
    };
    assert_eq!(
        timeline
            .reserve_creation_input("agent", "client-1", &prompt)
            .unwrap(),
        Receipt::New
    );
    assert_eq!(
        timeline
            .reserve_input("agent", "client-1", &prompt, "interrupt")
            .unwrap(),
        Receipt::Accepted
    );
    assert_eq!(timeline.queued_inputs().unwrap().len(), 1);
    timeline.claim_input("agent", "client-1").unwrap();
    timeline
        .finish_input("agent", "client-1", Receipt::Accepted)
        .unwrap();
    assert_eq!(
        timeline
            .reserve_input("agent", "client-1", &prompt, "interrupt")
            .unwrap(),
        Receipt::Accepted
    );
    assert!(timeline.queued_inputs().unwrap().is_empty());
}

#[test]
fn version_seven_queue_migrates_and_keeps_existing_inputs() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("timeline.sqlite");
    let timeline = Timeline::open(&path).unwrap();
    let prompt = AgentPrompt::text("hello");
    timeline
        .reserve_input("agent", "old", &prompt, "interrupt")
        .unwrap();
    drop(timeline);
    let database = Connection::open(&path).unwrap();
    database
        .execute_batch("ALTER TABLE input_receipts DROP COLUMN is_creation; PRAGMA user_version=7;")
        .unwrap();
    drop(database);
    let timeline = Timeline::open(&path).unwrap();
    timeline
        .reserve_creation_input("agent", "initial", &prompt)
        .unwrap();
    let queued = timeline.queued_inputs().unwrap();
    assert!(!queued[0].creation);
    assert!(queued[1].creation);
    assert!(
        !timeline
            .queued_for_agent("agent")
            .unwrap()
            .unwrap()
            .creation
    );
    timeline.recover_inputs().unwrap();
    assert_eq!(
        timeline
            .input_delivery_state("agent", "old")
            .unwrap()
            .as_deref(),
        Some("queued")
    );
    assert_eq!(
        timeline
            .input_delivery_state("agent", "initial")
            .unwrap()
            .as_deref(),
        Some("cancelled")
    );
}

#[test]
fn author_is_bound_to_an_agent_receipt_after_queue_cleanup() {
    let timeline = Timeline::memory().unwrap();
    let mut prompt = AgentPrompt::text("hello");
    prompt.author = Some(Box::new(model::share::MessageAuthor::Guest(
        model::share::GuestAuthor {
            grant: model::share::VisitorGrant {
                user_id: uuid::Uuid::max(),
                share_id: uuid::Uuid::nil(),
            },
            owner_id: Some(uuid::Uuid::new_v4()),
            group_id: Some(uuid::Uuid::new_v4()),
            device_id: Some(uuid::Uuid::new_v4()),
            device_kind: Some(model::share::ClientKind::Mobile),
            display_name: Some("Alice".into()),
            device_name: Some("Phone".into()),
            group_name: Some("Team".into()),
        },
    )));
    timeline
        .reserve_input("agent", "m", &prompt, "interrupt")
        .unwrap();
    timeline.claim_input("agent", "m").unwrap();
    timeline
        .finish_input("agent", "m", Receipt::Accepted)
        .unwrap();
    let database = timeline.database.lock().unwrap();
    let mut item =
        serde_json::json!({"type":"user_message","clientMessageId":"m","author":{"kind":"owner"}});
    attribute(&database, "agent", &mut item).unwrap();
    let mut expected = serde_json::json!(prompt.author);
    assert_eq!(
        expected.as_object_mut().unwrap().remove("deviceKind"),
        Some("mobile".into())
    );
    assert_eq!(item["author"], expected);
    assert_eq!(item["author"]["userId"], uuid::Uuid::max().to_string());
    assert_eq!(item["author"]["deviceName"], "Phone");
    assert_eq!(item["author"]["groupName"], "Team");
    attribute(&database, "other", &mut item).unwrap();
    assert!(item.get("author").is_none());
}

fn visiting_prompt(message: &str) -> AgentPrompt {
    let mut prompt = AgentPrompt::text("hello");
    prompt.author = Some(
        serde_json::from_value(serde_json::json!({
            "kind":"guest","userId":uuid::Uuid::new_v4(),"shareId":uuid::Uuid::new_v4()
        }))
        .unwrap(),
    );
    prompt.client_message_id = Some(message.to_owned());
    prompt
}

#[test]
fn historical_message_ids_cannot_be_claimed_by_a_new_guest_receipt() {
    let timeline = Timeline::memory().unwrap();
    let message = uuid::Uuid::new_v4().to_string();
    let prompt = visiting_prompt(&message);
    let row = super::super::NativeItem {
        key: "native:first".into(),
        turn_id: Some("turn".into()),
        timestamp: "2026-09-25T00:00:00Z".into(),
        item: serde_json::json!({"type":"user_message","messageId":message,"clientMessageId":message,"text":"hello"}),
    };
    let history = std::slice::from_ref(&row);
    let epoch = timeline.reconcile("a", "claude", history).unwrap();
    assert_eq!(
        timeline.reserve_input("a", &message, &prompt, "idle"),
        Err(ErrorCode::IdempotencyConflict)
    );
    assert_eq!(timeline.reconcile("a", "claude", history).unwrap(), epoch);
    assert!(
        timeline.read("a").unwrap().1[0]
            .entry
            .item
            .get("author")
            .is_none()
    );
    timeline.reconcile("a", "claude", &[]).unwrap();
    assert_eq!(
        timeline.claim_answer("a", &message, &prompt),
        Err(ErrorCode::IdempotencyConflict)
    );
    assert_eq!(
        timeline.reserve_input("b", &message, &prompt, "idle"),
        Ok(Receipt::New)
    );
}

#[test]
fn only_successful_admission_can_sign_a_native_message() {
    let timeline = Timeline::memory().unwrap();
    for (message, outcome) in [
        ("failed", Receipt::Rejected),
        ("unknown", Receipt::Uncertain),
        ("ok", Receipt::Accepted),
    ] {
        let prompt = visiting_prompt(message);
        timeline
            .reserve_input("a", message, &prompt, "idle")
            .unwrap();
        let attributed = || {
            let mut row = serde_json::json!({"type":"user_message","clientMessageId":message,"author":{"kind":"owner"}});
            attribute(&timeline.database.lock().unwrap(), "a", &mut row).unwrap();
            row.get("author").cloned()
        };
        assert_eq!(attributed(), None);
        timeline.claim_input("a", message).unwrap();
        assert_eq!(attributed(), None);
        timeline.finish_input("a", message, outcome).unwrap();
        assert_eq!(
            attributed(),
            (outcome == Receipt::Accepted).then(|| serde_json::json!(prompt.author))
        );
    }
}
