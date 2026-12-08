use std::collections::BTreeMap;

use domain::agent_runtime::AgentPersistenceHandle;
use provider_core::ports::agent_session::{
    AgentClient, AgentResumePurpose, AgentSessionError, AgentTurnEvent,
};
use serde_json::{Value, json};

use super::fixture::{Fixture, next};

fn handle(fixture: &Fixture, id: &str) -> AgentPersistenceHandle {
    AgentPersistenceHandle {
        provider: "deepseek-harness".into(),
        session_id: id.into(),
        native_handle: None,
        metadata: Some(BTreeMap::from([
            ("cwd".into(), json!(fixture.spec.cwd)),
            ("transport".into(), json!("native-host")),
        ])),
    }
}

/// Two completed turns in the order the installed DSH Host writes them.
fn events() -> Vec<(&'static str, Value)> {
    let queued = |id: &str| {
        json!({"target":"next-turn","start":0,"inserted":[{"id":id,
        "role":"user","source":{"kind":"user"},"content":[{"type":"text","text":id}]}]})
    };
    let claimed = json!({"target":"next-turn","start":0,"removedCount":1,"inserted":[]});
    let user = |id: &str| {
        json!({"id":id,"role":"user","source":{"kind":"user","rpcId":id},
        "content":[{"type":"text","text":id}]})
    };
    let answer = |turn: u64, text: &str| {
        json!({"turn":turn,"step":1,"message":{"id":text,"role":"assistant",
        "content":[{"type":"text","text":text}]}})
    };
    vec![
        ("permission/preset", json!({"preset":"workspace-write"})),
        ("agent/inbox/spliced", queued("first")),
        ("turn/start", json!({"turn":1})),
        ("agent/inbox/spliced", claimed.clone()),
        ("user/message", user("first")),
        ("assistant/message", answer(1, "OK")),
        ("turn/end", json!({"turn":1,"reason":{"kind":"completed"}})),
        ("agent/inbox/spliced", queued("second")),
        ("turn/start", json!({"turn":2})),
        ("agent/inbox/spliced", claimed),
        ("user/message", user("second")),
        ("assistant/message", answer(2, "YES")),
        ("turn/end", json!({"turn":2,"reason":{"kind":"completed"}})),
    ]
}

fn records() -> Vec<Value> {
    events()
        .into_iter()
        .enumerate()
        .map(|(seq, (kind, data))| {
            json!({"type":"event","event":{"seq":seq,"type":kind,
                "time":1_700_000_000_000_u64+seq as u64,"data":data}})
        })
        .collect()
}

#[tokio::test]
async fn rewind_forks_the_prefix_before_a_live_message_and_resumes_the_fork() {
    let fixture = Fixture::new().await;
    assert_eq!(
        fixture.client.settings(&fixture.spec.config)["capabilities"]["supportsRewindConversation"],
        true
    );
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    // The fixture already holds the opening permission event at seq 0.
    for (seq, (kind, data)) in events().into_iter().enumerate().skip(1) {
        fixture.history(seq as u64, kind, data);
    }
    let live = loop {
        if let AgentTurnEvent::Timeline(entry) = next(session.as_mut()).await
            && entry.item["text"] == "second"
        {
            break entry;
        }
    };
    session.close().await.unwrap();
    let source = handle(&fixture, "session");
    let before = fixture
        .client
        .history(&source, &fixture.spec.cwd)
        .await
        .unwrap();
    let message = live.item["messageId"].as_str().unwrap();

    let history = fixture
        .client
        .rewind(&source, &fixture.spec, message)
        .await
        .unwrap();

    assert_eq!(
        fixture.requests("session/fork"),
        [json!({"request":{"sessionId":"session","atSeq":6}})]
    );
    assert_eq!(history.descriptor.provider_handle_id, "fork");
    assert_eq!(history.descriptor.cwd, fixture.spec.cwd);
    assert_eq!(
        history.parent_id, None,
        "a rewound session is an ordinary agent session, not a provider-owned child"
    );
    assert!(!history.active);
    let texts: Vec<_> = history
        .entries
        .iter()
        .map(|entry| entry.item["text"].as_str().unwrap())
        .collect();
    assert_eq!(texts, ["first", "OK"]);
    let kept = before
        .iter()
        .position(|entry| entry.item["messageId"] == message)
        .unwrap();
    assert_eq!(history.entries.len(), kept, "every earlier row survives");
    let fork = AgentPersistenceHandle {
        metadata: Some(history.resume_metadata.clone()),
        ..handle(&fixture, "fork")
    };
    assert_eq!(
        fixture
            .client
            .history(&fork, &fixture.spec.cwd)
            .await
            .unwrap(),
        history.entries,
        "the rows equal an ordinary history read of the fork"
    );
    let mut resumed = fixture
        .client
        .resume_session(&fork, &fixture.spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    assert_eq!(resumed.persistence().unwrap().session_id, "fork");
    resumed.close().await.unwrap();
    assert_eq!(fixture.requests("session/prompt"), [] as [Value; 0]);
}

/// Mirror the runtime's `inspect_native` acceptance, which refresh, import, resume by handle
/// and replacement recovery after a restart all go through.
#[tokio::test]
async fn a_rewound_session_inspects_as_an_importable_root_session() {
    let fixture = Fixture::new().await;
    fixture.seed_records(records());
    let rewound = fixture
        .client
        .rewind(&handle(&fixture, "session"), &fixture.spec, "second")
        .await
        .unwrap();
    let fork = AgentPersistenceHandle {
        metadata: Some(rewound.resume_metadata.clone()),
        ..handle(&fixture, "fork")
    };

    let inspected = fixture
        .client
        .inspect_session(&fork, &fixture.spec.cwd)
        .await
        .unwrap();

    assert_eq!(inspected.parent_id, None, "the runtime refuses children");
    assert!(!inspected.active);
    assert_eq!(inspected.descriptor.provider_handle_id, "fork");
    assert_eq!(inspected.descriptor.cwd, fixture.spec.cwd);
    assert_eq!(inspected.resume_metadata, rewound.resume_metadata);
    assert_eq!(inspected.entries, rewound.entries);
}

#[tokio::test]
async fn rewind_before_the_first_message_forks_only_session_settings() {
    let fixture = Fixture::new().await;
    fixture.seed_records(records());
    let history = fixture
        .client
        .rewind(&handle(&fixture, "session"), &fixture.spec, "first")
        .await
        .unwrap();
    assert_eq!(
        fixture.requests("session/fork"),
        [json!({"request":{"sessionId":"session","atSeq":0}})]
    );
    assert!(history.entries.is_empty());
    assert!(!history.active);
}

#[tokio::test]
async fn rewind_rejects_unknown_targets_and_active_sources_without_forking() {
    let fixture = Fixture::new().await;
    fixture.seed_records(records());
    let source = handle(&fixture, "session");
    for target in ["missing", "OK"] {
        assert_eq!(
            fixture
                .client
                .rewind(&source, &fixture.spec, target)
                .await
                .unwrap_err(),
            AgentSessionError::Rejected
        );
    }
    let mut active = records();
    active.pop();
    fixture.seed_records(active);
    assert_eq!(
        fixture
            .client
            .rewind(&source, &fixture.spec, "first")
            .await
            .unwrap_err(),
        AgentSessionError::Rejected
    );
    let foreign = AgentPersistenceHandle {
        metadata: None,
        ..source
    };
    assert_eq!(
        fixture
            .client
            .rewind(&foreign, &fixture.spec, "first")
            .await
            .unwrap_err(),
        AgentSessionError::Rejected
    );
    assert_eq!(fixture.requests("session/fork"), [] as [Value; 0]);
}

#[tokio::test]
async fn rewind_fails_cleanly_without_the_fork_endpoint_or_on_native_errors() {
    let fixture = Fixture::new().await;
    fixture.seed_records(records());
    let source = handle(&fixture, "session");
    for (scenario, error) in [
        ("404", AgentSessionError::Unavailable),
        ("rejected", AgentSessionError::Failed),
        ("500", AgentSessionError::Failed),
    ] {
        fixture.fail("session/fork", scenario);
        assert_eq!(
            fixture
                .client
                .rewind(&source, &fixture.spec, "second")
                .await
                .unwrap_err(),
            error,
            "{scenario}"
        );
    }
}

#[tokio::test]
async fn rewind_fails_when_the_fork_is_not_a_new_exact_prefix() {
    let fixture = Fixture::new().await;
    fixture.seed_records(records());
    let source = handle(&fixture, "session");
    fixture.reply("session/fork", json!({"sessionId":"session"}));
    assert_eq!(
        fixture
            .client
            .rewind(&source, &fixture.spec, "second")
            .await
            .unwrap_err(),
        AgentSessionError::Failed,
        "the source must never be returned as its own rewind"
    );
    let mut kept_target = records();
    kept_target.push(
        json!({"type":"event","event":{"seq":13,"type":"session/end-seed",
        "time":1_700_000_000_013_u64,"data":{"inherited":true}}}),
    );
    fixture.seed_fork("diverged", kept_target);
    fixture.reply("session/fork", json!({"sessionId":"diverged"}));
    assert_eq!(
        fixture
            .client
            .rewind(&source, &fixture.spec, "second")
            .await
            .unwrap_err(),
        AgentSessionError::Failed,
        "a fork that kept the selected message is not a rewind"
    );
}

#[tokio::test]
async fn acp_transport_does_not_offer_rewind() {
    let fixture = Fixture::new().await;
    let client = fixture.client.clone().with_acp_profile();
    assert_eq!(
        client.settings(&fixture.spec.config)["capabilities"]["supportsRewindConversation"],
        false
    );
    assert_eq!(
        client
            .rewind(&handle(&fixture, "session"), &fixture.spec, "first")
            .await
            .unwrap_err(),
        AgentSessionError::Unavailable
    );
}
