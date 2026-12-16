use super::*;

mod paseo;

#[test]
fn archived_recovery_matches_only_the_requested_thread_and_known_rejections() {
    assert!(archived(
        "session a is archived. Run `codex unarchive a` to unarchive it first.",
        "a"
    ));
    assert!(!archived(
        "session a is archived. Run `codex unarchive a` to unarchive it first.",
        "b"
    ));
    assert!(!archived("Permission denied", "a"));
    assert!(already_unarchived(
        "error: no archived rollout found for thread id a",
        "a"
    ));
    assert!(!already_unarchived(
        "no archived rollout found for thread id another",
        "a"
    ));
    assert!(!already_unarchived(
        "no archived rollout found for thread id ",
        ""
    ));
}

#[test]
fn system_error_threads_keep_their_completed_history_available() {
    let mut native = thread();
    native["status"]["type"] = json!("systemError");
    native["turns"][0]["status"] = json!("failed");
    let parsed = history(&native).unwrap();
    assert!(!parsed.active);
    assert_eq!(parsed.entries[0].item["text"], "hello");
}

fn thread() -> Value {
    json!({"id":"native","cwd":"/tmp","createdAt":1_700_000_000,"updatedAt":1_700_000_010,
        "status":{"type":"idle"},"model":"offline-model","reasoningEffort":"high",
        "name":" Native title ","preview":" Prompt ","turns":[{"id":"turn","status":"completed",
        "items":[{"type":"agentMessage","id":"reply","text":"hello"}]}]})
}

#[test]
fn persistent_threads_can_be_imported() {
    let mut native = thread();
    native["reasoningEffort"] = json!("persistent");
    let parsed = history(&native).unwrap();
    assert_eq!(
        parsed.config.thinking_option_id.as_deref(),
        Some("persistent")
    );
}

#[test]
fn native_history_validates_complete_identity_and_preserves_configuration() {
    let parsed = history(&thread()).unwrap();
    assert_eq!(parsed.descriptor.title.as_deref(), Some("Native title"));
    assert_eq!(parsed.config.model.as_deref(), Some("offline-model"));
    assert_eq!(parsed.config.thinking_option_id.as_deref(), Some("high"));
    assert_eq!(parsed.entries.len(), 1);
    assert!(!parsed.active);
    for (pointer, value) in [
        ("/id", json!("")),
        ("/cwd", json!("relative")),
        ("/createdAt", json!("bad")),
        ("/updatedAt", json!(i64::MAX)),
        ("/status/type", json!("unknown")),
        ("/turns/0/status", json!("unknown")),
        ("/turns/0/items", json!(null)),
        ("/turns/0/id", json!("bad\nidentity")),
    ] {
        let mut invalid = thread();
        *invalid.pointer_mut(pointer).unwrap() = value;
        assert!(history(&invalid).is_err(), "{invalid}");
    }
    let mut partial = thread();
    partial["turns"][0]["itemsView"] = json!("summary");
    assert!(history(&partial).is_err());
    partial["turns"][0]["status"] = json!("inProgress");
    let parsed = history(&partial).unwrap();
    assert!(parsed.active);
    assert_eq!(
        parsed.entries,
        [] as [provider_core::protocol::timeline::NativeItem; 0]
    );
    let mut duplicate = thread();
    duplicate["turns"]
        .as_array_mut()
        .unwrap()
        .push(thread()["turns"][0].clone());
    assert!(history(&duplicate).is_err());
}

#[cfg(unix)]
#[tokio::test]
async fn history_checks_thread_and_directory_before_reading_pages() {
    let fixture = crate::testing::Fixture::new();
    let client = fixture.client();
    for metadata in [json!({"id":"another"}), json!({"cwd":fixture.root.path()})] {
        std::fs::write(
            fixture.cwd.join("native-session-native.json"),
            metadata.to_string(),
        )
        .unwrap();
        assert!(matches!(
            client
                .inspect_native(&handle("native"), &fixture.spec().cwd)
                .await,
            Err(AgentSessionError::Failed)
        ));
    }
    assert!(
        fixture
            .requests()
            .iter()
            .all(|r| r["method"] != "thread/timeline/list")
    );
}

#[cfg(unix)]
#[tokio::test]
async fn native_list_paginates_deduplicates_and_rejects_cursor_loops() {
    let fixture = crate::testing::Fixture::new();
    let mut second = thread();
    second["id"] = json!("second");
    let mut child = thread();
    child["parentThreadId"] = json!("parent");
    let mut ephemeral = thread();
    ephemeral["ephemeral"] = json!(true);
    let pages = json!({"first":{"data":[thread(),child,ephemeral],"nextCursor":"next"},
        "next":{"data":[thread(),second],"nextCursor":null}});
    let path = fixture.cwd.join("session-pages.json");
    std::fs::write(&path, pages.to_string()).unwrap();
    let mut options = ListOptions {
        cwd: Some(fixture.spec().cwd),
        scan_limit: 10,
    };
    let client = fixture.client();
    assert_eq!(client.list_native(&options).await.unwrap().len(), 2);
    options.scan_limit = 1;
    assert_eq!(client.list_native(&options).await.unwrap().len(), 1);
    options.scan_limit = 0;
    assert!(client.list_native(&options).await.is_err());
    options.scan_limit = 10;
    let mut looped = pages;
    looped["next"]["nextCursor"] = json!("next");
    std::fs::write(&path, looped.to_string()).unwrap();
    assert!(client.list_native(&options).await.is_err());
    assert!(
        client
            .inspect_native(&handle("missing-session"), fixture.cwd.to_str().unwrap())
            .await
            .is_err()
    );
    fixture.mode("wrong-thread");
    assert!(
        client
            .inspect_native(&handle("native"), fixture.cwd.to_str().unwrap())
            .await
            .is_err()
    );
    assert!(fixture.requests().iter().all(|request| !matches!(
        request["method"].as_str(),
        Some("thread/start" | "thread/resume")
    )));
}

fn handle(id: &str) -> AgentPersistenceHandle {
    AgentPersistenceHandle {
        provider: "codex".to_owned(),
        session_id: id.to_owned(),
        native_handle: None,
        metadata: None,
    }
}
