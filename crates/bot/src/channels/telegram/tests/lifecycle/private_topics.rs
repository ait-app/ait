use super::*;
use std::collections::BTreeMap;
use tokio::sync::mpsc;

fn private_message(id: i64, topic: Option<i64>, text: &str) -> Value {
    let mut message = json!({
        "message_id": id, "from": {"id": 1}, "chat": {"type": "private", "id": 1},
        "text": text
    });
    if let Some(topic) = topic {
        message["message_thread_id"] = json!(topic);
        message["is_topic_message"] = json!(true);
    }
    json!({"update_id": id, "message": message})
}

fn private_chat_api(
    sent: mpsc::UnboundedSender<Value>,
    topics: bool,
    created: Arc<AtomicUsize>,
) -> Router {
    let first_reply = Arc::new(Notify::new());
    let follow_up = first_reply.clone();
    Router::new()
        .route(
            "/botfake/getMe",
            post(move || async move {
                Json(json!({"ok":true,"result":{
                    "id":2,"username":"ait_bot","has_topics_enabled":topics,
                    "allows_users_to_create_topics":false
                }}))
            }),
        )
        .route(
            "/botfake/getWebhookInfo",
            post(|| async { Json(json!({"ok":true,"result":{"url":""}})) }),
        )
        .route(
            "/botfake/getUpdates",
            post(move |Json(body): Json<Value>| {
                let follow_up = follow_up.clone();
                async move {
                if body["offset"] == 0 {
                    Json(json!({"ok":true,"result":[
                        private_message(40, Some(3), "first topic"),
                        private_message(41, Some(7), "existing topic"),
                        private_message(42, None, "main chat"),
                        private_message(42, None, "main chat"),
                        private_message(43, Some(3), "continue here"),
                        private_message(44, None, &format!("second question\n{}", "x".repeat(3600)))
                    ]}))
                } else if body["offset"] == 45 {
                    follow_up.notified().await;
                    Json(json!({"ok":true,"result":[private_message(45, topics.then_some(71), "follow up")]}))
                } else {
                    std::future::pending().await
                }
                }
            }),
        )
        .route(
            "/botfake/createForumTopic",
            post(move |Json(body): Json<Value>| {
                created.fetch_add(1, Ordering::SeqCst);
                async move {
                    assert!(topics);
                    assert_eq!(body["chat_id"], "1");
                    let topic = match body["name"].as_str() {
                        Some("main chat") => 71,
                        Some("second question") => 83,
                        name => panic!("unexpected topic name {name:?}"),
                    };
                    Json(json!({"ok":true,"result":{"message_thread_id":topic}}))
                }
            }),
        )
        .route(
            "/botfake/setMessageReaction",
            post(|| async { Json(json!({"ok":true,"result":true})) }),
        )
        .route(
            "/botfake/sendMessage",
            post(move |Json(body): Json<Value>| {
                if body["reply_parameters"]["message_id"] == 42 {
                    first_reply.notify_one();
                }
                let _ = sent.send(body);
                async { Json(json!({"ok":true,"result":{"message_id":50}})) }
            }),
        )
}

#[tokio::test]
async fn private_chat_creates_topics_for_new_messages_and_continues_in_existing_topics() {
    verify_private_chat(true).await;
}

#[tokio::test]
async fn private_chat_without_topic_mode_replies_directly() {
    verify_private_chat(false).await;
}

async fn verify_private_chat(topics: bool) {
    let fixture = Fixture::new();
    let bots = fixture.bots();
    let channel = registered_channel(&fixture, &bots).await;
    let (sent, mut replies) = mpsc::unbounded_channel();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let api = format!("http://{}", listener.local_addr().unwrap());
    let created = Arc::new(AtomicUsize::new(0));
    let app = private_chat_api(sent, topics, created.clone());
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let token = SecretString::from("fake".to_owned());
    let cancel = CancellationToken::new();
    let verify = async {
        let mut texts = BTreeMap::<i64, String>::new();
        for _ in 0..7 {
            let body = replies.recv().await.unwrap();
            assert_eq!(body["chat_id"], "1");
            let message = body["reply_parameters"]["message_id"].as_i64().unwrap();
            match message {
                40 | 43 => assert_eq!(body["message_thread_id"], 3),
                41 => assert_eq!(body["message_thread_id"], 7),
                42 | 45 if topics => assert_eq!(body["message_thread_id"], 71),
                44 if topics => assert_eq!(body["message_thread_id"], 83),
                42 | 44 | 45 => assert!(body.get("message_thread_id").is_none()),
                _ => panic!("unexpected reply to {message}"),
            }
            texts
                .entry(message)
                .or_default()
                .push_str(body["text"].as_str().unwrap());
        }
        assert_eq!(texts[&40], "reply:first topic");
        assert_eq!(texts[&41], "reply:existing topic");
        assert_eq!(texts[&42], "reply:main chat");
        assert_eq!(texts[&43], "reply:continue here");

        assert_eq!(
            texts[&44],
            format!("reply:second question\n{}", "x".repeat(3600))
        );
        assert_eq!(texts[&45], "reply:follow up");
        assert_eq!(created.load(Ordering::SeqCst), if topics { 2 } else { 0 });

        let conversations: Vec<_> = fixture
            .store
            .conversations()
            .unwrap()
            .into_iter()
            .filter(|route| route.channel_id == channel.id)
            .collect();
        assert_eq!(conversations.len(), if topics { 4 } else { 3 });
        let first = conversations
            .iter()
            .find(|c| c.thread.as_deref() == Some("3"))
            .unwrap();
        assert_eq!(fixture.store.turns(first.id).unwrap().len(), 2);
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
