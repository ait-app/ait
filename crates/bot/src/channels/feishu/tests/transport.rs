use std::sync::atomic::{AtomicUsize, Ordering};

use axum::{
    Json, Router,
    routing::{get, post},
};
use domain::ChannelId;
use model::bot::Store;

use super::super::*;
use crate::test_support::{Fixture, WORKSPACE, setup};

#[tokio::test]
#[allow(clippy::too_many_lines)]
async fn tenant_token_is_cached_and_native_reply_uses_the_original_chat() {
    let count = Arc::new(AtomicUsize::new(0));
    let token_count = count.clone();
    let observed = Arc::new(std::sync::Mutex::new(Vec::new()));
    let accepted = observed.clone();
    let refused = observed.clone();
    let app = Router::new()
        .route(
            "/open-apis/auth/v3/tenant_access_token/internal",
            post(move |Json(body): Json<Value>| {
                let count = token_count.clone();
                async move {
                    assert_eq!(body["app_id"], "app-1");
                    count.fetch_add(1, Ordering::SeqCst);
                    Json(json!({"code":0,"tenant_access_token":"offline-token","expire":7200}))
                }
            }),
        )
        .route(
            "/open-apis/bot/v3/info",
            get(|headers: axum::http::HeaderMap| async move {
                assert_eq!(headers["authorization"], "Bearer offline-token");
                Json(json!({"code":0,"bot":{"open_id":"ou_bot"}}))
            }),
        )
        .route(
            "/open-apis/im/v1/messages",
            post(|Json(body): Json<Value>| async move {
                assert_eq!(body["receive_id"], "oc_original");
                assert_eq!(body["msg_type"], "text");
                let content: Value =
                    serde_json::from_str(body["content"].as_str().unwrap()).unwrap();
                assert_eq!(content["text"], "reply");
                assert!(body["uuid"].as_str().unwrap().ends_with("-0"));
                Json(json!({"code":0,"data":{"message_id":"om_reply"}}))
            }),
        )
        .route(
            "/open-apis/im/v1/messages/om_original/reply",
            post(move |Json(body): Json<Value>| {
                let observed = accepted.clone();
                async move {
                    assert!(body.get("receive_id").is_none());
                    assert_eq!(body["msg_type"], "text");
                    observed
                        .lock()
                        .unwrap()
                        .push(body["reply_in_thread"] == true);
                    Json(json!({"code":0,"data":{"message_id":"om_reply"}}))
                }
            }),
        )
        .route(
            "/open-apis/im/v1/messages/om_refused/reply",
            post(move |Json(body): Json<Value>| {
                let observed = refused.clone();
                async move {
                    let in_thread = body["reply_in_thread"] == true;
                    observed.lock().unwrap().push(in_thread);
                    Json(if in_thread {
                        json!({"code":230_071,"msg":"this chat does not support reply in thread"})
                    } else {
                        json!({"code":0,"data":{"message_id":"om_reply"}})
                    })
                }
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let fixture = Fixture::new();
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let value = state.execute("bot.channel.create.request",json!({"workspaceId":WORKSPACE,"channelId":ChannelId::generate(),"enabled":true,"config":{"kind":"feishu","appId":"app-1","secretRef":"env:AIT_SERVER_CREDENTIAL_TEST","allowedSenders":["ou_alice"]}})).unwrap();
    let channel: Channel = fixture.channel(&value["channel"]);
    let input = state
        .accept(Incoming {
            images: Vec::new(),
            channel_id: channel.id,
            peer: "oc_original".into(),
            sender: "ou_alice".into(),
            thread: None,
            root: None,
            message_id: "event-1".into(),
            text: "hello".into(),
            reply_to: None,
            sender_type: None,
            passive: false,
            context: None,
        })
        .unwrap();
    let turn_id = serde_json::from_value(input["turn"]["id"].clone()).unwrap();
    let mut turn = state.turn(turn_id).unwrap();
    turn.reply = Some("reply".into());
    let conversation = fixture
        .store
        .conversations()
        .unwrap()
        .into_iter()
        .find(|conversation| conversation.id == turn.conversation_id)
        .unwrap();
    let api = format!("http://{address}");
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let secret = SecretString::from("offline-secret".to_owned());
    let connection = Connection {
        channel: &channel,
        client: &client,
        app_id: "app-1",
        secret: &secret,
        token: Mutex::new(None),
        api: &api,
        image_directory: None,
    };
    assert_eq!(
        connection
            .call("GET", "/open-apis/bot/v3/info", None)
            .await
            .unwrap()["bot"]["open_id"],
        "ou_bot"
    );
    connection
        .reply(turn.clone(), conversation.clone(), false)
        .await
        .unwrap();
    turn.reply_to = Some("om_original".into());
    // A direct chat quotes, a group opens a topic, and a topic already opened keeps its
    // replies; a chat that refuses topics is answered plainly instead of losing the reply.
    connection
        .reply(turn.clone(), conversation.clone(), false)
        .await
        .unwrap();
    connection
        .reply(turn.clone(), conversation.clone(), true)
        .await
        .unwrap();
    let mut threaded = conversation.clone();
    threaded.thread = Some("om_root".into());
    connection
        .reply(turn.clone(), threaded, false)
        .await
        .unwrap();
    turn.reply_to = Some("om_refused".into());
    connection.reply(turn, conversation, true).await.unwrap();
    assert_eq!(
        *observed.lock().unwrap(),
        vec![false, true, true, true, false]
    );
    assert_eq!(count.load(Ordering::SeqCst), 1);
    connection.token.lock().await.as_mut().unwrap().expires = Instant::now();
    connection.token().await.unwrap();
    assert_eq!(count.load(Ordering::SeqCst), 2);
    server.abort();
}

#[tokio::test]
async fn websocket_events_are_acknowledged_after_durable_admission_and_deduplicated() {
    for kind in ["feishu", "lark"] {
        let fixture = Fixture::new();
        fixture.native.hold.store(true, Ordering::SeqCst);
        let bots = fixture.bots();
        let id = ChannelId::generate();
        bots.execute("bot.setup.request", setup(WORKSPACE))
            .await
            .unwrap();
        let value = bots.execute("bot.channel.create.request",json!({"workspaceId":WORKSPACE,"channelId":id,"enabled":true,"config":{"kind":kind,"appId":"app-1","secretRef":"env:AIT_SERVER_CREDENTIAL_TEST","allowedSenders":["ou_alice"]}})).await.unwrap();
        let channel: Channel = fixture.channel(&value["channel"]);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let cancel = CancellationToken::new();
        let server_cancel = cancel.clone();
        let store = fixture.store.clone();
        let server = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(tcp).await.unwrap();
            let event = json!({"header":{"event_type":"im.message.receive_v1","event_id":"event-1"},"event":{"sender":{"sender_type":"user","sender_id":{"open_id":"ou_alice"}},"message":{"message_id":"om_incoming","chat_type":"p2p","chat_id":"oc_chat","message_type":"text","content":"{\"text\":\"hello\"}"}}});
            let frame = Frame {
                seq_id: 12,
                log_id: 99,
                service: 7,
                method: 1,
                headers: vec![Header {
                    key: "type".into(),
                    value: "event".into(),
                }],
                payload: Some(serde_json::to_vec(&event).unwrap()),
                ..Frame::default()
            };
            for _ in 0..2 {
                socket
                    .send(WsMessage::Binary(frame.encode_to_vec().into()))
                    .await
                    .unwrap();
                loop {
                    let WsMessage::Binary(bytes) = socket.next().await.unwrap().unwrap() else {
                        continue;
                    };
                    let reply = Frame::decode(bytes).unwrap();
                    if reply.method != 1 {
                        continue;
                    }
                    assert_eq!(reply.seq_id, 12);
                    assert_eq!(reply.log_id, 99);
                    let result: Value =
                        serde_json::from_slice(reply.payload.as_ref().unwrap()).unwrap();
                    assert_eq!(result["code"], 200);
                    let conversations = store.conversations().unwrap();
                    let source = conversations
                        .iter()
                        .find(|conversation| conversation.channel_id == id)
                        .unwrap();
                    assert_eq!(store.turns(source.id).unwrap().len(), 1);
                    break;
                }
            }
            server_cancel.cancel();
        });
        let (socket, _) = tokio_tungstenite::connect_async(format!("ws://{address}"))
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let secret = SecretString::from("offline".to_owned());
        let connection = Connection {
            channel: &channel,
            client: &client,
            app_id: "app-1",
            secret: &secret,
            token: Mutex::new(None),
            api: API,
            image_directory: None,
        };
        tokio::time::timeout(
            Duration::from_secs(5),
            receive(
                &bots,
                &connection,
                socket,
                StreamOptions {
                    service: 7,
                    ping_interval: 30,
                    bot_id: "ou_bot",
                },
                &cancel,
            ),
        )
        .await
        .unwrap()
        .unwrap();
        server.await.unwrap();
        bots.shutdown().await.unwrap();
    }
}

/// The bytes the picture server returns for `key`: a PNG header, then the key.
fn png(key: &str) -> Vec<u8> {
    [b"\x89PNG\r\n\x1a\n", key.as_bytes()].concat()
}

/// Serve every message picture except `img_gone`, recording the paths that were asked for.
async fn picture_api(requested: Arc<std::sync::Mutex<Vec<String>>>) -> String {
    let app = Router::new()
        .route(
            "/open-apis/auth/v3/tenant_access_token/internal",
            post(|| async {
                Json(json!({"code":0,"tenant_access_token":"offline-token","expire":7200}))
            }),
        )
        .route(
            "/open-apis/im/v1/messages/{message}/resources/{key}",
            get(
                move |axum::extract::Path((message, key)): axum::extract::Path<(
                    String,
                    String,
                )>,
                      uri: axum::http::Uri,
                      headers: axum::http::HeaderMap| {
                    assert_eq!(uri.query(), Some("type=image"));
                    assert_eq!(headers["authorization"], "Bearer offline-token");
                    requested.lock().unwrap().push(format!("{message}/{key}"));
                    async move {
                        if key == "img_gone" {
                            (
                                axum::http::StatusCode::BAD_REQUEST,
                                b"{\"code\":234003}".to_vec(),
                            )
                        } else {
                            (axum::http::StatusCode::OK, png(&key))
                        }
                    }
                },
            ),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    base
}

/// A gateway that sends each event, waits for its acknowledgement, then cancels.
async fn acknowledged_events(events: Vec<Value>, cancel: CancellationToken) -> Socket {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        let mut socket = tokio_tungstenite::accept_async(tcp).await.unwrap();
        for event in events {
            let frame = Frame {
                service: 7,
                method: 1,
                headers: vec![Header {
                    key: "type".into(),
                    value: "event".into(),
                }],
                payload: Some(serde_json::to_vec(&event).unwrap()),
                ..Frame::default()
            };
            socket
                .send(WsMessage::Binary(frame.encode_to_vec().into()))
                .await
                .unwrap();
            loop {
                let WsMessage::Binary(bytes) = socket.next().await.unwrap().unwrap() else {
                    continue;
                };
                let reply = Frame::decode(bytes).unwrap();
                if reply.method == 1 {
                    let result: Value =
                        serde_json::from_slice(reply.payload.as_ref().unwrap()).unwrap();
                    assert_eq!(result["code"], 200);
                    break;
                }
            }
        }
        cancel.cancel();
    });
    connect_socket(format!("ws://{address}")).await.unwrap()
}

/// Receive `events` and return the admitted turns by message id, and the pictures asked for.
async fn receive_pictures(
    kind: &str,
    events: Vec<Value>,
    images: &std::path::Path,
) -> (Vec<domain::bot::Turn>, Vec<String>) {
    let fixture = Fixture::new();
    fixture.native.hold.store(true, Ordering::SeqCst);
    let bots = fixture.bots();
    bots.execute("bot.setup.request", setup(WORKSPACE))
        .await
        .unwrap();
    let value = bots.execute("bot.channel.create.request",json!({"workspaceId":WORKSPACE,"channelId":ChannelId::generate(),"enabled":true,"config":{"kind":kind,"appId":"app-1","secretRef":"env:AIT_SERVER_CREDENTIAL_TEST","allowedSenders":["ou_alice"]}})).await.unwrap();
    let channel: Channel = fixture.channel(&value["channel"]);
    let requested = Arc::new(std::sync::Mutex::new(Vec::new()));
    let api = picture_api(requested.clone()).await;
    let cancel = CancellationToken::new();
    let socket = acknowledged_events(events, cancel.clone()).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let secret = SecretString::from("offline-secret".to_owned());
    let connection = Connection {
        channel: &channel,
        client: &client,
        app_id: "app-1",
        secret: &secret,
        token: Mutex::new(None),
        api: &api,
        image_directory: Some(images.to_owned()),
    };
    let options = StreamOptions {
        service: 7,
        ping_interval: 30,
        bot_id: "ou_bot",
    };
    tokio::time::timeout(
        Duration::from_secs(5),
        receive(&bots, &connection, socket, options, &cancel),
    )
    .await
    .unwrap()
    .unwrap();
    let mut turns: Vec<_> = fixture
        .store
        .conversations()
        .unwrap()
        .into_iter()
        .filter(|conversation| conversation.channel_id == channel.id)
        .flat_map(|conversation| fixture.store.turns(conversation.id).unwrap())
        .collect();
    turns.sort_by(|left, right| left.message_id.cmp(&right.message_id));
    bots.shutdown().await.unwrap();
    let requested = requested.lock().unwrap().clone();
    (turns, requested)
}

fn picture_event(id: &str, chat_type: &str, message_type: &str, content: &Value) -> Value {
    json!({"header":{"event_type":"im.message.receive_v1","event_id":id},
        "event":{"sender":{"sender_type":"user","sender_id":{"open_id":"ou_alice"}},
        "message":{"message_id":id,"chat_type":chat_type,"chat_id":format!("oc_{chat_type}"),
            "message_type":message_type,"content":content.to_string()}}})
}

#[tokio::test]
async fn pictures_are_admitted_alone_and_in_the_order_of_a_post() {
    for kind in ["feishu", "lark"] {
        let images = tempfile::tempdir().unwrap();
        let post = json!({"title":"Report","content":[
            [{"tag":"img","image_key":"img_v3_b-1"}],
            [{"tag":"text","text":"and"},{"tag":"img","image_key":"img_v3_a-2"}],
        ]});
        let mut mentioned = picture_event("om_2", "group", "post", &post);
        mentioned["event"]["message"]["mentions"] = json!([{"id":{"open_id":"ou_bot"}}]);
        let alone = json!({"image_key":"img_v3_c-3"});

        let (turns, requested) = receive_pictures(
            kind,
            vec![picture_event("om_1", "p2p", "image", &alone), mentioned],
            images.path(),
        )
        .await;

        assert_eq!(
            requested,
            ["om_1/img_v3_c-3", "om_2/img_v3_b-1", "om_2/img_v3_a-2"]
        );
        assert_eq!(turns.len(), 2);
        assert_eq!(turns[0].text, "");
        assert_eq!(turns[1].text, "Report\n[Image]\nand\n[Image]");
        let stored = |turn: &domain::bot::Turn| -> Vec<Vec<u8>> {
            turn.images
                .iter()
                .map(|image| std::fs::read(&image.path).unwrap())
                .collect()
        };
        assert_eq!(stored(&turns[0]), [png("img_v3_c-3")]);
        assert_eq!(stored(&turns[1]), [png("img_v3_b-1"), png("img_v3_a-2")]);
    }
}

#[tokio::test]
async fn unreadable_pictures_are_admitted_with_a_note() {
    let images = tempfile::tempdir().unwrap();
    let element = |key: &str| json!([{"tag":"img","image_key":key}]);
    let mut content = vec![element("img_gone"), element("img_1")];
    content.extend((2..=9).map(|index| element(&format!("img_{index}"))));
    let crowded = json!({"content":content});

    let (turns, requested) = receive_pictures(
        "feishu",
        vec![
            picture_event("om_1", "p2p", "image", &json!({"image_key":"img_gone"})),
            picture_event("om_2", "p2p", "image", &json!({"image_key":"../../token"})),
            picture_event("om_3", "p2p", "post", &crowded),
        ],
        images.path(),
    )
    .await;

    assert_eq!(turns.len(), 3);
    for turn in &turns[..2] {
        assert!(turn.images.is_empty());
        assert_eq!(turn.text, "[1 attached picture could not be read]");
    }
    assert_eq!(turns[2].images.len(), media::MAX_INPUT_IMAGES - 1);
    assert!(
        turns[2]
            .text
            .ends_with("\n\n[3 attached pictures could not be read]")
    );
    // One request for the first message, none for the key that is no key, eight for the post.
    assert_eq!(requested.len(), 1 + media::MAX_INPUT_IMAGES);
}

#[tokio::test]
async fn group_pictures_the_bot_ignores_are_not_downloaded() {
    let images = tempfile::tempdir().unwrap();
    let event = picture_event("om_1", "group", "image", &json!({"image_key":"img_1"}));

    let (turns, requested) = receive_pictures("feishu", vec![event], images.path()).await;

    assert!(turns.is_empty());
    assert!(requested.is_empty());
}

#[tokio::test]
async fn a_redelivered_event_is_acknowledged_without_a_second_download() {
    let images = tempfile::tempdir().unwrap();
    let event = picture_event("om_1", "p2p", "image", &json!({"image_key":"img_1"}));

    let (turns, requested) =
        receive_pictures("feishu", vec![event.clone(), event], images.path()).await;

    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0].images.len(), 1);
    assert_eq!(requested, ["om_1/img_1"]);
}

/// A Bot whose turns never finish, with one Feishu channel.
async fn held_channel(fixture: &Fixture) -> (Bots, Channel) {
    fixture.native.hold.store(true, Ordering::SeqCst);
    let bots = fixture.bots();
    bots.execute("bot.setup.request", setup(WORKSPACE))
        .await
        .unwrap();
    let value = bots.execute("bot.channel.create.request",json!({"workspaceId":WORKSPACE,"channelId":ChannelId::generate(),"enabled":true,"config":{"kind":"feishu","appId":"app-1","secretRef":"env:AIT_SERVER_CREDENTIAL_TEST","allowedSenders":["ou_alice"]}})).await.unwrap();
    let channel = fixture.channel(&value["channel"]);
    (bots, channel)
}

#[tokio::test]
async fn pictures_for_a_full_conversation_are_noted_instead_of_downloaded() {
    let images = tempfile::tempdir().unwrap();
    let fixture = Fixture::new();
    let (bots, channel) = held_channel(&fixture).await;
    let requested = Arc::new(std::sync::Mutex::new(Vec::new()));
    let api = picture_api(requested.clone()).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let secret = SecretString::from("offline-secret".to_owned());
    let connection = Connection {
        channel: &channel,
        client: &client,
        app_id: "app-1",
        secret: &secret,
        token: Mutex::new(None),
        api: &api,
        image_directory: Some(images.path().to_owned()),
    };
    let parse = |event: &Value| incoming(&channel, event, "ou_bot").unwrap().unwrap();
    // One turn runs and 32 wait; the queue has room again once the first one has started.
    let mut admitted = 0;
    while admitted < 33 {
        let event = picture_event(
            &format!("om_text_{admitted}"),
            "p2p",
            "text",
            &json!({"text":"hello"}),
        );
        if bots.accept(parse(&event).0).await.is_ok() {
            admitted += 1;
        }
    }
    let (mut late, keys) = parse(&picture_event(
        "om_late",
        "p2p",
        "image",
        &json!({"image_key":"img_1"}),
    ));

    assert!(connection.attach(&bots, &mut late, &keys).await);

    assert!(requested.lock().unwrap().is_empty());
    assert!(late.images.is_empty());
    assert_eq!(late.text, "[1 attached picture could not be read]");
    bots.shutdown().await.unwrap();
}

/// A picture that never arrives holds the loop for its whole deadline, which is longer than the
/// silence this connection tolerates. The platform still gets its pings, and the connection
/// survives to take the next message.
#[tokio::test(start_paused = true)]
async fn a_stalled_download_neither_stops_the_pings_nor_counts_as_silence() {
    // A running blocking task keeps the paused clock from advancing by itself, so time passes
    // only where the test says so.
    let (release, held) = std::sync::mpsc::channel::<()>();
    let clock = tokio::task::spawn_blocking(move || held.recv());
    let images = tempfile::tempdir().unwrap();
    let fixture = Fixture::new();
    let (bots, channel) = held_channel(&fixture).await;
    let requested = Arc::new(tokio::sync::Notify::new());
    let asked = requested.clone();
    let app = Router::new()
        .route(
            "/open-apis/auth/v3/tenant_access_token/internal",
            post(|| async {
                Json(json!({"code":0,"tenant_access_token":"offline-token","expire":7200}))
            }),
        )
        .route(
            "/open-apis/im/v1/messages/{message}/resources/{key}",
            get(move || {
                asked.notify_one();
                std::future::pending::<Vec<u8>>()
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let api = format!("http://{}", listener.local_addr().unwrap());
    let http = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let gateway = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = gateway.local_addr().unwrap();
    let (socket, accepted) = tokio::join!(connect_socket(format!("ws://{address}")), async {
        let (tcp, _) = gateway.accept().await.unwrap();
        tokio_tungstenite::accept_async(tcp).await.unwrap()
    });
    let mut platform = accepted;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let secret = SecretString::from("offline-secret".to_owned());
    let connection = Connection {
        channel: &channel,
        client: &client,
        app_id: "app-1",
        secret: &secret,
        token: Mutex::new(None),
        api: &api,
        image_directory: Some(images.path().to_owned()),
    };
    let cancel = CancellationToken::new();
    let options = StreamOptions {
        service: 7,
        ping_interval: 1,
        bot_id: "ou_bot",
    };
    let script = async {
        let picture = picture_event("om_1", "p2p", "image", &json!({"image_key":"img_1"}));
        send_event(&mut platform, &picture).await;
        requested.notified().await;
        tokio::time::advance(Duration::from_secs(5)).await;
        // Leaves the download running, so a stalled loop would not have pinged yet.
        tokio::time::advance(Duration::from_secs(16)).await;
        let pings = pings_before_acknowledgement(&mut platform).await;
        assert!(pings >= 5, "{pings} pings in 21 intervals");
        tokio::time::advance(Duration::from_secs(2)).await;
        let text = picture_event("om_2", "p2p", "text", &json!({"text":"still there?"}));
        send_event(&mut platform, &text).await;
        pings_before_acknowledgement(&mut platform).await;
        cancel.cancel();
    };
    let receiving = Box::pin(receive(
        &bots,
        &connection,
        socket.unwrap(),
        options,
        &cancel,
    ));

    tokio::select! {
        biased;
        result = receiving => panic!("the connection ended early: {result:?}"),
        () = script => {}
    }

    let conversation = fixture
        .store
        .conversations()
        .unwrap()
        .into_iter()
        .find(|conversation| conversation.channel_id == channel.id)
        .unwrap();
    let texts: std::collections::BTreeSet<_> = fixture
        .store
        .turns(conversation.id)
        .unwrap()
        .into_iter()
        .map(|turn| turn.text)
        .collect();
    assert_eq!(
        texts,
        std::collections::BTreeSet::from([
            "[1 attached picture could not be read]".to_owned(),
            "still there?".to_owned(),
        ])
    );
    release.send(()).unwrap();
    clock.await.unwrap().unwrap();
    bots.shutdown().await.unwrap();
    http.abort();
}

type PlatformSocket = tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>;

async fn send_event(platform: &mut PlatformSocket, event: &Value) {
    let frame = Frame {
        service: 7,
        method: 1,
        headers: vec![Header {
            key: "type".into(),
            value: "event".into(),
        }],
        payload: Some(serde_json::to_vec(event).unwrap()),
        ..Frame::default()
    };
    platform
        .send(WsMessage::Binary(frame.encode_to_vec().into()))
        .await
        .unwrap();
}

/// Read until the event is acknowledged, counting the pings that came first.
async fn pings_before_acknowledgement(platform: &mut PlatformSocket) -> usize {
    let mut pings = 0;
    loop {
        let WsMessage::Binary(bytes) = platform.next().await.unwrap().unwrap() else {
            continue;
        };
        let frame = Frame::decode(bytes).unwrap();
        if frame.method == 1 {
            return pings;
        }
        assert_eq!(frame.header("type"), Some("ping"));
        pings += 1;
    }
}
