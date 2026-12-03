//! Remote desktop signaling over real authenticated connections and a private same-user socket.

use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};

use super::*;

const OFFER: &str = "opaque offer from the viewer";
const ANSWER: &str = "opaque answer from the graphical host";

struct GraphicalHost {
    _directory: tempfile::TempDir,
    listener: UnixListener,
    path: std::path::PathBuf,
    fixture: Fixture,
}

impl GraphicalHost {
    async fn start() -> Self {
        let directory = tempfile::tempdir().unwrap();
        permissions(directory.path(), 0o700);
        let path = directory.path().join("host.sock");
        let listener = UnixListener::bind(&path).unwrap();
        permissions(&path, 0o600);
        let fixture = Fixture::with_services(Services {
            desktop: ::desktop::Service::from_socket(Some(path.clone())),
            ..Services::default()
        })
        .await;
        Self {
            _directory: directory,
            listener,
            path,
            fixture,
        }
    }

    fn greeting() -> Value {
        let mut greeting = hello();
        greeting["capabilities"] = json!([
            "desktop.config.request",
            "desktop.offer.request",
            "desktop.close.request",
            "connection.ping",
            "subscription.release.request"
        ]);
        greeting["required_capabilities"] = json!(["connection.single.v1"]);
        greeting
    }

    async fn viewer(&self) -> Socket {
        let mut socket = self.fixture.socket().await;
        send(&mut socket, Self::greeting()).await;
        assert!(
            receive(&mut socket).await["negotiated_capabilities"]
                .as_array()
                .unwrap()
                .contains(&json!("desktop.offer.request"))
        );
        socket
    }

    async fn accept(&self) -> (BufReader<UnixStream>, Value) {
        let (stream, _) = tokio::time::timeout(Duration::from_secs(3), self.listener.accept())
            .await
            .unwrap()
            .unwrap();
        let mut stream = BufReader::new(stream);
        let mut line = String::new();
        stream.read_line(&mut line).await.unwrap();
        (stream, serde_json::from_str(&line).unwrap())
    }
}

fn permissions(path: &Path, mode: u32) {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
}

async fn host_reply(stream: &mut BufReader<UnixStream>, reply: Value) {
    let line = format!("{reply}\n");
    stream.get_mut().write_all(line.as_bytes()).await.unwrap();
}

async fn eof(stream: &mut BufReader<UnixStream>) {
    let mut byte = [0];
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(3), stream.read(&mut byte))
            .await
            .unwrap()
            .unwrap(),
        0
    );
}

async fn start_offer(viewer: &mut Socket, id: uuid::Uuid) {
    send(viewer, json!({"type":"request", "request_id":"offer", "method":"desktop.offer.request", "params":{"offer":OFFER,"control":true,"sessionId":id.to_string()}})).await;
}

#[tokio::test]
async fn desktop_advertises_only_a_graphical_host_and_requires_a_private_endpoint() {
    assert!(::desktop::Service::from_socket(None).is_none());
    assert!(::desktop::Service::from_socket(Some("relative.sock".into())).is_none());
    let absent = Fixture::start().await;
    assert!(
        !absent
            .api
            .shared
            .info
            .capabilities
            .iter()
            .any(|method| method.starts_with("desktop."))
    );
    absent.stop().await;
    let host = GraphicalHost::start().await;
    let mut viewer = host.viewer().await;
    permissions(&host.path, 0o666);
    let result = request(&mut viewer, "desktop.config.request", json!({})).await;
    assert_eq!(
        result["result"],
        json!({"available":false,"control":false,"iceServers":[]})
    );
    permissions(&host.path, 0o600);
    let ice = json!([{"urls":["turns:relay.example:443?transport=tcp"],"username":"short-user","credential":"short-token"}]);
    send(
        &mut viewer,
        json!({"type":"request","request_id":"ice","method":"desktop.config.request","params":{}}),
    )
    .await;
    let (mut stream, frame) = host.accept().await;
    assert_eq!(frame, json!({"type":"config"}));
    // Advance only after the graphical peer receives the request, while the reply is pending.
    tokio::time::pause();
    tokio::time::advance(Duration::from_millis(2200)).await; // virtual time
    tokio::time::resume();
    host_reply(
        &mut stream,
        json!({"type":"config","control":true,"iceServers":ice}),
    )
    .await;
    let response = receive(&mut viewer).await;
    assert_eq!(
        response["result"],
        json!({"available":true,"control":true,"iceServers":ice})
    );
    for offer in [String::new(), "x".repeat(128 * 1024 + 1)] {
        assert_eq!(
            request(
                &mut viewer,
                "desktop.offer.request",
                json!({"offer":offer, "control":true})
            )
            .await["code"],
            "invalid_message"
        );
    }
    host.fixture.stop().await;
}

#[tokio::test]
async fn desktop_host_decides_busy_and_closing_the_viewer_revokes_its_socket() {
    let host = GraphicalHost::start().await;
    let mut viewer = host.viewer().await;
    let mut stranger = host.viewer().await;
    let id = uuid::Uuid::new_v4();
    start_offer(&mut viewer, id).await;
    let (mut stream, offer) = host.accept().await;
    assert_eq!(
        offer,
        json!({"type":"offer","sessionId":id.to_string(),"offer":OFFER,"control":true})
    );
    assert_eq!(
        request(&mut viewer, "connection.ping", json!({"nonce":"pending"})).await["result"]["nonce"],
        "pending"
    );
    assert_eq!(
        request(
            &mut viewer,
            "desktop.offer.request",
            json!({"offer":OFFER,"control":false})
        )
        .await["code"],
        "resource_exhausted"
    );
    assert_eq!(
        request(
            &mut stranger,
            "desktop.close.request",
            json!({"sessionId":id.to_string()})
        )
        .await["code"],
        "subscription_not_found"
    );
    start_offer(&mut stranger, uuid::Uuid::new_v4()).await;
    let (mut second, _) = host.accept().await;
    host_reply(&mut second, json!({"type":"busy"})).await;
    assert_eq!(receive(&mut stranger).await["code"], "resource_exhausted");
    eof(&mut second).await;
    host_reply(&mut stream, json!({"type":"answer","answer":ANSWER})).await;
    assert_eq!(
        receive(&mut viewer).await["result"],
        json!({"sessionId":id.to_string(),"answer":ANSWER})
    );
    viewer.close(None).await.unwrap();
    drop(viewer);
    eof(&mut stream).await;
    host.fixture.stop().await;
}

#[tokio::test]
async fn desktop_can_cancel_pending_consent_and_recover_after_local_rejection() {
    let host = GraphicalHost::start().await;
    let mut viewer = host.viewer().await;
    let id = uuid::Uuid::new_v4();
    start_offer(&mut viewer, id).await;
    let (mut stream, _) = host.accept().await;
    send(&mut viewer, json!({"type":"request","request_id":"close","method":"desktop.close.request","params":{"sessionId":id.to_string()}})).await;
    eof(&mut stream).await;
    let responses = [receive(&mut viewer).await, receive(&mut viewer).await];
    assert!(
        responses
            .iter()
            .any(|response| response["request_id"] == "close"
                && response["result"]["sessionId"] == id.to_string())
    );
    assert!(
        responses
            .iter()
            .any(|response| response["request_id"] == "offer"
                && response["code"] == "subscription_not_found")
    );
    start_offer(&mut viewer, uuid::Uuid::new_v4()).await;
    let (mut stream, _) = host.accept().await;
    host_reply(&mut stream, json!({"type":"reject"})).await;
    assert_eq!(receive(&mut viewer).await["code"], "desktop_denied");
    eof(&mut stream).await;
    start_offer(&mut viewer, uuid::Uuid::new_v4()).await;
    let (mut stream, _) = host.accept().await;
    host_reply(&mut stream, json!({"type":"unavailable"})).await;
    assert_eq!(receive(&mut viewer).await["code"], "desktop_unavailable");
    eof(&mut stream).await;
    host.fixture.stop().await;
}

#[tokio::test]
async fn desktop_generic_release_also_closes_an_approved_session() {
    let host = GraphicalHost::start().await;
    let mut viewer = host.viewer().await;
    let id = uuid::Uuid::new_v4();
    start_offer(&mut viewer, id).await;
    let (mut stream, _) = host.accept().await;
    host_reply(&mut stream, json!({"type":"answer","answer":ANSWER})).await;
    assert_eq!(
        receive(&mut viewer).await["result"]["sessionId"],
        id.to_string()
    );
    let reply = request(
        &mut viewer,
        "subscription.release.request",
        json!({"subscriptionId":id.to_string()}),
    )
    .await;
    assert_eq!(reply["result"]["subscriptionId"], id.to_string());
    eof(&mut stream).await;
    host.fixture.stop().await;
}

#[tokio::test]
async fn desktop_hub_owner_session_releases_approved_screen_when_its_bridge_closes() {
    use relay::hub::bridge::{Admission, Frame, LocalApi};

    let host = GraphicalHost::start().await;
    let api = connection::bridge::InProcess::new(&host.fixture.api.shared);
    let mut connection = api.connect(Admission::Owner).await.unwrap();
    let send_frame = |value: Value| Frame::Text(value.to_string().into());
    connection
        .sender
        .send(send_frame(GraphicalHost::greeting()))
        .await
        .unwrap();
    let info = connection.receiver.recv().await.unwrap();
    let Frame::Text(info) = info else {
        panic!("expected server info")
    };
    let info: Value = serde_json::from_slice(&info).unwrap();
    assert!(
        info["negotiated_capabilities"]
            .as_array()
            .unwrap()
            .contains(&json!("desktop.offer.request"))
    );

    let id = uuid::Uuid::new_v4();
    let offer = json!({
        "type": "request",
        "request_id": "hub-offer",
        "method": "desktop.offer.request",
        "params": {"offer": OFFER, "sessionId": id, "control": false},
    });
    connection.sender.send(send_frame(offer)).await.unwrap();
    let (mut screen, frame) = host.accept().await;
    assert_eq!(frame["sessionId"], json!(id));
    host_reply(&mut screen, json!({"type":"answer","answer":ANSWER})).await;
    let Frame::Text(answer) = connection.receiver.recv().await.unwrap() else {
        panic!("expected answer")
    };
    let answer: Value = serde_json::from_slice(&answer).unwrap();
    assert_eq!(answer["result"], json!({"sessionId":id,"answer":ANSWER}));
    drop(connection);
    eof(&mut screen).await;
    host.fixture.stop().await;
}
