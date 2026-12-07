use serde_json::json;

use super::*;

fn request(method: &str, params: Value) -> Request {
    Request {
        id: "request".to_owned(),
        method: method.to_owned(),
        params,
    }
}

fn visitor() -> Visitor {
    serde_json::from_value(json!({
        "user_id":"0195e6a0-0000-7000-8000-000000000001","display_name":"Vera",
        "username":"vera","group_id":"0195e6a0-0000-7000-8000-000000000002",
        "share_id":"0195e6a0-0000-7000-8000-000000000003","resource_kind":"node",
        "resource_key":"","permission":"operate",
    }))
    .expect("a center visitor")
}

#[test]
fn the_caller_replaces_any_sender_a_client_wrote_on_requests_that_carry_input() {
    let forged = json!({"kind":"owner"});
    for (method, params, input) in [
        (
            "agent.message.send.request",
            json!({"agentId":"a","text":"hi","sender":forged}),
            "",
        ),
        (
            "agent.create.request",
            json!({"config":{},"initialPrompt":"hi","sender":forged}),
            "",
        ),
        (
            "workspace.create.request",
            json!({"agent":{"config":{},"sender":forged}}),
            "/agent",
        ),
    ] {
        let named = guest(&visitor(), Some("Team".to_owned()));
        let mut stamped = request(method, params.clone());
        stamp(&mut stamped, || Some(named.clone()));
        assert_eq!(stamped.params.pointer(input).unwrap()["sender"], named);
        // A caller nobody vouches for, such as the center's automation, leaves no sender.
        let mut anonymous = request(method, params);
        stamp(&mut anonymous, || None);
        assert!(
            anonymous
                .params
                .pointer(input)
                .unwrap()
                .get("sender")
                .is_none()
        );
    }
}

#[test]
fn requests_without_input_are_left_alone_and_never_ask_who_calls() {
    for (method, params) in [
        (
            "agent.cancel.request",
            json!({"agentId":"a","sender":"kept"}),
        ),
        ("workspace.create.request", json!({"source":{}})),
        ("workspace.create.request", json!({"agent":null})),
        ("agent.message.send.request", json!("not an object")),
    ] {
        let mut untouched = request(method, params.clone());
        stamp(&mut untouched, || unreachable!("no input to sign"));
        assert_eq!(untouched.params, params);
    }
}

#[test]
fn a_guest_is_named_as_the_center_asserted_and_an_owner_by_account_once_known() {
    assert_eq!(
        guest(&visitor(), Some("Team".to_owned())),
        json!({
            "kind":"guest","userId":"0195e6a0-0000-7000-8000-000000000001",
            "username":"vera","displayName":"Vera",
            "groupId":"0195e6a0-0000-7000-8000-000000000002","groupName":"Team",
            "shareId":"0195e6a0-0000-7000-8000-000000000003",
        })
    );
    let mut direct = visitor();
    direct.group_id = None;
    direct.username = None;
    direct.display_name = None;
    assert_eq!(
        guest(&direct, None),
        json!({
            "kind":"guest","userId":"0195e6a0-0000-7000-8000-000000000001",
            "shareId":"0195e6a0-0000-7000-8000-000000000003",
        })
    );
    assert_eq!(owner(None), json!({"kind":"owner"}));
    let account = Uuid::new_v4();
    assert_eq!(
        owner(Some(account)),
        json!({"kind":"owner","userId":account})
    );
}
