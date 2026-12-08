use super::*;

fn notification(method: &str, params: Value) -> Value {
    let mut message = json!({ "method": method });
    message["params"] = params;
    message
}

fn answer(fork: &str, text: &str) -> Value {
    notification(
        "item/completed",
        json!({"threadId":fork,"turnId":"t","item":{"type":"agentMessage","id":"a","text":text}}),
    )
}

fn completed(fork: &str, status: &str) -> Value {
    notification(
        "turn/completed",
        json!({"threadId":fork,"turn":{"id":"t","status":status}}),
    )
}

/// Route `messages` of fork `fork` to a fresh prediction, returning the last routing.
fn predicted(messages: &[Value], idle: bool) -> Option<Routed> {
    let mut prediction = Prediction::new(true);
    prediction.forked("fork");
    messages
        .iter()
        .map(|message| prediction.route(message["method"].as_str().unwrap(), message, idle))
        .last()
        .flatten()
}

#[test]
fn only_a_completed_turn_of_a_session_opened_to_predict_is_followed_by_a_prediction() {
    let mut prediction = Prediction::new(true);
    prediction.turn_ended(true);
    assert!(prediction.take_due(true));
    assert!(!prediction.take_due(true));

    prediction.turn_ended(true);
    // A turn that already runs makes the prediction stale before it is requested.
    assert!(!prediction.take_due(false));
    assert!(!prediction.take_due(true));

    prediction.turn_ended(false);
    assert!(!prediction.take_due(true));

    let mut disabled = Prediction::new(false);
    disabled.turn_ended(true);
    assert!(!disabled.take_due(true));
}

#[test]
fn a_fork_reports_its_trimmed_answer_once_its_turn_completes_while_the_session_is_idle() {
    let answered = [
        answer("fork", "  commit this\n"),
        completed("fork", "completed"),
    ];
    assert_eq!(
        predicted(&answered, true),
        Some(Routed::Predicted("commit this".to_owned()))
    );
    // A session turn that started meanwhile, silence and a failed fork turn predict nothing.
    assert_eq!(predicted(&answered, false), Some(Routed::Consumed));
    for messages in [
        vec![answer("fork", " \n "), completed("fork", "completed")],
        vec![completed("fork", "completed")],
        vec![answer("fork", "commit this"), completed("fork", "failed")],
    ] {
        assert_eq!(predicted(&messages, true), Some(Routed::Consumed));
    }
}

#[test]
fn every_event_of_a_fork_is_its_own_and_its_requests_are_declined() {
    let mut prediction = Prediction::new(true);
    let started = notification("thread/started", json!({"thread":{"id":"fork"}}));
    assert_eq!(prediction.route("thread/started", &started, true), None);
    prediction.forked("fork");
    assert_eq!(
        prediction.route("thread/started", &started, true),
        Some(Routed::Consumed)
    );
    let usage = notification("thread/tokenUsage/updated", json!({"threadId":"fork"}));
    assert_eq!(
        prediction.route("thread/tokenUsage/updated", &usage, true),
        Some(Routed::Consumed)
    );
    let approval = json!({"id":7,"method":"item/commandExecution/requestApproval",
        "params":{"threadId":"fork","turnId":"t","itemId":"i"}});
    assert_eq!(
        prediction.route("item/commandExecution/requestApproval", &approval, true),
        Some(Routed::Decline(json!({"decision":"decline"})))
    );
    let own = notification(
        "turn/completed",
        json!({"threadId":"session","turn":{"id":"t"}}),
    );
    assert_eq!(prediction.route("turn/completed", &own, true), None);
}

#[test]
fn a_fork_of_an_earlier_turn_stays_apart_but_predicts_nothing() {
    let mut prediction = Prediction::new(true);
    prediction.forked("fork");
    prediction.route("item/completed", &answer("fork", "commit this"), true);
    prediction.turn_ended(true);
    assert_eq!(
        prediction.route("turn/completed", &completed("fork", "completed"), true),
        Some(Routed::Consumed)
    );

    for fork in 0..FORKS {
        prediction.forked(&format!("later-{fork}"));
    }
    assert_eq!(
        prediction.route("turn/completed", &completed("fork", "completed"), true),
        None
    );
}
