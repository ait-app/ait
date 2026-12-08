use std::collections::BTreeMap;

use domain::agent_runtime::AgentPersistenceHandle;
use serde_json::{Value, json};
use tempfile::TempDir;

use super::{cut, translate};
use crate::client::OpenCodeClient;
use crate::tests::{confinement, fixture, requests};
use provider_core::{
    ports::agent_session::{AgentClient, AgentSessionError, AgentSessionSpec},
    protocol::timeline::NativeItem,
};

/// A replayed native session of two turns, the first with a tool call, at `version`.
fn native(
    scenario: &str,
    version: &str,
) -> (
    TempDir,
    OpenCodeClient,
    AgentSessionSpec,
    AgentPersistenceHandle,
) {
    let (root, mut client, spec) = fixture(scenario);
    client
        .environment
        .insert("AIT_ACP_VERSION".into(), version.into());
    std::fs::write(
        root.path().join("native-fixture.json"),
        json!({"seq":2,"history":[
            {"id":"user1","type":"user","text":"first prompt"},
            {"id":"answer1","type":"assistant","content":[
                {"type":"tool","id":"call1","output":"read output"},
                {"type":"text","text":"first answer"}]},
            {"id":"user2","type":"user","text":"second prompt"},
            {"id":"answer2","type":"assistant","content":[{"type":"text","text":"second answer"}]}
        ]})
        .to_string(),
    )
    .unwrap();
    let handle = AgentPersistenceHandle {
        provider: spec.provider.clone(),
        session_id: "ses_one".into(),
        native_handle: None,
        metadata: Some(BTreeMap::from([(
            "opencode".into(),
            json!({"clients":{"user1":"client-1","user2":"client-2"}}),
        )])),
    };
    (root, client, spec, handle)
}

fn source(root: &TempDir) -> String {
    std::fs::read_to_string(root.path().join("native-fixture.json")).unwrap()
}

fn forks(root: &TempDir) -> Vec<std::path::PathBuf> {
    std::fs::read_dir(root.path())
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| {
            path.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("ses_fork")
        })
        .collect()
}

fn api_calls(root: &TempDir) -> Vec<Value> {
    std::fs::read_to_string(root.path().join("api.jsonl"))
        .unwrap_or_default()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

#[tokio::test]
async fn imported_message_rewinds_to_a_new_session_with_the_normal_history_of_its_prefix() {
    let (root, client, spec, handle) = native("normal", "2.4.4");
    let original = source(&root);

    let history = client.rewind(&handle, &spec, "user2").await.unwrap();

    assert_eq!(history.descriptor.provider_id, "opencode");
    assert_eq!(history.descriptor.provider_handle_id, "ses_fork1");
    assert_eq!(history.descriptor.cwd, spec.cwd);
    assert_eq!(
        history.descriptor.first_prompt_preview.as_deref(),
        Some("first prompt")
    );
    assert!(!history.active);
    assert!(history.parent_id.is_none());
    let texts: Vec<_> = history
        .entries
        .iter()
        .map(|entry| entry.item["text"].as_str().unwrap_or_default())
        .collect();
    assert_eq!(texts, ["first prompt", "", "first answer"]);
    assert_eq!(history.entries[0].item["messageId"], "user1_ses_fork1");
    assert_eq!(history.entries[0].item["clientMessageId"], "client-1");
    assert_eq!(history.entries[1].item["callId"], "call1");
    assert_eq!(
        history.resume_metadata["opencode"]["clients"],
        json!({"user1_ses_fork1":"client-1"})
    );
    assert_eq!(source(&root), original);
    assert_eq!(
        api_calls(&root)[0]["argv"],
        json!([
            "api",
            "--standalone",
            "session.fork",
            "--param",
            "sessionID=ses_one",
            "--data",
            "{\"before\":\"user2\"}"
        ])
    );
    assert_eq!(api_calls(&root)[0]["cwd"], spec.cwd);
    assert_eq!(
        client.settings(&spec.config)["capabilities"]["supportsRewindConversation"],
        true
    );

    // A later ordinary read of the stored handle yields the same display history.
    let fork = AgentPersistenceHandle {
        provider: spec.provider.clone(),
        session_id: history.descriptor.provider_handle_id.clone(),
        native_handle: None,
        metadata: Some(history.resume_metadata.clone()),
    };
    let inspected = client.inspect_session(&fork, &spec.cwd).await.unwrap();
    let identity = |entries: &[NativeItem]| -> Vec<(String, Option<String>, Value)> {
        entries
            .iter()
            .map(|entry| (entry.key.clone(), entry.turn_id.clone(), entry.item.clone()))
            .collect()
    };
    assert_eq!(identity(&inspected.entries), identity(&history.entries));
}

#[tokio::test]
async fn live_submitted_row_rewinds_through_its_correlation_in_the_agent_workspace() {
    let (root, client, mut spec, handle) = native("normal", "2.2.0");
    spec.workspace_id = Some("workspace-1".into());

    let history = client
        .rewind(&handle, &spec, "submitted:client-2")
        .await
        .unwrap();

    assert_eq!(history.entries.len(), 3);
    let call = &api_calls(&root)[0];
    assert_eq!(call["argv"][6], "{\"before\":\"user2\"}");
    assert_eq!(call["workspace"], "workspace-1");
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[tokio::test]
async fn rewind_runs_the_acp_child_and_the_fork_in_the_agent_workspace_and_sandbox() {
    // Outside the sandbox's temporary roots, so only an unconfined process can write it.
    let build = std::env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .to_owned();
    let outside = tempfile::tempdir_in(build).unwrap();
    let probe = outside.path().join("written-outside");
    let (root, mut client, mut spec, handle) = native("normal", "2.4.4");
    client.environment.insert(
        "AIT_ACP_WRITE_PROBE".into(),
        probe.to_string_lossy().into_owned(),
    );
    std::fs::create_dir_all(root.path().join(".git")).unwrap();
    spec.confinement = confinement(root.path());
    spec.workspace_id = Some("wks_00000000000000a1".into());

    let history = client.rewind(&handle, &spec, "user2").await.unwrap();

    assert_eq!(history.entries.len(), 3);
    let launches: Vec<Value> = std::fs::read_to_string(root.path().join("launch.jsonl"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let forks = api_calls(&root);
    assert_eq!((launches.len(), forks.len()), (1, 1));
    for process in launches.iter().chain(&forks) {
        assert_eq!(process["writeProbe"], "denied", "{process}");
        assert_eq!(process["workspace"], "wks_00000000000000a1", "{process}");
    }
    assert!(!probe.exists());
}

#[tokio::test]
async fn unknown_or_non_user_targets_are_rejected_without_forking() {
    let (root, client, spec, handle) = native("normal", "2.4.4");

    for target in ["answer1", "missing", "submitted:unknown", "call1"] {
        assert_eq!(
            client.rewind(&handle, &spec, target).await.unwrap_err(),
            AgentSessionError::Rejected,
            "{target}"
        );
    }

    assert!(api_calls(&root).is_empty());
    assert!(forks(&root).is_empty());
}

#[tokio::test]
async fn fork_that_kept_the_selected_message_is_deleted_and_fails() {
    let (root, client, spec, handle) = native("fork-ignores-before", "2.4.4");
    let original = source(&root);

    let error = client.rewind(&handle, &spec, "user2").await.unwrap_err();

    assert_eq!(error, AgentSessionError::Failed);
    assert!(forks(&root).is_empty());
    assert_eq!(source(&root), original);
    assert!(requests(&root).iter().any(|request| {
        request["method"] == "session/delete" && request["params"]["sessionId"] == "ses_fork1"
    }));
}

#[tokio::test]
async fn native_fork_failure_fails_without_touching_any_session() {
    let (root, client, spec, handle) = native("fork-failed", "2.4.4");
    let original = source(&root);

    let error = client.rewind(&handle, &spec, "user2").await.unwrap_err();

    assert_eq!(error, AgentSessionError::Failed);
    assert_eq!(api_calls(&root).len(), 1);
    assert_eq!(source(&root), original);
    assert!(
        requests(&root)
            .iter()
            .all(|request| request["method"] != "session/delete")
    );
}

#[tokio::test]
async fn releases_before_2_2_neither_advertise_nor_attempt_rewind() {
    let (root, client, spec, handle) = native("normal", "2.1.4");
    client.inspect_session(&handle, &spec.cwd).await.unwrap();

    assert_eq!(
        client.settings(&spec.config)["capabilities"]["supportsRewindConversation"],
        false
    );
    assert_eq!(
        client.rewind(&handle, &spec, "user2").await.unwrap_err(),
        AgentSessionError::Unavailable
    );
    assert!(api_calls(&root).is_empty());
}

fn row(key: &str, item: Value) -> NativeItem {
    NativeItem {
        key: key.into(),
        turn_id: None,
        timestamp: String::new(),
        item,
    }
}

#[test]
fn cut_selects_the_first_row_of_the_named_user_message() {
    let entries = [
        row(
            "a",
            json!({"type":"user_message","messageId":"u1","clientMessageId":"c1"}),
        ),
        row("b", json!({"type":"assistant_message","messageId":"a1"})),
        row(
            "c",
            json!({"type":"user_message","messageId":"u2","clientMessageId":"c2"}),
        ),
        row(
            "d",
            json!({"type":"user_message","messageId":"u2","clientMessageId":"c2"}),
        ),
        row(
            "e",
            json!({"type":"user_message","messageId":"u3","clientMessageId":"c2"}),
        ),
    ];

    assert_eq!(cut(&entries, "u2").unwrap(), ("u2", 2));
    assert_eq!(cut(&entries, "submitted:c2").unwrap(), ("u2", 2));
    assert_eq!(cut(&entries, "u1").unwrap(), ("u1", 0));
    assert_eq!(
        cut(&entries, "a1").unwrap_err(),
        AgentSessionError::Rejected
    );
    assert_eq!(
        cut(&entries, "c2").unwrap_err(),
        AgentSessionError::Rejected
    );
}

#[test]
fn translation_requires_an_identical_prefix_under_a_consistent_id_mapping() {
    let clients = BTreeMap::from([("u1".to_owned(), "c1".to_owned())]);
    let source = [
        row(
            "a",
            json!({"type":"user_message","messageId":"u1","clientMessageId":"c1","text":"hi"}),
        ),
        row(
            "b",
            json!({"type":"assistant_message","messageId":"a1","text":"ok"}),
        ),
    ];
    let copy = [
        row(
            "x",
            json!({"type":"user_message","messageId":"f1","clientMessageId":"f1","text":"hi"}),
        ),
        row(
            "y",
            json!({"type":"assistant_message","messageId":"f2","text":"ok"}),
        ),
    ];
    assert_eq!(
        translate(&source, &copy, &clients).unwrap(),
        BTreeMap::from([("f1".to_owned(), "c1".to_owned())])
    );

    let changed = [
        copy[0].clone(),
        row(
            "y",
            json!({"type":"assistant_message","messageId":"f2","text":"no"}),
        ),
    ];
    let merged = [
        copy[0].clone(),
        row(
            "y",
            json!({"type":"assistant_message","messageId":"f1","text":"ok"}),
        ),
    ];
    for broken in [&copy[..1], &changed[..], &merged[..]] {
        assert_eq!(
            translate(&source, broken, &clients).unwrap_err(),
            AgentSessionError::Failed
        );
    }
}
