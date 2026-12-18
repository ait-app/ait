use std::collections::BTreeMap;

use tokio::sync::mpsc;

use super::*;

const FORUM: i64 = -1_000_000_000_200;
const RESTRICTED: i64 = -1_000_000_000_201;

fn group_message(message: i64, sender: i64, chat: &Value, text: &str) -> Value {
    json!({"update_id":message,"message":{
        "message_id":message,"from":{"id":sender},"chat":chat,"text":text
    }})
}

fn group_updates() -> Value {
    let forum = json!({"id":FORUM,"type":"supergroup","is_forum":true});
    let mut second = group_message(21, 102, &forum, "@ait_bot second");
    // Telegram can include a reply-chain ID on a General message.
    second["message"]["message_thread_id"] = json!(17);
    let mut existing = group_message(22, 103, &forum, "@ait_bot follow up");
    existing["message"]["is_topic_message"] = json!(true);
    existing["message"]["message_thread_id"] = json!(91);
    let restricted = json!({"id":RESTRICTED,"type":"supergroup","is_forum":true});
    let mut ordinary = group_message(
        24,
        104,
        &json!({"id":-200,"type":"group"}),
        "@ait_bot ordinary",
    );
    ordinary["message"]["message_thread_id"] = json!(1);
    json!({"ok":true,"result":[
        group_message(20, 101, &forum, "@ait_bot first"),
        second, existing, group_message(23, 104, &restricted, "@ait_bot denied"),
        ordinary, group_message(25, 105, &forum, "just chatting")
    ]})
}

fn group_api(replies: mpsc::UnboundedSender<Value>, attempts: Arc<AtomicUsize>) -> Router {
    Router::new()
        .route("/botfake/getMe", identity_route())
        .route(
            "/botfake/getWebhookInfo",
            post(|| async { Json(json!({"ok":true,"result":{"url":""}})) }),
        )
        .route(
            "/botfake/getUpdates",
            post(|Json(body): Json<Value>| async move {
                if body["offset"] == 0 {
                    Json(group_updates())
                } else {
                    std::future::pending().await
                }
            }),
        )
        .route(
            "/botfake/setMessageReaction",
            post(|| async { Json(json!({"ok":true,"result":true})) }),
        )
        .route(
            "/botfake/createForumTopic",
            post(move |Json(body): Json<Value>| {
                attempts.fetch_add(1, Ordering::SeqCst);
                async move {
                    let peer = body["chat_id"].as_str().unwrap().parse::<i64>().unwrap();
                    if peer == RESTRICTED {
                        return Json(json!({"ok":false,"error_code":403}));
                    }
                    assert_eq!(peer, FORUM);
                    let id = match body["name"].as_str() {
                        Some("@ait_bot first") => 91,
                        Some("@ait_bot second") => 92,
                        name => panic!("unexpected group topic {name:?}"),
                    };
                    Json(json!({"ok":true,"result":{"message_thread_id":id}}))
                }
            }),
        )
        .route(
            "/botfake/sendMessage",
            post(move |Json(body): Json<Value>| {
                replies.send(body).unwrap();
                async { Json(json!({"ok":true,"result":{"message_id":100}})) }
            }),
        )
}

#[tokio::test]
async fn ordinary_members_open_group_topics_and_restricted_groups_still_receive_replies() {
    let fixture = Fixture::new();
    let bots = fixture.bots();
    let channel = registered_channel(&fixture, &bots).await;
    let (sender, mut responses) = mpsc::unbounded_channel();
    let attempts = Arc::new(AtomicUsize::new(0));
    let app = group_api(sender, attempts.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let api = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let token = SecretString::from("fake".to_owned());
    let cancel = CancellationToken::new();
    let verify = async {
        let mut targets = BTreeMap::new();
        for _ in 0..5 {
            let body = responses.recv().await.unwrap();
            let message = body["reply_parameters"]["message_id"].as_i64().unwrap();
            targets.insert(message, body["message_thread_id"].as_i64());
        }
        assert_eq!(
            targets,
            BTreeMap::from([
                (20, Some(91)),
                (21, Some(92)),
                (22, Some(91)),
                (23, None),
                (24, None)
            ])
        );
        assert_eq!(attempts.load(Ordering::SeqCst), 3);
        cancel.cancel();
    };
    let driver = run_at(&bots, &channel, (&client, &token, &api), &cancel);
    let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(driver, verify)
    })
    .await
    .unwrap();
    result.unwrap();
    bots.shutdown().await.unwrap();
    server.abort();
}

#[tokio::test]
async fn only_definite_group_rejections_allow_a_main_chat_reply() {
    let app = Router::new().route(
        "/botfake/createForumTopic",
        post(|Json(body): Json<Value>| async move {
            let result = match body["name"].as_str() {
                Some("forbidden") => json!({"ok":false,"error_code":400}),
                Some("unconfirmed") => json!({"ok":false,"error_code":500}),
                _ => json!({"ok":true,"result":{}}),
            };
            Json(result)
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let api = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let token = SecretString::from("fake".to_owned());
    for (peer, name, expected) in [
        ("-1000000000200", "forbidden", Ok(None)),
        ("1", "forbidden", Err(ErrorCode::BotIo)),
        ("-1000000000200", "unconfirmed", Err(ErrorCode::BotIo)),
        ("-1000000000200", "missing ID", Err(ErrorCode::BotIo)),
    ] {
        assert_eq!(
            create_topic(&client, &token, peer, name, &api).await,
            expected
        );
    }
    server.abort();
}
