//! Fake CLI tests exercise the entire process lifetime, including the bootstrap turn.

use std::fs;
use std::os::unix::fs::PermissionsExt;

use provider_core::ports::agent_session::AgentTurnEvent;
use provider_core::protocol::prompt::{AgentPrompt, PromptImage};

use super::*;

const THREAD: &str = "d9c823b4-d6be-44e4-8f04-6fbeff1381b3";

struct Fixture {
    root: tempfile::TempDir,
    client: CodexCloudClient,
    spec: AgentSessionSpec,
}

impl Fixture {
    fn new(origins: &[&str], saved: bool) -> Self {
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().canonicalize().unwrap();
        let program = cwd.join("codex");
        fs::write(&program, include_str!("../../tests/fixtures/codex.py")).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
        let mut members = Vec::new();
        for (i, origin) in origins.iter().enumerate() {
            let path = cwd.join(format!("member{i}"));
            repository(&path, origin);
            members.push(path);
        }
        let client = CodexCloudClient::new(program, &cwd.join("images"), move |id| {
            (id == "registered").then(|| members.clone())
        });
        let spec = AgentSessionSpec {
            provider: PROVIDER.to_owned(),
            cwd: cwd.to_string_lossy().into_owned(),
            config: StoredAgentConfig {
                feature_values: saved
                    .then(|| [("environmentId".to_owned(), json!("env_123"))].into()),
                model: Some("test-model".to_owned()),
                ..StoredAgentConfig::default()
            },
            workspace_id: Some("registered".to_owned()),
            confinement: None,
            prompt_suggestions: false,
        };
        Self { root, client, spec }
    }

    fn calls(&self) -> Vec<Value> {
        fs::read_to_string(self.root.path().join("calls"))
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    fn confirm(&self, value: &Value) {
        fs::write(self.root.path().join("confirmation"), value.to_string()).unwrap();
    }

    async fn models(&self) -> Vec<Value> {
        self.client.discover(&self.spec.cwd).await.unwrap().models
    }
}

fn repository(path: &Path, origin: &str) {
    fs::create_dir_all(path).unwrap();
    for args in [vec!["init", "-q"], vec!["remote", "add", "origin", origin]] {
        assert!(
            std::process::Command::new("git")
                .args(args)
                .current_dir(path)
                .status()
                .unwrap()
                .success()
        );
    }
}

async fn next(session: &mut dyn AgentSession) -> AgentTurnEvent {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Some(event) = session.poll_turn().unwrap() {
                return event;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap()
}

async fn drain(session: &mut dyn AgentSession, success: bool) -> Vec<Value> {
    let mut entries = Vec::new();
    loop {
        match next(session).await {
            AgentTurnEvent::Timeline(entry) => entries.push(entry.item),
            AgentTurnEvent::RuntimeInfo(info) => {
                assert_eq!(info.session_id.as_deref(), Some(THREAD));
            }
            AgentTurnEvent::Completed(answer) => {
                assert!(success);
                assert_eq!(answer.as_deref(), Some("Done"));
                break;
            }
            AgentTurnEvent::Failed => {
                assert!(!success);
                break;
            }
            other => panic!("unexpected event {other:?}"),
        }
    }
    entries
}

#[tokio::test]
async fn cloud_model_choices() {
    let fixture = Fixture::new(&[], true);
    let Fixture { client, spec, .. } = &fixture;
    let models = fixture.models().await;
    assert_eq!(
        models,
        vec![
            json!({
                "provider":"codex-cloud","id":"default",
                "label":"Cloud default","isDefault":true
            }),
            json!({
                "provider":"codex-cloud","id":"test-model",
                "label":"Test Model","isDefault":false
            }),
            json!({
                "provider":"codex-cloud","id":"second-model",
                "label":"second-model","isDefault":false
            }),
        ]
    );
    let mut session = client.create_session(spec).await.unwrap();
    let mut chosen = spec.config.clone();
    chosen.model = models[2]["id"].as_str().map(str::to_owned);
    session.start_turn("task", &chosen).await.unwrap();
    drain(&mut *session, true).await;
    assert_eq!(session.runtime_info().await.unwrap().model, chosen.model);
    assert_eq!(
        fixture.calls()[0]["args"],
        json!([
            "exec",
            "--cloud",
            "--json",
            "--skip-git-repo-check",
            "--env",
            "env_123",
            "--model",
            "second-model",
            "--",
            "-"
        ])
    );
}

#[tokio::test]
async fn cloud_model_choices_limit_efforts_to_the_cli_and_model() {
    let fixture = Fixture::new(&[], false);
    fs::write(
        fixture.root.path().join("exec-help"),
        "--cloud --env --json --model --effort",
    )
    .unwrap();
    let models = fixture.models().await;
    assert_eq!(models[0]["thinkingOptions"][2]["id"], "high");
    assert_eq!(
        models[1]["thinkingOptions"],
        json!([
            {"id":"medium","label":"medium"}, {"id":"high","label":"high"}
        ])
    );
    assert_eq!(models[1]["defaultThinkingOptionId"], "high");
    assert!(models[2].get("thinkingOptions").is_none());
}

#[tokio::test]
async fn cloud_model_choices_fall_back_to_server_selection_without_overriding_it() {
    let mut fixture = Fixture::new(&[], true);
    let catalog = fixture.root.path().join("models.json");
    for invalid in ["not JSON", r#"{"models":[]}"#, r#"{"models":"invalid"}"#] {
        fs::write(&catalog, invalid).unwrap();
        let models = fixture.models().await;
        assert_eq!(models.len(), 1);
        assert_eq!(models[0]["id"], "default");
        assert_eq!(models[0]["isDefault"], true);
    }
    fixture.spec.config.model = Some("default".into());
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    session
        .start_turn("task", &fixture.spec.config)
        .await
        .unwrap();
    drain(&mut *session, true).await;
    assert_eq!(
        fixture.calls()[0]["args"],
        json!([
            "exec",
            "--cloud",
            "--json",
            "--skip-git-repo-check",
            "--env",
            "env_123",
            "--",
            "-"
        ])
    );
}

#[tokio::test]
async fn cloud_model_choices_require_the_model_flag() {
    let fixture = Fixture::new(&[], false);
    fs::write(
        fixture.root.path().join("exec-help"),
        "--cloud --env --json --model-provider --effort-limit",
    )
    .unwrap();
    let models = fixture.models().await;
    assert_eq!(models.len(), 1);
    assert_eq!(models[0]["id"], "default");
    assert!(models[0].get("thinkingOptions").is_none());
}

#[tokio::test]
async fn legacy_cloud_handles_reopen_with_structured_state_in_metadata() {
    let fixture = Fixture::new(&[], true);
    let Fixture { client, spec, .. } = &fixture;
    for (session_id, state) in [
        (format!("draft:{THREAD}"), json!({"draft":true})),
        (
            THREAD.to_owned(),
            json!({"environmentId":"env_123","model":"test-model","preparing":false}),
        ),
    ] {
        let legacy = AgentPersistenceHandle {
            provider: PROVIDER.to_owned(),
            session_id,
            native_handle: Some(state.clone()),
            metadata: None,
        };
        let session = client
            .resume_session(&legacy, spec, AgentResumePurpose::Interactive)
            .await
            .unwrap();
        let handle = session.persistence().unwrap();
        assert_eq!(handle.session_id, legacy.session_id);
        assert!(handle.native_handle.is_none());
        assert_eq!(handle.metadata.unwrap()["cloudBinding"], state);
    }
}

#[tokio::test]
async fn auto_creates_once_and_resumes_by_uuid_even_after_close() {
    let fixture = Fixture::new(&[], false);
    let Fixture { client, spec, .. } = &fixture;
    repository(Path::new(&spec.cwd), "git@github.com:Org/Code.git");
    assert!(client.is_available().await.unwrap());
    assert_eq!(
        client.draft_features(spec).await.unwrap()[0]["value"],
        "auto"
    );
    let mut session = client.create_session(spec).await.unwrap();
    assert!(
        session
            .persistence()
            .unwrap()
            .session_id
            .starts_with("draft:")
    );
    assert!(!fixture.root.path().join("calls").exists());
    let mut prompt = AgentPrompt::text("first\n--cloud");
    prompt.client_message_id = Some("receipt".to_owned());
    session.start_input(&prompt, &spec.config).await.unwrap();
    assert!(session.start_turn("busy", &spec.config).await.is_err());
    let entries = drain(&mut *session, true).await;
    assert_eq!(entries.len(), 3);
    assert_eq!(entries[0]["clientMessageId"], "receipt");
    assert_eq!(entries[1]["text"], "Working");
    assert_eq!(entries[2]["text"], "Done");
    let handle = session.persistence().unwrap();
    assert_eq!(handle.session_id, THREAD);
    session.close().await.unwrap();
    let mut restored = client
        .resume_session(&handle, spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    let mut changed = spec.config.clone();
    changed.model = None;
    assert!(restored.validate_config_update(&changed).is_err());
    restored.start_turn("second", &spec.config).await.unwrap();
    let more = drain(&mut *restored, true).await;
    assert_ne!(entries[2]["messageId"], more[2]["messageId"]);
    let calls = fixture.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(
        calls[0]["args"],
        json!([
            "exec",
            "--cloud",
            "--json",
            "--model",
            "test-model",
            "--",
            "-"
        ])
    );
    assert_eq!(calls[0]["text"], prompt.text);
    assert_eq!(calls[1]["args"][1], "resume");
    assert_eq!(calls[1]["text"], "second");
    restored
        .start_turn("wrong-thread", &spec.config)
        .await
        .unwrap();
    drain(&mut *restored, false).await;
    assert_eq!(restored.persistence(), Some(handle));
}

#[tokio::test]
async fn saved_environment_without_git_accepts_images_and_rejects_output_schema() {
    let fixture = Fixture::new(&[], true);
    let spec = &fixture.spec;
    let features = fixture.client.draft_features(spec).await.unwrap();
    assert_eq!(features[0]["value"], "env_123");
    assert_eq!(features[0]["options"][1]["id"], "env_123");
    let mut session = fixture.client.create_session(spec).await.unwrap();
    let mut prompt = AgentPrompt::text("inspect");
    prompt.images.push(PromptImage {
        data: "AQID".into(),
        mime_type: "image/png".into(),
    });
    prompt.output_schema = Some(json!({}));
    assert!(session.start_input(&prompt, &spec.config).await.is_err());
    prompt.output_schema = None;
    session.start_input(&prompt, &spec.config).await.unwrap();
    let entries = drain(&mut *session, true).await;
    let args = fixture.calls()[0]["args"].clone();
    assert_eq!(args[3], "--skip-git-repo-check");
    assert_eq!(args[4], "--env");
    assert_eq!(args[5], "env_123");
    assert_eq!(args[8], "--image");
    assert_eq!(args[9], entries[0]["imageSources"][0]);
}

#[tokio::test]
async fn both_modes_prepare_every_registered_origin_in_one_thread_before_the_task() {
    for saved in [false, true] {
        let fixture = Fixture::new(
            &[
                "git@github.com:one/api.git",
                "https://user:ignored@github.com/two/api.git",
            ],
            saved,
        );
        repository(
            &fixture.root.path().join("unregistered"),
            "git@github.com:extra/repo.git",
        );
        fixture.confirm(&json!({"one/api":"a".repeat(40),"two/api":"b".repeat(40)}));
        let spec = &fixture.spec;
        let mut session = fixture.client.create_session(spec).await.unwrap();
        session
            .start_turn("actual task", &spec.config)
            .await
            .unwrap();
        let entries = drain(&mut *session, true).await;
        assert_eq!(entries.len(), 4);
        assert_eq!(entries[1]["type"], "notification");
        assert!(
            entries[1]["message"]
                .as_str()
                .unwrap()
                .contains("one/api, two/api")
        );
        session.start_turn("follow up", &spec.config).await.unwrap();
        drain(&mut *session, true).await;
        let calls = fixture.calls();
        assert_eq!(calls.len(), 3);
        let preparation = calls[0]["text"].as_str().unwrap();
        assert!(preparation.contains("https://github.com/one/api"));
        assert!(preparation.contains("https://github.com/two/api"));
        for hidden in ["ignored", "actual task", "extra/repo", &spec.cwd] {
            assert!(!preparation.contains(hidden));
        }
        if saved {
            assert_eq!(calls[0]["args"][5], "env_123");
        } else {
            assert_eq!(calls[0]["cwd"], format!("{}/member0", spec.cwd));
        }
        assert_eq!(calls[1]["args"][1], "resume");
        assert_eq!(calls[1]["text"], "actual task");
        assert_eq!(calls[2]["text"], "follow up");
    }
}

#[tokio::test]
async fn missing_confirmation_persists_an_unprepared_thread_and_never_sends_task() {
    let fixture = Fixture::new(&["git@github.com:o/a", "git@github.com:o/b"], false);
    fixture.confirm(&json!({"o/a":"a".repeat(40)}));
    let spec = &fixture.spec;
    let mut session = fixture.client.create_session(spec).await.unwrap();
    session.start_turn("task", &spec.config).await.unwrap();
    drain(&mut *session, false).await;
    assert_eq!(session.failure_message().unwrap(), repositories::INCOMPLETE);
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();
    let mut restored = fixture
        .client
        .resume_session(&handle, spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    restored.start_turn("second", &spec.config).await.unwrap();
    drain(&mut *restored, false).await;
    let calls = fixture.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0]["text"], calls[1]["text"]);
    assert_eq!(calls[1]["args"][1], "resume");
}

#[tokio::test]
async fn invalid_auto_origin_or_one_unsupported_member_blocks_all_submission() {
    for origins in [
        vec![],
        vec!["git@github.com:a/b", "https://example.org/a/c"],
    ] {
        let fixture = Fixture::new(&origins, false);
        let spec = &fixture.spec;
        let mut session = fixture.client.create_session(spec).await.unwrap();
        session.start_turn("task", &spec.config).await.unwrap();
        drain(&mut *session, false).await;
        assert!(!fixture.root.path().join("calls").exists());
    }
}

#[tokio::test]
async fn a_model_rejection_before_thread_creation_keeps_the_draft_editable() {
    let fixture = Fixture::new(&[], true);
    let Fixture { client, spec, .. } = &fixture;
    let mut session = client.create_session(spec).await.unwrap();
    let draft = session.persistence();
    session
        .start_turn("unsupported-model", &spec.config)
        .await
        .unwrap();
    drain(&mut *session, false).await;
    let reason = session.failure_message().unwrap();
    assert!(reason.contains("Cloud default"));
    assert!(!reason.contains("private"));
    assert_eq!(session.persistence(), draft);
    assert_eq!(fixture.calls().len(), 1);

    let mut updated = spec.config.clone();
    updated.model = Some("default".into());
    session.start_turn("retry", &updated).await.unwrap();
    drain(&mut *session, true).await;
    assert_eq!(session.runtime_info().await.unwrap().model, updated.model);
}

#[tokio::test]
async fn failures_do_not_leak_diagnostics_or_repeat_the_request() {
    for input in ["approval", "disconnect", "failed", "late-error"] {
        let fixture = Fixture::new(&[], true);
        let spec = &fixture.spec;
        let mut session = fixture.client.create_session(spec).await.unwrap();
        session.start_turn(input, &spec.config).await.unwrap();
        drain(&mut *session, false).await;
        let reason = session.failure_message().unwrap();
        assert!(!reason.contains("private"));
        if input == "approval" {
            assert!(reason.starts_with(events::APPROVAL));
            assert!(reason.contains(THREAD));
        }
        assert_eq!(session.persistence().unwrap().session_id, THREAD);
        assert_eq!(fixture.calls().len(), 1);
    }
}

#[tokio::test]
async fn interrupt_targets_the_active_process_and_preserves_the_thread() {
    let fixture = Fixture::new(&[], true);
    let spec = &fixture.spec;
    let mut session = fixture.client.create_session(spec).await.unwrap();
    let turn = session.start_turn("wait", &spec.config).await.unwrap();
    assert!(matches!(
        next(&mut *session).await,
        AgentTurnEvent::Timeline(_)
    ));
    assert!(matches!(
        next(&mut *session).await,
        AgentTurnEvent::RuntimeInfo(_)
    ));
    assert!(session.cancel_turn("another turn").await.is_err());
    session.cancel_turn(&turn).await.unwrap();
    assert_eq!(next(&mut *session).await, AgentTurnEvent::Cancelled);
    assert_eq!(session.persistence().unwrap().session_id, THREAD);
}

#[tokio::test]
async fn host_reopens_empty_drafts_and_keeps_the_cloud_identity_and_timeline_across_restarts() {
    use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;
    use provider::service::agent_manager::AgentManager;
    use provider::storage::timeline::Timeline;
    use provider::testing::{Manager, timeline_entries};
    use provider_core::protocol::agent_config::{ConfigPatch, NullableSetting};

    let fixture = Fixture::new(&[], true);
    let registry = fixture.root.path().join("agents.json");
    let timeline = Timeline::open(&fixture.root.path().join("timeline.sqlite")).unwrap();
    let restart = || {
        let store = FileBackedAgentRuntimeRegistry::new(registry.clone());
        let mut host =
            Manager::new(AgentManager::new(Box::new(store)).with_timeline(timeline.clone()));
        host.register(Box::new(fixture.client.clone())).unwrap();
        host
    };
    let mut host = restart();
    host.create("agent", &fixture.spec).await.unwrap();
    host.close_all().await.unwrap();
    assert!(!fixture.root.path().join("calls").exists());

    for (input, pending) in [("initial", true), ("follow-up", false)] {
        let mut host = restart();
        // A freshly started Host can receive a model change before reopening the writer.
        let model = if pending {
            "second-model"
        } else {
            "test-model"
        };
        let patch = ConfigPatch {
            model_id: NullableSetting::Set(model.to_owned()),
            ..ConfigPatch::default()
        };
        assert_eq!(host.configure("agent", &patch).await.is_ok(), pending);
        let restored = host.resume("agent").await.unwrap();
        assert_eq!(
            restored.config.unwrap().model.as_deref(),
            Some("second-model")
        );
        let id = restored.persistence.unwrap().session_id;
        if pending {
            assert!(id.starts_with("draft:"));
        } else {
            assert_eq!(id, THREAD);
        }
        host.send("agent", input).await.unwrap();
        tokio::time::timeout(Duration::from_secs(10), async {
            while host.active_turn("agent").is_some() {
                host.poll().await.unwrap();
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(host.last_message("agent"), Some("Done"));
        host.close_all().await.unwrap();
    }
    let calls = fixture.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[1]["args"][1], "resume");
    let (_, entries) = timeline_entries(&timeline, "agent").unwrap();
    assert_eq!(
        entries
            .iter()
            .filter(|entry| entry.item["text"] == "Done")
            .count(),
        2
    );
}

#[tokio::test]
async fn a_missing_member_never_falls_back_to_the_parent_repository() {
    let mut fixture = Fixture::new(&[], true);
    let cwd = Path::new(&fixture.spec.cwd);
    repository(cwd, "git@github.com:other/parent");
    let empty = cwd.join("missing-member");
    fs::create_dir(&empty).unwrap();
    fixture.client.members = Arc::new(move |_| Some(vec![empty.clone()]));
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    session
        .start_turn("task", &fixture.spec.config)
        .await
        .unwrap();
    drain(&mut *session, false).await;
    assert_eq!(
        session.failure_message().unwrap(),
        repositories::MEMBER_ERROR
    );
    assert!(!fixture.root.path().join("calls").exists());
}
