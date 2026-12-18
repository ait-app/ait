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

#[test]
fn telegram_routes_all_senders_and_mentioned_threads() {
    let channel = channel();
    let value = update();
    let message = incoming(&channel, &value, 2, "ait_bot").unwrap().unwrap();
    assert_eq!(message.peer, "-100");
    assert_eq!(message.sender, "1");
    assert_eq!(message.thread.as_deref(), Some("3"));
    assert_eq!(message.message_id, "10");
    let mut ignored = value.clone();
    ignored["message"]["from"]["id"] = json!(9);
    assert_eq!(
        incoming(&channel, &ignored, 2, "ait_bot")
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
        incoming(&direct_only, &ignored, 2, "ait_bot")
            .unwrap()
            .is_none()
    );
    ignored["message"]["chat"] = json!({"id":9,"type":"private"});
    ignored["message"]["text"] = json!("hello");
    assert_eq!(
        incoming(&direct_only, &ignored, 2, "ait_bot")
            .unwrap()
            .unwrap()
            .peer,
        "9"
    );
    ignored = value.clone();
    ignored["message"]["text"] = json!("hello");
    assert!(
        incoming(&channel, &ignored, 2, "ait_bot")
            .unwrap()
            .is_none()
    );
    ignored["message"]["reply_to_message"] = json!({"from":{"id":2}});
    assert!(
        incoming(&channel, &ignored, 2, "ait_bot")
            .unwrap()
            .is_some()
    );
    ignored["message"]["from"]["is_bot"] = json!(true);
    assert!(
        incoming(&channel, &ignored, 2, "ait_bot")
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
        json!({"state":"connected","accountId":"2","error":GROUP_PRIVACY_WARNING,
            "hasTopicsEnabled":false,"allowsUsersToCreateTopics":false})
    );
    for status in silent {
        assert_eq!(
            status,
            json!({"state":"connected","accountId":"2",
            "hasTopicsEnabled":false,"allowsUsersToCreateTopics":false})
        );
    }
}

#[test]
fn channel_status_reports_private_topic_mode_and_creation_permission() {
    for (me, enabled, creation) in [
        (json!({}), false, false),
        (json!({"has_topics_enabled":true}), true, false),
        (
            json!({"has_topics_enabled":true,"allows_users_to_create_topics":true}),
            true,
            true,
        ),
    ] {
        let status = connected_status(&channel(), &me, 2);
        assert_eq!(status["hasTopicsEnabled"], enabled);
        assert_eq!(status["allowsUsersToCreateTopics"], creation);
    }
}

#[test]
fn topic_names_use_the_first_line_and_fit_telegram_limits() {
    assert_eq!(topic_name("  A topic\nmore detail"), "A topic");
    assert_eq!(topic_name("\u{0007}"), "Conversation");
    assert_eq!(topic_name(&"🎵".repeat(100)), "🎵".repeat(64));
}
