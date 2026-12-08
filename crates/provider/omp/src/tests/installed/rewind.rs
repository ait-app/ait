//! Conversation rewind through the installed OMP's `branch`.
use super::super::rewind::{rewound, user_texts};
use super::*;

/// Fixture model the written session restores; OMP never calls it.
const MODEL: &str = "ait-local-fixture/fixture";

/// Write a session file of `turns` user and assistant messages in `cwd` and return its handle.
fn written_session(agent: &std::path::Path, cwd: &str, turns: usize) -> AgentPersistenceHandle {
    let id = uuid::Uuid::new_v4().to_string();
    let mut records = vec![
        json!({"type":"session","version":3,"id":id,"cwd":cwd,"timestamp":"2026-12-08T00:00:00.000Z"}),
        json!({"type":"model_change","id":"0000000m","parentId":null,
            "timestamp":"2026-12-08T00:00:00.000Z","model":MODEL}),
    ];
    let mut parent = "0000000m".to_owned();
    for turn in 1..=turns {
        for (role, content) in [
            ("user", json!(format!("question {turn}"))),
            (
                "assistant",
                json!([{"type":"text","text":format!("answer {turn}")}]),
            ),
        ] {
            let index = records.len();
            let entry = format!("{index:08x}");
            let mut message = json!({"role":role,"content":content,
                "timestamp":1_796_688_000_000_i64 + i64::try_from(index).unwrap() * 1000});
            if role == "assistant" {
                message["provider"] = json!("ait-local-fixture");
                message["model"] = json!("fixture");
                message["api"] = json!("openai-completions");
                message["stopReason"] = json!("stop");
            }
            records.push(json!({"type":"message","id":entry,"parentId":parent,
                "timestamp":format!("2026-12-08T00:00:{index:02}.000Z"),"message":message}));
            parent = entry;
        }
    }
    let directory = agent.join("sessions").join("written");
    std::fs::create_dir_all(&directory).unwrap();
    let file = directory.join(format!("2026-12-08T00-00-00-000Z_{id}.jsonl"));
    let mut lines = records
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    lines.push('\n');
    std::fs::write(&file, lines).unwrap();
    AgentPersistenceHandle {
        provider: "omp".to_owned(),
        session_id: id,
        native_handle: None,
        metadata: Some(BTreeMap::from([("sessionFile".to_owned(), json!(file))])),
    }
}

#[tokio::test]
#[ignore = "requires AIT_TEST_OMP_BIN; branches a written session without inference"]
async fn installed_omp_branches_a_written_session_before_a_user_message() {
    let root = tempfile::tempdir().unwrap();
    let program = std::env::var_os("AIT_TEST_OMP_BIN").expect("set AIT_TEST_OMP_BIN");
    let agent = root.path().join("agent");
    std::fs::create_dir_all(&agent).unwrap();
    std::fs::write(
        agent.join("models.yml"),
        json!({"providers":{"ait-local-fixture":{
        "baseUrl":"http://127.0.0.1:9/v1","api":"openai-completions","auth":"none",
        "models":[{"id":"fixture","name":"Local fixture","reasoning":false,"input":["text"],
            "contextWindow":32768,"maxTokens":1024,
            "cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0}}]}}})
        .to_string(),
    )
    .unwrap();
    let client = OmpClient {
        environment: AgentEnvironment::try_from(BTreeMap::from([
            (
                "PI_CODING_AGENT_DIR".to_owned(),
                agent.to_str().unwrap().to_owned(),
            ),
            ("OMP_PROFILE".to_owned(), String::new()),
            ("PI_PROFILE".to_owned(), String::new()),
        ]))
        .unwrap(),
        ..OmpClient::new(program.into()).with_image_directory(root.path().join("images"))
    };
    let cwd = std::fs::canonicalize(root.path()).unwrap();
    let spec = AgentSessionSpec {
        provider: "omp".to_owned(),
        cwd: cwd.to_str().unwrap().to_owned(),
        config: StoredAgentConfig::default(),
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    };
    let handle = written_session(&agent, &spec.cwd, 3);
    let source = client.inspect_session(&handle, &spec.cwd).await.unwrap();
    let users: Vec<_> = source
        .entries
        .iter()
        .filter(|entry| entry.item["type"] == "user_message")
        .collect();
    let texts = |history: &SessionHistory| -> Vec<String> {
        history
            .entries
            .iter()
            .filter_map(|entry| entry.item["text"].as_str().map(str::to_owned))
            .collect()
    };

    let second = client
        .rewind(&handle, &spec, users[1].item["messageId"].as_str().unwrap())
        .await
        .unwrap();
    let third = client.rewind(&handle, &spec, &users[2].key).await.unwrap();
    let first = client
        .rewind(&handle, &spec, users[0].item["messageId"].as_str().unwrap())
        .await
        .unwrap();

    assert_eq!(texts(&second), ["question 1", "answer 1"]);
    assert_eq!(
        texts(&third),
        ["question 1", "answer 1", "question 2", "answer 2"]
    );
    assert!(first.entries.is_empty());
    for history in [&second, &third, &first] {
        assert_ne!(history.descriptor.provider_handle_id, handle.session_id);
        assert!(!history.active);
        assert_eq!(
            client
                .inspect_session(&rewound(history), &spec.cwd)
                .await
                .unwrap()
                .entries,
            history.entries
        );
    }
    assert_eq!(
        client
            .inspect_session(&handle, &spec.cwd)
            .await
            .unwrap()
            .entries,
        source.entries
    );
    assert!(matches!(
        client.rewind(&handle, &spec, "missing").await,
        Err(AgentSessionError::Rejected)
    ));
}

#[tokio::test]
#[ignore = "requires official AIT_TEST_OMP_BIN; runs loopback-only inference"]
async fn installed_omp_rewinds_a_live_message_and_resumes_the_branch() {
    let fixture = installed_with_plugins().await;
    let (client, spec) = (&fixture.client, &fixture.spec);
    let mut session = client.create_session(spec).await.unwrap();
    let mut live = Vec::new();
    for text in ["first", "second"] {
        session.start_turn(text, &spec.config).await.unwrap();
        live.extend(user_messages(&complete(session.as_mut()).await));
    }
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();
    let source = client.inspect_session(&handle, &spec.cwd).await.unwrap();

    let history = client
        .rewind(&handle, spec, live[1].item["messageId"].as_str().unwrap())
        .await
        .unwrap();

    assert_eq!(user_texts(&history.entries), ["first"]);
    let kept = source
        .entries
        .iter()
        .position(|entry| entry.item["messageId"] == live[1].item["messageId"])
        .unwrap();
    assert_eq!(history.entries.len(), kept);
    let mut session = client
        .resume_session(&rewound(&history), spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    session.start_turn("third", &spec.config).await.unwrap();
    complete(session.as_mut()).await;
    let resumed = session.persistence().unwrap();
    session.close().await.unwrap();
    assert_eq!(resumed.session_id, history.descriptor.provider_handle_id);
    assert_eq!(
        user_texts(&client.history(&resumed, &spec.cwd).await.unwrap()),
        ["first", "third"]
    );
}
