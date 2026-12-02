use super::*;
use crate::device::test_support::{Fixture, binding, declaration, response};
use axum::http::StatusCode;

#[tokio::test]
async fn desktop_ice_validates_expiry_and_sends_only_the_scoped_device_token() {
    let session = Uuid::new_v4();
    let tokens = decode_tokens(response(&declaration())).unwrap();
    let urls = [
        "turns:relay.test:3478?transport=tcp",
        "turn:[::1]:3478?transport=udp",
    ];
    let server = json!({"urls":urls,"username":"temporary-user","credential":"temporary-password"});
    let expiry = Utc::now().timestamp() + 3600;
    let fixture = Fixture::new(vec![
        (
            StatusCode::OK,
            json!({"iceServers":[server],"expiresAt":expiry}),
        ),
        (StatusCode::OK, json!({"iceServers":[server],"expiresAt":1})),
        (
            StatusCode::OK,
            json!({"iceServers":[{"urls":["https://wrong.test"]}],"expiresAt":expiry}),
        ),
        (
            StatusCode::OK,
            json!({"iceServers":[{"urls":urls}],"expiresAt":expiry}),
        ),
        (StatusCode::OK, json!({"iceServers":[],"expiresAt":0})),
        (StatusCode::FORBIDDEN, json!({"error":{"code":"forbidden"}})),
    ])
    .await;
    let valid = fixture.center.desktop_ice(&tokens, session).await.unwrap();
    assert_eq!(serde_json::to_value(&valid).unwrap(), json!([server]));
    assert!(!format!("{valid:?}").contains("temporary-"));
    for _ in 0..3 {
        assert_eq!(
            fixture
                .center
                .desktop_ice(&tokens, session)
                .await
                .unwrap_err(),
            Error::Protocol
        );
    }
    assert!(
        fixture
            .center
            .desktop_ice(&tokens, session)
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        fixture
            .center
            .desktop_ice(&tokens, session)
            .await
            .unwrap_err(),
        Error::Unauthorized
    );
    let seen = fixture.seen.lock().unwrap();
    let expected_path = format!("/v1/node-sessions/{session}/desktop-ice");
    let expected_bearer = format!("Bearer {}", tokens.access_token.expose_secret());
    assert!(
        seen.calls
            .iter()
            .all(|(path, body, bearer)| path == &expected_path
                && *body == json!({})
                && bearer.as_ref() == Some(&expected_bearer))
    );
}

#[tokio::test]
async fn exchanges_poll_enrollment_and_refresh_without_user_api_access() {
    let machine = declaration();
    let wire = response(&machine);
    let fixture = Fixture::new(vec![
        (StatusCode::OK, json!({"device_code":"b".repeat(64),"user_code":"ABCD-1234-EF56","verification_uri":VERIFICATION_URI,"expires_in":600,"interval":5})),
        (StatusCode::OK, wire.clone()), (StatusCode::OK, wire.clone()), (StatusCode::OK, wire.clone()), (StatusCode::NO_CONTENT, Value::Null),
    ]).await;
    let request_id = Uuid::new_v4();
    let auth = fixture.center.authorize(&machine).await.unwrap();
    assert_eq!(auth.user_code, "ABCD-1234-EF56");
    assert!(!format!("{auth:?}").contains(&"b".repeat(64)));
    let tokens = fixture
        .center
        .poll(&auth.device_code, request_id)
        .await
        .unwrap();
    fixture
        .center
        .enroll(&"enrollment.jwt.secret".into(), request_id, &machine)
        .await
        .unwrap();
    fixture
        .center
        .refresh(&tokens.credential.refresh_token, request_id)
        .await
        .unwrap();
    fixture
        .center
        .revoke(&tokens.credential.refresh_token)
        .await
        .unwrap();
    let seen = fixture.seen.lock().unwrap();
    assert_eq!(seen.calls.len(), 5);
    assert_eq!(seen.calls[0].1["client_id"], "ait-daemon");
    assert_eq!(seen.calls[1].1["request_id"], request_id.to_string());
    assert!(seen.calls.iter().all(|(_, _, auth)| auth.is_none()));
}

#[tokio::test]
async fn validates_runtime_binding_and_uses_latest_access_token_for_lease_and_close() {
    let machine = declaration();
    let wire = response(&machine);
    let tokens = decode_tokens(wire.clone()).unwrap();
    let session = Uuid::new_v4();
    let fixture = Fixture::new(vec![
        (StatusCode::OK, json!({"node_id":wire["node_id"],"host_id":wire["host_id"],"server_id":machine.server_id,"node_session_id":session,
            "lease_duration_seconds":60,"renew_after_seconds":20,"hub_features":["lease"]})),
        (StatusCode::OK, json!({"lease_until":Utc::now()+chrono::Duration::seconds(60),"renew_after_seconds":20})),
        (StatusCode::NO_CONTENT, Value::Null),
    ]).await;
    fixture
        .center
        .os_version
        .set(os_version_header("Ubuntu 24.04"))
        .unwrap();
    let instance = Uuid::new_v4();
    assert_eq!(
        fixture
            .center
            .register(&tokens, &machine, instance, Uuid::new_v4())
            .await
            .unwrap()
            .id,
        session
    );
    fixture.center.renew(&tokens, session).await.unwrap();
    fixture.center.close(&tokens, session).await.unwrap();
    let seen = fixture.seen.lock().unwrap();
    assert_eq!(
        seen.calls[0].1["installation_id"],
        machine.server_id.to_string()
    );
    assert_eq!(
        seen.calls[0].1["runtime"]["instance_id"],
        instance.to_string()
    );
    assert!(
        seen.calls
            .iter()
            .all(|(_, _, auth)| auth.as_deref() == Some("Bearer jwt.device.secret"))
    );
    assert_eq!(seen.calls[0].1["hostname"], json!(fixture.center.hostname));
    assert!(seen.calls[0].1.get("os_version").is_none());
    assert_eq!(
        seen.os_version_headers,
        [(REGISTER_PATH.to_owned(), "Ubuntu 24.04".to_owned())]
    );
    assert_eq!(tokens.credential.binding, binding(&wire));
}

#[tokio::test]
async fn errors_are_sanitized_and_distinguish_polling_session_and_revocation() {
    let cases = [
        (400, "authorization_pending", Error::Pending),
        (400, "slow_down", Error::SlowDown),
        (400, "access_denied", Error::Denied),
        (400, "expired_token", Error::Denied),
        (400, "refresh_reuse", Error::Unauthorized),
        (401, "node_session_expired", Error::SessionExpired),
        (409, "registration_expired", Error::SessionExpired),
        (401, "unauthorized", Error::Unauthorized),
        (403, "forbidden", Error::Unauthorized),
        (409, "conflict", Error::Conflict),
        (410, "gone", Error::Protocol),
        (404, "not_found", Error::Protocol),
        (429, "device_rate_limited", Error::Unavailable),
        (503, "device_auth_disabled", Error::Unavailable),
        (400, "unexpected", Error::Protocol),
    ];
    let fixture = Fixture::new(
        cases
            .iter()
            .map(|(status, code, _)| {
                (
                    StatusCode::from_u16(*status).unwrap(),
                    json!({"error":{"code":code,"message":"sensitive center detail"}}),
                )
            })
            .collect(),
    )
    .await;
    for (_, _, expected) in cases {
        let error = fixture
            .center
            .poll(&"private-code".into(), Uuid::new_v4())
            .await
            .unwrap_err();
        assert_eq!(error, expected);
        assert!(!error.to_string().contains("sensitive"));
    }
}

#[tokio::test]
async fn access_refusal_is_distinct_from_revoked_refresh_credentials() {
    let tokens = decode_tokens(response(&declaration())).unwrap();
    let fixture = Fixture::new(vec![
        (
            StatusCode::UNAUTHORIZED,
            json!({"error":{"code":"unauthorized"}})
        );
        2
    ])
    .await;
    assert_eq!(
        fixture.center.renew(&tokens, Uuid::new_v4()).await,
        Err(Error::AccessRejected)
    );
    assert_eq!(
        fixture
            .center
            .refresh(&tokens.credential.refresh_token, Uuid::new_v4())
            .await
            .unwrap_err(),
        Error::Unauthorized
    );
}

#[tokio::test]
async fn unknown_missing_endpoints_never_trigger_runtime_session_recovery() {
    let machine = declaration();
    let secret: SecretString = "private-secret".into();
    for status in [StatusCode::NOT_FOUND, StatusCode::GONE] {
        let fixture = Fixture::new(vec![(status, json!({"error":{"code":"unknown"}})); 4]).await;
        assert_eq!(
            fixture.center.authorize(&machine).await.unwrap_err(),
            Error::Protocol
        );
        assert_eq!(
            fixture
                .center
                .poll(&secret, Uuid::new_v4())
                .await
                .unwrap_err(),
            Error::Protocol
        );
        assert_eq!(
            fixture
                .center
                .enroll(&secret, Uuid::new_v4(), &machine)
                .await
                .unwrap_err(),
            Error::Protocol
        );
        assert_eq!(
            fixture
                .center
                .refresh(&secret, Uuid::new_v4())
                .await
                .unwrap_err(),
            Error::Protocol
        );
        assert_eq!(fixture.seen.lock().unwrap().calls.len(), 4);
    }
}

#[tokio::test]
async fn rejects_untrusted_verification_uri_bindings_tickets_and_redirects() {
    let machine = declaration();
    let tokens = decode_tokens(response(&machine)).unwrap();
    let fixture = Fixture::new(vec![
        (StatusCode::OK, json!({"device_code":"b".repeat(64),"user_code":"ABCD-1234-EF56","verification_uri":"https://evil.test","expires_in":600,"interval":5})),
        (StatusCode::OK, json!({"node_id":Uuid::new_v4(),"host_id":Uuid::new_v4(),"server_id":machine.server_id,"hub_features":["lease"]})),
        (StatusCode::OK, json!({"hub_ticket":"bad","hub_features":["lease"]})),
        (StatusCode::OK, json!({"lease_until":Utc::now()-chrono::Duration::seconds(1)})),
        (StatusCode::FOUND, json!({"secret":"never echoed"})),
        (StatusCode::OK, json!({"oversized":"x".repeat(65537)})),
    ]).await;
    assert_eq!(
        fixture.center.authorize(&machine).await.unwrap_err(),
        Error::Protocol
    );
    assert_eq!(
        fixture
            .center
            .register(&tokens, &machine, Uuid::new_v4(), Uuid::new_v4())
            .await
            .unwrap_err(),
        Error::Protocol
    );
    assert_eq!(
        fixture
            .center
            .hub_ticket(&tokens, Uuid::new_v4())
            .await
            .unwrap_err(),
        Error::Protocol
    );
    assert_eq!(
        fixture
            .center
            .renew(&tokens, Uuid::new_v4())
            .await
            .unwrap_err(),
        Error::Protocol
    );
    assert_eq!(
        fixture
            .center
            .poll(&"code".into(), Uuid::new_v4())
            .await
            .unwrap_err(),
        Error::Protocol
    );
    assert_eq!(
        fixture
            .center
            .poll(&"code".into(), Uuid::new_v4())
            .await
            .unwrap_err(),
        Error::Protocol
    );
    assert_eq!(fixture.seen.lock().unwrap().calls.len(), 6);
}

#[test]
fn original_expiry_is_preserved_for_recovery_receipts_and_invalid_tokens_rejected() {
    let original = response(&declaration());
    let mut recovered = original.clone();
    recovered["access_expires_at"] = json!(Utc::now() - chrono::Duration::seconds(1));
    let tokens = decode_tokens(recovered.clone()).unwrap();
    assert!(tokens.access_expires_at < Utc::now());
    for (key, value) in [
        ("token_type", json!("wrong")),
        ("access_token", json!("bad token")),
        ("refresh_token", json!("invalid")),
        ("refresh_expires_at", json!(Utc::now())),
        (
            "access_expires_at",
            json!(Utc::now() + chrono::Duration::days(1)),
        ),
        ("node_id", json!(Uuid::nil())),
    ] {
        let mut invalid = original.clone();
        invalid[key] = value;
        assert!(decode_tokens(invalid).is_err());
    }
}

fn registration(machine: &Machine, wire: &Value, extra: &Value) -> Value {
    let mut value = json!({"node_id":wire["node_id"],"host_id":wire["host_id"],
        "server_id":machine.server_id,"node_session_id":Uuid::new_v4(),
        "lease_duration_seconds":60,"renew_after_seconds":20});
    for (key, field) in extra.as_object().unwrap() {
        value[key] = field.clone();
    }
    value
}

#[tokio::test]
async fn responses_without_hub_features_fail_instead_of_downgrading() {
    let machine = declaration();
    let wire = response(&machine);
    let tokens = decode_tokens(wire.clone()).unwrap();
    let fixture = Fixture::new(vec![
        // A registration and a ticket from a center predating `hub_features`.
        (StatusCode::OK, registration(&machine, &wire, &json!({}))),
        (
            StatusCode::OK,
            json!({"hub_ticket":"d".repeat(64),"hub_path":"/v1/hub","expires_in_seconds":30,
                "protocol":"ait-hub-v1"}),
        ),
        (
            StatusCode::OK,
            json!({"hub_ticket":"d".repeat(64),"hub_path":"/v1/hub","expires_in_seconds":30,
                "protocol":"ait-hub-v1"}),
        ),
        // An unreadable declaration is no better.
        (
            StatusCode::OK,
            registration(&machine, &wire, &json!({"hub_features":"lease"})),
        ),
    ])
    .await;

    assert_eq!(
        fixture
            .center
            .register(&tokens, &machine, Uuid::new_v4(), Uuid::new_v4())
            .await
            .unwrap_err(),
        Error::Protocol
    );
    assert_eq!(
        fixture
            .center
            .hub_ticket(&tokens, Uuid::new_v4())
            .await
            .unwrap_err(),
        Error::Protocol
    );
    assert_eq!(
        fixture
            .center
            .hub_bulk_ticket(&tokens, Uuid::new_v4())
            .await
            .unwrap_err(),
        Error::Protocol
    );
    assert_eq!(
        fixture
            .center
            .register(&tokens, &machine, Uuid::new_v4(), Uuid::new_v4())
            .await
            .unwrap_err(),
        Error::Protocol
    );
}

#[tokio::test]
async fn new_center_responses_declare_features_and_issue_a_serve_ticket_at_registration() {
    let machine = declaration();
    let wire = response(&machine);
    let tokens = decode_tokens(wire.clone()).unwrap();
    let features = json!(["lease", "hosts", "state", "credit", "download"]);
    let ticket = json!({"hub_features":features,"hub_ticket":"e".repeat(64),"hub_path":"/v1/hub",
        "hub_expires_in_seconds":30,"hub_ep":"serve"});
    let fixture = Fixture::new(vec![
        (StatusCode::OK, registration(&machine, &wire, &ticket)),
        (
            StatusCode::OK,
            registration(
                &machine,
                &wire,
                &json!({"hub_features":features,"hub_ticket":"e".repeat(64),
                    "hub_path":"/v1/hub","hub_expires_in_seconds":30,"hub_ep":"access"}),
            ),
        ),
        (
            StatusCode::OK,
            registration(&machine, &wire, &json!({"hub_features":"lease"})),
        ),
        (
            StatusCode::OK,
            json!({"hub_ticket":"f".repeat(64),"hub_path":"/v1/hub","expires_in_seconds":30,
                "protocol":"ait-hub-v1","hub_features":features}),
        ),
    ])
    .await;
    let register = || {
        fixture
            .center
            .register(&tokens, &machine, Uuid::new_v4(), Uuid::new_v4())
    };
    let declared: Vec<String> = serde_json::from_value(features.clone()).unwrap();

    let served = register().await.unwrap();
    let issued = served.hub_ticket.expect("registration ticket");
    assert_eq!(issued.ticket.expose_secret(), "e".repeat(64));
    assert_eq!(issued.features, declared);
    assert_eq!(
        issued.center_url.as_deref(),
        fixture.center.entry.selected()
    );
    assert!(issued.usable());
    // Only a serve ticket is used; an unreadable declaration fails the registration.
    let access = register().await.unwrap();
    assert!(access.hub_ticket.is_none());
    assert_eq!(register().await.unwrap_err(), Error::Protocol);
    let ticket = fixture.center.hub_ticket(&tokens, served.id).await.unwrap();
    assert_eq!(ticket.features, declared);
    assert_eq!(
        ticket.center_url.as_deref(),
        fixture.center.entry.selected()
    );
}

#[tokio::test]
async fn bulk_lane_tickets_name_the_lane() {
    let tokens = decode_tokens(response(&declaration())).unwrap();
    let features = json!(["lease", "credit", "download", "bulk"]);
    let fixture = Fixture::new(vec![(
        StatusCode::OK,
        json!({"hub_ticket":"a".repeat(64),"hub_path":"/v1/hub","expires_in_seconds":30,
            "protocol":"ait-hub-v1","hub_features":features}),
    )])
    .await;
    let session = Uuid::new_v4();

    let ticket = fixture
        .center
        .hub_bulk_ticket(&tokens, session)
        .await
        .unwrap();

    assert_eq!(ticket.ticket.expose_secret(), "a".repeat(64));
    assert_eq!(
        ticket.features,
        serde_json::from_value::<Vec<String>>(features).unwrap()
    );
    let seen = fixture.seen.lock().unwrap();
    assert_eq!(
        (seen.calls[0].0.as_str(), &seen.calls[0].1),
        (
            format!("/v1/node-sessions/{session}/hub-tickets").as_str(),
            &json!({"ep":"serve","lane":"bulk"})
        )
    );
}

#[tokio::test]
async fn discovered_gateway_owns_authorization_registration_and_hub_ticket() {
    let machine = declaration();
    let wire = response(&machine);
    let mainland = Fixture::new(vec![(
        StatusCode::OK,
        json!({"recommended_region":"global", "api_base_url":"https://untrusted.example/api"}),
    )])
    .await;
    let overseas = Fixture::new(vec![
        (StatusCode::OK, json!({"recommended_region": null})),
        (
            StatusCode::OK,
            json!({"device_code":"b".repeat(64), "user_code":"ABCD-1234-EF56",
            "verification_uri":VERIFICATION_URI, "expires_in":600, "interval":5}),
        ),
        (StatusCode::OK, wire.clone()),
        (
            StatusCode::OK,
            registration(
                &machine,
                &wire,
                &json!({
                    "hub_features":["lease","credit","download"], "hub_ticket":"f".repeat(64),
                    "hub_path":"/v1/hub", "hub_ep":"serve", "hub_expires_in_seconds":30
                }),
            ),
        ),
    ])
    .await;
    let overseas_url = overseas.center.entry.selected().unwrap();
    let mut center = HttpCenter::new().unwrap();
    center.entry = entry::Entry::new(
        None,
        [
            mainland.center.entry.selected().unwrap().to_owned(),
            overseas_url.to_owned(),
        ],
    );

    let auth = center.authorize(&machine).await.unwrap();
    let tokens = center
        .poll(&auth.device_code, Uuid::new_v4())
        .await
        .unwrap();
    let session = center
        .register(&tokens, &machine, Uuid::new_v4(), Uuid::new_v4())
        .await
        .unwrap();

    assert_eq!(
        session.hub_ticket.unwrap().center_url.as_deref(),
        Some(overseas_url)
    );
    let mainland = mainland.seen.lock().unwrap();
    assert_eq!(mainland.calls.len(), 1);
    assert_eq!(mainland.calls[0].0, "/v1/client/bootstrap");
    assert_eq!(mainland.calls[0].2, None);
    let overseas = overseas.seen.lock().unwrap();
    assert_eq!(
        overseas
            .calls
            .iter()
            .map(|(path, _, _)| path.as_str())
            .collect::<Vec<_>>(),
        [
            "/v1/client/bootstrap",
            "/v1/auth/device/authorize",
            "/v1/auth/device/token",
            "/v1/nodes/register"
        ]
    );
}

#[tokio::test]
async fn approval_links_remain_pinned_to_the_official_sites() {
    for (api, page) in [
        (host_link::CENTER, VERIFICATION_URI),
        (entry::GLOBAL_CENTER, entry::GLOBAL_VERIFICATION_URI),
        ("http://localhost:1234/api", VERIFICATION_URI),
    ] {
        let center = HttpCenter::test_center(api.to_owned());
        assert_eq!(center.approval_uri().await.unwrap(), page);
    }
}

#[test]
fn os_version_header_omits_missing_or_unrepresentable_versions() {
    assert_eq!(os_version_header(" 27.1 ").unwrap(), "27.1");
    for invalid in [
        "",
        "   ",
        "12\t3",
        "12\r\nInjected: value",
        "版",
        &"x".repeat(101),
    ] {
        assert!(os_version_header(invalid).is_none());
    }
}
