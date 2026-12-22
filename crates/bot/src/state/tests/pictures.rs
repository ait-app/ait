//! Admission of messages that carry pictures.

use domain::bot::TurnImage;

use super::*;

fn picture(name: &str) -> TurnImage {
    TurnImage {
        path: format!("/data/agents/provider-images/{name}.png"),
        mime_type: "image/png".into(),
    }
}

fn open(state: &mut crate::state::State) -> ConversationId {
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let opened = state
        .execute(
            "bot.conversation.open.request",
            json!({"workspaceId":WORKSPACE}),
        )
        .unwrap();
    serde_json::from_value(opened["conversation"]["id"].clone()).unwrap()
}

fn send(
    state: &mut crate::state::State,
    conversation: ConversationId,
    message: &str,
    text: &str,
    images: &[TurnImage],
) -> Result<serde_json::Value, ErrorCode> {
    state.execute(
        "bot.message.send.request",
        json!({
            "workspaceId":WORKSPACE, "conversationId":conversation,
            "messageId":message, "text":text, "images":images
        }),
    )
}

#[test]
fn a_message_may_carry_pictures_without_text_and_keeps_them_across_a_restart() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    let conversation = open(&mut state);
    let pictures = [picture("first"), picture("second")];

    let receipt = send(&mut state, conversation, "pictures", "", &pictures).unwrap();

    assert_eq!(receipt["duplicate"], false);
    assert_eq!(receipt["turn"]["text"], "");
    assert_eq!(receipt["turn"]["images"], json!(pictures));
    let turn: BotTurnId = serde_json::from_value(receipt["turn"]["id"].clone()).unwrap();
    assert_eq!(fixture.state().turn(turn).unwrap().images, pictures);
    let history = state
        .execute(
            "bot.history.get.request",
            json!({"workspaceId":WORKSPACE,"conversationId":conversation}),
        )
        .unwrap();
    assert_eq!(history["turns"][0]["images"], json!(pictures));
}

#[test]
fn a_message_with_neither_text_nor_pictures_is_refused() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    let conversation = open(&mut state);

    for text in ["", " \n"] {
        assert_eq!(
            send(&mut state, conversation, "empty", text, &[]),
            Err(ErrorCode::InvalidMessage)
        );
    }
}

#[test]
fn a_repeated_message_is_the_same_turn_only_with_the_same_pictures() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    let conversation = open(&mut state);
    let first = send(&mut state, conversation, "stable", "look", &[picture("a")]).unwrap();

    let repeated = send(&mut state, conversation, "stable", "look", &[picture("a")]).unwrap();

    assert_eq!(repeated["duplicate"], true);
    assert_eq!(repeated["turn"]["id"], first["turn"]["id"]);
    for changed in [vec![picture("b")], Vec::new()] {
        assert_eq!(
            send(&mut state, conversation, "stable", "look", &changed),
            Err(ErrorCode::IdempotencyConflict)
        );
    }
}

#[test]
fn picture_records_the_store_cannot_have_produced_are_refused() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    let conversation = open(&mut state);
    let too_many: Vec<_> = (0..9).map(|index| picture(&index.to_string())).collect();
    let vector = TurnImage {
        mime_type: "image/svg+xml".into(),
        ..picture("vector")
    };
    let unnamed = TurnImage {
        path: String::new(),
        ..picture("unnamed")
    };
    let control = TurnImage {
        path: "/data/agents/provider-images/a\nb.png".into(),
        ..picture("control")
    };

    for refused in [too_many, vec![vector], vec![unnamed], vec![control]] {
        assert_eq!(
            send(&mut state, conversation, "refused", "look", &refused),
            Err(ErrorCode::InvalidMessage)
        );
    }
}

fn telegram(state: &mut crate::state::State) -> ChannelId {
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let channel = ChannelId::generate();
    let config = json!({"kind":"telegram","tokenRef":"env:AIT_SERVER_CREDENTIAL_TELEGRAM"});
    state
        .execute(
            "bot.channel.create.request",
            json!({"workspaceId":WORKSPACE,"channelId":channel,"config":config,"enabled":true}),
        )
        .unwrap();
    channel
}

#[test]
fn pictures_are_fetched_only_for_a_message_that_is_new_and_has_room() {
    use crate::state::Reception;

    let fixture = Fixture::new();
    let mut state = fixture.state();
    let channel = telegram(&mut state);
    let from_alice = |message: &str| external(channel, "alice", message);

    assert_eq!(state.reception(&from_alice("m0")), Reception::Fetch);
    state.accept(from_alice("m0")).unwrap();
    assert_eq!(state.reception(&from_alice("m0")), Reception::Duplicate);

    for index in 1..32 {
        state.accept(from_alice(&format!("m{index}"))).unwrap();
    }
    assert_eq!(state.reception(&from_alice("next")), Reception::Refused);
    assert_eq!(
        state.accept(from_alice("next")),
        Err(ErrorCode::ResourceExhausted)
    );
    // Another sender's conversation has its own queue.
    assert_eq!(
        state.reception(&external(channel, "bob", "b0")),
        Reception::Fetch
    );
}

#[test]
fn pictures_are_not_fetched_for_a_message_its_chat_leaves_out() {
    use crate::state::Reception;

    let fixture = Fixture::new();
    let mut state = fixture.state();
    let channel = telegram(&mut state);
    state.catalog.chats.push(domain::bot::BotChat {
        channel_id: channel,
        peer: "group".into(),
        group: true,
        enabled: true,
        listen_all_messages: false,
    });
    let overheard = Incoming {
        passive: true,
        ..external(channel, "alice", "m0")
    };

    assert_eq!(state.reception(&overheard), Reception::Refused);
    assert_eq!(state.accept_channel(overheard).unwrap()["ignored"], true);
    assert_eq!(
        state.reception(&external(channel, "alice", "m1")),
        Reception::Fetch
    );
}
