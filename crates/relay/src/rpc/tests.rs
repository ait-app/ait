use std::sync::Arc;

use model::outbound::{Frame, Outbound};
use model::{Lifecycle, Limits, Payload, Runtime, ServerInfo};

use super::*;

fn resources() -> (Connector, Arc<Runtime>) {
    let connector = Connector::new(
        "127.0.0.1:7316".parse().unwrap(),
        "relay-server".to_owned(),
        "relay-instance".to_owned(),
    );
    let runtime = Arc::new(Runtime::new(ServerInfo {
        server_id: "other-server".to_owned(),
        version: None,
        instance_id: "other-instance".to_owned(),
        listen: "127.0.0.1:7316".to_owned(),
        lifecycle: Lifecycle::Ready,
        protocol: model::VERSION,
        capabilities: Vec::new(),
        implemented_capabilities: Vec::new(),
        features: Vec::new(),
        limits: Limits::default(),
    }));
    (connector, runtime)
}

fn context(params: Value, runtime: &Arc<Runtime>, outbound: &Outbound) -> Context {
    Context {
        request: Payload {
            id: "relay-request".to_owned(),
            params,
        },
        runtime: runtime.clone(),
        outbound: outbound.clone(),
        actor: model::share::Actor::Owner,
        available_subscriptions: 0,
    }
}

fn decode(frame: Frame) -> Value {
    let Frame::Text(text) = frame else {
        panic!("expected a JSON response");
    };
    serde_json::from_str(&text).unwrap()
}

#[tokio::test]
async fn unknown_relay_methods_reply_method_not_found() {
    let (connector, runtime) = resources();
    let (outbound, mut receiver) = Outbound::new();
    request(
        &Method::from("relay.future.request").rest(),
        context(json!({}), &runtime, &outbound),
        &connector,
        None,
    )
    .unwrap();
    assert_eq!(
        decode(receiver.try_recv().unwrap().message)["code"],
        "method_not_found"
    );
}

#[tokio::test]
async fn status_and_stop_reply_once_with_only_the_connectors_public_identity_and_state() {
    let (connector, runtime) = resources();
    let (outbound, mut receiver) = Outbound::new();
    for method in ["relay.status.request", "relay.stop.request"] {
        request(
            &Method::from(method).rest(),
            context(json!({}), &runtime, &outbound),
            &connector,
            None,
        )
        .unwrap();

        assert_eq!(
            decode(receiver.try_recv().unwrap().message),
            json!({
                "type":"response",
                "request_id":"relay-request",
                "result":{
                    "serverId":"relay-server",
                    "instanceId":"relay-instance",
                    "platform":std::env::consts::OS,
                    "management":{"mode":"external"},
                    "status":{"connecting":false,"online":false,"epoch":null,"error":null}
                }
            })
        );
        assert!(receiver.try_recv().is_err());
    }
}

#[tokio::test]
async fn start_never_opens_a_relay_control_connection() {
    let (connector, runtime) = resources();
    let (outbound, mut receiver) = Outbound::new();
    let grant = json!({"center_url":"https://example.invalid/api", "control_ticket":"a".repeat(64),
        "node_session_id":"00000000-0000-0000-0000-000000000001"});
    for (management, code) in [
        (None, "not_implemented"),
        (Some(json!({"mode":"managed"})), "relay_managed"),
    ] {
        request(
            &Method::from("relay.start.request").rest(),
            context(grant.clone(), &runtime, &outbound),
            &connector,
            management,
        )
        .unwrap();

        let response = decode(receiver.try_recv().unwrap().message);
        assert_eq!(response["type"], "error");
        assert_eq!(response["request_id"], "relay-request");
        assert_eq!(response["code"], code);
        assert!(!response.to_string().contains("control_ticket"));
    }
}

#[tokio::test]
async fn delivery_failure_propagates() {
    let (connector, runtime) = resources();
    let (outbound, receiver) = Outbound::new();
    drop(receiver);
    assert!(
        request(
            &Method::from("relay.status.request").rest(),
            context(json!({}), &runtime, &outbound),
            &connector,
            None,
        )
        .is_err()
    );
    assert!(outbound.failure().is_cancelled());
}
