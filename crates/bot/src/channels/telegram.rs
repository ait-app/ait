use std::path::Path;
use std::time::Duration;

use domain::bot::{Channel, ChannelConfig};
use model::ErrorCode;
use secrecy::SecretString;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use super::{
    BUSY_NOTICE, Disposition, Incoming, admit, chunks, deliver, expose, json_response, media,
    supervise,
};
use crate::service::Bots;

mod format;
pub(crate) mod onboarding;

const API: &str = "https://api.telegram.org";
// Telegram reserves topic 1 for the General topic in every forum supergroup.
const GENERAL_TOPIC: i64 = 1;
const INPUT_TEXT_LIMIT: usize = 16 * 1024;
/// Longest wait between admission attempts while the Bot's global backlog is full.
const MAX_BACKLOG_RETRY: Duration = Duration::from_secs(30);
const PROCESSING_REACTION: &str = "\u{1f440}";
const GROUP_PRIVACY_WARNING: &str = "Telegram group privacy is enabled; promote this bot to an administrator or disable privacy in BotFather and re-add it before using group mentions";

pub(super) async fn run(
    bots: &Bots,
    channel: &Channel,
    client: &reqwest::Client,
    token: &SecretString,
    cancel: &CancellationToken,
) -> Result<(), ErrorCode> {
    run_at(bots, channel, (client, token, API), cancel).await
}

async fn run_at(
    bots: &Bots,
    channel: &Channel,
    transport: (&reqwest::Client, &SecretString, &str),
    cancel: &CancellationToken,
) -> Result<(), ErrorCode> {
    let (client, token, api) = transport;
    let me = call_at(client, token, "getMe", json!({}), api).await?;
    let identity = me["id"].as_i64().ok_or(ErrorCode::BotIo)?;
    let username = me["username"].as_str().ok_or(ErrorCode::BotIo)?;
    bots.account(channel.id, format!("telegram:{identity}"))
        .await?;
    let webhook = call_at(client, token, "getWebhookInfo", json!({}), api).await?;
    if webhook["url"].as_str().is_none_or(|url| !url.is_empty()) {
        bots.channel_status(channel.id, json!({"state":"conflict","error":"This Telegram account already has a webhook; remove it explicitly before enabling polling"})).await;
        cancel.cancelled().await;
        return Ok(());
    }
    bots.channel_status(channel.id, connected_status(channel, &me, identity))
        .await;
    let receiver = Receiver {
        bots,
        channel,
        client,
        token,
        identity,
        username,
        api,
    };
    let private_topics = me["has_topics_enabled"] == true;
    let image_directory = bots.image_directory();
    let receiving = receiver.receive(cancel);
    let stop = cancel.child_token();
    let sending = Box::pin(deliver(
        bots,
        channel.id,
        &stop,
        |turn, mut conversation| {
            let image_directory = image_directory.clone();
            async move {
                // The outbox claims this turn before the first Telegram request, so replaying an
                // update or recovering an interrupted send cannot create a second topic.
                let general = is_group_general(&conversation.peer, conversation.thread.as_deref());
                if general {
                    // Sending to General (including a permissions fallback) omits the topic ID.
                    conversation.thread = None;
                }
                let private_root = private_topics
                    && conversation.thread.is_none()
                    && conversation.peer.parse::<u64>().is_ok_and(|id| id > 0);
                if (general || private_root)
                    && turn.wake.is_none()
                    && !turn.passive
                    && turn.reply_to.is_some()
                {
                    conversation.thread =
                        create_topic(client, token, &conversation.peer, &turn.text, api).await?;
                }
                send_reply(
                    client,
                    token,
                    &turn,
                    &conversation,
                    image_directory.as_deref(),
                    api,
                )
                .await
            }
        },
    ));
    supervise(cancel, &stop, receiving, sending).await
}

fn is_group_general(peer: &str, thread: Option<&str>) -> bool {
    peer.starts_with('-') && thread.and_then(|id| id.parse::<i64>().ok()) == Some(GENERAL_TOPIC)
}

async fn create_topic(
    client: &reqwest::Client,
    token: &SecretString,
    peer: &str,
    prompt: &str,
    api: &str,
) -> Result<Option<String>, ErrorCode> {
    let response = request_at(
        client,
        token,
        "createForumTopic",
        json!({"chat_id": peer, "name": topic_name(prompt)}),
        api,
    )
    .await?;
    if response["ok"] != true {
        // A rejected group creation (e.g. missing admin rights) is safe to answer in General.
        // An ambiguous result may already have created a topic; the outbox records uncertainty.
        if peer.starts_with('-')
            && response["ok"] == false
            && matches!(response["error_code"].as_i64(), Some(400 | 403))
        {
            return Ok(None);
        }
        return Err(ErrorCode::BotIo);
    }
    let id = response["result"]["message_thread_id"]
        .as_i64()
        .filter(|id| *id > 0)
        .ok_or(ErrorCode::BotIo)?;
    Ok(Some(id.to_string()))
}

/// Telegram accepts up to 128 characters. Use the first line and at most 64 Unicode scalars
/// so even a title made entirely of surrogate pairs fits in 128 UTF-16 code units.
fn topic_name(text: &str) -> String {
    let title: String = text
        .trim()
        .lines()
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|ch| !ch.is_control())
        .take(64)
        .collect();
    if title.trim().is_empty() {
        "Conversation".to_owned()
    } else {
        title
    }
}

/// The status of a connected account, warning when group privacy hides mentions the channel accepts.
fn connected_status(channel: &Channel, me: &Value, identity: i64) -> Value {
    let mut status = json!({
        "state": "connected",
        "accountId": identity.to_string(),
        "hasTopicsEnabled": me["has_topics_enabled"] == true,
        "allowsUsersToCreateTopics": me["allows_users_to_create_topics"] == true,
    });
    if matches!(
        channel.config,
        ChannelConfig::Telegram {
            allow_groups: true,
            ..
        }
    ) && me["can_read_all_group_messages"] != true
    {
        status["error"] = json!(GROUP_PRIVACY_WARNING);
    }
    status
}

async fn send_reply(
    client: &reqwest::Client,
    token: &SecretString,
    turn: &domain::bot::Turn,
    conversation: &domain::bot::Conversation,
    image_directory: Option<&Path>,
    api: &str,
) -> Result<(), ErrorCode> {
    let parts = media::reply_parts(turn);
    if parts.is_empty() {
        return Err(ErrorCode::BotIo);
    }
    let mut message_id = None;
    let mut current_text = String::new();
    let context = ReplyContext {
        turn,
        conversation,
        image_directory,
    };
    for part in parts {
        match part {
            media::ReplyPart::Text(text) => {
                for (index, chunk) in chunks(&text, 3500).into_iter().enumerate() {
                    if index == 0
                        && let Some(id) = message_id
                    {
                        let updated = format!("{current_text}\n\n{chunk}");
                        if chunks(&updated, 3500).len() == 1 {
                            edit_message(client, token, &conversation.peer, id, &updated, api)
                                .await?;
                            current_text = updated;
                            continue;
                        }
                    }
                    message_id =
                        Some(send_message(client, token, turn, conversation, chunk, api).await?);
                    current_text.clear();
                    current_text.push_str(chunk);
                }
            }
            media::ReplyPart::Image { alt, source } => {
                send_photo(client, token, &context, &alt, &source, api).await?;
                message_id = None;
                current_text.clear();
            }
        }
    }
    Ok(())
}

struct ReplyContext<'a> {
    turn: &'a domain::bot::Turn,
    conversation: &'a domain::bot::Conversation,
    image_directory: Option<&'a Path>,
}

async fn send_photo(
    client: &reqwest::Client,
    token: &SecretString,
    context: &ReplyContext<'_>,
    alt: &str,
    source: &str,
    api: &str,
) -> Result<(), ErrorCode> {
    let caption = (!alt.trim().is_empty() && alt.trim() != "Image").then(|| format::render(alt));
    let mut body = json!({
        "chat_id": context.conversation.peer,
        "photo": source,
    });
    if let Some(thread) = context.conversation.thread.as_deref() {
        body["message_thread_id"] = json!(thread.parse::<i64>().map_err(|_| ErrorCode::BotIo)?);
    }
    if let Some(reply_to) = context.turn.reply_to.as_deref() {
        body["reply_parameters"] = json!({
            "message_id": reply_to.parse::<i64>().map_err(|_| ErrorCode::BotIo)?
        });
    }
    if let Some(caption) = caption.as_deref() {
        body["caption"] = json!(caption);
        body["parse_mode"] = json!("HTML");
    }
    if media::is_remote_source(source) {
        call_at(client, token, "sendPhoto", body, api).await?;
        return Ok(());
    }
    let image = media::load_image(context.image_directory, source).await?;
    let mut form = reqwest::multipart::Form::new()
        .text("chat_id", context.conversation.peer.clone())
        .part(
            "photo",
            reqwest::multipart::Part::bytes(image.bytes)
                .file_name(image.file_name)
                .mime_str(image.mime_type)
                .map_err(|_| ErrorCode::BotIo)?,
        );
    if let Some(thread) = context.conversation.thread.as_deref() {
        form = form.text("message_thread_id", thread.to_owned());
    }
    if let Some(reply_to) = context.turn.reply_to.as_deref() {
        form = form.text(
            "reply_parameters",
            json!({"message_id": reply_to.parse::<i64>().map_err(|_| ErrorCode::BotIo)?})
                .to_string(),
        );
    }
    if let Some(caption) = caption {
        form = form.text("caption", caption).text("parse_mode", "HTML");
    }
    multipart_call_at(client, token, "sendPhoto", form, api).await?;
    Ok(())
}

async fn send_message(
    client: &reqwest::Client,
    token: &SecretString,
    turn: &domain::bot::Turn,
    conversation: &domain::bot::Conversation,
    text: &str,
    api: &str,
) -> Result<i64, ErrorCode> {
    let body = message_body(
        &conversation.peer,
        conversation.thread.as_deref(),
        turn.reply_to.as_deref(),
        text,
    )?;
    let sent = call_at(client, token, "sendMessage", body, api).await?;
    sent["message_id"].as_i64().ok_or(ErrorCode::BotIo)
}

async fn edit_message(
    client: &reqwest::Client,
    token: &SecretString,
    chat_id: &str,
    message_id: i64,
    text: &str,
    api: &str,
) -> Result<(), ErrorCode> {
    call_at(
        client,
        token,
        "editMessageText",
        json!({
            "chat_id":chat_id,
            "message_id":message_id,
            "text":format::render(text),
            "parse_mode":"HTML"
        }),
        api,
    )
    .await
    .map(|_| ())
}

struct Receiver<'a> {
    bots: &'a Bots,
    channel: &'a Channel,
    client: &'a reqwest::Client,
    token: &'a SecretString,
    identity: i64,
    username: &'a str,
    api: &'a str,
}
impl Receiver<'_> {
    async fn receive(&self, cancel: &CancellationToken) -> Result<(), ErrorCode> {
        let mut cursor = self.channel.cursor.unwrap_or(0);
        loop {
            let updates = tokio::select! {
                () = cancel.cancelled() => return Ok(()),
                result = call_at(self.client, self.token, "getUpdates", json!({"offset":cursor,"timeout":30,"limit":50,"allowed_updates":["message"]}), self.api) => result?,
            };
            for update in updates.as_array().ok_or(ErrorCode::BotIo)? {
                let id = update["update_id"].as_i64().ok_or(ErrorCode::BotIo)?;
                if id < cursor {
                    continue;
                }
                if let Some(incoming) =
                    incoming(self.channel, update, self.identity, self.username)?
                    && !self.admit(incoming, cancel).await?
                {
                    return Ok(());
                }
                cursor = id.checked_add(1).ok_or(ErrorCode::BotIo)?;
                self.bots.cursor(self.channel.id, cursor).await?;
            }
        }
    }

    /// Admit one update before its offset is committed; returns `false` when cancelled first.
    /// A full Bot backlog is waited out without advancing the offset, while a saturated
    /// conversation drops only its own message so other chats keep flowing.
    async fn admit(
        &self,
        incoming: Incoming,
        cancel: &CancellationToken,
    ) -> Result<bool, ErrorCode> {
        let mut backoff = Duration::from_secs(1);
        loop {
            match admit(self.bots, incoming.clone()).await? {
                Disposition::Accepted => {
                    self.react(&incoming).await;
                    return Ok(true);
                }
                Disposition::Skip => return Ok(true),
                Disposition::Busy => {
                    self.notify_busy(&incoming).await;
                    return Ok(true);
                }
                Disposition::Retry => {
                    tokio::select! {
                        () = cancel.cancelled() => return Ok(false),
                        () = tokio::time::sleep(backoff) => {}
                    }
                    backoff = (backoff * 2).min(MAX_BACKLOG_RETRY);
                }
            }
        }
    }

    /// Best-effort reaction showing that a durably admitted message is being processed.
    async fn react(&self, incoming: &Incoming) {
        let Some(message_id) = incoming.reply_to.as_deref() else {
            return;
        };
        let result = react(
            self.client,
            self.token,
            &incoming.peer,
            message_id,
            self.api,
        )
        .await;
        if let Err(error) = result {
            tracing::warn!(channel = %self.channel.id, ?error, "Telegram reaction failed");
        }
    }

    /// Best-effort reply telling the sender their message was dropped; failures are only logged.
    async fn notify_busy(&self, incoming: &Incoming) {
        let sent = match message_body(
            &incoming.peer,
            incoming.thread.as_deref(),
            incoming.reply_to.as_deref(),
            BUSY_NOTICE,
        ) {
            Ok(body) => call_at(self.client, self.token, "sendMessage", body, self.api)
                .await
                .map(|_| ()),
            Err(error) => Err(error),
        };
        if let Err(error) = sent {
            tracing::warn!(channel = %self.channel.id, ?error, "Telegram busy notice failed");
        }
    }
}

/// Build a `sendMessage` body that replies in the original chat, topic and message thread.
fn message_body(
    peer: &str,
    thread: Option<&str>,
    reply_to: Option<&str>,
    text: &str,
) -> Result<Value, ErrorCode> {
    let mut body = json!({
        "chat_id":peer,
        "text":format::render(text),
        "parse_mode":"HTML"
    });
    if let Some(message) = reply_to {
        body["reply_parameters"] =
            json!({"message_id":message.parse::<i64>().map_err(|_| ErrorCode::BotIo)?});
    }
    if let Some(thread) = thread
        && !is_group_general(peer, Some(thread))
    {
        body["message_thread_id"] = json!(thread.parse::<i64>().map_err(|_| ErrorCode::BotIo)?);
    }
    Ok(body)
}

async fn react(
    client: &reqwest::Client,
    token: &SecretString,
    chat_id: &str,
    message_id: &str,
    api: &str,
) -> Result<(), ErrorCode> {
    let message_id = message_id.parse::<i64>().map_err(|_| ErrorCode::BotIo)?;
    call_at(
        client,
        token,
        "setMessageReaction",
        json!({
            "chat_id": chat_id,
            "message_id": message_id,
            "reaction": [{"type": "emoji", "emoji": PROCESSING_REACTION}],
            "is_big": false,
        }),
        api,
    )
    .await
    .map(|_| ())
}

fn incoming(
    channel: &Channel,
    update: &Value,
    identity: i64,
    username: &str,
) -> Result<Option<Incoming>, ErrorCode> {
    let ChannelConfig::Telegram { allow_groups, .. } = &channel.config else {
        return Err(ErrorCode::InvalidMessage);
    };
    let message = &update["message"];
    let Some(sender) = message["from"]["id"].as_i64() else {
        return Ok(None);
    };
    let sender = sender.to_string();
    if message["from"]["is_bot"] == true {
        return Ok(None);
    }
    let Some(text) = message["text"].as_str().filter(|text| {
        !text.trim().is_empty()
            && text.len() <= INPUT_TEXT_LIMIT
            && !onboarding::is_pairing_start(text)
    }) else {
        return Ok(None);
    };
    if message["chat"]["type"] != "private"
        && (!allow_groups
            || (!mentioned(text, username)
                && message["reply_to_message"]["from"]["id"].as_i64() != Some(identity)))
    {
        return Ok(None);
    }
    // General messages can carry a reply-chain ID. Only a topic message identifies a named
    // topic. Retain General's canonical ID so delivery can distinguish it from a non-forum chat.
    let forum = message["chat"]["type"] == "supergroup" && message["chat"]["is_forum"] == true;
    let thread = if forum && message["is_topic_message"] != true {
        Some(GENERAL_TOPIC)
    } else {
        message["message_thread_id"]
            .as_i64()
            .filter(|id| *id != GENERAL_TOPIC || forum || message["chat"]["type"] == "private")
    };
    Ok(Some(Incoming {
        channel_id: channel.id,
        peer: message["chat"]["id"]
            .as_i64()
            .ok_or(ErrorCode::BotIo)?
            .to_string(),
        sender,
        thread: thread.map(|id| id.to_string()),
        message_id: update["update_id"]
            .as_i64()
            .ok_or(ErrorCode::BotIo)?
            .to_string(),
        text: text_with_reply(text, message),
        reply_to: message["message_id"].as_i64().map(|id| id.to_string()),
        sender_type: None,
        passive: false,
        context: None,
    }))
}

fn text_with_reply(text: &str, message: &Value) -> String {
    const HEADER: &str = "\n\n[Quoted Telegram message]\n";
    const TRUNCATED: &str = "\n[truncated]";

    // A selected quote is more specific than the full replied-to message.
    let quoted = [
        &message["quote"]["text"],
        &message["reply_to_message"]["text"],
        &message["reply_to_message"]["caption"],
    ]
    .into_iter()
    .filter_map(Value::as_str)
    .find(|quoted| !quoted.trim().is_empty() && !quoted.contains('\0'));
    let Some(quoted) = quoted else {
        return text.to_owned();
    };
    let remaining = INPUT_TEXT_LIMIT.saturating_sub(text.len() + HEADER.len());
    if remaining <= TRUNCATED.len() {
        return text.to_owned();
    }
    let (quoted, suffix) = if quoted.len() > remaining {
        let end = quoted.floor_char_boundary(remaining - TRUNCATED.len());
        (&quoted[..end], TRUNCATED)
    } else {
        (quoted, "")
    };
    format!("{text}{HEADER}{quoted}{suffix}")
}

fn mentioned(text: &str, username: &str) -> bool {
    let mention = format!("@{}", username.to_ascii_lowercase());
    let text = text.to_ascii_lowercase();
    text.match_indices(&mention).any(|(offset, _)| {
        text[offset + mention.len()..]
            .chars()
            .next()
            .is_none_or(|character| !character.is_ascii_alphanumeric() && character != '_')
    })
}

async fn call_at(
    client: &reqwest::Client,
    token: &SecretString,
    method: &str,
    body: Value,
    api: &str,
) -> Result<Value, ErrorCode> {
    let mut response = request_at(client, token, method, body, api).await?;
    if response["ok"] == true {
        Ok(response["result"].take())
    } else {
        Err(ErrorCode::BotIo)
    }
}

async fn request_at(
    client: &reqwest::Client,
    token: &SecretString,
    method: &str,
    body: Value,
    api: &str,
) -> Result<Value, ErrorCode> {
    let endpoint = format!("{api}/bot{}/{method}", expose(token));
    for attempt in 0..3 {
        let response = client
            .post(&endpoint)
            .json(&body)
            .send()
            .await
            .map_err(|_| ErrorCode::BotIo)?;
        let value = json_response(response).await?;
        if attempt < 2
            && value["error_code"] == 429
            && let Some(seconds) = value["parameters"]["retry_after"].as_u64()
        {
            tokio::time::sleep(Duration::from_secs(seconds.min(60))).await;
            continue;
        }
        // Callers inspect the envelope locally. Never log it or expose its description.
        return Ok(value);
    }
    Err(ErrorCode::BotIo)
}

async fn multipart_call_at(
    client: &reqwest::Client,
    token: &SecretString,
    method: &str,
    form: reqwest::multipart::Form,
    api: &str,
) -> Result<Value, ErrorCode> {
    let endpoint = format!("{api}/bot{}/{method}", expose(token));
    let response = client
        .post(endpoint)
        .multipart(form)
        .send()
        .await
        .map_err(|_| ErrorCode::BotIo)?;
    let value = json_response(response).await?;
    if value["ok"] == true {
        return Ok(value["result"].clone());
    }
    Err(ErrorCode::BotIo)
}

#[cfg(test)]
mod tests;
