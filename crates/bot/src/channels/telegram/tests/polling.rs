use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use axum::{Json, Router, routing::post};
use model::bot::Store;

use super::*;
use crate::test_support::{Fixture, WORKSPACE, setup};

#[tokio::test]
async fn polling_acknowledges_only_after_input_and_cursor_commit() {
    let fixture = Fixture::new();
    fixture.native.hold.store(true, Ordering::SeqCst);
    let bots = fixture.bots();
    let id = ChannelId::generate();
    bots.execute("bot.setup.request", setup(WORKSPACE))
        .await
        .unwrap();
    let created = bots.execute("bot.channel.create.request",json!({"workspaceId":WORKSPACE,"channelId":id,"enabled":true,"config":{"kind":"telegram","tokenRef":"env:AIT_SERVER_CREDENTIAL_TEST","allowedSenders":["1"],"allowGroups":true}})).await.unwrap();
    let channel: Channel = fixture.channel(&created["channel"]);
    let cancel = CancellationToken::new();
    let server_cancel = cancel.clone();
    let store = fixture.store.clone();
    let app = Router::new().route(
        "/botfake/getUpdates",
        post(move |Json(body): Json<Value>| {
            let store = store.clone();
            let cancel = server_cancel.clone();
            async move {
                if body["offset"] == 0 {
                    Json(json!({"ok":true,"result":[update()]}))
                } else {
                    assert_eq!(body["offset"], 11);
                    assert_eq!(
                        store
                            .catalog()
                            .unwrap()
                            .channels
                            .iter()
                            .find(|channel| channel.id == id)
                            .unwrap()
                            .cursor,
                        Some(11)
                    );
                    let conversations = store.conversations().unwrap();
                    let source = conversations
                        .iter()
                        .find(|conversation| conversation.channel_id == id)
                        .unwrap();
                    assert_eq!(store.turns(source.id).unwrap().len(), 1);
                    cancel.cancel();
                    Json(json!({"ok":true,"result":[]}))
                }
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let token = SecretString::from("fake".to_owned());
    let api = format!("http://{address}");
    let receiver = Receiver {
        bots: &bots,
        channel: &channel,
        client: &client,
        token: &token,
        identity: 2,
        username: "ait_bot",
        api: &api,
        image_directory: None,
    };
    tokio::time::timeout(Duration::from_secs(5), receiver.receive(&cancel))
        .await
        .unwrap()
        .unwrap();
    bots.shutdown().await.unwrap();
    server.abort();
}

#[tokio::test]
async fn refused_update_is_skipped_without_blocking_later_updates() {
    let fixture = Fixture::new();
    fixture.native.hold.store(true, Ordering::SeqCst);
    let bots = fixture.bots();
    let id = ChannelId::generate();
    bots.execute("bot.setup.request", setup(WORKSPACE))
        .await
        .unwrap();
    let created = bots.execute("bot.channel.create.request",json!({"workspaceId":WORKSPACE,"channelId":id,"enabled":true,"config":{"kind":"telegram","tokenRef":"env:AIT_SERVER_CREDENTIAL_TEST","allowedSenders":["1"],"allowGroups":true}})).await.unwrap();
    let channel: Channel = fixture.channel(&created["channel"]);
    let cancel = CancellationToken::new();
    let server_cancel = cancel.clone();
    let store = fixture.store.clone();
    let app = Router::new().route(
        "/botfake/getUpdates",
        post(move |Json(body): Json<Value>| {
            let store = store.clone();
            let cancel = server_cancel.clone();
            async move {
                if body["offset"] == 0 {
                    let mut refused = update();
                    refused["message"]["text"] = json!("@ait_bot invalid\u{0}");
                    let mut accepted = update();
                    accepted["update_id"] = json!(11);
                    Json(json!({"ok":true,"result":[refused, accepted]}))
                } else {
                    assert_eq!(body["offset"], 12);
                    let conversations = store.conversations().unwrap();
                    let source = conversations
                        .iter()
                        .find(|conversation| conversation.channel_id == id)
                        .unwrap();
                    let turns = store.turns(source.id).unwrap();
                    assert_eq!(turns.len(), 1);
                    assert_eq!(turns[0].message_id, "11");
                    cancel.cancel();
                    Json(json!({"ok":true,"result":[]}))
                }
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let token = SecretString::from("fake".to_owned());
    let api = format!("http://{address}");
    let receiver = Receiver {
        bots: &bots,
        channel: &channel,
        client: &client,
        token: &token,
        identity: 2,
        username: "ait_bot",
        api: &api,
        image_directory: None,
    };
    tokio::time::timeout(Duration::from_secs(5), receiver.receive(&cancel))
        .await
        .unwrap()
        .unwrap();
    bots.shutdown().await.unwrap();
    server.abort();
}

#[tokio::test]
async fn saturated_conversation_drops_with_a_notice_without_blocking_other_chats() {
    use std::sync::atomic::AtomicUsize;

    let fixture = Fixture::new();
    fixture.native.hold.store(true, Ordering::SeqCst);
    let bots = fixture.bots();
    let id = ChannelId::generate();
    bots.execute("bot.setup.request", setup(WORKSPACE))
        .await
        .unwrap();
    let created = bots.execute("bot.channel.create.request",json!({"workspaceId":WORKSPACE,"channelId":id,"enabled":true,"config":{"kind":"telegram","tokenRef":"env:AIT_SERVER_CREDENTIAL_TEST","allowedSenders":["1"],"allowGroups":true}})).await.unwrap();
    let channel: Channel = fixture.channel(&created["channel"]);
    let cancel = CancellationToken::new();
    let server_cancel = cancel.clone();
    let store = fixture.store.clone();
    let notices = Arc::new(AtomicUsize::new(0));
    let counted = notices.clone();
    let app = Router::new()
        .route(
            "/botfake/getUpdates",
            post(move |Json(body): Json<Value>| {
                let store = store.clone();
                let cancel = server_cancel.clone();
                let notices = counted.clone();
                async move {
                    if body["offset"] == 0 {
                        let mut updates: Vec<Value> = (100..140)
                            .map(|index| {
                                let mut saturated = update();
                                saturated["update_id"] = json!(index);
                                saturated
                            })
                            .collect();
                        let mut other = update();
                        other["update_id"] = json!(140);
                        other["message"]["chat"]["id"] = json!(-200);
                        updates.push(other);
                        Json(json!({"ok":true,"result":updates}))
                    } else {
                        assert_eq!(body["offset"], 141);
                        let mut stored = 0;
                        let mut other = 0;
                        for conversation in store.conversations().unwrap() {
                            let turns = store.turns(conversation.id).unwrap().len();
                            if conversation.peer == "-200" {
                                other += turns;
                            } else {
                                stored += turns;
                            }
                        }
                        assert_eq!(other, 1);
                        let dropped = notices.load(Ordering::SeqCst);
                        assert!(dropped > 0);
                        assert_eq!(stored + dropped, 40);
                        cancel.cancel();
                        Json(json!({"ok":true,"result":[]}))
                    }
                }
            }),
        )
        .route(
            "/botfake/sendMessage",
            post(move |Json(body): Json<Value>| {
                let notices = notices.clone();
                async move {
                    assert_eq!(body["chat_id"], "-100");
                    assert_eq!(body["text"], BUSY_NOTICE);
                    assert_eq!(body["message_thread_id"], 3);
                    notices.fetch_add(1, Ordering::SeqCst);
                    Json(json!({"ok":true,"result":{}}))
                }
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let token = SecretString::from("fake".to_owned());
    let api = format!("http://{address}");
    let receiver = Receiver {
        bots: &bots,
        channel: &channel,
        client: &client,
        token: &token,
        identity: 2,
        username: "ait_bot",
        api: &api,
        image_directory: None,
    };
    tokio::time::timeout(Duration::from_secs(10), receiver.receive(&cancel))
        .await
        .unwrap()
        .unwrap();
    bots.shutdown().await.unwrap();
    server.abort();
}

#[tokio::test]
async fn transport_errors_do_not_return_token_bearing_urls() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            Router::new().route(
                "/botfake/getMe",
                post(|| async { Json(json!({"ok":false,"description":"secret: fake"})) }),
            ),
        )
        .await
        .unwrap();
    });
    let result = call_at(
        &reqwest::Client::builder().no_proxy().build().unwrap(),
        &SecretString::from("fake".to_owned()),
        "getMe",
        json!({}),
        &format!("http://{address}"),
    )
    .await;
    assert_eq!(result, Err(ErrorCode::BotIo));
    server.abort();
}

#[test]
fn a_repeated_pairing_start_never_becomes_a_prompt() {
    let channel = channel();
    let code = uuid::Uuid::new_v4().simple();
    let update = |text: String| {
        json!({"update_id":5,"message":{"message_id":1,"text":text,
            "chat":{"id":1,"type":"private"},"from":{"id":1,"is_bot":false}}})
    };

    let repeated = incoming(&channel, &[&update(format!("/start {code}"))], 42, "bot").unwrap();
    let ordinary = incoming(&channel, &[&update("/start".to_owned())], 42, "bot").unwrap();

    assert!(repeated.is_none());
    assert!(ordinary.is_some());
}

/// The bytes the picture server returns for `file`: a PNG header, then the file's own name.
fn png(file: &str) -> Vec<u8> {
    [b"\x89PNG\r\n\x1a\n", file.as_bytes()].concat()
}

/// What one batch of updates left behind.
struct Received {
    /// The admitted turns in update order.
    turns: Vec<domain::bot::Turn>,
    /// The files that were asked for.
    requested: Vec<String>,
    /// The channel's committed offset each time a message was admitted.
    offsets: Vec<Option<i64>>,
    /// The channel's committed offset after the whole batch.
    committed: Option<i64>,
}

/// A platform that hands out one batch of updates, then cancels.
struct PicturePlatform {
    api: String,
    requested: Arc<Mutex<Vec<String>>>,
    offsets: Arc<Mutex<Vec<Option<i64>>>>,
    cancel: CancellationToken,
}

impl PicturePlatform {
    fn receiver<'a>(
        &'a self,
        bots: &'a Bots,
        channel: &'a Channel,
        transport: (&'a reqwest::Client, &'a SecretString),
        images: &Path,
    ) -> Receiver<'a> {
        Receiver {
            bots,
            channel,
            client: transport.0,
            token: transport.1,
            identity: 2,
            username: "ait_bot",
            api: &self.api,
            image_directory: Some(images.to_owned()),
        }
    }
}

/// Serve `updates` and every file except `gone` and `text`.
async fn picture_platform(updates: Vec<Value>, fixture: &Fixture) -> PicturePlatform {
    let cancel = CancellationToken::new();
    let polled = cancel.clone();
    let requested = Arc::new(Mutex::new(Vec::new()));
    let asked = requested.clone();
    let offsets = Arc::new(Mutex::new(Vec::new()));
    let observed = offsets.clone();
    let store = fixture.store.clone();
    let app = Router::new()
        .route(
            "/botfake/getUpdates",
            post(move |Json(body): Json<Value>| {
                let result = if body["offset"] == 0 {
                    json!(updates)
                } else {
                    polled.cancel();
                    json!([])
                };
                async move { Json(json!({"ok":true,"result":result})) }
            }),
        )
        .route(
            "/botfake/setMessageReaction",
            post(move || {
                let catalog = store.catalog().unwrap();
                let channel = catalog
                    .channels
                    .iter()
                    .find(|channel| matches!(channel.config, ChannelConfig::Telegram { .. }))
                    .unwrap();
                observed.lock().unwrap().push(channel.cursor);
                async { Json(json!({"ok":true,"result":true})) }
            }),
        )
        .route(
            "/botfake/getFile",
            post(move |Json(body): Json<Value>| {
                let file = body["file_id"].as_str().unwrap().to_owned();
                asked.lock().unwrap().push(file.clone());
                async move {
                    Json(if file == "gone" {
                        json!({"ok":false,"error_code":400,"description":"file is too big"})
                    } else {
                        json!({"ok":true,"result":{"file_id":file,"file_path":format!("photos/{file}")}})
                    })
                }
            }),
        )
        .route(
            "/file/botfake/photos/{file}",
            axum::routing::get(
                |axum::extract::Path(file): axum::extract::Path<String>| async move {
                    if file == "text" {
                        b"not a picture".to_vec()
                    } else {
                        png(&file)
                    }
                },
            ),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let api = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    PicturePlatform {
        api,
        requested,
        offsets,
        cancel,
    }
}

/// A Bot whose turns never finish, with one Telegram channel.
async fn held_channel(fixture: &Fixture) -> (Bots, Channel) {
    fixture.native.hold.store(true, Ordering::SeqCst);
    let bots = fixture.bots();
    bots.execute("bot.setup.request", setup(WORKSPACE))
        .await
        .unwrap();
    let created = bots.execute("bot.channel.create.request",json!({"workspaceId":WORKSPACE,"channelId":ChannelId::generate(),"enabled":true,"config":{"kind":"telegram","tokenRef":"env:AIT_SERVER_CREDENTIAL_TEST","allowedSenders":["1"],"allowGroups":true}})).await.unwrap();
    let channel = fixture.channel(&created["channel"]);
    (bots, channel)
}

/// Poll `updates` once and report what became of them.
async fn receive_pictures(updates: Vec<Value>, images: &Path) -> Received {
    let fixture = Fixture::new();
    let (bots, channel) = held_channel(&fixture).await;
    let platform = picture_platform(updates, &fixture).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let token = SecretString::from("fake".to_owned());
    let receiver = platform.receiver(&bots, &channel, (&client, &token), images);
    tokio::time::timeout(Duration::from_secs(5), receiver.receive(&platform.cancel))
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
    let committed = fixture
        .store
        .catalog()
        .unwrap()
        .channels
        .iter()
        .find(|stored| stored.id == channel.id)
        .and_then(|stored| stored.cursor);
    Received {
        turns,
        committed,
        requested: platform.requested.lock().unwrap().clone(),
        offsets: platform.offsets.lock().unwrap().clone(),
    }
}

/// The contents of a turn's stored pictures.
fn stored(turn: &domain::bot::Turn) -> Vec<Vec<u8>> {
    turn.images
        .iter()
        .map(|image| std::fs::read(&image.path).unwrap())
        .collect()
}

/// One picture of album `album` in the group of [`update`], as Telegram sends it.
fn album_update(id: i64, album: &str, file: &str) -> Value {
    let mut update = update();
    update["update_id"] = json!(id);
    let message = update["message"].as_object_mut().unwrap();
    message.remove("text");
    message.insert("message_id".into(), json!(id));
    message.insert("media_group_id".into(), json!(album));
    message.insert(
        "photo".into(),
        json!([{"file_id":file,"width":9,"height":9}]),
    );
    update
}

/// A private message with update id `id` carrying `content` beside its routing fields.
fn private_update(id: i64, content: &Value) -> Value {
    let mut update = json!({"update_id":id,"message":{"message_id":id,
        "from":{"id":1,"is_bot":false},"chat":{"id":1,"type":"private"}}});
    for (key, value) in content.as_object().unwrap() {
        update["message"][key] = value.clone();
    }
    update
}

#[tokio::test]
async fn pictures_are_admitted_with_their_caption_or_alone() {
    let images = tempfile::tempdir().unwrap();
    let mut captioned = photo_update("@ait_bot what is this?");
    captioned["message"]["message_id"] = json!(10);
    let updates = vec![
        captioned,
        private_update(
            11,
            &json!({"photo":[{"file_id":"alone","width":9,"height":9}]}),
        ),
        private_update(
            12,
            &json!({"document":{"file_id":"file","mime_type":"image/png"},"caption":"original"}),
        ),
    ];

    let received = receive_pictures(updates, images.path()).await;

    assert_eq!(received.requested, ["large", "alone", "file"]);
    let texts: Vec<_> = received
        .turns
        .iter()
        .map(|turn| turn.text.as_str())
        .collect();
    assert_eq!(texts, ["@ait_bot what is this?", "", "original"]);
    for (turn, file) in received.turns.iter().zip(&received.requested) {
        assert_eq!(turn.images.len(), 1);
        assert_eq!(turn.images[0].mime_type, "image/png");
        let path = Path::new(&turn.images[0].path);
        assert!(path.starts_with(images.path()));
        assert_eq!(std::fs::read(path).unwrap(), png(file));
        assert!(!serde_json::to_string(turn).unwrap().contains("botfake"));
    }
}

#[tokio::test]
async fn unreadable_pictures_are_admitted_with_a_note() {
    const NOTE: &str = "[1 attached picture could not be read]";
    let images = tempfile::tempdir().unwrap();
    let photo = |file: &str| json!([{"file_id":file,"width":9,"height":9}]);
    let quote = "q".repeat(INPUT_TEXT_LIMIT);
    let updates = vec![
        private_update(10, &json!({"photo":photo("gone"),"caption":"look"})),
        private_update(11, &json!({"photo":photo("text")})),
        private_update(
            12,
            &json!({"photo":photo("gone"),"caption":"this","quote":{"text":quote}}),
        ),
    ];

    let received = receive_pictures(updates, images.path()).await;

    assert_eq!(received.turns.len(), 3);
    assert!(received.turns.iter().all(|turn| turn.images.is_empty()));
    assert_eq!(received.turns[0].text, format!("look\n\n{NOTE}"));
    assert_eq!(received.turns[1].text, NOTE);
    assert!(received.turns[2].text.starts_with("this\n\n[Quoted"));
    assert!(received.turns[2].text.ends_with(NOTE));
    assert_eq!(std::fs::read_dir(images.path()).unwrap().count(), 0);
}

#[tokio::test]
async fn ignored_picture_messages_are_not_downloaded() {
    let images = tempfile::tempdir().unwrap();
    let mut from_bot = photo_update("@ait_bot look");
    from_bot["message"]["from"]["is_bot"] = json!(true);
    let pairing = format!("/start {}", uuid::Uuid::new_v4().simple());
    let updates = vec![
        photo_update("look at this"),
        from_bot,
        photo_update(&pairing),
    ];

    let received = receive_pictures(updates, images.path()).await;

    assert!(received.turns.is_empty());
    assert!(received.requested.is_empty());
}

#[tokio::test]
async fn an_album_is_one_message_with_its_caption_and_every_picture() {
    let images = tempfile::tempdir().unwrap();
    let mut first = album_update(10, "one", "a");
    let mut second = album_update(12, "one", "b");
    let mut third = album_update(13, "one", "c");
    for update in [&mut first, &mut second, &mut third] {
        update["message"]["chat"] = json!({"id":1,"type":"private"});
    }
    second["message"]["caption"] = json!("compare");
    // Someone else's message arrives between the pictures, and it carries the same album name.
    let mut other = photo_update("@ait_bot look");
    other["update_id"] = json!(11);
    other["message"]["message_id"] = json!(11);
    other["message"]["media_group_id"] = json!("one");

    let received = receive_pictures(vec![first, other, second, third], images.path()).await;

    assert_eq!(received.turns.len(), 2);
    let album = &received.turns[0];
    assert_eq!(album.message_id, "10");
    assert_eq!(album.reply_to.as_deref(), Some("10"));
    assert_eq!(album.text, "compare");
    assert_eq!(stored(album), [png("a"), png("b"), png("c")]);
    assert_eq!(received.turns[1].text, "@ait_bot look");
    // The album is admitted first, but its offset would skip the message it encloses.
    assert_eq!(received.offsets, [None, None]);
    // Once both are handled the offset passes the album's last picture, not only the message
    // handled last, so no picture is fetched again as a message of its own.
    assert_eq!(received.committed, Some(14));
}

#[tokio::test]
async fn an_album_whose_captions_are_too_long_keeps_its_pictures() {
    let images = tempfile::tempdir().unwrap();
    // Telegram allows 1,024 characters a caption; ten of these are about 30 KiB.
    let caption = "图".repeat(1024);
    let updates: Vec<_> = (0..10)
        .map(|index| {
            let mut update = album_update(10 + index, "long", &format!("p{index}"));
            update["message"]["chat"] = json!({"id":1,"type":"private"});
            update["message"]["caption"] = json!(caption);
            update
        })
        .collect();

    let received = receive_pictures(updates, images.path()).await;

    assert_eq!(received.turns.len(), 1);
    let album = &received.turns[0];
    assert_eq!(album.images.len(), media::MAX_INPUT_IMAGES);
    assert!(album.text.starts_with(&caption), "{}", album.text.len());
    assert!(album.text.contains("\n[truncated]"));
    assert!(album.text.len() <= INPUT_TEXT_LIMIT);
}

#[tokio::test]
async fn a_group_album_is_admitted_or_ignored_whole() {
    let images = tempfile::tempdir().unwrap();
    let mut captioned = album_update(11, "mentions", "b");
    captioned["message"]["caption"] = json!("@ait_bot compare");
    let mut unrelated = album_update(12, "silent", "c");
    unrelated["message"]["caption"] = json!("our holiday");
    let updates = vec![
        album_update(10, "mentions", "a"),
        captioned,
        unrelated,
        album_update(13, "silent", "d"),
    ];

    let received = receive_pictures(updates, images.path()).await;

    assert_eq!(received.turns.len(), 1);
    assert_eq!(received.turns[0].text, "@ait_bot compare");
    assert_eq!(stored(&received.turns[0]), [png("a"), png("b")]);
    assert_eq!(received.requested, ["a", "b"]);
}

#[tokio::test]
async fn an_admitted_message_is_passed_without_a_second_download() {
    let images = tempfile::tempdir().unwrap();
    let update = private_update(10, &json!({"photo":[{"file_id":"once"}],"caption":"look"}));

    let received = receive_pictures(vec![update.clone(), update], images.path()).await;

    assert_eq!(received.turns.len(), 1);
    assert_eq!(received.requested, ["once"]);
}

#[tokio::test]
async fn pictures_for_a_full_conversation_are_noted_instead_of_downloaded() {
    let images = tempfile::tempdir().unwrap();
    let fixture = Fixture::new();
    let (bots, channel) = held_channel(&fixture).await;
    let platform = picture_platform(Vec::new(), &fixture).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let token = SecretString::from("fake".to_owned());
    let receiver = platform.receiver(&bots, &channel, (&client, &token), images.path());
    let parse = |update: &Value| {
        incoming(&channel, &[update], 2, "ait_bot")
            .unwrap()
            .unwrap()
    };
    // One turn runs and 32 wait; the queue has room again once the first one has started.
    let mut admitted = 0;
    while admitted < 33 {
        let message = parse(&private_update(100 + admitted, &json!({"text":"hello"})));
        if bots.accept(message).await.is_ok() {
            admitted += 1;
        }
    }
    let mut late = parse(&private_update(
        10,
        &json!({"photo":[{"file_id":"late"}],"caption":"look"}),
    ));

    assert!(receiver.attach(&mut late, &["late"]).await);

    assert!(platform.requested.lock().unwrap().is_empty());
    assert!(late.images.is_empty());
    assert_eq!(late.text, "look\n\n[1 attached picture could not be read]");
    bots.shutdown().await.unwrap();
}
