use domain::bot::permissions::{BotPermissions, ChannelAccess};
use domain::bot::ticket::TicketStatus;
use domain::bot::{
    ChannelConfig, ExecutionConfig, GithubRepositoryBinding, StatusLanguage, TurnImage, WakeScope,
};
use domain::{BotTurnId, ChannelId, ConversationId, TicketId};
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Empty {}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Setup {
    pub(crate) workspace_id: String,
    pub(crate) execution: ExecutionConfig,
    #[serde(default)]
    pub(crate) clear_memory: bool,
    #[serde(default)]
    pub(crate) permissions: Option<BotPermissions>,
    #[serde(default)]
    pub(crate) wake_scope: Option<WakeScope>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct WorkspaceRequest {
    pub(crate) workspace_id: String,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Update {
    pub(crate) workspace_id: String,
    /// Unchanged when absent.
    #[serde(default)]
    pub(crate) execution: Option<ExecutionConfig>,
    /// Unchanged when absent.
    #[serde(default)]
    pub(crate) wake_scope: Option<WakeScope>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PermissionsUpdate {
    pub(crate) workspace_id: String,
    pub(crate) permissions: BotPermissions,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ChannelCreate {
    pub(crate) workspace_id: String,
    pub(crate) channel_id: ChannelId,
    pub(crate) config: ChannelConfig,
    #[serde(default)]
    pub(crate) enabled: bool,
    /// Access for a new external Channel; absent starts a chat Channel read-only (ADR-1076).
    #[serde(default)]
    pub(crate) access: Option<ChannelAccess>,
}
/// Configure a GitHub App. The PEM is request-only and deliberately excluded from Debug.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GithubConfigure {
    pub(crate) workspace_id: String,
    pub(crate) channel_id: ChannelId,
    pub(crate) client_id: String,
    pub(crate) private_key: Option<String>,
    pub(crate) mention: Option<String>,
    pub(crate) repositories: Vec<GithubRepositoryBinding>,
    #[serde(default)]
    pub(crate) status_language: StatusLanguage,
    pub(crate) editing: bool,
    pub(crate) enabled: bool,
}

/// A webhook channel the center hosts for the Workspace's Bot.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct WebhookCreate {
    pub(crate) workspace_id: String,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ChannelRequest {
    pub(crate) workspace_id: String,
    pub(crate) channel_id: ChannelId,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ChannelUpdate {
    pub(crate) workspace_id: String,
    pub(crate) channel_id: ChannelId,
    pub(crate) enabled: bool,
    pub(crate) config: Option<ChannelConfig>,
    /// New access; absent keeps the Channel's current one.
    #[serde(default)]
    pub(crate) access: Option<ChannelAccess>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ScanStart {
    pub(crate) workspace_id: String,
    #[serde(default)]
    pub(crate) allow_groups: bool,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ScanRequest {
    pub(crate) workspace_id: String,
    pub(crate) scan_id: Uuid,
}
/// Feishu or Lark credentials; deliberately not `Debug` because it holds a secret.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FeishuConnect {
    pub(crate) workspace_id: String,
    pub(crate) channel_id: ChannelId,
    pub(crate) app_id: String,
    pub(crate) app_secret: String,
    #[serde(default)]
    pub(crate) allowed_senders: Vec<String>,
    #[serde(default)]
    pub(crate) allow_groups: bool,
}
/// Manually entered QQ credentials; deliberately not `Debug` because it holds a secret.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct QqConnect {
    pub(crate) workspace_id: String,
    pub(crate) channel_id: ChannelId,
    pub(crate) app_id: String,
    pub(crate) app_secret: String,
    #[serde(default)]
    pub(crate) allow_groups: bool,
}
/// A pasted bot token; deliberately not `Debug` because it holds a secret.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TelegramPairStart {
    pub(crate) workspace_id: String,
    pub(crate) token: String,
    #[serde(default)]
    pub(crate) allow_groups: bool,
}
/// Pasted Photon credentials; deliberately not `Debug` because it holds a secret.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ImessagePairStart {
    pub(crate) workspace_id: String,
    pub(crate) project_id: String,
    pub(crate) api_key: String,
    pub(crate) handle: String,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PairRequest {
    pub(crate) workspace_id: String,
    pub(crate) pairing_id: Uuid,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ConversationRequest {
    pub(crate) workspace_id: String,
    pub(crate) conversation_id: ConversationId,
}
/// A built-in message as the worker admits it: the service has already replaced the request's
/// inline pictures by their stored records.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Send {
    pub(crate) workspace_id: String,
    pub(crate) conversation_id: ConversationId,
    pub(crate) message_id: String,
    pub(crate) text: String,
    #[serde(default)]
    pub(crate) images: Vec<TurnImage>,
}
/// One picture of `bot.message.send.request` in the client's wire form, the same as a picture
/// of an Agent prompt. It is deliberately not `Debug`: `data` is megabytes of base64.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InlineImage {
    /// Standard base64 of the picture's bytes.
    pub(crate) data: String,
    /// Declared media type; the Host decides the real one from the bytes.
    #[serde(rename = "mimeType")]
    pub(crate) _mime_type: String,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct History {
    pub(crate) workspace_id: String,
    pub(crate) conversation_id: ConversationId,
    #[serde(default)]
    pub(crate) after_sequence: u64,
    pub(crate) limit: Option<usize>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TurnRequest {
    pub(crate) workspace_id: String,
    pub(crate) turn_id: BotTurnId,
}
/// Input the Ait center posts into a Webhook channel; `thread` is the center's conversation.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct WebhookSend {
    pub(crate) workspace_id: String,
    pub(crate) channel_id: ChannelId,
    pub(crate) peer: String,
    pub(crate) sender: String,
    pub(crate) thread: String,
    pub(crate) message_id: String,
    pub(crate) text: String,
}
/// One raw GitHub delivery relayed by the center after its first signature check.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GithubWebhook {
    pub(crate) workspace_id: String,
    pub(crate) channel_id: ChannelId,
    pub(crate) event: String,
    pub(crate) delivery: String,
    pub(crate) signature: String,
    pub(crate) body_base64: String,
}
/// What the center reports after posting a Webhook turn's reply.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum WebhookDelivery {
    Delivered,
    Uncertain,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct WebhookAck {
    pub(crate) workspace_id: String,
    pub(crate) turn_id: BotTurnId,
    pub(crate) status: WebhookDelivery,
}
/// A page of the Workspace Bot's notification log.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct NotificationsList {
    pub(crate) workspace_id: String,
    /// Only entries this conversation has not had in front of it in a completed turn.
    #[serde(default)]
    pub(crate) unseen_by: Option<ConversationId>,
    pub(crate) limit: Option<usize>,
}
/// A page of the Workspace Bot's tickets.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TicketList {
    pub(crate) workspace_id: String,
    /// Also list closed tickets, after the open ones.
    #[serde(default)]
    pub(crate) include_closed: bool,
    pub(crate) limit: Option<usize>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TicketRequest {
    pub(crate) workspace_id: String,
    pub(crate) ticket_id: TicketId,
}
/// The user closes, cancels or reopens a ticket; titles and notes are the Bot's.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TicketUserUpdate {
    pub(crate) workspace_id: String,
    pub(crate) ticket_id: TicketId,
    pub(crate) status: TicketStatus,
    #[serde(default)]
    pub(crate) outcome: Option<String>,
}
/// The owner answers the question of the blocked worker a ticket waits on (ADR-287).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TicketAnswer {
    pub(crate) workspace_id: String,
    pub(crate) ticket_id: TicketId,
    /// The blocked worker whose question this answers, as the client showed it.
    pub(crate) agent_id: String,
    pub(crate) answer: String,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MemoryUpdate {
    pub(crate) workspace_id: String,
    pub(crate) text: String,
    pub(crate) expected: String,
}

pub(crate) fn decode<T: serde::de::DeserializeOwned>(value: Value) -> Result<T, model::ErrorCode> {
    serde_json::from_value(value).map_err(|_| model::ErrorCode::InvalidMessage)
}

/// Owner-controlled reception settings for one platform chat.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ChatUpdate {
    pub(crate) workspace_id: String,
    pub(crate) channel_id: ChannelId,
    pub(crate) peer: String,
    pub(crate) enabled: bool,
    pub(crate) listen_all_messages: bool,
}
