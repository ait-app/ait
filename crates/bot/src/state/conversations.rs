use domain::bot::review_status::ReviewStatusKey;
use domain::bot::{ChannelConfig, Conversation, Turn, TurnContext, TurnImage, TurnStatus};
use domain::{BotTurnId, ChannelId, ConversationId};
use model::ErrorCode;
use serde_json::{Value, json};

use super::State;
use crate::channels::{Incoming, media};
use crate::protocol::{ConversationRequest, History, MemoryUpdate, Send, WorkspaceRequest};

/// Queued and running turns admitted across all Bots before channel input must wait.
const MAX_BACKLOG: usize = 512;

/// Longest reply reference; conversation tokens can exceed the general identifier limit.
const MAX_REPLY_REFERENCE: usize = 4096;
/// Longest opaque update position kept in the catalog.
const MAX_SYNC_TOKEN: usize = 64 * 1024;

fn valid_reply_reference(reference: &str) -> bool {
    !reference.is_empty()
        && reference.len() <= MAX_REPLY_REFERENCE
        && !reference.chars().any(char::is_control)
}

/// Most queued inputs one conversation may hold.
const CONVERSATION_BACKLOG: usize = 32;

/// What a Channel should do about a message's pictures before admitting it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) enum Reception {
    /// Not seen before, and nothing known speaks against it: fetch its pictures, then admit it.
    Fetch,
    /// Already admitted under this message id: acknowledge it and do nothing else.
    Duplicate,
    /// Admission will ignore or refuse it: admit it without fetching anything, so that the
    /// usual handling of such a message applies.
    Refused,
}

/// Whether `images` are records the picture store can have produced for one input.
fn valid_images(images: &[TurnImage]) -> bool {
    images.len() <= media::MAX_INPUT_IMAGES
        && images.iter().all(|image| {
            valid_reply_reference(&image.path)
                && media::INPUT_MIME_TYPES.contains(&image.mime_type.as_str())
        })
}

impl State {
    pub(super) fn open(&mut self, request: &WorkspaceRequest) -> Result<Value, ErrorCode> {
        let bot = self.current(&request.workspace_id)?;
        self.workspace(bot)?;
        let incoming = Incoming {
            images: Vec::new(),
            channel_id: bot.builtin_channel_id,
            peer: "owner".into(),
            sender: "owner".into(),
            thread: None,
            root: None,
            message_id: String::new(),
            text: String::new(),
            reply_to: None,
            sender_type: None,
            passive: false,
            context: None,
        };
        let conversation = self.route(&incoming)?;
        Ok(json!({"conversation":self.project_conversation(&conversation)}))
    }
    /// The conversation `incoming` continues, if its source already has one.
    fn routed(&self, incoming: &Incoming) -> Option<&Conversation> {
        let same_source = self.conversations.values().find(|conversation| {
            conversation.channel_id == incoming.channel_id
                && conversation.peer == incoming.peer
                && conversation.sender == incoming.sender
                && conversation.thread == incoming.thread
        });
        // A platform topic carries its own thread identity, so input inside a topic continues
        // the conversation that owns the topic's root message instead of starting a second one
        // for the same sender.
        same_source.or_else(|| {
            let root = incoming.root.as_ref()?;
            self.inputs
                .get(&(incoming.channel_id, root.clone()))
                .and_then(|turn| self.receipts.get(turn))
                .and_then(|receipt| self.conversations.get(&receipt.conversation))
                .filter(|conversation| {
                    conversation.peer == incoming.peer && conversation.sender == incoming.sender
                })
        })
    }
    pub(crate) fn route(&mut self, incoming: &Incoming) -> Result<Conversation, ErrorCode> {
        let channel = self
            .catalog
            .channels
            .iter()
            .find(|channel| channel.id == incoming.channel_id && !channel.deleted)
            .ok_or(ErrorCode::BotNotFound)?;
        self.workspace(self.bot(channel.bot_id)?)?;
        if !channel.enabled {
            return Err(ErrorCode::BotConflict);
        }
        if let Some(conversation) = self.routed(incoming) {
            return Ok(conversation.clone());
        }
        if self.conversations.len() >= 4096 {
            return Err(ErrorCode::ResourceExhausted);
        }
        let bot = self.bot(channel.bot_id)?;
        let conversation = Conversation {
            id: ConversationId::generate(),
            bot_id: channel.bot_id,
            channel_id: channel.id,
            peer: incoming.peer.clone(),
            sender: incoming.sender.clone(),
            thread: incoming.thread.clone(),
            session_id: uuid::Uuid::new_v4().to_string(),
            generation: 0,
            execution: bot.execution.clone(),
            execution_workspace_id: None,
            next_sequence: 1,
            instructions_digest: None,
        };
        self.save_conversation(conversation.clone())?;
        Ok(conversation)
    }
    /// The conversation of the built-in Channel that a client may send a message to.
    ///
    /// # Errors
    /// Returns the lookup failures of the Bot and the conversation, and `BotConflict` for a
    /// conversation of an external Channel, which is read-only to clients.
    fn builtin_conversation(
        &self,
        workspace_id: &str,
        id: ConversationId,
    ) -> Result<Conversation, ErrorCode> {
        let bot = self.current(workspace_id)?.id;
        let conversation = self.conversation(bot, id)?.clone();
        if !matches!(
            self.channel(bot, conversation.channel_id)?.config,
            ChannelConfig::Builtin
        ) {
            return Err(ErrorCode::BotConflict);
        }
        Ok(conversation)
    }
    /// Check that a client message may be sent to this conversation, before its pictures
    /// are stored.
    ///
    /// # Errors
    /// Returns what [`Self::builtin_conversation`] returns.
    pub(crate) fn sendable(
        &self,
        workspace_id: &str,
        id: ConversationId,
    ) -> Result<Value, ErrorCode> {
        self.builtin_conversation(workspace_id, id)
            .map(|_| Value::Null)
    }
    pub(super) fn send(&mut self, request: Send) -> Result<Value, ErrorCode> {
        let conversation =
            self.builtin_conversation(&request.workspace_id, request.conversation_id)?;
        self.accept(Incoming {
            images: request.images,
            channel_id: conversation.channel_id,
            peer: conversation.peer,
            sender: conversation.sender,
            thread: conversation.thread,
            root: None,
            message_id: request.message_id,
            text: request.text,
            reply_to: None,
            sender_type: None,
            passive: false,
            context: None,
        })
    }
    /// Whether the reception policy of the message's chat leaves it out.
    fn chat_ignores(&self, incoming: &Incoming) -> bool {
        self.catalog.chats.iter().any(|chat| {
            chat.channel_id == incoming.channel_id
                && chat.peer == incoming.peer
                && (!chat.enabled || (incoming.passive && !chat.listen_all_messages))
        })
    }
    /// What a Channel should do about the pictures of `incoming` before it admits the message.
    ///
    /// This only saves work: admission decides again. A full global backlog is not reported,
    /// because Telegram and QQ wait it out with the message in hand; Feishu has the event
    /// delivered again instead and then fetches its pictures a second time.
    pub(crate) fn reception(&self, incoming: &Incoming) -> Reception {
        let key = (incoming.channel_id, incoming.message_id.clone());
        if self.inputs.contains_key(&key) {
            return Reception::Duplicate;
        }
        let full = self.routed(incoming).is_some_and(|conversation| {
            self.pending
                .range((conversation.id, 0)..=(conversation.id, u64::MAX))
                .take(CONVERSATION_BACKLOG)
                .count()
                >= CONVERSATION_BACKLOG
        });
        if full || self.chat_ignores(incoming) {
            Reception::Refused
        } else {
            Reception::Fetch
        }
    }
    /// Whether queued and running turns across all Bots reached the global admission limit.
    pub(crate) fn backlog_full(&self) -> bool {
        self.pending.len() + self.running.len() >= MAX_BACKLOG
    }
    /// Admit channel input like [`State::accept`], except that a full global backlog returns
    /// `{"accepted":false}` so the channel retries later instead of dropping the message.
    /// A conversation's own backlog still refuses with `ResourceExhausted`.
    pub(crate) fn accept_channel(&mut self, incoming: Incoming) -> Result<Value, ErrorCode> {
        if self.chat_ignores(&incoming) {
            return Ok(json!({"accepted":true,"ignored":true}));
        }
        match self.accept(incoming) {
            Err(ErrorCode::ResourceExhausted) if self.backlog_full() => {
                Ok(json!({"accepted":false}))
            }
            result => result,
        }
    }
    /// Admit a verified review request once for its GitHub delivery, across head changes.
    pub(crate) fn accept_github_review(
        &mut self,
        mut incoming: Incoming,
        delivery: String,
    ) -> Result<Value, ErrorCode> {
        if self.github_delivery_seen(incoming.channel_id, &delivery) {
            return Ok(json!({"accepted":true,"duplicate":true}));
        }
        let Some(TurnContext::GithubReview(context)) = &mut incoming.context else {
            return Err(ErrorCode::InvalidMessage);
        };
        context.delivery_ids.push(delivery);
        self.accept_channel(incoming)
    }

    /// Whether this channel has already accepted a verified GitHub delivery.
    pub(crate) fn github_delivery_seen(&self, channel: ChannelId, delivery: &str) -> bool {
        self.github_deliveries
            .get(&channel)
            .is_some_and(|accepted| accepted.contains(delivery))
    }

    pub(crate) fn accept(&mut self, mut incoming: Incoming) -> Result<Value, ErrorCode> {
        self.ensure_writable()?;
        if !model::valid_id(&incoming.message_id)
            || (incoming.text.trim().is_empty() && incoming.images.is_empty())
            || incoming.text.len() > 16 * 1024
            || incoming.text.contains('\0')
            || !valid_images(&incoming.images)
            || !model::valid_id(&incoming.peer)
            || !model::valid_id(&incoming.sender)
            || incoming
                .thread
                .as_ref()
                .is_some_and(|thread| !model::valid_id(thread))
            || incoming
                .root
                .as_ref()
                .is_some_and(|root| !model::valid_id(root))
            || incoming
                .reply_to
                .as_ref()
                .is_some_and(|reference| !valid_reply_reference(reference))
        {
            return Err(ErrorCode::InvalidMessage);
        }
        self.route_restored_review(&mut incoming)?;
        if let Some(id) = self
            .inputs
            .get(&(incoming.channel_id, incoming.message_id.clone()))
        {
            let mut turn = self.turn(*id)?;
            let conversation = self
                .conversations
                .get(&turn.conversation_id)
                .ok_or(ErrorCode::BotIo)?;
            let same_review = same_github_review(turn.context.as_ref(), incoming.context.as_ref());
            if conversation.peer != incoming.peer
                || conversation.sender != incoming.sender
                || conversation.thread != incoming.thread
                || (!same_review
                    && (turn.text != incoming.text
                        || turn.images != incoming.images
                        || turn.passive != incoming.passive
                        || turn.reply_to != incoming.reply_to
                        || turn.context != incoming.context))
            {
                return Err(ErrorCode::IdempotencyConflict);
            }
            if same_review && let Some((key, head)) = self.review_key(&turn) {
                self.observe_review_head(&key, &head)?;
                if let (
                    Some(TurnContext::GithubReview(existing)),
                    Some(TurnContext::GithubReview(incoming)),
                ) = (&mut turn.context, &incoming.context)
                    && !incoming.delivery_ids.is_empty()
                {
                    existing
                        .delivery_ids
                        .extend(incoming.delivery_ids.iter().cloned());
                    self.commit_turn(&turn)?;
                }
                if another_request(turn.context.as_ref(), incoming.context.as_ref()) {
                    self.review_requested_again(&turn, incoming.context.as_ref());
                }
            }
            return Ok(json!({"turn":turn,"accepted":true,"duplicate":true}));
        }
        let conversation = self.route(&incoming)?;
        if let Some(TurnContext::GithubReview(context)) = &incoming.context {
            let key = ReviewStatusKey {
                channel_id: incoming.channel_id,
                repository: context.repository.clone(),
                pull_number: context.pull_number,
            };
            self.observe_review_head(&key, &context.head_sha)?;
        }
        if self.backlog_full()
            || self
                .pending
                .range((conversation.id, 0)..=(conversation.id, u64::MAX))
                .take(CONVERSATION_BACKLOG)
                .count()
                >= CONVERSATION_BACKLOG
        {
            return Err(ErrorCode::ResourceExhausted);
        }
        let mut turn = super::queued_turn(
            &conversation,
            incoming.message_id,
            incoming.text,
            chrono::Utc::now(),
        );
        turn.images = incoming.images;
        turn.reply_to = incoming.reply_to;
        turn.passive = incoming.passive;
        turn.sender_type = incoming.sender_type;
        turn.context = incoming.context;
        self.enqueue(conversation, &turn)?;
        Ok(json!({"turn":turn,"accepted":true,"duplicate":false}))
    }
    // A force-push can restore a SHA whose review was cancelled or skipped. Give the
    // renewed request a different conversation, and deduplicate requests for that attempt.
    fn route_restored_review(&self, incoming: &mut Incoming) -> Result<(), ErrorCode> {
        let Some(TurnContext::GithubReview(context)) = incoming.context.as_ref() else {
            return Ok(());
        };
        let original = incoming.message_id.clone();
        while let Some(id) = self
            .inputs
            .get(&(incoming.channel_id, incoming.message_id.clone()))
        {
            let turn = self.turn(*id)?;
            let superseded = turn.status == TurnStatus::Cancelled
                && turn.error.as_deref() == Some(super::review_status::SUPERSEDED_REVIEW);
            let skipped = matches!(
                turn.context.as_ref(),
                Some(TurnContext::GithubReview(context)) if context.publication_skipped
            );
            if !(superseded || skipped)
                || !same_github_review(turn.context.as_ref(), incoming.context.as_ref())
            {
                break;
            }
            incoming.message_id = format!("{original}:{id}");
            incoming.thread = Some(format!("{}:{id}", context.head_sha));
        }
        Ok(())
    }

    /// Commit `turn`, queued at `conversation`'s next sequence, and index it under its
    /// channel message id.
    pub(super) fn enqueue(
        &mut self,
        mut conversation: Conversation,
        turn: &Turn,
    ) -> Result<(), ErrorCode> {
        let mut turn = turn.clone();
        let next = self
            .next_bot_sequence
            .entry(conversation.bot_id)
            .or_insert(1);
        turn.bot_sequence = Some(*next);
        *next = next.checked_add(1).ok_or(ErrorCode::ResourceExhausted)?;
        conversation.next_sequence = conversation
            .next_sequence
            .checked_add(1)
            .ok_or(ErrorCode::ResourceExhausted)?;
        let channel = conversation.channel_id;
        self.save_conversation(conversation)?;
        self.commit_turn(&turn)?;
        self.inputs
            .insert((channel, turn.message_id.clone()), turn.id);
        Ok(())
    }
    pub(super) fn reset(&mut self, request: &ConversationRequest) -> Result<Value, ErrorCode> {
        let bot = self.current(&request.workspace_id)?;
        self.workspace(bot)?;
        let bot = bot.id;
        let mut conversation = self.conversation(bot, request.conversation_id)?.clone();
        if self.running.contains_key(&conversation.id) {
            return Err(ErrorCode::BotConflict);
        }
        // Queued input of the old generation can never run after reset (and never runs while the
        // generation is uncertain), so it is cancelled rather than blocking the reset.
        for id in self.queued(conversation.id) {
            self.progress(id, TurnStatus::Cancelled, None, None)?;
        }
        self.renew(&mut conversation)?;
        Ok(json!({"conversation":self.project_conversation(&conversation)}))
    }
    /// Move a running turn's conversation to a new hidden Agent and generation, carrying the
    /// running turn and queued input along; used when the old Agent cannot reach the Bot's
    /// safe profile. Returns the renewed conversation.
    pub(crate) fn rotate(
        &mut self,
        conversation: ConversationId,
        running: BotTurnId,
    ) -> Result<Value, ErrorCode> {
        let mut renewed = self
            .conversations
            .get(&conversation)
            .ok_or(ErrorCode::BotNotFound)?
            .clone();
        let turn = self.turn(running)?;
        if turn.conversation_id != conversation
            || turn.generation != renewed.generation
            || !self.running.contains_key(&conversation)
        {
            return Err(ErrorCode::BotConflict);
        }
        let mut context = self.context(renewed.bot_id)?;
        self.renew(&mut context)?;
        self.scopes
            .origin(&context.session_id, renewed.id, renewed.channel_id);
        if renewed.id == context.id {
            renewed = context;
        } else {
            renewed.generation = renewed
                .generation
                .checked_add(1)
                .ok_or(ErrorCode::ResourceExhausted)?;
            renewed.execution = context.execution;
            self.save_conversation(renewed.clone())?;
            renewed.session_id = context.session_id;
        }
        for id in std::iter::once(running).chain(self.queued(conversation)) {
            let mut turn = self.turn(id)?;
            turn.generation = renewed.generation;
            self.commit_turn(&turn)?;
        }
        serde_json::to_value(renewed).map_err(|_| ErrorCode::BotIo)
    }
    pub(super) fn queued(&self, conversation: ConversationId) -> Vec<BotTurnId> {
        self.pending
            .range((conversation, 0)..=(conversation, u64::MAX))
            .map(|(_, id)| *id)
            .collect()
    }
    /// Close the conversation's hidden Agent and start a new generation with the Bot's
    /// current execution settings, whose first input carries the instructions again.
    pub(super) fn renew(&mut self, conversation: &mut Conversation) -> Result<(), ErrorCode> {
        let owner = self.owner(conversation)?;
        self.session_actions.push((
            owner,
            provider::service::bot_execution::Action::Close {
                agent_id: conversation.session_id.clone(),
            },
        ));
        self.scopes.clear_origin(&conversation.session_id);
        conversation.session_id = uuid::Uuid::new_v4().to_string();
        conversation.generation = conversation
            .generation
            .checked_add(1)
            .ok_or(ErrorCode::ResourceExhausted)?;
        conversation.execution = self.bot(conversation.bot_id)?.execution.clone();
        self.save_conversation(conversation.clone())
    }
    pub(super) fn history(&self, request: &History) -> Result<Value, ErrorCode> {
        self.conversation(
            self.current(&request.workspace_id)?.id,
            request.conversation_id,
        )?;
        let limit = request.limit.unwrap_or(20);
        if limit == 0 || limit > 50 {
            return Err(ErrorCode::InvalidMessage);
        }
        let selected = self
            .order
            .range(
                (
                    request.conversation_id,
                    request.after_sequence.saturating_add(1),
                )..=(request.conversation_id, u64::MAX),
            )
            .take(limit);
        let mut turns = Vec::with_capacity(limit);
        let mut bytes = 0;
        for (_, id) in selected {
            let turn = self.turn(*id)?;
            let size = serde_json::to_vec(&turn)
                .map_err(|_| ErrorCode::BotIo)?
                .len();
            if bytes + size > 2 * 1024 * 1024 {
                break;
            }
            bytes += size;
            turns.push(turn);
        }
        Ok(json!({"turns":turns,"nextSequence":turns.last().map(|turn| turn.sequence)}))
    }
    pub(super) fn memory(&self, request: &WorkspaceRequest) -> Result<Value, ErrorCode> {
        let bot = self.current(&request.workspace_id)?;
        self.active_workspace(&bot.workspace_id)?;
        let text = self
            .store
            .memory(&bot.workspace_id)
            .map_err(|_| ErrorCode::BotIo)?;
        Ok(json!({"text":text,"revision":super::sha256_hex(&text)}))
    }
    pub(super) fn update_memory(&mut self, request: &MemoryUpdate) -> Result<Value, ErrorCode> {
        let bot = self.current(&request.workspace_id)?;
        self.workspace(bot)?;
        let text = self
            .store
            .memory(&bot.workspace_id)
            .map_err(|_| ErrorCode::BotIo)?;
        if super::sha256_hex(&text) != request.expected {
            return Err(ErrorCode::BotConflict);
        }
        if request.text.len() > 32 * 1024 || request.text.contains('\0') {
            return Err(ErrorCode::InvalidMessage);
        }
        if self
            .store
            .save_memory(&bot.workspace_id, &request.text)
            .is_err()
        {
            self.frozen = true;
            return Err(ErrorCode::BotIo);
        }
        Ok(json!({"revision":super::sha256_hex(&request.text)}))
    }
    pub(crate) fn advance_sync(&mut self, id: ChannelId, token: String) -> Result<(), ErrorCode> {
        if token.len() > MAX_SYNC_TOKEN {
            return Err(ErrorCode::InvalidMessage);
        }
        let mut catalog = self.catalog.clone();
        let channel = catalog
            .channels
            .iter_mut()
            .find(|channel| channel.id == id)
            .ok_or(ErrorCode::BotNotFound)?;
        if channel.sync_token.as_deref() != Some(token.as_str()) {
            channel.sync_token = Some(token);
            self.save_catalog(catalog)?;
        }
        Ok(())
    }
    /// Whether any channel not deleted, enabled or not, already uses this Photon project.
    pub(crate) fn photon_project_claimed(&self, project: &str) -> bool {
        self.catalog.channels.iter().any(|channel| {
            !channel.deleted
                && matches!(
                    &channel.config,
                    ChannelConfig::PhotonImessage { project_id, .. } if project_id == project
                )
        })
    }
    pub(crate) fn channel_cursor(&self, id: ChannelId) -> Result<Option<i64>, ErrorCode> {
        self.catalog
            .channels
            .iter()
            .find(|channel| channel.id == id)
            .map(|channel| channel.cursor)
            .ok_or(ErrorCode::BotNotFound)
    }
    pub(crate) fn advance_cursor(&mut self, id: ChannelId, cursor: i64) -> Result<(), ErrorCode> {
        let mut catalog = self.catalog.clone();
        let channel = catalog
            .channels
            .iter_mut()
            .find(|channel| channel.id == id)
            .ok_or(ErrorCode::BotNotFound)?;
        if channel.cursor.is_none_or(|current| current < cursor) {
            channel.cursor = Some(cursor);
            self.save_catalog(catalog)?;
        }
        Ok(())
    }
}

/// Whether `incoming` asks for the same review differently from `existing`: another trigger,
/// user or comment. A redelivery of the same event asks nothing new.
fn another_request(existing: Option<&TurnContext>, incoming: Option<&TurnContext>) -> bool {
    match (existing, incoming) {
        (Some(TurnContext::GithubReview(existing)), Some(TurnContext::GithubReview(incoming))) => {
            (
                existing.trigger,
                &existing.trigger_user,
                &existing.trigger_comment_id,
            ) != (
                incoming.trigger,
                &incoming.trigger_user,
                &incoming.trigger_comment_id,
            )
        }
        _ => false,
    }
}

fn same_github_review(existing: Option<&TurnContext>, incoming: Option<&TurnContext>) -> bool {
    match (existing, incoming) {
        (Some(TurnContext::GithubReview(existing)), Some(TurnContext::GithubReview(incoming))) => {
            existing.repository == incoming.repository
                && existing.pull_number == incoming.pull_number
                && existing.head_sha == incoming.head_sha
        }
        _ => false,
    }
}
