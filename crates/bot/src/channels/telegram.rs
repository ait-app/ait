use std::collections::HashMap;
use std::path::{Path, PathBuf};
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
use crate::state::Reception;

mod format;
pub(crate) mod onboarding;

const API: &str = "https://api.telegram.org";
const INPUT_TEXT_LIMIT: usize = 16 * 1024;
/// Room a picture message keeps free for the note that its picture could not be read.
const MISSING_NOTE_BYTES: usize = 64;
/// Ends a text that was cut to fit one input.
const TRUNCATED: &str = "\n[truncated]";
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
        image_directory: bots.image_directory(),
    };
    let image_directory = receiver.image_directory.clone();
    let receiving = receiver.receive(cancel);
    let stop = cancel.child_token();
    let sending = Box::pin(deliver(bots, channel.id, &stop, |turn, conversation| {
        let image_directory = image_directory.clone();
        async move {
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
    }));
    supervise(cancel, &stop, receiving, sending).await
}

/// The status of a connected account, warning when group privacy hides mentions the channel accepts.
fn connected_status(channel: &Channel, me: &Value, identity: i64) -> Value {
    let mut status = json!({"state":"connected","accountId":identity.to_string()});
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
    image_directory: Option<PathBuf>,
}
impl Receiver<'_> {
    async fn receive(&self, cancel: &CancellationToken) -> Result<(), ErrorCode> {
        let mut cursor = self.channel.cursor.unwrap_or(0);
        loop {
            let updates = tokio::select! {
                () = cancel.cancelled() => return Ok(()),
                result = call_at(self.client, self.token, "getUpdates", json!({"offset":cursor,"timeout":30,"limit":50,"allowed_updates":["message"]}), self.api) => result?,
            };
            let inputs = inputs(updates.as_array().ok_or(ErrorCode::BotIo)?, cursor)?;
            let mut settled = cursor;
            for (index, input) in inputs.iter().enumerate() {
                if let Some(mut incoming) =
                    incoming(self.channel, &input.members, self.identity, self.username)?
                    && self.attach(&mut incoming, &pictures(&input.members)).await
                    && !self.admit(incoming, cancel).await?
                {
                    return Ok(());
                }
                settled = settled.max(input.last.checked_add(1).ok_or(ErrorCode::BotIo)?);
                // An album can enclose another message. The offset waits for that one too: a
                // restart in between then repeats both, which are recognised by their ids.
                if inputs
                    .get(index + 1)
                    .is_none_or(|next| next.first >= settled)
                {
                    cursor = settled;
                    self.bots.cursor(self.channel.id, cursor).await?;
                }
            }
        }
    }

    /// Download the input's pictures into `incoming`, noting in its text how many are missing.
    /// Returns `false` when the message is already admitted and only its offset is left to pass.
    async fn attach(&self, incoming: &mut Incoming, file_ids: &[&str]) -> bool {
        if file_ids.is_empty() {
            return true;
        }
        let downloads = match self.bots.reception(incoming).await {
            Reception::Duplicate => return false,
            Reception::Refused => vec![Err(ErrorCode::ResourceExhausted); file_ids.len()],
            Reception::Fetch => {
                media::download_each(file_ids, |file_id, limit| self.download(file_id, limit)).await
            }
        };
        let (images, missing) =
            media::receive_images(self.image_directory.as_deref(), downloads).await;
        if missing > 0 {
            tracing::warn!(channel = %self.channel.id, message = incoming.message_id, missing, "Telegram pictures were left out");
        }
        incoming.images = images;
        incoming.text = media::with_missing_note(&incoming.text, missing);
        true
    }

    /// Fetch one file by its identifier. Its URL holds the bot token, so transport errors, which
    /// quote the URL, are discarded.
    async fn download(&self, file_id: &str, limit: usize) -> Result<Vec<u8>, ErrorCode> {
        let file = call_at(
            self.client,
            self.token,
            "getFile",
            json!({"file_id":file_id}),
            self.api,
        )
        .await?;
        let path = file["file_path"].as_str().ok_or(ErrorCode::BotIo)?;
        let response = self
            .client
            .get(format!(
                "{}/file/bot{}/{path}",
                self.api,
                expose(self.token)
            ))
            .send()
            .await
            .map_err(|_| ErrorCode::BotIo)?;
        if !response.status().is_success() {
            return Err(ErrorCode::BotIo);
        }
        media::bounded_bytes(response, limit).await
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
    if let Some(thread) = thread {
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

/// The file identifier of the picture a message carries: a photo, or a document sent as an
/// uncompressed picture.
///
/// A photo lists the same picture in several sizes; the largest one within the input limit is
/// taken. When none fits, the largest is returned and its download fails the limit.
fn picture(message: &Value) -> Option<&str> {
    let photo = message["photo"].as_array().and_then(|sizes| {
        sizes.iter().max_by_key(|size| {
            let fits = size["file_size"]
                .as_u64()
                .is_none_or(|bytes| bytes <= media::MAX_IMAGE_BYTES as u64);
            let side = |name: &str| size[name].as_u64().unwrap_or(0);
            let pixels = side("width").saturating_mul(side("height"));
            (fits, pixels)
        })
    });
    let document = &message["document"];
    photo
        .or_else(|| {
            document["mime_type"]
                .as_str()
                .is_some_and(|mime| mime.starts_with("image/"))
                .then_some(document)
        })
        .and_then(|file| file["file_id"].as_str())
}

/// The pictures of one input in message order, by file identifier.
fn pictures<'a>(members: &[&'a Value]) -> Vec<&'a str> {
    members
        .iter()
        .filter_map(|update| picture(&update["message"]))
        .collect()
}

/// The updates that make up one input: a single message, or every member of an album.
struct Input<'a> {
    first: i64,
    last: i64,
    members: Vec<&'a Value>,
}

/// Group the updates from offset `cursor` on into inputs, in the order of their first update.
///
/// Telegram sends an album as one update per picture, joined only by `media_group_id`. Nothing
/// says how many there will be, so an album that is split across two `getUpdates` batches
/// becomes two inputs.
fn inputs(updates: &[Value], cursor: i64) -> Result<Vec<Input<'_>>, ErrorCode> {
    let mut inputs: Vec<Input<'_>> = Vec::with_capacity(updates.len());
    let mut albums = HashMap::new();
    for update in updates {
        let id = update["update_id"].as_i64().ok_or(ErrorCode::BotIo)?;
        if id < cursor {
            continue;
        }
        let message = &update["message"];
        if let (Some(chat), Some(album)) = (
            message["chat"]["id"].as_i64(),
            message["media_group_id"].as_str(),
        ) {
            let index = *albums.entry((chat, album)).or_insert(inputs.len());
            if let Some(input) = inputs.get_mut(index) {
                input.last = input.last.max(id);
                input.members.push(update);
                continue;
            }
        }
        inputs.push(Input {
            first: id,
            last: id,
            members: vec![update],
        });
    }
    Ok(inputs)
}

/// Parse the updates of one input. An album counts as one message: its first member gives the
/// identity, and captions, quotes and the replied-to message are taken from any member.
fn incoming(
    channel: &Channel,
    members: &[&Value],
    identity: i64,
    username: &str,
) -> Result<Option<Incoming>, ErrorCode> {
    let ChannelConfig::Telegram { allow_groups, .. } = &channel.config else {
        return Err(ErrorCode::InvalidMessage);
    };
    let update = *members.first().ok_or(ErrorCode::InvalidMessage)?;
    let message = &update["message"];
    let Some(sender) = message["from"]["id"].as_i64() else {
        return Ok(None);
    };
    let sender = sender.to_string();
    if message["from"]["is_bot"] == true {
        return Ok(None);
    }
    let has_picture = !pictures(members).is_empty();
    let text = if has_picture {
        &captions(members)
    } else {
        message["text"].as_str().unwrap_or_default()
    };
    let quoting = members
        .iter()
        .map(|member| &member["message"])
        .find(|member| !member["reply_to_message"].is_null() || !member["quote"].is_null())
        .unwrap_or(message);
    if (text.trim().is_empty() && !has_picture)
        || text.len() > INPUT_TEXT_LIMIT
        || onboarding::is_pairing_start(text)
    {
        return Ok(None);
    }
    let text_limit = if has_picture {
        INPUT_TEXT_LIMIT - MISSING_NOTE_BYTES
    } else {
        INPUT_TEXT_LIMIT
    };
    if message["chat"]["type"] != "private"
        && (!allow_groups
            || (!mentioned(text, username)
                && quoting["reply_to_message"]["from"]["id"].as_i64() != Some(identity)))
    {
        return Ok(None);
    }
    Ok(Some(Incoming {
        images: Vec::new(),
        channel_id: channel.id,
        peer: message["chat"]["id"]
            .as_i64()
            .ok_or(ErrorCode::BotIo)?
            .to_string(),
        sender,
        thread: message["message_thread_id"]
            .as_i64()
            .map(|id| id.to_string()),
        root: None,
        message_id: update["update_id"]
            .as_i64()
            .ok_or(ErrorCode::BotIo)?
            .to_string(),
        text: text_with_reply(text, quoting, text_limit),
        reply_to: message["message_id"].as_i64().map(|id| id.to_string()),
        sender_type: None,
        passive: false,
        context: None,
    }))
}

/// The captions of a picture message, one per line. Those of an album can together pass what
/// one input may carry, and are then cut: the pictures are the message, so it is not ignored.
fn captions(members: &[&Value]) -> String {
    const LIMIT: usize = INPUT_TEXT_LIMIT - MISSING_NOTE_BYTES;

    let captions: Vec<&str> = members
        .iter()
        .filter_map(|member| member["message"]["caption"].as_str())
        .collect();
    let joined = captions.join("\n");
    if joined.len() <= LIMIT {
        return joined;
    }
    let end = joined.floor_char_boundary(LIMIT - TRUNCATED.len());
    format!("{}{TRUNCATED}", &joined[..end])
}

/// `text` followed by what the message quotes, cut so that both fit in `limit` bytes.
fn text_with_reply(text: &str, message: &Value, limit: usize) -> String {
    const HEADER: &str = "\n\n[Quoted Telegram message]\n";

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
    let remaining = limit.saturating_sub(text.len() + HEADER.len());
    if remaining <= TRUNCATED.len() {
        return text.to_owned();
    }
    let (quoted, suffix) = if quoted.len() > remaining {
        let end = quoted.floor_char_boundary(remaining - TRUNCATED.len());
        (&quoted[..end], TRUNCATED)
    } else {
        (quoted, "")
    };
    let header = if text.is_empty() {
        HEADER.trim_start()
    } else {
        HEADER
    };
    format!("{text}{header}{quoted}{suffix}")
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
    let endpoint = format!("{api}/bot{}/{method}", expose(token));
    for attempt in 0..3 {
        let response = client
            .post(&endpoint)
            .json(&body)
            .send()
            .await
            .map_err(|_| ErrorCode::BotIo)?;
        let value = json_response(response).await?;
        if value["ok"] == true {
            return Ok(value["result"].clone());
        }
        if attempt < 2
            && value["error_code"] == 429
            && let Some(seconds) = value["parameters"]["retry_after"].as_u64()
        {
            tokio::time::sleep(Duration::from_secs(seconds.min(60))).await;
            continue;
        }
        // The response may contain a token-bearing URL or personal data; discard it.
        return Err(ErrorCode::BotIo);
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
