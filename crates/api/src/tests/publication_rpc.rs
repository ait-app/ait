use super::*;

#[tokio::test]
async fn retired_relay_control_is_absent_from_negotiation_dispatch_and_http() {
    let fixture = Fixture::start().await;
    let methods = [
        "relay.status.request",
        "relay.start.request",
        "relay.stop.request",
    ];
    let mut socket = fixture.socket().await;
    let mut greeting = hello();
    greeting["capabilities"] = json!(methods);
    send(&mut socket, greeting).await;
    let info = receive(&mut socket).await;
    assert_eq!(info["negotiated_capabilities"], json!([]));
    for method in methods {
        assert_eq!(
            request(&mut socket, method, json!({})).await["code"],
            "method_not_found"
        );
    }
    socket.close(None).await.unwrap();

    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    for method in [Method::GET, Method::PUT, Method::DELETE] {
        let response = client
            .request(method, fixture.url("/api/relay/control"))
            .bearer_auth(TOKEN)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }
    fixture.stop().await;
}

#[tokio::test]
async fn managed_owner_rejects_external_http_and_rpc_control_but_allows_status() {
    let fixture = Fixture::offline(Vec::new(), true).await;
    let client = reqwest::Client::new();
    for method in [Method::PUT, Method::DELETE] {
        let result = client
            .request(method, fixture.url("/api/hub/control"))
            .bearer_auth(TOKEN)
            .json(&json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(result.status(), StatusCode::CONFLICT);
    }
    let status: Value = client
        .get(fixture.url("/api/device/authorization"))
        .bearer_auth(TOKEN)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(status["management"]["mode"], "managed");
    let mut socket = fixture.socket().await;
    send(&mut socket, json!({"type":"hello","client_id":"managed-test","protocol":{"major":1,"min_minor":0,"max_minor":0},
        "capabilities":publication::METHODS.iter().map(|method| method.name).collect::<Vec<_>>(),"required_capabilities":["connection.single.v1"]})).await;
    receive(&mut socket).await;
    for method in ["publication.authorize.request", "publication.stop.request"] {
        let response = request(&mut socket, method, json!({})).await;
        assert_eq!(response["code"], "relay_managed");
        assert_eq!(
            response["message"],
            model::ErrorCode::RelayManaged.message()
        );
    }
    let response = request(&mut socket, "publication.status.request", json!({})).await;
    assert_eq!(response["result"]["serverId"], "stable");
    assert_eq!(response["result"]["instanceId"], "instance");
    assert_eq!(response["result"]["hub"]["status"]["online"], false);
    assert_eq!(
        response["result"]["relay"],
        json!({"online": false, "connecting": false, "epoch": null, "error": null})
    );
    assert!(!response.to_string().contains(TOKEN));
    assert_eq!(response["result"]["management"]["mode"], "managed");
    socket.close(None).await.unwrap();
    fixture.stop().await;
}

#[tokio::test]
async fn internal_claim_is_unique_and_reports_only_public_binding() {
    use host_link::ManagedRelay;
    let offline = tempfile::tempdir().unwrap();
    let mut api = Api::new(
        "127.0.0.1:7316".parse().unwrap(),
        "stable".into(),
        "instance".into(),
        TOKEN.into(),
        testing::services(offline.path()),
    )
    .unwrap();
    let handle = api.claim_managed_relay().unwrap();
    assert!(api.claim_managed_relay().is_err());
    let binding = host_link::Binding {
        node_id: uuid::Uuid::new_v4(),
        host_id: uuid::Uuid::new_v4(),
        server_id: uuid::Uuid::new_v4(),
        grant_id: uuid::Uuid::new_v4(),
    };
    handle
        .report("reauthorization_required", Some(&binding))
        .await;
    assert_eq!(
        api.shared.managed_status.lock().unwrap()["phase"],
        "reauthorization_required"
    );
    assert!(!handle.hub_active().await);
    assert_eq!(
        handle
            .start_hub(
                uuid::Uuid::new_v4(),
                host_link::HubTicket::new("invalid-ticket".into(), Vec::new()),
                None
            )
            .await,
        Err(host_link::Error::Unavailable)
    );
    handle.stop().await;
    let mut cloned = api.clone();
    assert!(cloned.claim_managed_relay().is_err());
    api.begin_shutdown();
    api.wait_closed().await;
}

#[tokio::test]
#[expect(
    clippy::result_large_err,
    reason = "tungstenite fixes the handshake callback error type"
)]
async fn managed_hub_dials_the_gateway_that_issued_its_ticket() {
    use host_link::ManagedRelay;
    use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
    let offline = tempfile::tempdir().unwrap();

    let gateway = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut api = Api::new(
        gateway.local_addr().unwrap(),
        "stable".to_owned(),
        "instance".to_owned(),
        TOKEN.into(),
        testing::services(offline.path()),
    )
    .unwrap();
    let handle = api.claim_managed_relay().unwrap();
    let credential = "a".repeat(64);
    let mut ticket = host_link::HubTicket::new(
        credential.clone().into(),
        ["lease", "credit", "download"]
            .into_iter()
            .map(str::to_owned)
            .collect(),
    );
    ticket.center_url = Some(format!("http://{}/api", gateway.local_addr().unwrap()));

    handle
        .start_hub(uuid::Uuid::new_v4(), ticket, None)
        .await
        .unwrap();

    tokio::time::timeout(Duration::from_secs(5), async {
        let (tcp, _) = gateway.accept().await.unwrap();
        let mut socket =
            tokio_tungstenite::accept_hdr_async(tcp, |request: &Request, response: Response| {
                assert_eq!(request.uri().path(), "/api/v1/hub");
                assert_eq!(
                    request.headers()["authorization"],
                    format!("Bearer {credential}")
                );
                Ok(response)
            })
            .await
            .unwrap();
        assert!(matches!(socket.next().await, Some(Ok(Message::Binary(_)))));
    })
    .await
    .expect("Hub hello should reach the ticket issuer");
    handle.stop().await;
    api.begin_shutdown();
    api.wait_closed().await;
}
