//! Conversation rewind through the fake peer's `fork`, for live and imported user rows.

use std::path::{Path, PathBuf};

use super::*;
use provider_core::ports::native_history::SessionHistory;
use provider_core::protocol::timeline::NativeItem;

const SOURCE: &str = "019a0000-0000-7000-8000-000000000001";

fn session_directory(client: &PiClient, spec: &AgentSessionSpec) -> PathBuf {
    history::session_directory(client, Path::new(&spec.cwd)).unwrap()
}

/// Save `records` as the source session in the project's session directory.
fn write_source(client: &PiClient, spec: &AgentSessionSpec, records: &[Value]) -> PathBuf {
    let directory = session_directory(client, spec);
    std::fs::create_dir_all(&directory).unwrap();
    let file = directory.join(format!("2026-12-08_{SOURCE}.jsonl"));
    let header = json!({"type":"session","version":3,"id":SOURCE,"cwd":spec.cwd,
        "timestamp":"2026-12-08T00:00:00Z"});
    let lines: Vec<String> = std::iter::once(&header)
        .chain(records)
        .map(Value::to_string)
        .collect();
    std::fs::write(&file, format!("{}\n", lines.join("\n"))).unwrap();
    file
}

fn user(id: &str, parent: Option<&str>, text: &str) -> Value {
    json!({"type":"message","id":id,"parentId":parent,"timestamp":"2026-12-08T00:00:01Z",
        "message":{"role":"user","content":text}})
}

fn reply(id: &str, parent: &str, text: &str) -> Value {
    json!({"type":"message","id":id,"parentId":parent,"timestamp":"2026-12-08T00:00:02Z",
        "message":{"role":"assistant","content":[{"type":"text","text":text}],
            "provider":"fixture","model":"model","stopReason":"stop"}})
}

fn two_turns() -> Vec<Value> {
    vec![
        user("u1", None, "first"),
        reply("a1", "u1", "one"),
        user("u2", Some("a1"), "second"),
        reply("a2", "u2", "two"),
    ]
}

fn source_handle() -> AgentPersistenceHandle {
    AgentPersistenceHandle {
        provider: PROVIDER.into(),
        session_id: SOURCE.into(),
        native_handle: None,
        metadata: None,
    }
}

/// Rows of `history` that precede the user row named `message_id`.
fn before<'a>(history: &'a SessionHistory, message_id: &str) -> &'a [NativeItem] {
    let index = history
        .entries
        .iter()
        .position(|entry| entry.item["messageId"] == message_id)
        .unwrap();
    &history.entries[..index]
}

fn user_rows(events: &[AgentTurnEvent]) -> Vec<String> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) if entry.item["type"] == "user_message" => {
                entry.item["messageId"].as_str().map(str::to_owned)
            }
            _ => None,
        })
        .collect()
}

fn launched(directory: &TempDir) -> Vec<String> {
    serde_json::from_str(&std::fs::read_to_string(directory.path().join("arguments.json")).unwrap())
        .unwrap()
}

fn argument<'a>(arguments: &'a [String], name: &str) -> Option<&'a str> {
    arguments
        .windows(2)
        .find(|pair| pair[0] == name)
        .map(|pair| pair[1].as_str())
}

fn rewound_handle(history: &SessionHistory) -> AgentPersistenceHandle {
    AgentPersistenceHandle {
        provider: PROVIDER.into(),
        session_id: history.descriptor.provider_handle_id.clone(),
        native_handle: None,
        metadata: Some(history.resume_metadata.clone()),
    }
}

#[test]
fn advertises_conversation_rewind_only() {
    let client = PiClient::new("pi".into());
    let capabilities = &client.settings(&StoredAgentConfig::default())["capabilities"];
    assert_eq!(capabilities["supportsRewindConversation"], true);
    assert_eq!(capabilities["supportsRewindFiles"], false);
    assert_eq!(capabilities["supportsRewindBoth"], false);
}

#[tokio::test]
async fn rewinds_an_imported_message_into_a_new_session_and_keeps_the_source() {
    let (directory, client, spec) = fixture("");
    let source = write_source(&client, &spec, &two_turns());
    let saved = std::fs::read(&source).unwrap();
    let imported = client
        .inspect_session(&source_handle(), &spec.cwd)
        .await
        .unwrap();

    let history = client
        .rewind(&source_handle(), &spec, "native:pi:u2:user")
        .await
        .unwrap();

    assert_eq!(history.entries, before(&imported, "native:pi:u2:user"));
    assert_eq!(history.entries.last().unwrap().item["text"], "one");
    assert_ne!(history.descriptor.provider_handle_id, SOURCE);
    assert!(!history.active);
    assert_eq!(std::fs::read(&source).unwrap(), saved);
    let arguments = launched(&directory);
    assert_eq!(
        argument(&arguments, "--session"),
        Some(source.to_str().unwrap())
    );
    assert_eq!(
        argument(&arguments, "--session-dir"),
        session_directory(&client, &spec).to_str()
    );
    assert_eq!(history.resume_metadata["cwd"], json!(spec.cwd));
    assert_eq!(history.resume_metadata["hasInput"], true);
    let fork = PathBuf::from(history.resume_metadata["sessionFile"].as_str().unwrap());
    assert_eq!(
        fork.parent(),
        Some(
            session_directory(&client, &spec)
                .canonicalize()
                .unwrap()
                .as_path()
        )
    );

    let mut resumed = client
        .resume_session(
            &rewound_handle(&history),
            &spec,
            AgentResumePurpose::Interactive,
        )
        .await
        .unwrap();
    assert_eq!(
        resumed.persistence().unwrap().session_id,
        history.descriptor.provider_handle_id
    );
    assert_eq!(argument(&launched(&directory), "--session"), fork.to_str());
    resumed.close().await.unwrap();
}

#[tokio::test]
async fn rewinds_messages_sent_live_by_their_saved_offset() {
    let (directory, client, spec) = fixture("transcript");
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("first", &spec.config).await.unwrap();
    let first = user_rows(&terminal(session.as_mut()).await);
    session.start_turn("second", &spec.config).await.unwrap();
    let second = user_rows(&terminal(session.as_mut()).await);
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();
    assert!(first[0].contains(&format!(":user@{}:0", handle.session_id)));
    assert!(second[0].contains(&format!(":user@{}:", handle.session_id)));
    let imported = client.inspect_session(&handle, &spec.cwd).await.unwrap();
    let second_entry = imported
        .entries
        .iter()
        .find(|entry| entry.item["type"] == "user_message" && entry.item["text"] == "second")
        .unwrap();

    let history = client.rewind(&handle, &spec, &second[0]).await.unwrap();

    let expected = before(&imported, second_entry.item["messageId"].as_str().unwrap());
    assert_eq!(history.entries, expected);
    assert_eq!(history.entries[0].item["text"], "first");
    assert_ne!(history.descriptor.provider_handle_id, handle.session_id);

    let empty = client.rewind(&handle, &spec, &first[0]).await.unwrap();
    assert!(empty.entries.is_empty());
    assert!(!empty.active);
    assert_eq!(empty.resume_metadata["hasInput"], false);
    assert_eq!(empty.resume_metadata["cwd"], json!(spec.cwd));
    let mut resumed = client
        .resume_session(
            &rewound_handle(&empty),
            &spec,
            AgentResumePurpose::Interactive,
        )
        .await
        .unwrap();
    assert_eq!(
        argument(&launched(&directory), "--session-id"),
        Some(empty.descriptor.provider_handle_id.as_str())
    );
    resumed.close().await.unwrap();
}

#[tokio::test]
async fn handled_prompts_keep_a_row_that_names_no_cut_point() {
    let (_directory, client, spec) = fixture("transcript");
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("handled", &spec.config).await.unwrap();
    let rows = user_rows(&terminal(session.as_mut()).await);
    session.close().await.unwrap();
    assert!(rows[0].ends_with(":user"), "{rows:?}");
}

#[tokio::test]
async fn rejects_targets_that_are_not_user_messages_on_the_current_branch() {
    let (directory, client, spec) = fixture("");
    let mut records = two_turns();
    // An abandoned branch from a1, and a user message that never got a reply.
    records.push(user("u3", Some("a1"), "retry"));
    records.push(user("u4", Some("u3"), "again"));
    write_source(&client, &spec, &records);
    let foreign = "019a0000-0000-7000-8000-000000000002";
    for message_id in [
        "native:pi:missing:user".to_owned(),
        "native:pi:a1:user".to_owned(),
        "native:pi:u2:user".to_owned(),
        "native:pi:u4:user".to_owned(),
        "native:pi:a1:message:1:0".to_owned(),
        format!("native:pi:turn:user@{foreign}:0"),
        format!("native:pi:turn:user@{SOURCE}:1000000"),
    ] {
        assert_eq!(
            client
                .rewind(&source_handle(), &spec, &message_id)
                .await
                .err(),
            Some(AgentSessionError::Rejected),
            "{message_id}"
        );
    }
    assert!(!directory.path().join("arguments.json").exists());
    assert!(
        client
            .rewind(&source_handle(), &spec, "native:pi:u3:user")
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn native_fork_failures_and_unexpected_forks_fail() {
    for scenario in ["fork-cancelled", "fork-rejected", "fork-keeps-target"] {
        let (_directory, client, spec) = fixture(scenario);
        write_source(&client, &spec, &two_turns());
        assert_eq!(
            client
                .rewind(&source_handle(), &spec, "native:pi:u2:user")
                .await
                .err(),
            Some(AgentSessionError::Failed),
            "{scenario}"
        );
    }
}

#[tokio::test]
async fn rejects_a_foreign_provider_before_reading_history() {
    let (directory, client, mut spec) = fixture("");
    write_source(&client, &spec, &two_turns());
    let mut handle = source_handle();
    handle.provider = "codex".into();
    assert_eq!(
        client
            .rewind(&handle, &spec, "native:pi:u2:user")
            .await
            .err(),
        Some(AgentSessionError::Rejected)
    );
    spec.provider = "codex".into();
    assert_eq!(
        client
            .rewind(&source_handle(), &spec, "native:pi:u2:user")
            .await
            .err(),
        Some(AgentSessionError::Rejected)
    );
    assert!(!directory.path().join("arguments.json").exists());
}

#[tokio::test]
async fn rewind_runs_pi_in_the_agent_workspace_and_sandbox() {
    // Outside the sandbox's temporary roots, so only an unconfined process can write it.
    let build = std::env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .to_owned();
    let outside = tempfile::tempdir_in(build).unwrap();
    let probe = outside.path().join("written-outside");
    let (directory, mut client, mut spec) = fixture("");
    client.environment = AgentEnvironment::try_from(BTreeMap::from([(
        "PI_FIXTURE_WRITE_PROBE".into(),
        probe.to_str().unwrap().into(),
    )]))
    .unwrap();
    write_source(&client, &spec, &two_turns());
    // Unconfined, the same probe escapes: the sandbox, not the fixture, denies it below.
    client
        .rewind(&source_handle(), &spec, "native:pi:u2:user")
        .await
        .unwrap();
    std::fs::remove_file(&probe).unwrap();
    std::fs::create_dir_all(directory.path().join(".git")).unwrap();
    let workspace = serde_json::from_value(json!({
        "workspaceId": "wks_00000000000000a1", "projectId": "prj_1", "kind": "worktree",
        "cwd": spec.cwd, "worktreeRoot": spec.cwd, "displayName": "sandbox",
        "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:00Z",
        "archivedAt": null, "sandbox": "worktree_writes"
    }))
    .unwrap();
    spec.confinement = domain::workspace::sandbox::WriteConfinement::for_workspace(&workspace);
    assert!(spec.confinement.is_some());
    spec.workspace_id = Some("wks_00000000000000a1".into());

    let history = client
        .rewind(&source_handle(), &spec, "native:pi:u2:user")
        .await
        .unwrap();

    let launches: Vec<Value> =
        std::fs::read_to_string(directory.path().join("fork-launches.jsonl"))
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
    assert_eq!(
        launches,
        [
            json!({"writeProbe":"written","workspace":null}),
            json!({"writeProbe":"denied","workspace":"wks_00000000000000a1"})
        ]
    );
    assert!(!probe.exists());
    assert_eq!(history.entries.last().unwrap().item["text"], "one");
    let fork = PathBuf::from(history.resume_metadata["sessionFile"].as_str().unwrap());
    assert!(fork.is_file());
    assert!(fork.starts_with(session_directory(&client, &spec).canonicalize().unwrap()));
}
