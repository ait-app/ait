use super::*;

/// The native reply to the question form, as the fake peer logged it.
fn reply(directory: &TempDir) -> Vec<Value> {
    logs(directory)
        .into_iter()
        .filter(|frame| frame["rpc"]["id"] == 41)
        .map(|frame| frame["rpc"].clone())
        .collect()
}

#[tokio::test]
async fn the_client_declares_form_elicitation_so_questions_arrive_as_forms() {
    let (directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    session.close().await.unwrap();

    let frames = logs(&directory);
    let initialize = frames
        .iter()
        .find(|frame| frame["rpc"]["method"] == "initialize")
        .unwrap();
    assert_eq!(
        initialize["rpc"]["params"]["clientCapabilities"],
        json!({"elicitation":{"form":{}}})
    );
}

#[tokio::test]
async fn a_native_question_waits_for_the_user_and_returns_native_answers() {
    let (directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    session.start_turn("question", &spec.config).await.unwrap();

    let request = permission(&mut session).await;
    let id = request["id"].as_str().unwrap();
    assert_eq!(request["kind"], "question");
    assert_eq!(request["provider"], PROVIDER);
    assert_eq!(request["metadata"]["toolCallId"], "ask");
    let questions = request["input"]["questions"].as_array().unwrap();
    assert_eq!(
        questions
            .iter()
            .map(|question| (&question["header"], &question["question"]))
            .collect::<Vec<_>>(),
        [
            (&json!("Q1"), &json!("Which database?")),
            (&json!("Q2"), &json!("Which tools?")),
            (&json!("Q3"), &json!("What should it be called?")),
        ]
    );
    assert_eq!(
        questions[0]["options"],
        json!([{"label":"Postgres"},{"label":"SQLite"}])
    );
    assert_eq!(session.pending_permissions(), vec![request.clone()]);
    assert_eq!(
        session.permission_requester(id),
        provider_core::ports::controls::PermissionRequester::Session
    );
    assert!(reply(&directory).is_empty());

    let response = json!({"behavior":"allow","updatedInput":{"questions":questions,
        "answers":{"Q1":"SQLite","Q2":["Rust","Bazel"],"Q3":"ait"}}});
    assert!(
        session
            .prepare_permission_response(id, &response)
            .unwrap()
            .is_none()
    );
    session.respond_permission(id, &response).await.unwrap();

    let content = json!({"q1":"opt-lite","q2":["opt-rust"],"q2_other":"Bazel","q3_other":"ait"});
    let events = finish(&mut session).await;
    assert_eq!(
        events.last(),
        Some(&AgentTurnEvent::Completed(Some(
            "question accept q1=opt-lite q2=opt-rust q2_other=Bazel q3_other=ait".to_owned()
        )))
    );
    assert_eq!(session.pending_permissions(), [] as [Value; 0]);
    assert_eq!(
        events
            .iter()
            .filter(|event| matches!(event,
                AgentTurnEvent::PermissionResolved(resolved) if resolved == id
            ))
            .count(),
        1
    );
    assert_eq!(
        reply(&directory),
        [json!({"jsonrpc":"2.0","id":41,"result":{"action":"accept","content":content}})]
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn invalid_answers_keep_the_question_pending() {
    let (directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    session.start_turn("question", &spec.config).await.unwrap();
    let request = permission(&mut session).await;
    let id = request["id"].as_str().unwrap();

    for response in [
        json!({"behavior":"allow","updatedInput":{"answers":{"Q9":"SQLite"}}}),
        json!({"behavior":"allow","updatedInput":{"answers":{"Q1":["SQLite"]}}}),
        json!({"behavior":"allow","selectedActionId":"yes"}),
    ] {
        assert_eq!(
            session.prepare_permission_response(id, &response),
            Err(AgentSessionError::Rejected)
        );
        assert_eq!(
            session.respond_permission(id, &response).await,
            Err(AgentSessionError::Rejected)
        );
        assert_eq!(session.pending_permissions(), vec![request.clone()]);
    }
    assert!(reply(&directory).is_empty());

    session
        .respond_permission(
            id,
            &json!({"behavior":"allow","updatedInput":{"answers":{"Q1":"Postgres"}}}),
        )
        .await
        .unwrap();
    assert!(matches!(
        finish(&mut session).await.last(),
        Some(AgentTurnEvent::Completed(_))
    ));
    assert_eq!(
        reply(&directory)[0]["result"],
        json!({"action":"accept","content":{"q1":"opt-pg"}})
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn dismissing_a_question_declines_it_without_a_permission_notice() {
    let (directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    session.start_turn("question", &spec.config).await.unwrap();
    let request = permission(&mut session).await;

    session
        .respond_permission(request["id"].as_str().unwrap(), &json!({"behavior":"deny"}))
        .await
        .unwrap();

    let events = finish(&mut session).await;
    assert_eq!(
        events.last(),
        Some(&AgentTurnEvent::Completed(Some(
            "question decline".to_owned()
        )))
    );
    assert!(!events.iter().any(|event| matches!(event,
        AgentTurnEvent::Timeline(entry) if entry.item["type"] == "notification"
    )));
    assert_eq!(reply(&directory)[0]["result"], json!({"action":"decline"}));
    session.close().await.unwrap();
}

#[tokio::test]
async fn cancelling_a_question_withdraws_the_form_before_the_turn() {
    let (directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    let turn = session.start_turn("question", &spec.config).await.unwrap();
    let request = permission(&mut session).await;

    session.cancel_turn(&turn).await.unwrap();

    let events = finish(&mut session).await;
    assert_eq!(events.last(), Some(&AgentTurnEvent::Cancelled));
    assert_eq!(session.pending_permissions(), [] as [Value; 0]);
    assert_eq!(
        events
            .iter()
            .filter(|event| matches!(event,
                AgentTurnEvent::PermissionResolved(id) if *id == request["id"]
            ))
            .count(),
        1
    );
    let frames = logs(&directory);
    let withdrawal = frames
        .iter()
        .position(|frame| frame["rpc"]["id"] == 41)
        .unwrap();
    let cancel = frames
        .iter()
        .position(|frame| frame["rpc"]["method"] == "session/cancel")
        .unwrap();
    assert!(withdrawal < cancel);
    assert_eq!(
        frames[withdrawal]["rpc"]["result"],
        json!({"action":"cancel"})
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn a_form_the_question_ui_cannot_show_is_refused_so_agy_asks_in_chat() {
    let (directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    session
        .start_turn("question-unsupported", &spec.config)
        .await
        .unwrap();

    let events = finish(&mut session).await;

    assert_eq!(
        events.last(),
        Some(&AgentTurnEvent::Completed(Some(
            "Which database?".to_owned()
        )))
    );
    assert!(
        !events
            .iter()
            .any(|event| matches!(event, AgentTurnEvent::PermissionRequested(_)))
    );
    assert_eq!(
        reply(&directory),
        [json!({"jsonrpc":"2.0","id":41,
            "error":{"code":-32602,"message":"Unsupported elicitation form"}})]
    );
    session.close().await.unwrap();
}
