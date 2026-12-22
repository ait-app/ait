mod content;
mod frames;
pub(crate) mod onboarding;

use std::sync::Arc;
use std::time::{Duration, Instant};

use domain::bot::{Channel, ChannelConfig};
use futures_util::{SinkExt, StreamExt};
use model::ErrorCode;
use prost::Message;
use secrecy::SecretString;
use serde_json::{Value, json};
use tokio::sync::Mutex;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_util::sync::CancellationToken;

use super::{
    BUSY_NOTICE, Disposition, Incoming, Socket, admit, chunks, connect_socket, deliver, expose,
    json_response, media, supervise,
};
use crate::service::Bots;
use crate::state::Reception;
use frames::{Fragments, Frame, Header};

const API: &str = "https://open.feishu.cn";
const LARK_API: &str = "https://open.larksuite.com";
/// Codes Feishu answers a topic reply with when it refuses one: the chat does not support
/// topics, or the message replied to is aggregated.
const TOPIC_REFUSED: [i64; 2] = [230_071, 230_072];

/// Region selected by the channel kind and its credential-verification RPC.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Platform {
    /// China-region Feishu application.
    Feishu,
    /// International Lark application.
    Lark,
}

impl Platform {
    fn api(self) -> &'static str {
        match self {
            Self::Feishu => API,
            Self::Lark => LARK_API,
        }
    }
}

struct Token {
    secret: SecretString,
    expires: Instant,
}

struct Connection<'a> {
    channel: &'a Channel,
    client: &'a reqwest::Client,
    app_id: &'a str,
    secret: &'a SecretString,
    token: Mutex<Option<Token>>,
    api: &'a str,
    image_directory: Option<std::path::PathBuf>,
}

pub(super) async fn run(
    bots: &Bots,
    channel: &Channel,
    client: &reqwest::Client,
    secret: &SecretString,
    cancel: &CancellationToken,
) -> Result<(), ErrorCode> {
    let platform = match &channel.config {
        ChannelConfig::Feishu { .. } => Platform::Feishu,
        ChannelConfig::Lark { .. } => Platform::Lark,
        ChannelConfig::Builtin
        | ChannelConfig::Webhook { .. }
        | ChannelConfig::Telegram { .. }
        | ChannelConfig::Weixin { .. }
        | ChannelConfig::Qq { .. }
        | ChannelConfig::PhotonImessage { .. }
        | ChannelConfig::Github { .. } => return Err(ErrorCode::InvalidMessage),
    };
    run_at(
        bots,
        channel,
        (client, secret, platform.api()),
        cancel,
        connect_socket,
    )
    .await
}

async fn run_at<F, Fut>(
    bots: &Bots,
    channel: &Channel,
    transport: (&reqwest::Client, &SecretString, &str),
    cancel: &CancellationToken,
    dial: F,
) -> Result<(), ErrorCode>
where
    F: FnOnce(String) -> Fut,
    Fut: Future<Output = Result<Socket, ErrorCode>>,
{
    let (client, secret, api) = transport;
    let (app_id, account_kind, socket_suffix) = match &channel.config {
        ChannelConfig::Feishu { app_id, .. } => (app_id, "feishu", ".feishu.cn"),
        ChannelConfig::Lark { app_id, .. } => (app_id, "lark", ".larksuite.com"),
        ChannelConfig::Builtin
        | ChannelConfig::Webhook { .. }
        | ChannelConfig::Telegram { .. }
        | ChannelConfig::Weixin { .. }
        | ChannelConfig::Qq { .. }
        | ChannelConfig::PhotonImessage { .. }
        | ChannelConfig::Github { .. } => return Err(ErrorCode::InvalidMessage),
    };
    let connection = Arc::new(Connection {
        channel,
        client,
        app_id,
        secret,
        token: Mutex::new(None),
        api,
        image_directory: bots.image_directory(),
    });
    let bot_info = connection
        .call("GET", "/open-apis/bot/v3/info", None)
        .await?;
    let bot_id = bot_info["bot"]["open_id"]
        .as_str()
        .ok_or(ErrorCode::BotIo)?
        .to_owned();
    bots.account(channel.id, format!("{account_kind}:{app_id}"))
        .await?;
    let endpoint = json_response(
        client
            .post(format!("{api}/callback/ws/endpoint"))
            .json(&json!({"AppID":app_id,"AppSecret":expose(secret)}))
            .send()
            .await
            .map_err(|_| ErrorCode::BotIo)?,
    )
    .await?;
    if endpoint["code"]
        .as_i64()
        .or_else(|| endpoint["Code"].as_i64())
        != Some(0)
    {
        return Err(ErrorCode::BotIo);
    }
    let data = endpoint
        .get("data")
        .or_else(|| endpoint.get("Data"))
        .ok_or(ErrorCode::BotIo)?;
    let endpoint = data["URL"].as_str().ok_or(ErrorCode::BotIo)?;
    let url = url::Url::parse(endpoint).map_err(|_| ErrorCode::BotIo)?;
    if url.scheme() != "wss"
        || url
            .host_str()
            .is_none_or(|host| !host.ends_with(socket_suffix))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(ErrorCode::BotIo);
    }
    let service = url
        .query_pairs()
        .find(|(key, _)| key == "service_id")
        .and_then(|(_, value)| value.parse::<i32>().ok())
        .ok_or(ErrorCode::BotIo)?;
    let ping_interval = data["ClientConfig"]["PingInterval"]
        .as_u64()
        .unwrap_or(120)
        .clamp(10, 300);
    let socket = dial(endpoint.to_owned()).await?;
    bots.channel_status(channel.id, json!({"state":"connected","accountId":app_id}))
        .await;
    let receiving = receive(
        bots,
        &connection,
        socket,
        StreamOptions {
            service,
            ping_interval,
            bot_id: &bot_id,
        },
        cancel,
    );
    let stop = cancel.child_token();
    let sending = Box::pin(deliver(bots, channel.id, &stop, |turn, conversation| {
        let connection = connection.clone();
        let bots = bots.clone();
        async move {
            let group = bots
                .chat_group(channel.id, &conversation.peer)
                .await
                .unwrap_or(false);
            connection.reply(turn, conversation, group).await
        }
    }));
    supervise(cancel, &stop, receiving, sending).await
}

struct StreamOptions<'a> {
    service: i32,
    ping_interval: u64,
    bot_id: &'a str,
}

/// Send the platform's own ping, which is how it knows that this client is alive.
async fn send_ping(socket: &mut Socket, service: i32) -> Result<(), ErrorCode> {
    let frame = Frame {
        service,
        headers: vec![Header {
            key: "type".into(),
            value: "ping".into(),
        }],
        ..Frame::default()
    };
    socket
        .send(WsMessage::Binary(frame.encode_to_vec().into()))
        .await
        .map_err(|_| ErrorCode::BotIo)
}

async fn receive(
    bots: &Bots,
    connection: &Connection<'_>,
    mut socket: Socket,
    options: StreamOptions<'_>,
    cancel: &CancellationToken,
) -> Result<(), ErrorCode> {
    let mut fragments = Fragments::default();
    let mut heartbeat = tokio::time::interval(Duration::from_secs(options.ping_interval));
    let mut last_received = tokio::time::Instant::now();
    loop {
        let message = tokio::select! {
            biased;
            () = cancel.cancelled() => { let _ = socket.close(None).await; return Ok(()); },
            _ = heartbeat.tick() => {
                if last_received.elapsed() > Duration::from_secs(options.ping_interval * 2 + 10) { return Err(ErrorCode::BotIo); }
                send_ping(&mut socket, options.service).await?;
                continue;
            },
            message = socket.next() => message.ok_or(ErrorCode::BotIo)?.map_err(|_| ErrorCode::BotIo)?,
        };
        last_received = tokio::time::Instant::now();
        match message {
            WsMessage::Binary(bytes) => {
                let mut frame = Frame::decode(bytes).map_err(|_| ErrorCode::BotIo)?;
                if frame.method != 1 || frame.header("type") != Some("event") {
                    continue;
                }
                let Some(payload) = fragments.combine(&frame)? else {
                    continue;
                };
                let event: Value =
                    serde_json::from_slice(&payload).map_err(|_| ErrorCode::BotIo)?;
                let handling = connection.handle(bots, &event, options.bot_id);
                tokio::pin!(handling);
                // A lost connection may drop this work: without its acknowledgement the
                // platform delivers the event again.
                let acknowledged = loop {
                    tokio::select! {
                        result = &mut handling => break result?,
                        _ = heartbeat.tick() => send_ping(&mut socket, options.service).await?,
                    }
                };
                // Nothing was read meanwhile, which is not silence from the platform.
                last_received = tokio::time::Instant::now();
                // A non-200 response makes the platform deliver the event again later.
                frame.payload = Some(serde_json::to_vec(&json!({"code":if acknowledged {200} else {500},"headers":null,"data":null})).map_err(|_| ErrorCode::BotIo)?);
                socket
                    .send(WsMessage::Binary(frame.encode_to_vec().into()))
                    .await
                    .map_err(|_| ErrorCode::BotIo)?;
            }
            WsMessage::Ping(bytes) => socket
                .send(WsMessage::Pong(bytes))
                .await
                .map_err(|_| ErrorCode::BotIo)?,
            WsMessage::Close(_) => return Err(ErrorCode::BotIo),
            WsMessage::Text(_) | WsMessage::Pong(_) | WsMessage::Frame(_) => {}
        }
    }
}

/// Parse a message event into its input and the keys of the pictures still to be downloaded.
fn incoming(
    channel: &Channel,
    event: &Value,
    bot_id: &str,
) -> Result<Option<(Incoming, Vec<String>)>, ErrorCode> {
    let (ChannelConfig::Feishu { app_id, .. } | ChannelConfig::Lark { app_id, .. }) =
        &channel.config
    else {
        return Err(ErrorCode::InvalidMessage);
    };
    if event["header"]["event_type"] != "im.message.receive_v1" {
        return Ok(None);
    }
    let sender = &event["event"]["sender"];
    let Some(sender_id) = ["open_id", "app_id", "user_id"]
        .into_iter()
        .find_map(|key| {
            sender["sender_id"][key]
                .as_str()
                .filter(|id| !id.is_empty())
        })
    else {
        return Ok(None);
    };
    if !matches!(sender["sender_type"].as_str(), Some("user" | "bot" | "app"))
        || sender_id == bot_id
        || sender["sender_id"]["app_id"].as_str() == Some(app_id.as_str())
    {
        return Ok(None);
    }
    let message = &event["event"]["message"];
    let group = message["chat_type"] != "p2p";
    // A topic message carries both identities: `thread_id` for the topic and `root_id` for
    // the message the topic hangs on. A quote reply outside a topic carries only `root_id`.
    let topic = message["thread_id"].as_str().filter(|id| !id.is_empty());
    let root = message["root_id"].as_str().filter(|id| !id.is_empty());
    let mentioned = message["mentions"].as_array().is_some_and(|mentions| {
        mentions
            .iter()
            .any(|mention| mention["id"]["open_id"] == bot_id)
    });
    let content: Value = serde_json::from_str(message["content"].as_str().ok_or(ErrorCode::BotIo)?)
        .map_err(|_| ErrorCode::BotIo)?;
    let kind = message["message_type"].as_str().unwrap_or("");
    let image_keys: Vec<String> = content::image_keys(kind, &content)
        .into_iter()
        .map(str::to_owned)
        .collect();
    let text = match content::text(kind, &content) {
        Some(text) => text,
        None if image_keys.is_empty() => return Ok(None),
        None => String::new(),
    };
    let incoming = Incoming {
        images: Vec::new(),
        channel_id: channel.id,
        peer: message["chat_id"]
            .as_str()
            .ok_or(ErrorCode::BotIo)?
            .to_owned(),
        sender: sender_id.to_owned(),
        thread: topic.or(root).map(str::to_owned),
        root: topic.and(root).map(str::to_owned),
        message_id: message["message_id"]
            .as_str()
            .ok_or(ErrorCode::BotIo)?
            .to_owned(),
        text,
        reply_to: message["message_id"].as_str().map(str::to_owned),
        passive: group && !mentioned,
        sender_type: sender["sender_type"].as_str().map(str::to_owned),
        context: None,
    };
    Ok(Some((incoming, image_keys)))
}

/// Whether a platform identifier can be placed in a request path as it is.
fn is_path_key(key: &str) -> bool {
    !key.is_empty()
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

impl Connection<'_> {
    async fn reply(
        &self,
        turn: domain::bot::Turn,
        conversation: domain::bot::Conversation,
        group: bool,
    ) -> Result<(), ErrorCode> {
        let parts = media::reply_parts(&turn);
        if parts.is_empty() {
            return Err(ErrorCode::BotIo);
        }
        // A group answer opens a topic on the message it answers and stays in the topic of a
        // message that already arrived in one; a direct chat keeps quoting.
        let in_thread = group || conversation.thread.is_some();
        let mut index = 0;
        for part in parts {
            match part {
                media::ReplyPart::Text(text) => {
                    for chunk in chunks(&text, 3000) {
                        self.post_text(
                            &conversation.peer,
                            turn.reply_to.as_deref(),
                            in_thread,
                            chunk,
                            &format!("{}-{index}", turn.id),
                        )
                        .await?;
                        index += 1;
                    }
                }
                media::ReplyPart::Image { source, .. } => {
                    let image = media::load_image(self.image_directory.as_deref(), &source).await?;
                    self.post_image(
                        &conversation.peer,
                        turn.reply_to.as_deref(),
                        in_thread,
                        image,
                        &format!("{}-{index}", turn.id),
                    )
                    .await?;
                    index += 1;
                }
            }
        }
        Ok(())
    }

    async fn post_image(
        &self,
        peer: &str,
        reply_to: Option<&str>,
        in_thread: bool,
        image: media::ImageData,
        uuid: &str,
    ) -> Result<(), ErrorCode> {
        if let Some(message) = reply_to
            && !message
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        {
            return Err(ErrorCode::BotIo);
        }
        let token = self.token().await?;
        let part = reqwest::multipart::Part::bytes(image.bytes)
            .file_name(image.file_name)
            .mime_str(image.mime_type)
            .map_err(|_| ErrorCode::BotIo)?;
        let form = reqwest::multipart::Form::new()
            .text("image_type", "message")
            .part("image", part);
        let upload = json_response(
            self.client
                .post(format!("{}/open-apis/im/v1/images", self.api))
                .bearer_auth(expose(&token))
                .multipart(form)
                .send()
                .await
                .map_err(|_| ErrorCode::BotIo)?,
        )
        .await?;
        if upload["code"] != 0 {
            return Err(ErrorCode::BotIo);
        }
        let image_key = upload["data"]["image_key"]
            .as_str()
            .filter(|key| !key.is_empty())
            .ok_or(ErrorCode::BotIo)?;
        let mut body = json!({
            "receive_id":peer,
            "msg_type":"image",
            "content":serde_json::to_string(&json!({"image_key":image_key})).map_err(|_| ErrorCode::BotIo)?,
            "uuid":uuid,
        });
        if let Some(message) = reply_to {
            body.as_object_mut()
                .ok_or(ErrorCode::BotIo)?
                .remove("receive_id");
            self.reply_message(message, body, in_thread).await?;
        } else {
            self.call(
                "POST",
                "/open-apis/im/v1/messages?receive_id_type=chat_id",
                Some(body),
            )
            .await?;
        }
        Ok(())
    }

    /// Send one text message, as a reply to `reply_to` when present; `uuid` deduplicates retries.
    /// `in_thread` asks for a topic reply, which `reply_message` may still answer plainly.
    async fn post_text(
        &self,
        peer: &str,
        reply_to: Option<&str>,
        in_thread: bool,
        text: &str,
        uuid: &str,
    ) -> Result<(), ErrorCode> {
        let content = serde_json::to_string(&json!({"text":text})).map_err(|_| ErrorCode::BotIo)?;
        let body = json!({"receive_id":peer,"msg_type":"text","content":content,"uuid":uuid});
        if let Some(message) = reply_to {
            if !message
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
            {
                return Err(ErrorCode::BotIo);
            }
            let mut body = body;
            body.as_object_mut()
                .ok_or(ErrorCode::BotIo)?
                .remove("receive_id");
            self.reply_message(message, body, in_thread).await?;
        } else {
            self.call(
                "POST",
                "/open-apis/im/v1/messages?receive_id_type=chat_id",
                Some(body),
            )
            .await?;
        }
        Ok(())
    }

    /// Reply to `message`, in a topic when `in_thread`; a chat or message that refuses a
    /// topic reply is answered plainly instead of losing the reply.
    async fn reply_message(
        &self,
        message: &str,
        mut body: Value,
        in_thread: bool,
    ) -> Result<(), ErrorCode> {
        let path = format!("/open-apis/im/v1/messages/{message}/reply");
        if in_thread {
            body["reply_in_thread"] = json!(true);
            let code = self.request("POST", &path, Some(&body)).await?["code"].as_i64();
            if code == Some(0) {
                return Ok(());
            }
            if !code.is_some_and(|code| TOPIC_REFUSED.contains(&code)) {
                return Err(ErrorCode::BotIo);
            }
            tracing::info!(
                channel = %self.channel.id,
                message,
                "Feishu refused a topic reply; replying plainly"
            );
        }
        body["reply_in_thread"] = json!(false);
        if self.request("POST", &path, Some(&body)).await?["code"] != 0 {
            return Err(ErrorCode::BotIo);
        }
        Ok(())
    }

    /// Admit one event and report whether Feishu may consider it delivered.
    /// A full Bot backlog and internal failures leave it unacknowledged for redelivery; a
    /// saturated conversation drops only its own message and tells the sender.
    async fn admit(&self, bots: &Bots, incoming: Incoming) -> bool {
        match admit(bots, incoming.clone()).await {
            Ok(Disposition::Accepted | Disposition::Skip) => true,
            Ok(Disposition::Retry) | Err(_) => false,
            Ok(Disposition::Busy) => {
                let uuid = format!("busy-{}", incoming.message_id);
                let group = bots
                    .chat_group(self.channel.id, &incoming.peer)
                    .await
                    .unwrap_or(false);
                let notice = self.post_text(
                    &incoming.peer,
                    incoming.reply_to.as_deref(),
                    group || incoming.thread.is_some(),
                    BUSY_NOTICE,
                    &uuid,
                );
                if let Err(error) = notice.await {
                    tracing::warn!(channel = %self.channel.id, ?error, "Feishu busy notice failed");
                }
                true
            }
        }
    }

    /// Handle one event and report whether Feishu may consider it delivered.
    async fn handle(&self, bots: &Bots, event: &Value, bot_id: &str) -> Result<bool, ErrorCode> {
        let Some((mut incoming, image_keys)) = incoming(self.channel, event, bot_id)? else {
            return Ok(true);
        };
        let group = event["event"]["message"]["chat_type"] != "p2p";
        if !bots
            .admit_chat(
                self.channel.id,
                incoming.peer.clone(),
                group,
                !incoming.passive,
            )
            .await?
            || !self.attach(bots, &mut incoming, &image_keys).await
        {
            return Ok(true);
        }
        Ok(self.admit(bots, incoming).await)
    }

    /// Download the message's pictures into `incoming`, noting in its text how many are missing.
    /// Returns `false` when the message is already admitted and only needs acknowledging.
    async fn attach(&self, bots: &Bots, incoming: &mut Incoming, image_keys: &[String]) -> bool {
        if image_keys.is_empty() {
            return true;
        }
        let message = incoming.message_id.as_str();
        let downloads = match bots.reception(incoming).await {
            Reception::Duplicate => return false,
            Reception::Refused => vec![Err(ErrorCode::ResourceExhausted); image_keys.len()],
            Reception::Fetch => {
                media::download_each(image_keys, |key, limit| self.download(message, key, limit))
                    .await
            }
        };
        let (images, missing) =
            media::receive_images(self.image_directory.as_deref(), downloads).await;
        if missing > 0 {
            tracing::warn!(channel = %self.channel.id, message, missing, "Feishu pictures were left out");
        }
        incoming.images = images;
        incoming.text = media::with_missing_note(&incoming.text, missing);
        true
    }

    /// Fetch one picture of a message; the platform requires the two identifiers to match.
    async fn download(
        &self,
        message: &str,
        image_key: &str,
        limit: usize,
    ) -> Result<Vec<u8>, ErrorCode> {
        if !is_path_key(message) || !is_path_key(image_key) {
            return Err(ErrorCode::BotIo);
        }
        let token = self.token().await?;
        let response = self
            .client
            .get(format!(
                "{}/open-apis/im/v1/messages/{message}/resources/{image_key}?type=image",
                self.api
            ))
            .bearer_auth(expose(&token))
            .send()
            .await
            .map_err(|_| ErrorCode::BotIo)?;
        if !response.status().is_success() {
            return Err(ErrorCode::BotIo);
        }
        media::bounded_bytes(response, limit).await
    }

    async fn token(&self) -> Result<SecretString, ErrorCode> {
        let mut cached = self.token.lock().await;
        if let Some(token) = &*cached
            && token.expires > Instant::now()
        {
            return Ok(token.secret.clone());
        }
        let value = json_response(
            self.client
                .post(format!(
                    "{}/open-apis/auth/v3/tenant_access_token/internal",
                    self.api
                ))
                .json(&json!({"app_id":self.app_id,"app_secret":expose(self.secret)}))
                .send()
                .await
                .map_err(|_| ErrorCode::BotIo)?,
        )
        .await?;
        if value["code"] != 0 {
            return Err(ErrorCode::BotIo);
        }
        let secret = SecretString::from(
            value["tenant_access_token"]
                .as_str()
                .ok_or(ErrorCode::BotIo)?
                .to_owned(),
        );
        let seconds = value["expire"]
            .as_u64()
            .ok_or(ErrorCode::BotIo)?
            .saturating_sub(60)
            .min(7200);
        *cached = Some(Token {
            secret: secret.clone(),
            expires: Instant::now() + Duration::from_secs(seconds),
        });
        Ok(secret)
    }
    async fn call(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, ErrorCode> {
        let value = self.request(method, path, body.as_ref()).await?;
        if value["code"] != 0 {
            return Err(ErrorCode::BotIo);
        }
        Ok(value)
    }

    /// Send one API request and return its JSON body, whatever code the platform answers with.
    async fn request(
        &self,
        method: &str,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Value, ErrorCode> {
        let token = self.token().await?;
        let request = self
            .client
            .request(
                if method == "POST" {
                    reqwest::Method::POST
                } else {
                    reqwest::Method::GET
                },
                format!("{}{path}", self.api),
            )
            .bearer_auth(expose(&token));
        let request = if let Some(body) = body {
            request.json(body)
        } else {
            request
        };
        json_response(request.send().await.map_err(|_| ErrorCode::BotIo)?).await
    }
}

#[cfg(test)]
mod tests;
