//! Conversation rewind through the native `branch` against the offline peer.
use super::*;
use provider_core::protocol::timeline::NativeItem;

/// The texts of the user rows among `entries`.
pub(super) fn user_texts(entries: &[NativeItem]) -> Vec<&str> {
    entries
        .iter()
        .filter(|entry| entry.item["type"] == "user_message")
        .filter_map(|entry| entry.item["text"].as_str())
        .collect()
}

/// The persistence handle the runtime stores for a rewound `history`.
pub(super) fn rewound(history: &SessionHistory) -> AgentPersistenceHandle {
    AgentPersistenceHandle {
        provider: "omp".to_owned(),
        session_id: history.descriptor.provider_handle_id.clone(),
        native_handle: None,
        metadata: Some(history.resume_metadata.clone()),
    }
}

/// Run one completed turn per text in a new session and return its handle and live user rows.
async fn conversation(
    client: &OmpClient,
    spec: &AgentSessionSpec,
    texts: &[&str],
) -> (AgentPersistenceHandle, Vec<NativeItem>) {
    let mut session = client.create_session(spec).await.unwrap();
    let mut rows = Vec::new();
    for text in texts {
        session.start_turn(text, &spec.config).await.unwrap();
        rows.extend(user_messages(&complete(session.as_mut()).await));
    }
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();
    (handle, rows)
}

#[tokio::test]
async fn a_live_message_rewinds_into_a_new_session_that_resumes_without_it() {
    let (root, client, spec) = fixture();
    let (handle, live) = conversation(&client, &spec, &["first", "second", "third"]).await;
    let source = client.inspect_session(&handle, &spec.cwd).await.unwrap();
    let target = live[1].item["messageId"].as_str().unwrap();
    let skip = calls_after(root.path(), 0).len();

    let history = client.rewind(&handle, &spec, target).await.unwrap();

    let calls = calls_after(root.path(), skip);
    let branch: Vec<_> = calls
        .iter()
        .filter(|call| call["type"] == "branch")
        .collect();
    assert_eq!(branch.len(), 1);
    assert_eq!(branch[0]["entryId"], target);
    let file = handle.metadata.as_ref().unwrap()["sessionFile"].as_str();
    assert!(launches(&calls).iter().all(|args| {
        args.windows(2)
            .any(|pair| pair[0] == "--session" && Some(pair[1].as_str()) == file)
    }));
    let next = rewound(&history);
    assert_ne!(next.session_id, handle.session_id);
    assert!(!history.active);
    assert_eq!(user_texts(&history.entries), ["first"]);
    let kept = source
        .entries
        .iter()
        .position(|entry| entry.item["messageId"] == target)
        .unwrap();
    assert_eq!(history.entries.len(), kept);
    assert_eq!(
        client
            .inspect_session(&next, &spec.cwd)
            .await
            .unwrap()
            .entries,
        history.entries
    );
    // The source session keeps every row.
    assert_eq!(
        client
            .inspect_session(&handle, &spec.cwd)
            .await
            .unwrap()
            .entries,
        source.entries
    );

    let mut session = client
        .resume_session(&next, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    session.start_turn("fourth", &spec.config).await.unwrap();
    complete(session.as_mut()).await;
    let resumed = session.persistence().unwrap();
    session.close().await.unwrap();
    assert_eq!(resumed.session_id, next.session_id);
    assert_eq!(
        user_texts(&client.history(&resumed, &spec.cwd).await.unwrap()),
        ["first", "fourth"]
    );
}

#[tokio::test]
async fn replayed_rows_rewind_by_native_id_or_by_row_key() {
    let (_root, client, spec) = fixture();
    let (handle, _) = conversation(&client, &spec, &["first", "second", "third"]).await;
    let replayed = client.inspect_session(&handle, &spec.cwd).await.unwrap();
    let rows: Vec<_> = replayed
        .entries
        .iter()
        .filter(|entry| entry.item["type"] == "user_message")
        .collect();

    // A live row whose native id was not resolved in time keeps its key as `messageId`.
    let by_key = client.rewind(&handle, &spec, &rows[2].key).await.unwrap();
    let first = rows[0].item["messageId"].as_str().unwrap();
    let empty = client.rewind(&handle, &spec, first).await.unwrap();

    assert_eq!(user_texts(&by_key.entries), ["first", "second"]);
    assert!(empty.entries.is_empty());
    assert!(!empty.active);
    assert_ne!(
        by_key.descriptor.provider_handle_id,
        empty.descriptor.provider_handle_id
    );
    let mut session = client
        .resume_session(&rewound(&empty), &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    session.start_turn("again", &spec.config).await.unwrap();
    complete(session.as_mut()).await;
    let resumed = session.persistence().unwrap();
    session.close().await.unwrap();
    assert_eq!(
        user_texts(&client.history(&resumed, &spec.cwd).await.unwrap()),
        ["again"]
    );
}

#[tokio::test]
async fn targets_that_are_not_one_native_user_message_are_rejected_before_omp_starts() {
    let (root, client, spec) = fixture();
    let (handle, _) = conversation(&client, &spec, &["first", "second"]).await;
    let replayed = client.inspect_session(&handle, &spec.cwd).await.unwrap();
    let reply = replayed
        .entries
        .iter()
        .find(|entry| entry.item["type"] == "assistant_message")
        .unwrap();
    let foreign = AgentPersistenceHandle {
        provider: "codex".to_owned(),
        ..handle.clone()
    };
    let child = AgentPersistenceHandle {
        metadata: Some(BTreeMap::from([("ompSubagent".to_owned(), json!({}))])),
        ..handle.clone()
    };
    let skip = calls_after(root.path(), 0).len();

    for target in [
        "missing",
        "",
        reply.key.as_str(),
        reply.item["messageId"].as_str().unwrap(),
    ] {
        assert!(
            matches!(
                client.rewind(&handle, &spec, target).await,
                Err(AgentSessionError::Rejected)
            ),
            "{target}"
        );
    }
    let first = replayed.entries[0].item["messageId"].as_str().unwrap();
    for source in [&foreign, &child] {
        assert!(matches!(
            client.rewind(source, &spec, first).await,
            Err(AgentSessionError::Rejected)
        ));
    }

    assert!(calls_after(root.path(), skip).is_empty());
}

#[tokio::test]
async fn a_cancelled_branch_fails_and_leaves_the_source_intact() {
    let (root, client, spec) = fixture();
    let (handle, live) = conversation(&client, &spec, &["first", "second"]).await;
    let source = client.inspect_session(&handle, &spec.cwd).await.unwrap();
    let cancelling = with_variables(&client, &[("OMP_FIXTURE_BRANCH_CANCELLED", "1")]);
    let target = live[1].item["messageId"].as_str().unwrap();

    let result = cancelling.rewind(&handle, &spec, target).await;

    assert!(matches!(result, Err(AgentSessionError::Failed)));
    assert_eq!(
        client
            .inspect_session(&handle, &spec.cwd)
            .await
            .unwrap()
            .entries,
        source.entries
    );
    let sessions = client
        .list_sessions(&ListOptions {
            cwd: Some(spec.cwd.clone()),
            scan_limit: 10,
        })
        .await
        .unwrap();
    assert_eq!(sessions.len(), 1);
    assert_eq!(count(&calls_after(root.path(), 0), "branch"), 1);
}

#[tokio::test]
async fn rewind_runs_omp_in_the_agent_workspace_and_sandbox() {
    // Outside the sandbox's temporary roots, so only an unconfined process can write it.
    let build = std::env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .to_owned();
    let outside = tempfile::tempdir_in(build).unwrap();
    let probe = outside.path().join("written-outside");
    let (root, client, mut spec) = fixture();
    let (handle, live) = conversation(&client, &spec, &["first", "second"]).await;
    std::fs::create_dir_all(root.path().join(".git")).unwrap();
    spec.confinement = confinement(root.path());
    spec.workspace_id = Some("wks_00000000000000a1".to_owned());
    let probing = with_variables(
        &client,
        &[("OMP_FIXTURE_WRITE_PROBE", probe.to_str().unwrap())],
    );
    let skip = calls_after(root.path(), 0).len();

    let history = probing
        .rewind(&handle, &spec, live[1].item["messageId"].as_str().unwrap())
        .await
        .unwrap();

    assert_eq!(user_texts(&history.entries), ["first"]);
    let calls = calls_after(root.path(), skip);
    assert_eq!(
        calls
            .iter()
            .filter_map(|call| call.get("writeProbe"))
            .collect::<Vec<_>>(),
        [&json!("denied")]
    );
    assert_eq!(
        calls
            .iter()
            .filter_map(|call| call.get("workspace"))
            .collect::<Vec<_>>(),
        [&json!("wks_00000000000000a1")]
    );
    assert!(!probe.exists());
}
