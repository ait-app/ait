//! QQ channel: the official bot gateway for private and group chats; see ADR-225 and ADR-290.

pub(crate) mod onboarding;

use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use domain::bot::{Channel, ChannelConfig, Conversation, Turn};
use futures_util::{SinkExt, StreamExt};
use model::ErrorCode;
use reqwest::header::AUTHORIZATION;
use secrecy::SecretString;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::Mutex;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_util::sync::CancellationToken;

use super::{
    BUSY_NOTICE, Disposition, Incoming, Socket, admit_waiting, chunks, connect_socket, deliver,
    expose, json_response, media, supervise,
};
use crate::service::Bots;
use crate::state::Reception;

const API: &str = "https://api.sgroup.qq.com";
const TOKEN_URL: &str = "https://bots.qq.com/app/getAppAccessToken";
/// `GROUP_AND_C2C_EVENT`: private messages and group messages.
const INTENTS: u64 = 1 << 25;
const PRIVATE_MESSAGE: &str = "C2C_MESSAGE_CREATE";
const GROUP_AT_MESSAGE: &str = "GROUP_AT_MESSAGE_CREATE";
/// Full group-message delivery can replace the mention-only event when QQ enables it.
const GROUP_ALL_MESSAGE: &str = "GROUP_MESSAGE_CREATE";
const PRIVATE_PEER: &str = "c2c";
const GROUP_PEER: &str = "group";
const OP_DISPATCH: u64 = 0;
const OP_HEARTBEAT: u64 = 1;
const OP_IDENTIFY: u64 = 2;
const OP_RECONNECT: u64 = 7;
const OP_INVALID_SESSION: u64 = 9;
const OP_HELLO: u64 = 10;
const HELLO_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_TEXT_BYTES: usize = 16 * 1024;
/// Longest a message in hand may still be worked on once its connection is known to be lost:
/// enough for its pictures and a few admission attempts, while the reconnect waits.
const FINISH_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_CHUNK_UTF16: usize = 4000;
/// Replies QQ allows per inbound message in both private and group chats.
const PASSIVE_REPLIES: usize = 5;
/// QQ's refusals for an expired or exhausted passive-reply anchor.
const REPLY_WINDOW_CLOSED: [i64; 4] = [304_103, 40_034_005, 40_034_026, 40_034_128];

/// The two QQ hosts a connection talks to, separated so tests can replace them.
#[derive(Clone, Copy)]
struct Hosts<'a> {
    token: &'a str,
    api: &'a str,
}

struct Token {
    secret: SecretString,
    expires: Instant,
}

struct Connection<'a> {
    bots: &'a Bots,
    channel: &'a Channel,
    client: &'a reqwest::Client,
    app_id: &'a str,
    secret: &'a SecretString,
    hosts: Hosts<'a>,
    token: Mutex<Option<Token>>,
    image_directory: Option<std::path::PathBuf>,
}

pub(super) async fn run(
    bots: &Bots,
    channel: &Channel,
    client: &reqwest::Client,
    secret: &SecretString,
    cancel: &CancellationToken,
) -> Result<(), ErrorCode> {
    let hosts = Hosts {
        token: TOKEN_URL,
        api: API,
    };
    run_at(
        bots,
        channel,
        (client, secret, hosts),
        cancel,
        connect_socket,
    )
    .await
}

async fn run_at<F, Fut>(
    bots: &Bots,
    channel: &Channel,
    transport: (&reqwest::Client, &SecretString, Hosts<'_>),
    cancel: &CancellationToken,
    dial: F,
) -> Result<(), ErrorCode>
where
    F: FnOnce(String) -> Fut,
    Fut: Future<Output = Result<Socket, ErrorCode>>,
{
    let ChannelConfig::Qq { app_id, .. } = &channel.config else {
        return Err(ErrorCode::InvalidMessage);
    };
    let (client, secret, hosts) = transport;
    bots.account(channel.id, format!("qq:{app_id}")).await?;
    let connection = Connection {
        bots,
        channel,
        client,
        app_id,
        secret,
        hosts,
        token: Mutex::new(None),
        image_directory: bots.image_directory(),
    };
    let gateway = connection
        .call(reqwest::Method::GET, "/gateway", None)
        .await?;
    let endpoint = trusted_gateway(gateway["url"].as_str().ok_or(ErrorCode::BotIo)?)?;
    let socket = dial(endpoint).await?;
    let connection = &connection;
    let stop = cancel.child_token();
    let sending = deliver(bots, channel.id, &stop, |turn, conversation| async move {
        connection.reply(turn, conversation).await
    });
    // The socket makes this future large enough to be worth keeping off the stack.
    let receiving = Box::pin(connection.receive(socket));
    supervise(cancel, &stop, receiving, sending).await
}

fn trusted_gateway(endpoint: &str) -> Result<String, ErrorCode> {
    let url = url::Url::parse(endpoint).map_err(|_| ErrorCode::BotIo)?;
    let trusted = url
        .host_str()
        .is_some_and(|host| host == "qq.com" || host.ends_with(".qq.com"));
    if url.scheme() != "wss" || !trusted {
        return Err(ErrorCode::BotIo);
    }
    Ok(url.into())
}

/// Exchange an App ID and secret for an access token and its lifetime in seconds.
async fn fetch_token(
    client: &reqwest::Client,
    url: &str,
    app_id: &str,
    secret: &SecretString,
) -> Result<(SecretString, u64), ErrorCode> {
    let value = json_response(
        client
            .post(url)
            .json(&json!({"appId":app_id,"clientSecret":expose(secret)}))
            .send()
            .await
            .map_err(|_| ErrorCode::BotIo)?,
    )
    .await?;
    let token = value["access_token"]
        .as_str()
        .filter(|token| !token.is_empty())
        .ok_or(ErrorCode::BotIo)?;
    // QQ returns the lifetime as a string.
    let lifetime = value["expires_in"]
        .as_u64()
        .or_else(|| value["expires_in"].as_str()?.parse().ok())
        .ok_or(ErrorCode::BotIo)?;
    Ok((SecretString::from(token.to_owned()), lifetime))
}

/// One decoded gateway frame; anything else on the socket needs no handling.
fn decode_frame(message: WsMessage) -> Result<Option<Value>, ErrorCode> {
    match message {
        WsMessage::Text(text) => serde_json::from_str(&text)
            .map(Some)
            .map_err(|_| ErrorCode::BotIo),
        WsMessage::Close(_) => Err(ErrorCode::BotIo),
        WsMessage::Binary(_) | WsMessage::Ping(_) | WsMessage::Pong(_) | WsMessage::Frame(_) => {
            Ok(None)
        }
    }
}

async fn next_frame(socket: &mut Socket) -> Result<Option<Value>, ErrorCode> {
    let message = socket
        .next()
        .await
        .ok_or(ErrorCode::BotIo)?
        .map_err(|_| ErrorCode::BotIo)?;
    decode_frame(message)
}

async fn send_frame(socket: &mut Socket, frame: &Value) -> Result<(), ErrorCode> {
    socket
        .send(WsMessage::Text(frame.to_string().into()))
        .await
        .map_err(|_| ErrorCode::BotIo)
}

/// Finish `work` while still answering QQ's heartbeat schedule, because admission can wait out
/// a full backlog and a missed heartbeat would drop messages QQ never redelivers.
///
/// For the same reason a failed heartbeat does not drop `work`: it gets [`FINISH_TIMEOUT`] to
/// finish before the failure is returned.
async fn keep_alive<T>(
    socket: &mut Socket,
    heartbeat: &mut tokio::time::Interval,
    sequence: Option<i64>,
    work: impl Future<Output = T>,
) -> Result<T, ErrorCode> {
    tokio::pin!(work);
    loop {
        tokio::select! {
            result = &mut work => return Ok(result),
            _ = heartbeat.tick() => {
                let beat = send_frame(socket, &json!({"op":OP_HEARTBEAT,"d":sequence})).await;
                if let Err(error) = beat {
                    if tokio::time::timeout(FINISH_TIMEOUT, work).await.is_err() {
                        tracing::warn!("QQ message was dropped with its lost connection");
                    }
                    return Err(error);
                }
            }
        }
    }
}

/// Wait for Hello and return how often QQ expects a heartbeat.
async fn await_hello(socket: &mut Socket) -> Result<Duration, ErrorCode> {
    let hello = async {
        loop {
            if let Some(frame) = next_frame(socket).await?
                && frame["op"] == OP_HELLO
            {
                let millis = frame["d"]["heartbeat_interval"]
                    .as_u64()
                    .ok_or(ErrorCode::BotIo)?;
                return Ok::<_, ErrorCode>(Duration::from_millis(millis));
            }
        }
    };
    tokio::time::timeout(HELLO_TIMEOUT, hello)
        .await
        .map_err(|_| ErrorCode::BotIo)?
}

impl Connection<'_> {
    async fn access_token(&self) -> Result<SecretString, ErrorCode> {
        let mut cached = self.token.lock().await;
        if let Some(token) = &*cached
            && token.expires > Instant::now()
        {
            return Ok(token.secret.clone());
        }
        let (secret, lifetime) =
            fetch_token(self.client, self.hosts.token, self.app_id, self.secret).await?;
        *cached = Some(Token {
            secret: secret.clone(),
            expires: Instant::now() + Duration::from_secs(lifetime.saturating_sub(60)),
        });
        Ok(secret)
    }

    async fn call(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Value, ErrorCode> {
        let token = self.access_token().await?;
        let request = self
            .client
            .request(method, format!("{}{path}", self.hosts.api))
            .header(AUTHORIZATION, format!("QQBot {}", expose(&token)));
        let request = match body {
            Some(body) => request.json(body),
            None => request,
        };
        let response = request.send().await.map_err(|_| ErrorCode::BotIo)?;
        let succeeded = response.status().is_success();
        let value = json_response(response).await?;
        // A failure that carries QQ's error code is left for the caller to interpret.
        if !succeeded && refusal(&value).is_none() {
            return Err(ErrorCode::BotIo);
        }
        Ok(value)
    }

    async fn receive(&self, mut socket: Socket) -> Result<(), ErrorCode> {
        let period = await_hello(&mut socket).await?;
        let token = self.access_token().await?;
        let identify = json!({"op":OP_IDENTIFY,"d":{
            "token":format!("QQBot {}", expose(&token)),
            "intents":INTENTS,
            "shard":[0,1],
            "properties":{"$os":std::env::consts::OS,"$browser":"ait","$device":"ait"},
        }});
        send_frame(&mut socket, &identify).await?;
        let mut heartbeat = tokio::time::interval_at(tokio::time::Instant::now() + period, period);
        let mut sequence: Option<i64> = None;
        let mut last_received = Instant::now();
        loop {
            let frame = tokio::select! {
                _ = heartbeat.tick() => {
                    if last_received.elapsed() > period * 2 + Duration::from_secs(10) {
                        return Err(ErrorCode::BotIo);
                    }
                    send_frame(&mut socket, &json!({"op":OP_HEARTBEAT,"d":sequence})).await?;
                    continue;
                }
                frame = next_frame(&mut socket) => frame?,
            };
            last_received = Instant::now();
            let Some(frame) = frame else {
                continue;
            };
            if let Some(next) = frame["s"].as_i64() {
                sequence = Some(next);
            }
            match frame["op"].as_u64() {
                Some(OP_DISPATCH) => {
                    let dispatch = self.dispatch(&frame);
                    keep_alive(&mut socket, &mut heartbeat, sequence, dispatch).await??;
                    last_received = Instant::now();
                }
                Some(OP_HEARTBEAT) => {
                    send_frame(&mut socket, &json!({"op":OP_HEARTBEAT,"d":sequence})).await?;
                }
                Some(OP_RECONNECT | OP_INVALID_SESSION) => return Err(ErrorCode::BotIo),
                _ => {}
            }
        }
    }

    async fn dispatch(&self, frame: &Value) -> Result<(), ErrorCode> {
        self.dispatch_with(frame, |url, limit| async move {
            media::fetch_public(&url, limit).await
        })
        .await
    }

    /// Handle one event, downloading its pictures with `fetch` once it is to be admitted.
    async fn dispatch_with<F, Fut>(&self, frame: &Value, fetch: F) -> Result<(), ErrorCode>
    where
        F: Fn(String, usize) -> Fut,
        Fut: Future<Output = Result<Vec<u8>, ErrorCode>>,
    {
        let event = frame["t"].as_str().unwrap_or_default();
        if event == "READY" {
            self.bots
                .channel_status(
                    self.channel.id,
                    json!({"state":"connected","accountId":self.app_id}),
                )
                .await;
            return Ok(());
        }
        let Some(mut incoming) = inbound(self.channel, event, &frame["d"])? else {
            return Ok(());
        };
        if !self.attach(&mut incoming, &frame["d"], fetch).await {
            return Ok(());
        }
        self.admit(incoming).await
    }

    /// Download the message's pictures into `incoming`, noting in its text how many are missing.
    /// Returns `false` when the message is already admitted, so nothing is left to do for it.
    async fn attach<F, Fut>(&self, incoming: &mut Incoming, data: &Value, fetch: F) -> bool
    where
        F: Fn(String, usize) -> Fut,
        Fut: Future<Output = Result<Vec<u8>, ErrorCode>>,
    {
        let total = image_urls(data).count();
        if total == 0 {
            return true;
        }
        let downloads = match self.bots.reception(incoming).await {
            Reception::Duplicate => return false,
            Reception::Refused => vec![Err(ErrorCode::ResourceExhausted); total],
            Reception::Fetch => media::download_each(image_urls(data), fetch).await,
        };
        let (images, missing) =
            media::receive_images(self.image_directory.as_deref(), downloads).await;
        if missing > 0 {
            tracing::warn!(channel = %self.channel.id, message = incoming.message_id, missing, "QQ pictures were left out");
        }
        incoming.images = images;
        incoming.text = noted_text(&incoming.text, missing);
        true
    }

    async fn admit(&self, incoming: Incoming) -> Result<(), ErrorCode> {
        if admit_waiting(self.bots, incoming.clone()).await? == Disposition::Busy
            && let Err(error) = self.notice(&incoming, BUSY_NOTICE).await
        {
            tracing::warn!(channel = %self.channel.id, ?error, "QQ busy notice failed");
        }
        Ok(())
    }

    async fn notice(&self, incoming: &Incoming, text: &str) -> Result<(), ErrorCode> {
        let path = message_path(&incoming.peer)?;
        let passive = incoming.reply_to.as_deref().map(|id| (id, 1));
        self.post_text(&path, text, passive).await
    }

    async fn reply(&self, turn: Turn, conversation: Conversation) -> Result<(), ErrorCode> {
        let parts = media::reply_parts(&turn);
        if parts.is_empty() {
            return Err(ErrorCode::BotIo);
        }
        let path = message_path(&conversation.peer)?;
        let mut index = 0;
        for part in parts {
            match part {
                media::ReplyPart::Text(text) => {
                    for chunk in chunks(&text, MAX_CHUNK_UTF16) {
                        let passive = passive_reply(turn.reply_to.as_deref(), index);
                        self.post_text(&path, chunk, passive).await?;
                        index += 1;
                    }
                }
                media::ReplyPart::Image { source, .. } => {
                    let passive = passive_reply(turn.reply_to.as_deref(), index);
                    self.post_image(&path, &source, passive).await?;
                    index += 1;
                }
            }
        }
        Ok(())
    }

    async fn post_image(
        &self,
        path: &str,
        source: &str,
        passive: Option<(&str, usize)>,
    ) -> Result<(), ErrorCode> {
        let Some((message, sequence)) = passive else {
            tracing::warn!("QQ reply has no inbound message anchor");
            return Err(ErrorCode::BotIo);
        };
        let upload_path = path
            .strip_suffix("/messages")
            .map(|prefix| format!("{prefix}/files"))
            .ok_or(ErrorCode::BotIo)?;
        let body = if media::is_remote_source(source) {
            json!({"file_type":1,"url":source,"srv_send_msg":false})
        } else {
            let image = media::load_image(self.image_directory.as_deref(), source).await?;
            json!({
                "file_type":1,
                "file_data":STANDARD.encode(image.bytes),
                "srv_send_msg":false,
            })
        };
        let uploaded = self
            .call(reqwest::Method::POST, &upload_path, Some(&body))
            .await?;
        let file_info = uploaded["file_info"]
            .as_str()
            .filter(|value| !value.is_empty())
            .ok_or(ErrorCode::BotIo)?;
        let response = self
            .call(
                reqwest::Method::POST,
                path,
                Some(&json!({
                    "content":" ",
                    "msg_type":7,
                    "media":{"file_info":file_info},
                    "msg_id":message,
                    "msg_seq":sequence,
                })),
            )
            .await?;
        match refusal(&response) {
            None => Ok(()),
            Some(code) if REPLY_WINDOW_CLOSED.contains(&code) => {
                tracing::warn!(code, "QQ passive media reply window is closed");
                Err(ErrorCode::BotIo)
            }
            Some(code) => {
                tracing::warn!(code, "QQ passive media reply was refused");
                Err(ErrorCode::BotIo)
            }
        }
    }

    /// Send text as a passive reply anchored to the inbound QQ message.
    async fn post_text(
        &self,
        path: &str,
        text: &str,
        passive: Option<(&str, usize)>,
    ) -> Result<(), ErrorCode> {
        let Some((message, sequence)) = passive else {
            // QQ no longer accepts proactive pushes for these channels. A response without the
            // inbound message anchor cannot be delivered safely, so do not issue a second request.
            tracing::warn!("QQ reply has no inbound message anchor");
            return Err(ErrorCode::BotIo);
        };
        let body = json!({
            "content": text,
            "msg_type": 0,
            "msg_id": message,
            "msg_seq": sequence,
        });
        let response = self.call(reqwest::Method::POST, path, Some(&body)).await?;
        match refusal(&response) {
            None => Ok(()),
            Some(code) if REPLY_WINDOW_CLOSED.contains(&code) => {
                tracing::warn!(code, "QQ passive reply window is closed");
                Err(ErrorCode::BotIo)
            }
            Some(code) => {
                tracing::warn!(code, "QQ passive reply was refused");
                Err(ErrorCode::BotIo)
            }
        }
    }
}

fn passive_reply(reply_to: Option<&str>, index: usize) -> Option<(&str, usize)> {
    reply_to
        .filter(|_| index < PASSIVE_REPLIES)
        .map(|id| (id, index + 1))
}

fn refusal(response: &Value) -> Option<i64> {
    ["code", "err_code"]
        .into_iter()
        .find_map(|field| {
            response[field]
                .as_i64()
                .or_else(|| response[field].as_str()?.parse().ok())
        })
        .filter(|code| *code != 0)
}

/// The REST path for a stored conversation peer, refusing anything QQ did not issue.
fn message_path(peer: &str) -> Result<String, ErrorCode> {
    let (kind, id) = peer.split_once(':').ok_or(ErrorCode::BotIo)?;
    if id.is_empty()
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return Err(ErrorCode::BotIo);
    }
    match kind {
        PRIVATE_PEER => Ok(format!("/v2/users/{id}/messages")),
        GROUP_PEER => Ok(format!("/v2/groups/{id}/messages")),
        _ => Err(ErrorCode::BotIo),
    }
}

/// Remove the leading mention QQ may leave at the start of a group message.
fn strip_mention(content: &str) -> &str {
    let content = content.trim();
    if let Some((_, rest)) = content
        .strip_prefix("<@")
        .and_then(|rest| rest.split_once('>'))
    {
        return rest.trim_start();
    }
    if content.starts_with('@') {
        return content
            .split_once(char::is_whitespace)
            .map_or("", |(_, rest)| rest.trim_start());
    }
    content
}

/// The URLs of the pictures attached to a message, in message order; QQ may omit the scheme.
fn image_urls(data: &Value) -> impl Iterator<Item = String> + '_ {
    data["attachments"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|attachment| {
            attachment["content_type"]
                .as_str()
                .is_some_and(|kind| kind.starts_with("image/"))
        })
        .map(|attachment| {
            let url = attachment["url"].as_str().unwrap_or_default();
            if url.starts_with("https://") || url.starts_with("http://") {
                url.to_owned()
            } else {
                format!("https://{}", url.trim_start_matches('/'))
            }
        })
}

/// `text` with the note about `missing` pictures, cutting the text when both exceed the limit.
fn noted_text(text: &str, missing: usize) -> String {
    let noted = media::with_missing_note(text, missing);
    if noted.len() <= MAX_TEXT_BYTES {
        return noted;
    }
    let end = text.floor_char_boundary(text.len() - (noted.len() - MAX_TEXT_BYTES));
    media::with_missing_note(&text[..end], missing)
}

/// Parse supported message events, respecting the channel's group setting.
fn inbound(channel: &Channel, event: &str, data: &Value) -> Result<Option<Incoming>, ErrorCode> {
    let ChannelConfig::Qq { allow_groups, .. } = &channel.config else {
        return Err(ErrorCode::InvalidMessage);
    };
    let content = data["content"].as_str().unwrap_or_default();
    let (peer, sender, text) = match event {
        PRIVATE_MESSAGE => {
            let Some(sender) = data["author"]["user_openid"].as_str() else {
                return Ok(None);
            };
            (format!("{PRIVATE_PEER}:{sender}"), sender, content.trim())
        }
        GROUP_AT_MESSAGE | GROUP_ALL_MESSAGE if *allow_groups => {
            let Some(fields) = group_fields(data) else {
                return Ok(None);
            };
            fields
        }
        _ => return Ok(None),
    };
    let Some(message_id) = data["id"].as_str().filter(|id| !id.is_empty()) else {
        return Ok(None);
    };
    if (text.is_empty() && image_urls(data).next().is_none()) || text.len() > MAX_TEXT_BYTES {
        return Ok(None);
    }
    Ok(Some(Incoming {
        images: Vec::new(),
        channel_id: channel.id,
        peer,
        sender: sender.to_owned(),
        thread: None,
        root: None,
        // QQ's opaque IDs can exceed Ait's correlation-ID limit. Keep existing short keys
        // stable for deduplication across upgrades, and retain the full passive-reply anchor.
        message_id: if model::valid_id(message_id) {
            message_id.to_owned()
        } else {
            format!("qq:{:x}", Sha256::digest(message_id.as_bytes()))
        },
        text: text.to_owned(),
        reply_to: Some(message_id.to_owned()),
        sender_type: None,
        passive: false,
        context: None,
    }))
}

/// Extract the common fields from a QQ group message.
fn group_fields(data: &Value) -> Option<(String, &str, &str)> {
    let group = data["group_openid"].as_str()?;
    // QQ normally sends `member_openid`, but some gateway payloads only retain the
    // legacy `author.id` field. Both identify the member within this group.
    let sender = data["author"]["member_openid"]
        .as_str()
        .or_else(|| data["author"]["id"].as_str())?;
    Some((
        format!("{GROUP_PEER}:{group}"),
        sender,
        strip_mention(data["content"].as_str().unwrap_or_default()),
    ))
}

#[cfg(test)]
mod tests;
