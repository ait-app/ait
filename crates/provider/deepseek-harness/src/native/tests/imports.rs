use domain::agent_runtime::AgentPersistenceHandle;
use serde_json::{Value, json};

use super::fixture::Fixture;
use provider_core::ports::{
    agent_session::{AgentClient, AgentResumePurpose, AgentSessionSpec},
    native_history::ListOptions,
};

fn handle() -> AgentPersistenceHandle {
    AgentPersistenceHandle {
        provider: "deepseek-harness".into(),
        session_id: "session".into(),
        native_handle: None,
        metadata: None,
    }
}

fn records() -> Vec<Value> {
    [
        ("user/message", json!({"id":"user","source":{"kind":"user"},"content":[{"type":"text","text":"External question"}]})),
        ("turn/start", json!({"turn":1})),
        ("assistant/message", json!({"turn":1,"message":{"id":"answer","content":[{"type":"text","text":"External answer"}]}})),
        ("turn/end", json!({"turn":1,"reason":{"kind":"completed"}})),
    ].into_iter().enumerate().map(|(seq, (kind, data))| json!({"type":"event","event":{"seq":seq,"type":kind,"time":1_700_000_000_000_u64+seq as u64,"data":data}})).collect()
}

#[tokio::test]
async fn external_import_reads_full_history_without_writes_then_restores_the_native_identity() {
    let fixture = Fixture::new().await;
    fixture.seed_records(records());
    fixture.set_sessions(json!([{"sessionId":"session","cwd":fixture.spec.cwd,"blank":false,"updatedAt":1_700_000_000_003_i64}]));
    assert!(fixture.client.supports_session_import());
    assert_eq!(
        fixture.client.settings(&fixture.spec.config)["capabilities"]["supportsSessionListing"],
        true
    );
    let entries = fixture
        .client
        .list_sessions(&ListOptions {
            cwd: Some(fixture.spec.cwd.clone()),
            scan_limit: 20,
        })
        .await
        .unwrap();
    assert_eq!(entries[0].provider_handle_id, "session");
    assert_eq!(
        entries[0].first_prompt_preview.as_deref(),
        Some("External question")
    );
    assert_eq!(
        entries[0].last_prompt_preview.as_deref(),
        Some("External question")
    );
    assert!(
        fixture
            .requests("session/list")
            .iter()
            .all(|request| request == &json!({"_request":{}})),
        "discovery only issues the read-only list request"
    );
    let mut handle = handle();
    let imported = fixture
        .client
        .inspect_session(&handle, &fixture.spec.cwd)
        .await
        .unwrap();
    assert!(!imported.active);
    assert_eq!(imported.entries.len(), 2);
    assert_eq!(
        imported.descriptor.first_prompt_preview.as_deref(),
        Some("External question")
    );
    assert_eq!(imported.config.model.as_deref(), Some("local/test"));
    assert_eq!(imported.config.mode_id.as_deref(), Some("workspace-write"));
    assert_ne!(fixture.requests("session/events"), [] as [Value; 0]);
    for method in [
        "session/create",
        "session/prompt",
        "session/selectModel",
        "commands/execute",
        "session/follow",
    ] {
        assert!(
            fixture.requests(method).is_empty(),
            "{method} must not run during import"
        );
    }
    handle.metadata = Some(imported.resume_metadata);
    let serialized = serde_json::to_vec(&handle).unwrap();
    let restored: AgentPersistenceHandle = serde_json::from_slice(&serialized).unwrap();
    let replay = fixture
        .client
        .history(&restored, &fixture.spec.cwd)
        .await
        .unwrap();
    assert_eq!(
        serde_json::to_value(replay).unwrap(),
        serde_json::to_value(imported.entries).unwrap()
    );
    let spec = AgentSessionSpec {
        config: imported.config,
        ..fixture.spec.clone()
    };
    let mut resumed = fixture
        .client
        .resume_session(&restored, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    assert!(
        fixture.requests("session/create").is_empty(),
        "DSH would answer a started session with a new one"
    );
    let follow = fixture.requests("session/follow");
    assert_eq!(follow.len(), 1);
    assert_eq!(follow[0]["request"]["address"]["sessionId"], "session");
    assert_eq!(follow[0]["request"]["activate"], true);
    assert!(
        fixture
            .requests("session/selectModel")
            .iter()
            .all(|request| request["request"]["sessionId"] == "session"),
        "any model selection stays bound to the resumed native identity"
    );
    assert_eq!(resumed.persistence().unwrap().session_id, "session");
    resumed.start_turn("continue", &spec.config).await.unwrap();
    assert_eq!(fixture.requests("session/prompt").len(), 1);
    resumed.close().await.unwrap();
}

#[tokio::test]
async fn history_and_import_reads_do_not_follow_or_activate_an_existing_writer() {
    let fixture = Fixture::new().await;
    fixture.seed_records(records());
    let mut writer = fixture.client.create_session(&fixture.spec).await.unwrap();
    let handle = writer.persistence().unwrap();
    let (history, imported) = tokio::join!(
        fixture.client.history(&handle, &fixture.spec.cwd),
        fixture.client.inspect_session(&handle, &fixture.spec.cwd),
    );
    assert_eq!(history.unwrap(), imported.unwrap().entries);
    assert_eq!(fixture.requests("session/follow").len(), 1);
    assert_eq!(fixture.requests("session/create").len(), 1);
    assert!(fixture.requests("session/selectModel").is_empty());
    assert!(fixture.requests("session/prompt").is_empty());
    assert!(
        fixture
            .requests("session/events")
            .iter()
            .all(|request| { request["request"]["throughSeq"] == 3 })
    );
    writer.close().await.unwrap();
}

#[tokio::test]
async fn a_fork_made_in_dsh_imports_as_an_ordinary_root_session() {
    let fixture = Fixture::new().await;
    fixture.seed_records(records());
    fixture.set_sessions(
        json!([{"sessionId":"session","cwd":fixture.spec.cwd,"blank":false,
        "parentSessionId":"forked-from","updatedAt":1_700_000_000_003_i64}]),
    );
    let imported = fixture
        .client
        .inspect_session(&handle(), &fixture.spec.cwd)
        .await
        .unwrap();
    assert_eq!(
        imported.parent_id, None,
        "fork lineage is not a provider-owned child"
    );
    assert_eq!(imported.entries.len(), 2);
}

#[tokio::test]
async fn baselines_with_and_without_the_older_sequenced_tag_are_readable() {
    let fixture = Fixture::new().await;
    fixture.seed_records(records());
    let current = fixture
        .client
        .inspect_session(&handle(), &fixture.spec.cwd)
        .await
        .unwrap();
    fixture.reply(
        "session/projections",
        json!({"kind":"sequenced","asOfSeq":3,"values":{}}),
    );
    let older = fixture
        .client
        .inspect_session(&handle(), &fixture.spec.cwd)
        .await
        .unwrap();
    assert_eq!(older.entries, current.entries);
}

#[tokio::test]
async fn invalid_read_only_baselines_fail_without_activating_fallbacks() {
    for baseline in [
        Value::Null,
        json!({"kind":"migration-required","values":{}}),
        json!({"kind":"sequenced","asOfSeq":-2,"values":{}}),
        json!({"kind":"sequenced","asOfSeq":i64::MAX,"values":{}}),
        json!({"kind":"sequenced","asOfSeq":0,"values":null}),
    ] {
        let fixture = Fixture::new().await;
        fixture.reply("session/projections", baseline);
        assert!(
            fixture
                .client
                .inspect_session(&handle(), &fixture.spec.cwd)
                .await
                .is_err()
        );
        assert!(fixture.requests("session/follow").is_empty());
        assert!(fixture.requests("session/create").is_empty());
    }
    for scenario in ["404", "500", "rejected"] {
        let fixture = Fixture::new().await;
        fixture.fail("session/projections", scenario);
        assert!(
            fixture
                .client
                .inspect_session(&handle(), &fixture.spec.cwd)
                .await
                .is_err()
        );
        assert!(fixture.requests("session/follow").is_empty());
    }
}

#[tokio::test]
async fn empty_read_only_history_keeps_the_native_negative_cursor() {
    let fixture = Fixture::new().await;
    fixture.seed_records(Vec::new());
    let imported = fixture
        .client
        .inspect_session(&handle(), &fixture.spec.cwd)
        .await
        .unwrap();
    assert!(imported.entries.is_empty());
    assert!(!imported.active);
    assert_eq!(
        fixture.requests("session/events")[0]["request"]["throughSeq"],
        -1
    );
    assert!(fixture.requests("session/follow").is_empty());
}

#[tokio::test]
async fn resume_checks_native_identity_before_subscribing_to_activating_history() {
    let fixture = Fixture::new().await;
    let mut writer = fixture.client.create_session(&fixture.spec).await.unwrap();
    let handle = writer.persistence().unwrap();
    writer.close().await.unwrap();
    for summary in [
        json!({"sessionId":"different","cwd":fixture.spec.cwd}),
        json!({"sessionId":"session","cwd":"/elsewhere"}),
        json!({"sessionId":"session","cwd":fixture.spec.cwd,"origin":"subagent"}),
    ] {
        fixture.set_sessions(json!([summary]));
        assert!(
            fixture
                .client
                .resume_session(&handle, &fixture.spec, AgentResumePurpose::Interactive)
                .await
                .is_err()
        );
    }
    assert_eq!(fixture.requests("session/follow").len(), 1);
    assert_eq!(fixture.requests("session/create").len(), 1);
    assert!(fixture.requests("session/selectModel").is_empty());
}

#[tokio::test]
async fn import_preserves_explicit_model_effort_and_custom_native_permissions() {
    let fixture = Fixture::new().await;
    fixture.seed_records(records());
    fixture.set_snapshot_fields(json!({"projections":{"values":{
        "title":"Imported title", "permissions":{"currentValue":"custom"},
        "modelSelection":{"next":{"provider":"local","model":"test","reasoningEffort":"high"}}
    }}}));
    let imported = fixture
        .client
        .inspect_session(&handle(), &fixture.spec.cwd)
        .await
        .unwrap();
    assert_eq!(imported.config.thinking_option_id.as_deref(), Some("high"));
    assert_eq!(imported.config.mode_id, None);
    assert_eq!(imported.descriptor.title.as_deref(), Some("Imported title"));
    assert_eq!(fixture.requests("models/catalog"), [] as [Value; 0]);
}

#[tokio::test]
async fn concurrent_imports_share_immutable_launcher_and_keep_native_hosts_isolated() {
    futures_util::future::join_all((0..16).map(|index| async move {
        let fixture = Fixture::new().await;
        fixture.seed_records(records());
        let title = format!("Imported session {index}");
        fixture.set_snapshot_fields(json!({"projections":{"values":{
            "title":title,"permissions":{"currentValue":"custom"},
            "modelSelection":{"next":{"provider":"local","model":"test","reasoningEffort":"high"}}
        }}}));
        let imported = fixture
            .client
            .inspect_session(&handle(), &fixture.spec.cwd)
            .await
            .unwrap();
        assert_eq!(imported.descriptor.cwd, fixture.spec.cwd);
        assert_eq!(imported.descriptor.title.as_deref(), Some(title.as_str()));
        assert_eq!(imported.config.thinking_option_id.as_deref(), Some("high"));
        assert_eq!(imported.config.mode_id, None);
        assert_eq!(fixture.requests("session/create"), [] as [Value; 0]);
        assert_eq!(fixture.requests("session/prompt"), [] as [Value; 0]);
        assert!(!std::path::Path::new(&fixture.spec.cwd).join("dsh").exists());
    }))
    .await;
}

#[tokio::test]
async fn import_detects_active_turns_and_rejects_mismatched_or_incomplete_history() {
    let fixture = Fixture::new().await;
    let mut active = records();
    active.pop();
    fixture.seed_records(active);
    assert!(
        fixture
            .client
            .inspect_session(&handle(), &fixture.spec.cwd)
            .await
            .unwrap()
            .active
    );
    fixture.seed_records(vec![records().remove(2)]);
    assert!(
        fixture
            .client
            .inspect_session(&handle(), &fixture.spec.cwd)
            .await
            .is_err()
    );
    fixture.seed_records(records());
    for header in [
        json!({"id":"different","cwd":fixture.spec.cwd}),
        json!({"id":"session","cwd":"/elsewhere"}),
        json!({"id":"session","cwd":fixture.spec.cwd,"origin":"subagent"}),
    ] {
        fixture.set_snapshot_fields(json!({"header":header}));
        assert!(
            fixture
                .client
                .inspect_session(&handle(), &fixture.spec.cwd)
                .await
                .is_err()
        );
    }
    assert_eq!(fixture.requests("session/create"), [] as [Value; 0]);
}

#[tokio::test]
async fn acp_does_not_advertise_or_attempt_native_import_and_invalid_requests_do_not_launch() {
    let fixture = Fixture::new().await;
    let acp = fixture.client.clone().with_acp_profile();
    assert!(!acp.supports_session_import());
    assert!(
        acp.list_sessions(&ListOptions {
            cwd: None,
            scan_limit: 20
        })
        .await
        .is_err()
    );
    assert!(
        acp.inspect_session(&handle(), &fixture.spec.cwd)
            .await
            .is_err()
    );
    for scan_limit in [0, 4097] {
        assert!(
            fixture
                .client
                .list_sessions(&ListOptions {
                    cwd: None,
                    scan_limit
                })
                .await
                .is_err()
        );
    }
    let mut invalid = handle();
    invalid.provider = "opencode".into();
    assert!(
        fixture
            .client
            .inspect_session(&invalid, &fixture.spec.cwd)
            .await
            .is_err()
    );
    assert_eq!(fixture.requests("session/list"), [] as [Value; 0]);
}

fn manager(fixture: &Fixture) -> provider::testing::Manager {
    let root = std::path::Path::new(&fixture.spec.cwd);
    let registry = persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry::new(
        root.join("agents.json"),
    );
    let timeline =
        provider::storage::timeline::Timeline::open(&root.join("timeline.sqlite")).unwrap();
    let mut manager = provider::testing::Manager::new(
        provider::service::agent_manager::AgentManager::new(Box::new(registry))
            .with_timeline(timeline),
    );
    manager.register(Box::new(fixture.client.clone())).unwrap();
    manager
}

#[tokio::test]
async fn application_import_persists_metadata_deduplicates_and_reopens_for_continuation() {
    let fixture = Fixture::new().await;
    fixture.seed_records(records());
    fixture.set_sessions(
        json!([{"sessionId":"session","cwd":fixture.spec.cwd,"updatedAt":1_700_000_000_003_i64}]),
    );
    let mut application = manager(&fixture);
    let request = || json!({"providers":["deepseek-harness"],"cwd":fixture.spec.cwd});
    assert_eq!(
        application.recent_sessions(request()).await.unwrap()["entries"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let imported = application
        .inspect_native(&handle(), &fixture.spec.cwd)
        .await
        .unwrap();
    let record = serde_json::from_value(json!({
        "id":"imported-agent", "provider":"deepseek-harness", "cwd":fixture.spec.cwd,
        "createdAt":imported.created_at,"updatedAt":imported.descriptor.last_activity_at,
        "config":imported.config,"persistence":handle()
    }))
    .unwrap();
    application.import_native(record, &imported, false).unwrap();
    assert_eq!(
        application.recent_sessions(request()).await.unwrap()["entries"],
        json!([])
    );
    assert_eq!(fixture.requests("session/create"), [] as [Value; 0]);
    drop(application);
    let mut reopened = manager(&fixture);
    reopened.load_timeline("imported-agent").await.unwrap();
    assert_eq!(
        provider::testing::timeline_entries(&reopened.timeline().unwrap(), "imported-agent")
            .unwrap()
            .1
            .len(),
        2
    );
    let record = reopened.resume("imported-agent").await.unwrap();
    let mut snapshot = json!({"capabilities":{}});
    reopened.control_snapshot(&record, &mut snapshot);
    assert_eq!(snapshot["features"][0]["id"], "permission_preset");
    assert_eq!(snapshot["features"][0]["value"], "workspace-write");
    assert_eq!(record.persistence.unwrap().session_id, "session");
    reopened
        .send("imported-agent", "continue after restart")
        .await
        .unwrap();
    assert_eq!(fixture.requests("session/prompt").len(), 1);
    reopened.close_all().await.unwrap();
}

#[tokio::test]
async fn application_rejects_importing_an_unfinished_native_turn() {
    let fixture = Fixture::new().await;
    let mut active = records();
    active.pop();
    fixture.seed_records(active);
    let application = manager(&fixture);
    assert_eq!(
        application
            .inspect_native(&handle(), &fixture.spec.cwd)
            .await
            .unwrap_err(),
        model::ErrorCode::CatalogBusy
    );
    assert_eq!(fixture.requests("session/create"), [] as [Value; 0]);
}

#[tokio::test]
async fn missing_preview_history_does_not_hide_discovered_sessions() {
    let fixture = Fixture::new().await;
    fixture.set_sessions(json!([
        {"sessionId":"missing","cwd":fixture.spec.cwd,"updatedAt":2},
        {"sessionId":"session","cwd":fixture.spec.cwd,"updatedAt":1,"projections":{"values":{"turnOutline":[{"prompt":"cached question"}]}}}
    ]));
    let entries = fixture
        .client
        .list_sessions(&ListOptions {
            cwd: None,
            scan_limit: 20,
        })
        .await
        .unwrap();
    assert_eq!(entries.len(), 2);
    assert!(entries[0].first_prompt_preview.is_none());
    assert_eq!(
        entries[1].first_prompt_preview.as_deref(),
        Some("cached question")
    );
    assert_eq!(fixture.requests("session/create"), [] as [Value; 0]);
}

#[tokio::test]
async fn history_recovery_projects_file_tools_to_typed_changes() {
    let fixture = Fixture::new().await;
    let patch = "*** Begin Patch\n*** Add File: a.txt\n+x\n*** Update File: b.txt\n@@\n-y\n+z\n\
*** End Patch";
    let meta = json!({"stopped":false,"diffs":[{"path":"/r/b.txt","oldText":"y","newText":"z"}]});
    let events = [
        (
            "user/message",
            json!({"id":"user","source":{"kind":"user"},"content":[{"type":"text","text":"edit"}]}),
        ),
        ("turn/start", json!({"turn":1})),
        (
            "tool/call",
            json!({"turn":1,"callId":"w","name":"write","arguments":json!({"file_path":"/r/w.txt","content":"a\nb"}).to_string()}),
        ),
        (
            "tool/result",
            json!({"turn":1,"message":{"toolCallId":"w","isError":false,"content":[{"type":"text","text":"ok"}]}}),
        ),
        (
            "tool/call",
            json!({"turn":1,"callId":"p","name":"apply_patch","arguments":json!({"input":patch}).to_string()}),
        ),
        (
            "tool/result",
            json!({"turn":1,"meta":meta,"message":{"toolCallId":"p","isError":false,"content":[{"type":"text","text":"ok"}]}}),
        ),
        ("turn/end", json!({"turn":1,"reason":{"kind":"completed"}})),
    ];
    fixture.seed_records(
        events
            .into_iter()
            .enumerate()
            .map(|(seq, (kind, data))| json!({"type":"event","event":{"seq":seq,"type":kind,"time":1_700_000_000_000_u64+seq as u64,"data":data}}))
            .collect(),
    );
    fixture.set_sessions(json!([{"sessionId":"session","cwd":fixture.spec.cwd,"blank":false,"updatedAt":1_700_000_000_003_i64}]));
    let replay = fixture
        .client
        .inspect_session(&handle(), &fixture.spec.cwd)
        .await
        .unwrap()
        .entries;
    let details: Vec<_> = replay
        .iter()
        .filter(|entry| entry.item["type"] == "tool_call")
        .map(|entry| (entry.item["callId"].clone(), entry.item["detail"].clone()))
        .collect();
    assert_eq!(
        details,
        [
            (
                json!("w"),
                json!({"type":"write","filePath":"/r/w.txt","content":"a\nb"})
            ),
            (
                json!("p"),
                json!({"type":"write","filePath":"/r/a.txt","content":"x"})
            ),
            (
                json!("p:file:1"),
                json!({"type":"edit","filePath":"/r/b.txt",
                "unifiedDiff":"@@ -1,1 +1,1 @@\n-y\n+z"})
            ),
        ]
    );
}

#[tokio::test]
async fn resuming_a_blank_session_still_claims_it_through_create() {
    let fixture = Fixture::new().await;
    let mut created = fixture.client.create_session(&fixture.spec).await.unwrap();
    let handle = created.persistence().unwrap();
    created.close().await.unwrap();
    fixture.set_sessions(json!([{"sessionId":"session","cwd":fixture.spec.cwd,"blank":true}]));

    let mut resumed = fixture
        .client
        .resume_session(&handle, &fixture.spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    assert_eq!(resumed.persistence().unwrap().session_id, "session");
    let requests = fixture.requests("session/create");
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[1]["request"]["sessionId"], "session");
    resumed.close().await.unwrap();
}
