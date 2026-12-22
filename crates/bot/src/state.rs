mod catalog;
pub(crate) use catalog::{validate_channel, validate_github_setup};
mod chats;
mod conversations;
pub(crate) use conversations::Reception;
mod execution;
mod follow;
mod notifications;
mod recall;
mod recovery;
mod review_status;
mod shared;
mod tickets;
mod webhook;

pub(crate) use execution::ReviewPreparation;
pub(crate) use review_status::{ReviewPublication, StatusWritten};

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use chrono::{DateTime, Utc};
use domain::bot::ChannelConfig;
use domain::bot::notification::NotificationLog;
use domain::bot::ticket::Ticket;
use domain::bot::{
    AgentOwner, Bot, BotState, Catalog, Channel, Conversation, DeliveryStatus, Turn, TurnStatus,
};
use domain::{BotId, BotTurnId, ChannelId, ConversationId, TicketId};
use model::ErrorCode;
use model::bot::Store;
use model::methods::{Method, split};
use model::workspace::registry::{ProjectRegistry, WorkspaceRegistry};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::mcp::Scopes;
use crate::protocol::{self, decode};

/// A verified external account whose secret the daemon stores on the channel's behalf.
pub(crate) struct StoredChannel {
    pub(crate) workspace_id: String,
    pub(crate) channel_id: ChannelId,
    pub(crate) config: ChannelConfig,
}

/// One GitHub channel setup ready to commit with its optional new credentials.
pub(crate) struct GithubSave {
    pub(crate) channel: StoredChannel,
    pub(crate) previous: Option<Channel>,
    pub(crate) private_key: Option<secrecy::SecretString>,
    pub(crate) webhook_secret: Option<secrecy::SecretString>,
    pub(crate) enabled: bool,
}

#[derive(Debug)]
pub(crate) struct Receipt {
    conversation: ConversationId,
    pub(crate) status: TurnStatus,
    generation: u64,
}

pub(crate) struct State {
    pub(crate) store: Arc<dyn Store>,
    workspaces: Arc<dyn WorkspaceRegistry>,
    projects: Arc<dyn ProjectRegistry>,
    scopes: Arc<Scopes>,
    catalog: Catalog,
    conversations: BTreeMap<ConversationId, Conversation>,
    receipts: BTreeMap<BotTurnId, Receipt>,
    order: BTreeMap<(ConversationId, u64), BotTurnId>,
    inputs: BTreeMap<(ChannelId, String), BotTurnId>,
    pending: BTreeMap<(ConversationId, u64), BotTurnId>,
    uncertain: BTreeSet<(ConversationId, u64)>,
    preparing: BTreeSet<BotTurnId>,
    /// Durable GitHub webhook admissions, rebuilt from turn contexts on startup.
    github_deliveries: BTreeMap<ChannelId, BTreeSet<String>>,
    /// GitHub review status boards by pull request.
    review_status: BTreeMap<
        domain::bot::review_status::ReviewStatusKey,
        domain::bot::review_status::ReviewStatus,
    >,
    outbox: BTreeMap<ChannelId, BTreeMap<(ConversationId, u64), BotTurnId>>,
    pub(crate) running: BTreeMap<ConversationId, CancellationToken>,
    pub(crate) channel_status: BTreeMap<ChannelId, Value>,
    pub(crate) frozen: bool,
    pub(crate) session_actions: Vec<(AgentOwner, provider::service::bot_execution::Action)>,
    /// Deleted channels whose stored secrets the runtime has yet to remove.
    pub(crate) released_credentials: Vec<ChannelId>,
    /// Deleted webhook channels whose center endpoints the runtime has yet to remove.
    pub(crate) released_webhooks: Vec<ChannelId>,
    /// Notification log and inbox of each Bot that has received a notification.
    notifications: BTreeMap<BotId, NotificationLog>,
    /// Start times of recent wake turns per conversation, for the wake budget.
    wakes: BTreeMap<ConversationId, Vec<DateTime<Utc>>>,
    /// Newest notification sequence each conversation had in front of it in a completed turn.
    seen: BTreeMap<ConversationId, u64>,
    /// When a completed turn of each conversation last read each Agent settled, by the Agent's
    /// own clock.
    observations: BTreeMap<(ConversationId, String), DateTime<Utc>>,
    /// Reads of settled Agents by each conversation's running turn, applied to
    /// `observations` only if that turn completes.
    observing: BTreeMap<ConversationId, notifications::Observing>,
    /// Notification ids each Bot's recent wake turns carried, with the turn's start, so a
    /// replay stays a duplicate after the log evicted the entry.
    woken: BTreeMap<(BotId, String), DateTime<Utc>>,
    /// Every live Bot's tickets, each with its newest report only; the files hold the rest.
    tickets: BTreeMap<TicketId, Ticket>,
    /// Sequence and admission time of each conversation's newest turn.
    activity: BTreeMap<ConversationId, (u64, String)>,
    /// The service is stopping: running turns are being cancelled by shutdown, not by a user.
    pub(crate) stopping: bool,
    next_bot_sequence: BTreeMap<BotId, u64>,
    /// Deleted GitHub channels whose center endpoints the runtime has yet to remove.
    pub(crate) released_github: Vec<ChannelId>,
}

const INTERRUPTED_EXECUTION: &str =
    "Daemon restarted during execution; outcome unknown; this input will not be retried.";

impl State {
    pub(crate) fn load(
        store: Arc<dyn Store>,
        workspaces: Arc<dyn WorkspaceRegistry>,
        projects: Arc<dyn ProjectRegistry>,
        scopes: Arc<Scopes>,
    ) -> Result<Self, ErrorCode> {
        let mut catalog = store.catalog().map_err(|_| ErrorCode::BotIo)?;
        catalog::validate(&catalog)?;
        // Bots run in their provider's read-only mode; a mode stored by an earlier build is
        // dropped here and persisted with the next catalog save, as are permission entries
        // that no longer apply.
        for bot in &mut catalog.bots {
            bot.execution.mode_id = None;
            bot.permissions = std::mem::take(&mut bot.permissions)
                .normalized()
                .map_err(|_| ErrorCode::BotIo)?;
        }
        scopes.publish(&catalog);
        // Retried on every start so a crash after a deletion cannot strand its secret.
        let released_credentials: Vec<ChannelId> = catalog
            .channels
            .iter()
            .filter(|channel| channel.deleted)
            .map(|channel| channel.id)
            .collect();
        let now = Utc::now();
        let notifications = notifications::load(store.as_ref(), &catalog)?;
        let loaded = tickets::load(store.as_ref(), &catalog, now)?;
        let review_status = review_status::load(store.as_ref(), &released_credentials);
        let mut state = Self {
            store,
            workspaces,
            projects,
            scopes,
            catalog,
            conversations: BTreeMap::new(),
            receipts: BTreeMap::new(),
            order: BTreeMap::new(),
            inputs: BTreeMap::new(),
            pending: BTreeMap::new(),
            uncertain: BTreeSet::new(),
            preparing: BTreeSet::new(),
            github_deliveries: BTreeMap::new(),
            review_status,
            outbox: BTreeMap::new(),
            running: BTreeMap::new(),
            channel_status: BTreeMap::new(),
            frozen: false,
            session_actions: Vec::new(),
            released_credentials,
            released_webhooks: Vec::new(),
            notifications,
            wakes: BTreeMap::new(),
            seen: BTreeMap::new(),
            observations: BTreeMap::new(),
            observing: BTreeMap::new(),
            woken: BTreeMap::new(),
            tickets: loaded.tickets,
            activity: BTreeMap::new(),
            stopping: false,
            next_bot_sequence: BTreeMap::new(),
            released_github: Vec::new(),
        };
        state.load_turns(now)?;
        state.recover_superseded_reviews()?;
        for (bot, id) in &state.catalog.contexts {
            let context = state.conversation(*bot, *id)?;
            if context.channel_id != state.bot(*bot)?.builtin_channel_id
                || context.peer != "owner"
                || context.sender != "owner"
                || context.thread.is_some()
            {
                return Err(ErrorCode::BotIo);
            }
        }
        state.recover_contexts()?;
        state.offer_reports(loaded.reports, now)?;
        Ok(state)
    }

    /// Index every stored turn, mark those a stopped daemon left executing `uncertain`, and
    /// put the notifications of interrupted wake turns back in their inbox, as of `now`.
    ///
    /// The store returns turns in no particular order; whether they load must not depend on it.
    fn load_turns(&mut self, now: DateTime<Utc>) -> Result<(), ErrorCode> {
        let mut stored_wakes = Vec::new();
        let mut rewritten = Vec::new();
        let mut aliases = Vec::new();
        for conversation in self.store.conversations().map_err(|_| ErrorCode::BotIo)? {
            let channel = self.channel(conversation.bot_id, conversation.channel_id)?;
            // Feishu and Lark input was once keyed by event id with the platform message id as
            // its reply target, so such a turn still answers for that message id.
            let keyed_by_event = matches!(
                channel.config,
                ChannelConfig::Feishu { .. } | ChannelConfig::Lark { .. }
            );
            if self
                .conversations
                .insert(conversation.id, conversation.clone())
                .is_some()
            {
                return Err(ErrorCode::BotIo);
            }
            let store = self.store.clone();
            store
                .scan_turns(conversation.id, &mut |mut turn| {
                    let interrupted = matches!(
                        turn.status,
                        TurnStatus::Sending | TurnStatus::Running | TurnStatus::NeedsApproval
                    );
                    let original_delivery = turn.delivery;
                    if !self.indexable(&conversation, &turn) {
                        return Err(model::bot::StorageError);
                    }
                    if interrupted {
                        turn.status = TurnStatus::Uncertain;
                        turn.error = Some(INTERRUPTED_EXECUTION.into());
                    }
                    if turn.delivery == DeliveryStatus::Sending {
                        turn.delivery = DeliveryStatus::Uncertain;
                    }
                    if let Some(sequence) = turn.bot_sequence {
                        let next = self
                            .next_bot_sequence
                            .entry(conversation.bot_id)
                            .or_insert(1);
                        *next = (*next).max(sequence.saturating_add(1));
                    }
                    // A wake turn only borrows the reply target of the input before it.
                    if keyed_by_event
                        && turn.wake.is_none()
                        && let Some(message) = &turn.reply_to
                        && *message != turn.message_id
                    {
                        aliases.push(((conversation.channel_id, message.clone()), turn.id));
                    }
                    self.index_turn(&turn)
                        .map_err(|_| model::bot::StorageError)?;
                    self.inputs
                        .insert((conversation.channel_id, turn.message_id.clone()), turn.id);
                    self.load_wake(&conversation, &turn, interrupted, now, &mut stored_wakes);
                    if turn.status == TurnStatus::Completed {
                        self.saw_notifications(&turn);
                    }
                    if interrupted || original_delivery == DeliveryStatus::Sending {
                        rewritten.push(turn);
                    }
                    Ok(())
                })
                .map_err(|_| {
                    tracing::error!(
                        conversation = %conversation.id,
                        "stored Bot turns could not be loaded"
                    );
                    ErrorCode::BotIo
                })?;
        }
        // Only now, and never over a message id a turn was admitted under: a reply target
        // read before that turn must not make it look like a second admission.
        for (key, id) in aliases {
            self.inputs.entry(key).or_insert(id);
        }
        // The inbox goes first: a crash before the rewrites leaves an interrupted wake turn
        // executing on disk with its notifications already pending, and the next start finds
        // nothing left to requeue, so the retry is neither lost nor repeated.
        self.reconcile_wakes(stored_wakes)?;
        for turn in &rewritten {
            if turn.status == TurnStatus::Uncertain {
                self.review_transition(Some(TurnStatus::Running), turn);
            }
            self.review_delivery_uncertain(turn);
            self.store.save_turn(turn).map_err(|_| ErrorCode::BotIo)?;
        }
        Ok(())
    }

    /// Whether `turn`, stored under `conversation`, belongs there and repeats no turn indexed
    /// so far; the turn that does not is logged, as the daemon cannot start with it.
    fn indexable(&self, conversation: &Conversation, turn: &Turn) -> bool {
        let reason = if turn.conversation_id != conversation.id
            || turn.sequence >= conversation.next_sequence
        {
            "outside its conversation"
        } else if self.receipts.contains_key(&turn.id)
            || self.order.contains_key(&(conversation.id, turn.sequence))
            || self
                .inputs
                .contains_key(&(conversation.channel_id, turn.message_id.clone()))
        {
            "repeats a turn id, sequence or message id"
        } else {
            return true;
        };
        tracing::error!(
            conversation = %conversation.id,
            turn = %turn.id,
            reason,
            "stored Bot turn rejected"
        );
        false
    }

    /// Execute a Bot RPC owned by the state worker, matched segment by segment after `bot`.
    ///
    /// Turn cancellation stays available while the state is frozen; everything else fails.
    ///
    /// # Arguments
    /// * `method` - Full canonical method name, nothing consumed, such as `bot.get.request`.
    /// * `params` - Request parameters, decoded by the selected operation.
    ///
    /// # Errors
    /// Returns `BotIo` once frozen, `MethodNotFound` for a method the worker does not own, and
    /// validation, ownership or persistence failures of the operation.
    pub(crate) fn execute(
        &mut self,
        method: impl Into<Method>,
        params: Value,
    ) -> Result<Value, ErrorCode> {
        let method = method.into();
        let ("bot", path) = method.split() else {
            return Err(ErrorCode::MethodNotFound);
        };
        let (resource, action) = split(path);
        if (resource, action) == ("turn", "cancel") {
            return self.cancel(&decode(params)?);
        }
        if self.frozen {
            return Err(ErrorCode::BotIo);
        }
        match resource {
            "get" | "setup" | "update" | "permissions" | "pause" | "resume" | "remove" => {
                self.bot_request(resource, action, params)
            }
            "channel" => self.channel_request(action, params),
            "conversation" => self.conversation_request(action, params),
            "webhook" => self.webhook_request(action, params),
            _ => self.record_request(resource, action, params),
        }
    }

    /// The Bot itself: `bot.<resource>[.<action>]`.
    fn bot_request(
        &mut self,
        resource: &str,
        action: &str,
        params: Value,
    ) -> Result<Value, ErrorCode> {
        match (resource, action) {
            ("get", "") => {
                let request: protocol::WorkspaceRequest = decode(params)?;
                Ok(json!({"bot":self.current(&request.workspace_id).ok().map(view)}))
            }
            ("setup", "") => self.setup(decode(params)?),
            ("update", "") => self.update(decode(params)?),
            ("permissions", "update") => self.update_permissions(decode(params)?),
            ("pause", "") => self.pause(&decode(params)?),
            ("resume", "") => self.resume(&decode(params)?),
            ("remove", "") => self.remove(&decode(params)?),
            _ => Err(ErrorCode::MethodNotFound),
        }
    }

    /// Channels without a platform-specific flow: `bot.channel.<action>`.
    fn channel_request(&mut self, action: &str, params: Value) -> Result<Value, ErrorCode> {
        match action {
            "types" => {
                let _: protocol::Empty = decode(params)?;
                Ok(
                    json!({"supported":["builtin","telegram","feishu"],"email":{"supported":false,"planned":true}}),
                )
            }
            "create" => {
                let request: protocol::ChannelCreate = decode(params)?;
                // Only the center issues webhook endpoints; see `channels::webhook`.
                if matches!(request.config, ChannelConfig::Webhook { .. }) {
                    return Err(ErrorCode::InvalidMessage);
                }
                self.create_channel(request)
            }
            "update" => self.update_channel(decode(params)?),
            "delete" => self.delete_channel(&decode(params)?),
            "list" => {
                let request: protocol::WorkspaceRequest = decode(params)?;
                let bot = self.current(&request.workspace_id)?.id;
                Ok(
                    json!({"channels":self.catalog.channels.iter().filter(|channel| channel.bot_id == bot && !channel.deleted).map(project_channel).collect::<Vec<_>>()}),
                )
            }
            "status" => {
                let request: protocol::ChannelRequest = decode(params)?;
                let bot = self.current(&request.workspace_id)?.id;
                let channel = self.channel(bot, request.channel_id)?;
                Ok(
                    json!({"channelId":channel.id,"enabled":channel.enabled,"connection":self.channel_status.get(&channel.id)}),
                )
            }
            _ => Err(ErrorCode::MethodNotFound),
        }
    }

    /// Conversations: `bot.conversation.<action>`.
    fn conversation_request(&mut self, action: &str, params: Value) -> Result<Value, ErrorCode> {
        match action {
            "open" => self.open(&decode(params)?),
            "list" => {
                let request: protocol::WorkspaceRequest = decode(params)?;
                let bot = self.current(&request.workspace_id)?.id;
                Ok(
                    json!({"conversations":self.conversations.values().filter(|conversation| conversation.bot_id == bot).map(|conversation| self.project_conversation(conversation)).collect::<Vec<_>>()}),
                )
            }
            "reset" => {
                let request: protocol::ConversationRequest = decode(params)?;
                let bot = self.current(&request.workspace_id)?.id;
                self.conversation(bot, request.conversation_id)?;
                // An old client's per-chat confirmation cannot authorize a Bot-wide reset.
                Err(ErrorCode::IncompatibleVersion)
            }
            _ => Err(ErrorCode::MethodNotFound),
        }
    }

    /// Center-hosted webhook Channels: `bot.webhook.<resource>.<action>`.
    fn webhook_request(&mut self, path: &str, params: Value) -> Result<Value, ErrorCode> {
        match split(path) {
            ("message", "send") => self.webhook_send(decode(params)?),
            ("delivery", "ack") => self.webhook_ack(&decode(params)?),
            ("conversation", "close") => self.webhook_close(&decode(params)?),
            _ => Err(ErrorCode::MethodNotFound),
        }
    }

    /// Context, chats, messages, history, turns, memory, notifications and tickets.
    fn record_request(
        &mut self,
        resource: &str,
        action: &str,
        params: Value,
    ) -> Result<Value, ErrorCode> {
        match (resource, action) {
            ("context", "reset") => self.reset_context(&decode(params)?),
            ("chat", "list") => self.list_chats(&decode(params)?),
            ("chat", "update") => self.update_chat(&decode(params)?),
            ("message", "send") => self.send(decode(params)?),
            ("history", "get") => self.history(&decode(params)?),
            ("turn", "get") => {
                let request: protocol::TurnRequest = decode(params)?;
                let bot = self.current(&request.workspace_id)?.id;
                Ok(json!({"turn":self.owned_turn(bot, request.turn_id)?}))
            }
            ("memory", "get") => self.memory(&decode(params)?),
            ("memory", "update") => self.update_memory(&decode(params)?),
            ("notifications", "list") => self.list_notifications(&decode(params)?),
            ("ticket", "list") => self.list_tickets(&decode(params)?),
            ("ticket", "get") => self.get_ticket(&decode(params)?),
            ("ticket", "update") => self.user_update_ticket(decode(params)?, Utc::now()),
            _ => Err(ErrorCode::MethodNotFound),
        }
    }

    /// The Workspace's single non-retired Bot.
    fn current(&self, workspace: &str) -> Result<&Bot, ErrorCode> {
        self.catalog
            .bots
            .iter()
            .find(|bot| {
                bot.workspace_id == workspace && !matches!(bot.state, BotState::Retired { .. })
            })
            .ok_or(ErrorCode::BotNotFound)
    }
    fn bot(&self, id: BotId) -> Result<&Bot, ErrorCode> {
        self.catalog
            .bots
            .iter()
            .find(|bot| bot.id == id)
            .ok_or(ErrorCode::BotNotFound)
    }
    fn channel(&self, bot: BotId, id: ChannelId) -> Result<&Channel, ErrorCode> {
        self.catalog
            .channels
            .iter()
            .find(|channel| channel.id == id && channel.bot_id == bot)
            .ok_or(ErrorCode::BotNotFound)
    }
    fn workspace(&self, bot: &Bot) -> Result<String, ErrorCode> {
        if !matches!(bot.state, BotState::Active) {
            return Err(ErrorCode::BotConflict);
        }
        self.active_workspace(&bot.workspace_id)
    }
    fn active_workspace(&self, id: &str) -> Result<String, ErrorCode> {
        let workspace = self
            .workspaces
            .get(id)
            .map_err(|_| ErrorCode::RegistryIo)?
            .ok_or(ErrorCode::WorkspaceNotFound)?;
        let project = self
            .projects
            .get(&workspace.project_id)
            .map_err(|_| ErrorCode::RegistryIo)?
            .ok_or(ErrorCode::WorkspaceNotFound)?;
        if workspace
            .archived_at
            .as_ref()
            .is_some_and(|value| !value.is_empty())
            || project
                .archived_at
                .as_ref()
                .is_some_and(|value| !value.is_empty())
        {
            return Err(ErrorCode::BotConflict);
        }
        Ok(workspace.cwd)
    }
    fn save_catalog(&mut self, catalog: Catalog) -> Result<(), ErrorCode> {
        self.ensure_writable()?;
        catalog::validate(&catalog)?;
        if self.store.save_catalog(&catalog).is_err() {
            self.frozen = true;
            return Err(ErrorCode::BotIo);
        }
        self.scopes.publish(&catalog);
        self.catalog = catalog;
        Ok(())
    }
    fn save_conversation(&mut self, conversation: Conversation) -> Result<(), ErrorCode> {
        self.ensure_writable()?;
        if self.store.save_conversation(&conversation).is_err() {
            self.frozen = true;
            return Err(ErrorCode::BotIo);
        }
        self.conversations.insert(conversation.id, conversation);
        Ok(())
    }
    pub(crate) fn commit_turn(&mut self, turn: &Turn) -> Result<(), ErrorCode> {
        self.ensure_writable()?;
        if self.store.save_turn(turn).is_err() {
            self.frozen = true;
            return Err(ErrorCode::BotIo);
        }
        let previous = self.receipts.get(&turn.id).map(|receipt| receipt.status);
        self.index_turn(turn)?;
        self.review_transition(previous, turn);
        Ok(())
    }
    fn ensure_writable(&self) -> Result<(), ErrorCode> {
        if self.frozen {
            Err(ErrorCode::BotIo)
        } else {
            Ok(())
        }
    }
    fn index_turn(&mut self, turn: &Turn) -> Result<(), ErrorCode> {
        self.receipts.insert(
            turn.id,
            Receipt {
                conversation: turn.conversation_id,
                status: turn.status,
                generation: turn.generation,
            },
        );
        self.order
            .insert((turn.conversation_id, turn.sequence), turn.id);
        let newest = self.activity.get(&turn.conversation_id);
        if newest.is_none_or(|(sequence, _)| *sequence <= turn.sequence) {
            self.activity.insert(
                turn.conversation_id,
                (turn.sequence, turn.created_at.clone()),
            );
        }
        if turn.status == TurnStatus::Queued {
            self.pending
                .insert((turn.conversation_id, turn.sequence), turn.id);
        } else {
            self.pending.remove(&(turn.conversation_id, turn.sequence));
        }
        if turn.status == TurnStatus::Uncertain {
            self.uncertain
                .insert((turn.conversation_id, turn.generation));
        }
        let channel = self
            .conversations
            .get(&turn.conversation_id)
            .ok_or(ErrorCode::BotIo)?
            .channel_id;
        if let Some(domain::bot::TurnContext::GithubReview(context)) = &turn.context
            && !context.delivery_ids.is_empty()
        {
            let accepted = self.github_deliveries.entry(channel).or_default();
            for delivery in &context.delivery_ids {
                if !accepted.contains(delivery) {
                    accepted.insert(delivery.clone());
                }
            }
        }
        let outbox = self.outbox.entry(channel).or_default();
        // A cancelled review still needs its checkout archived after the worker stops.
        let github_finished = matches!(
            turn.status,
            TurnStatus::Failed | TurnStatus::Uncertain | TurnStatus::Cancelled
        ) && matches!(
            turn.context,
            Some(domain::bot::TurnContext::GithubReview(_))
        );
        if (turn.status == TurnStatus::Completed || github_finished)
            && turn.delivery == DeliveryStatus::Pending
        {
            outbox.insert((turn.conversation_id, turn.sequence), turn.id);
        } else {
            outbox.remove(&(turn.conversation_id, turn.sequence));
        }
        Ok(())
    }
    pub(crate) fn turn(&self, id: BotTurnId) -> Result<Turn, ErrorCode> {
        let receipt = self.receipts.get(&id).ok_or(ErrorCode::BotNotFound)?;
        self.store
            .turn(receipt.conversation, id)
            .map_err(|_| ErrorCode::BotIo)
    }
    pub(crate) fn owned_turn(&self, bot: BotId, id: BotTurnId) -> Result<Turn, ErrorCode> {
        let turn = self.turn(id)?;
        self.conversation(bot, turn.conversation_id)?;
        Ok(turn)
    }
    pub(crate) fn conversation(
        &self,
        bot: BotId,
        id: ConversationId,
    ) -> Result<&Conversation, ErrorCode> {
        self.conversations
            .get(&id)
            .filter(|conversation| conversation.bot_id == bot)
            .ok_or(ErrorCode::BotNotFound)
    }
    pub(crate) fn owner(&self, conversation: &Conversation) -> Result<AgentOwner, ErrorCode> {
        let workspace_id = match &conversation.execution_workspace_id {
            Some(workspace_id) => workspace_id.clone(),
            None => self.bot(conversation.bot_id)?.workspace_id.clone(),
        };
        Ok(AgentOwner {
            bot_id: conversation.bot_id,
            conversation_id: conversation.id,
            workspace_id,
        })
    }
    /// Admission time of `conversation`'s newest turn, if it has one.
    pub(super) fn last_activity(&self, conversation: ConversationId) -> Option<&str> {
        self.activity.get(&conversation).map(|(_, at)| at.as_str())
    }
    /// The `kind` of channel `id`'s configuration, deleted or not.
    pub(super) fn channel_kind(&self, id: ChannelId) -> Option<String> {
        let channel = self
            .catalog
            .channels
            .iter()
            .find(|channel| channel.id == id)?;
        let config = serde_json::to_value(&channel.config).ok()?;
        config["kind"].as_str().map(str::to_owned)
    }
    /// Client projection of a conversation without the owning Bot or hidden Agent identity,
    /// with its channel kind and last activity (ADR-280).
    pub(super) fn project_conversation(&self, conversation: &Conversation) -> Value {
        json!({"id":conversation.id,"channelId":conversation.channel_id,
            "channelKind":self.channel_kind(conversation.channel_id),
            "peer":conversation.peer,"sender":conversation.sender,"thread":conversation.thread,
            "generation":conversation.generation,"nextSequence":conversation.next_sequence,
            "sessionAgentId":self.catalog.contexts.get(&conversation.bot_id).and_then(|id| self.conversations.get(id)).unwrap_or(conversation).session_id,
            "lastActivityAt":self.last_activity(conversation.id)})
    }
    pub(crate) fn channels(&self) -> Vec<Channel> {
        self.catalog
            .channels
            .iter()
            .filter(|channel| {
                channel.enabled
                    && !channel.deleted
                    && self
                        .bot(channel.bot_id)
                        .is_ok_and(|bot| self.workspace(bot).is_ok())
            })
            .cloned()
            .collect()
    }
}

/// A new queued receipt for the next input of `conversation`.
fn queued_turn(
    conversation: &Conversation,
    message_id: String,
    text: String,
    now: DateTime<Utc>,
) -> Turn {
    Turn {
        id: BotTurnId::generate(),
        conversation_id: conversation.id,
        message_id,
        sequence: conversation.next_sequence,
        generation: conversation.generation,
        text,
        images: Vec::new(),
        reply_to: None,
        bot_sequence: None,
        sender_type: None,
        passive: false,
        reply: None,
        messages: Vec::new(),
        pending_permissions: Vec::new(),
        status: TurnStatus::Queued,
        delivery: DeliveryStatus::Pending,
        error: None,
        created_at: now.to_rfc3339(),
        wake: None,
        silent: false,
        notification_cursor: None,
        context: None,
    }
}

/// Lowercase hex SHA-256 digest of `text`, used for memory revisions and instruction digests.
pub(crate) fn sha256_hex(text: &str) -> String {
    format!(
        "{:x}",
        <sha2::Sha256 as sha2::Digest>::digest(text.as_bytes())
    )
}

/// Client projection of a Bot; the internal storage identity is never exposed.
fn view(bot: &Bot) -> Value {
    json!({"workspaceId":bot.workspace_id,"execution":bot.execution,
        "builtinChannelId":bot.builtin_channel_id,"state":bot.state,"createdAt":bot.created_at,
        "permissions":bot.permissions,"wakeScope":bot.wake_scope})
}

/// Client projection of a channel; the owning Bot's storage identity is never exposed.
fn project_channel(channel: &Channel) -> Value {
    json!({"id":channel.id,"config":channel.config,"enabled":channel.enabled,
        "cursor":channel.cursor,"deleted":channel.deleted,"access":channel.access})
}

#[cfg(test)]
mod tests;
