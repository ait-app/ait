//! Startup indexes stored turns the same way whatever order the store returns them in: a
//! directory listing promises none.

use std::sync::Arc;

use chrono::{TimeDelta, Utc};
use domain::bot::notification::{Notification, NotificationKind, NotificationLog};
use domain::bot::review_status::ReviewStatus;
use domain::bot::ticket::Ticket;
use domain::bot::{Catalog, Conversation, Turn, TurnStatus};
use domain::{BotId, BotTurnId, ChannelId, ConversationId, TicketId};
use model::ErrorCode;
use model::bot::{StorageError, Store};
use persistence::storage::bot::FileStore;
use serde_json::json;

use crate::channels::Incoming;
use crate::state::State;
use crate::test_support::{Fixture, WORKSPACE, setup};

/// The platform message every scenario is about.
const MESSAGE: &str = "om_1";

/// The fixture's store, visiting each conversation's turns by sequence, newest first when
/// `newest_first`.
#[derive(Debug)]
struct Ordered {
    inner: Arc<FileStore>,
    newest_first: bool,
}

impl Store for Ordered {
    fn catalog(&self) -> Result<Catalog, StorageError> {
        self.inner.catalog()
    }
    fn save_catalog(&self, catalog: &Catalog) -> Result<(), StorageError> {
        self.inner.save_catalog(catalog)
    }
    fn conversations(&self) -> Result<Vec<Conversation>, StorageError> {
        self.inner.conversations()
    }
    fn save_conversation(&self, conversation: &Conversation) -> Result<(), StorageError> {
        self.inner.save_conversation(conversation)
    }
    fn delete_conversation(&self, id: ConversationId) -> Result<(), StorageError> {
        self.inner.delete_conversation(id)
    }
    fn turns(&self, id: ConversationId) -> Result<Vec<Turn>, StorageError> {
        self.inner.turns(id)
    }
    fn scan_turns(
        &self,
        id: ConversationId,
        visitor: &mut dyn FnMut(Turn) -> Result<(), StorageError>,
    ) -> Result<(), StorageError> {
        let mut turns = self.inner.turns(id)?;
        turns.sort_by_key(|turn| turn.sequence);
        if self.newest_first {
            turns.reverse();
        }
        turns.into_iter().try_for_each(visitor)
    }
    fn turn(&self, conversation: ConversationId, id: BotTurnId) -> Result<Turn, StorageError> {
        self.inner.turn(conversation, id)
    }
    fn save_turn(&self, turn: &Turn) -> Result<(), StorageError> {
        self.inner.save_turn(turn)
    }
    fn memory(&self, workspace: &str) -> Result<String, StorageError> {
        self.inner.memory(workspace)
    }
    fn save_memory(&self, workspace: &str, text: &str) -> Result<(), StorageError> {
        self.inner.save_memory(workspace, text)
    }
    fn delete_memory(&self, workspace: &str) -> Result<(), StorageError> {
        self.inner.delete_memory(workspace)
    }
    fn notification_logs(&self) -> Result<Vec<NotificationLog>, StorageError> {
        self.inner.notification_logs()
    }
    fn save_notification_log(&self, log: &NotificationLog) -> Result<(), StorageError> {
        self.inner.save_notification_log(log)
    }
    fn delete_notification_log(&self, bot: BotId) -> Result<(), StorageError> {
        self.inner.delete_notification_log(bot)
    }
    fn scan_tickets(
        &self,
        visitor: &mut dyn FnMut(Ticket) -> Result<(), StorageError>,
    ) -> Result<(), StorageError> {
        self.inner.scan_tickets(visitor)
    }
    fn ticket(&self, bot: BotId, id: TicketId) -> Result<Ticket, StorageError> {
        self.inner.ticket(bot, id)
    }
    fn save_ticket(&self, ticket: &Ticket) -> Result<(), StorageError> {
        self.inner.save_ticket(ticket)
    }
    fn delete_ticket(&self, bot: BotId, id: TicketId) -> Result<(), StorageError> {
        self.inner.delete_ticket(bot, id)
    }
    fn delete_tickets(&self, bot: BotId) -> Result<(), StorageError> {
        self.inner.delete_tickets(bot)
    }
    fn review_statuses(&self) -> Result<Vec<ReviewStatus>, StorageError> {
        self.inner.review_statuses()
    }
    fn save_review_status(&self, status: &ReviewStatus) -> Result<(), StorageError> {
        self.inner.save_review_status(status)
    }
    fn delete_review_statuses(&self, channel: ChannelId) -> Result<(), StorageError> {
        self.inner.delete_review_statuses(channel)
    }
}

/// Start on the fixture's records, read in one of the two orders.
fn load(fixture: &Fixture, newest_first: bool) -> Result<State, ErrorCode> {
    State::load(
        Arc::new(Ordered {
            inner: fixture.store.clone(),
            newest_first,
        }),
        fixture.workspaces.clone(),
        fixture.projects.clone(),
        fixture.scopes.clone(),
    )
}

/// [`MESSAGE`] as Feishu delivers it, and delivers it again until it is acknowledged.
fn delivery(channel: ChannelId) -> Incoming {
    Incoming {
        images: Vec::new(),
        channel_id: channel,
        peer: "oc_chat".into(),
        sender: "ou_alice".into(),
        thread: None,
        root: None,
        message_id: MESSAGE.into(),
        text: "is it done?".into(),
        reply_to: Some(MESSAGE.into()),
        sender_type: Some("user".into()),
        passive: false,
        context: None,
    }
}

fn agent_finished(origin: ConversationId) -> Notification {
    Notification {
        id: "finished".into(),
        workspace_id: WORKSPACE.into(),
        scope: Some(WORKSPACE.into()),
        kind: NotificationKind::AgentFinished,
        agent_id: Some("agent-1".into()),
        schedule_id: None,
        run_id: None,
        terminal_id: None,
        title: "Fix login".into(),
        summary: None,
        at: Utc::now(),
        conversation_id: Some(origin),
        ticket_id: None,
        ticket_title: None,
        turn_started_at: None,
    }
}

/// Stored records of a Feishu chat in which [`MESSAGE`] was answered and a later wake turn
/// borrowed it as its reply target. Returns the channel and the turn that admitted the message.
fn woken_chat(fixture: &Fixture) -> (ChannelId, Turn) {
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let channel = ChannelId::generate();
    state
        .execute(
            "bot.channel.create.request",
            json!({"workspaceId":WORKSPACE,"channelId":channel,"enabled":true,
                "config":{"kind":"feishu","appId":"app",
                    "secretRef":"env:AIT_SERVER_CREDENTIAL_TEST"}}),
        )
        .unwrap();
    let accepted = state.accept(delivery(channel)).unwrap();
    let input: Turn = serde_json::from_value(accepted["turn"].clone()).unwrap();
    for run in state.ready().unwrap() {
        state
            .progress(
                run.turn.id,
                TurnStatus::Completed,
                Some("on it".into()),
                None,
            )
            .unwrap();
        state.finished(run.conversation.id);
    }
    state
        .notify(agent_finished(input.conversation_id), Utc::now())
        .unwrap();
    state.wake(Utc::now() + TimeDelta::seconds(10));

    let turns = fixture.store.turns(input.conversation_id).unwrap();
    let wake = turns.iter().find(|turn| turn.wake.is_some()).unwrap();
    assert_eq!(wake.reply_to.as_deref(), Some(MESSAGE));
    assert!(wake.sequence > input.sequence);
    (channel, input)
}

/// Deliver [`MESSAGE`] again and assert it is recognised as the input `admitted` already holds.
fn assert_redelivery_is_a_duplicate_of(state: &mut State, channel: ChannelId, admitted: &Turn) {
    let stored = state.store.turns(admitted.conversation_id).unwrap().len();

    let again = state.accept(delivery(channel)).unwrap();

    assert_eq!(again["duplicate"], true);
    assert_eq!(again["turn"]["id"], json!(admitted.id));
    assert_eq!(
        state.store.turns(admitted.conversation_id).unwrap().len(),
        stored
    );
}

#[test]
fn a_wake_turn_read_before_the_input_it_replies_to_does_not_block_startup() {
    for newest_first in [true, false] {
        let fixture = Fixture::new();
        let (channel, input) = woken_chat(&fixture);

        let mut restarted = load(&fixture, newest_first).unwrap();

        assert_redelivery_is_a_duplicate_of(&mut restarted, channel, &input);
    }
}

/// Rewrite `turn` as Feishu input was once stored: keyed by `event`, with the message id only
/// as its reply target.
fn key_by_event(turn: &mut Turn, event: &str) {
    turn.message_id = event.into();
    turn.bot_sequence = None;
}

/// Store a copy of `turn`, altered by `alter`, as the newest receipt of its conversation.
fn store_copy(fixture: &Fixture, turn: &Turn, alter: impl FnOnce(&mut Turn)) -> Turn {
    let mut conversation = fixture
        .store
        .conversations()
        .unwrap()
        .into_iter()
        .find(|conversation| conversation.id == turn.conversation_id)
        .unwrap();
    let mut copy = fixture.store.turn(turn.conversation_id, turn.id).unwrap();
    copy.id = BotTurnId::generate();
    copy.sequence = conversation.next_sequence;
    alter(&mut copy);
    conversation.next_sequence += 1;
    fixture.store.save_conversation(&conversation).unwrap();
    fixture.store.save_turn(&copy).unwrap();
    copy
}

#[test]
fn a_receipt_keyed_by_event_still_answers_for_its_message_beside_a_wake_turn() {
    for newest_first in [true, false] {
        let fixture = Fixture::new();
        let (channel, input) = woken_chat(&fixture);
        let mut input = fixture.store.turn(input.conversation_id, input.id).unwrap();
        key_by_event(&mut input, "event-1");
        fixture.store.save_turn(&input).unwrap();

        let mut restarted = load(&fixture, newest_first).unwrap();

        assert_redelivery_is_a_duplicate_of(&mut restarted, channel, &input);
    }
}

#[test]
fn a_message_id_outranks_the_reply_target_of_a_receipt_keyed_by_event() {
    for newest_first in [true, false] {
        let fixture = Fixture::new();
        let (channel, input) = woken_chat(&fixture);
        store_copy(&fixture, &input, |turn| key_by_event(turn, "event-1"));

        let mut restarted = load(&fixture, newest_first).unwrap();

        assert_redelivery_is_a_duplicate_of(&mut restarted, channel, &input);
    }
}

#[test]
fn two_receipts_for_one_message_id_refuse_to_start_in_either_order() {
    for newest_first in [true, false] {
        let fixture = Fixture::new();
        let (_, input) = woken_chat(&fixture);
        store_copy(&fixture, &input, |_| {});

        assert_eq!(
            load(&fixture, newest_first).err(),
            Some(ErrorCode::BotIo),
            "newest first: {newest_first}"
        );
    }
}
