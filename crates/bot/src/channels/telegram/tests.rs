use super::*;
use domain::{BotId, ChannelId};
mod lifecycle;
mod polling;
mod quotes;

fn channel() -> Channel {
    Channel {
        id: ChannelId::generate(),
        bot_id: BotId::generate(),
        enabled: true,
        cursor: None,
        sync_token: None,
        deleted: false,
        access: domain::bot::permissions::ChannelAccess::Same,
        config: ChannelConfig::Telegram {
            token_ref: "env:AIT_SERVER_CREDENTIAL_TELEGRAM".into(),
            allowed_senders: vec!["1".into()],
            allow_groups: true,
        },
    }
}
fn update() -> Value {
    json!({"update_id":10,"message":{"from":{"id":1,"is_bot":false},"chat":{"id":-100,"type":"group"},"text":"@ait_bot hello","message_thread_id":3}})
}
/// [`update`] as a photo in two sizes, where a caption takes the place of the text.
fn photo_update(caption: &str) -> Value {
    let mut update = update();
    let message = update["message"].as_object_mut().unwrap();
    message.remove("text");
    message.insert("caption".into(), json!(caption));
    message.insert(
        "photo".into(),
        json!([
            {"file_id":"small","width":90,"height":60,"file_size":1000},
            {"file_id":"large","width":1280,"height":853,"file_size":200_000}
        ]),
    );
    update
}

#[test]
fn telegram_routes_all_senders_and_mentioned_threads() {
    let channel = channel();
    let value = update();
    let message = incoming(&channel, &[&value], 2, "ait_bot")
        .unwrap()
        .unwrap();
    assert_eq!(message.peer, "-100");
    assert_eq!(message.sender, "1");
    assert_eq!(message.thread.as_deref(), Some("3"));
    assert_eq!(message.message_id, "10");
    let mut ignored = value.clone();
    ignored["message"]["from"]["id"] = json!(9);
    assert_eq!(
        incoming(&channel, &[&ignored], 2, "ait_bot")
            .unwrap()
            .unwrap()
            .sender,
        "9"
    );
    let mut direct_only = channel.clone();
    let ChannelConfig::Telegram { allow_groups, .. } = &mut direct_only.config else {
        panic!("expected Telegram channel");
    };
    *allow_groups = false;
    assert!(
        incoming(&direct_only, &[&ignored], 2, "ait_bot")
            .unwrap()
            .is_none()
    );
    ignored["message"]["chat"] = json!({"id":9,"type":"private"});
    ignored["message"]["text"] = json!("hello");
    assert_eq!(
        incoming(&direct_only, &[&ignored], 2, "ait_bot")
            .unwrap()
            .unwrap()
            .peer,
        "9"
    );
    ignored = value.clone();
    ignored["message"]["text"] = json!("hello");
    assert!(
        incoming(&channel, &[&ignored], 2, "ait_bot")
            .unwrap()
            .is_none()
    );
    ignored["message"]["reply_to_message"] = json!({"from":{"id":2}});
    assert!(
        incoming(&channel, &[&ignored], 2, "ait_bot")
            .unwrap()
            .is_some()
    );
    ignored["message"]["from"]["is_bot"] = json!(true);
    assert!(
        incoming(&channel, &[&ignored], 2, "ait_bot")
            .unwrap()
            .is_none()
    );
}

#[test]
fn connected_status_warns_only_when_group_privacy_hides_accepted_mentions() {
    let groups = channel();
    let mut direct_only = channel();
    direct_only.config = ChannelConfig::Telegram {
        token_ref: "env:AIT_SERVER_CREDENTIAL_TELEGRAM".into(),
        allowed_senders: vec!["1".into()],
        allow_groups: false,
    };
    let private = json!({"can_read_all_group_messages":false});
    let open = json!({"can_read_all_group_messages":true});

    let warned = connected_status(&groups, &private, 2);
    let silent = [
        connected_status(&groups, &open, 2),
        connected_status(&direct_only, &private, 2),
    ];

    assert_eq!(
        warned,
        json!({"state":"connected","accountId":"2","error":GROUP_PRIVACY_WARNING})
    );
    for status in silent {
        assert_eq!(status, json!({"state":"connected","accountId":"2"}));
    }
}

#[test]
fn a_photo_is_taken_in_the_largest_size_within_the_limit() {
    let over = media::MAX_IMAGE_BYTES + 1;
    let sizes = |small: Value, large: Value| {
        let mut sizes = json!({"photo":[
            {"file_id":"large","width":2000,"height":2000},
            {"file_id":"small","width":100,"height":100}
        ]});
        sizes["photo"][0]["file_size"] = large;
        sizes["photo"][1]["file_size"] = small;
        sizes
    };

    assert_eq!(picture(&sizes(json!(10), json!(20))), Some("large"));
    assert_eq!(picture(&sizes(Value::Null, Value::Null)), Some("large"));
    assert_eq!(picture(&sizes(json!(10), json!(over))), Some("small"));
    // Nothing fits, but the message still carries a picture the Bot should hear about.
    assert_eq!(picture(&sizes(json!(over), json!(over))), Some("large"));
}

#[test]
fn only_picture_documents_count_as_pictures() {
    let document = |mime: &str| json!({"document":{"file_id":"file","mime_type":mime}});

    assert_eq!(picture(&document("image/webp")), Some("file"));
    assert_eq!(picture(&document("application/pdf")), None);
    assert_eq!(picture(&json!({"text":"hello"})), None);
}

#[test]
fn a_picture_that_answers_the_bot_needs_no_mention() {
    let mut update = photo_update("");
    assert!(
        incoming(&channel(), &[&update], 2, "ait_bot")
            .unwrap()
            .is_none()
    );

    update["message"]["reply_to_message"] = json!({"from":{"id":2},"text":"send a screenshot"});
    let message = incoming(&channel(), &[&update], 2, "ait_bot")
        .unwrap()
        .unwrap();

    assert_eq!(message.text, "[Quoted Telegram message]\nsend a screenshot");
}
