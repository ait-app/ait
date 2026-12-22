//! Workspace-owned Bots, exclusive channels and durable conversation receipts.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use self::notification::Wake;
use self::permissions::{BotPermissions, ChannelAccess};

use crate::{BotId, BotTurnId, ChannelId, ConversationId};

pub mod follow;
pub mod notification;
pub mod permissions;
pub mod review_status;
pub mod ticket;

/// Reserved label carrying the Bot scope of an Agent or schedule.
pub const BOT_SCOPE_LABEL: &str = "ait.bot.scope";

/// Reserved label carrying the Bot conversation that started an Agent; notifications about the
/// Agent wake the Bot in that conversation.
pub const BOT_CONVERSATION_LABEL: &str = "ait.bot.conversation";

/// Reserved label carrying the Bot ticket an Agent works on; notifications about the Agent and
/// its worker reports attach to that ticket.
pub const BOT_TICKET_LABEL: &str = "ait.bot.ticket";

/// Label namespace no MCP caller or guest may write; `BOT_SCOPE_LABEL` lives in it.
pub const BOT_LABEL_PREFIX: &str = "ait.bot.";

/// Most worktree Workspaces one Bot may record as its own.
pub const BOT_WORKSPACES: usize = 64;

/// Native execution selection; credentials remain provider-owned.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecutionConfig {
    /// Registered provider identity.
    pub provider: String,
    /// Optional native model selection.
    pub model: Option<String>,
    /// Optional native permission mode.
    pub mode_id: Option<String>,
    /// Optional reasoning selection.
    pub thinking: Option<String>,
}

/// Why a Workspace Bot stopped admitting work while keeping its configuration.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PauseReason {
    /// The user paused the Bot explicitly.
    User,
    /// The Workspace directory disappeared; the user must resume explicitly.
    DirectoryMissing,
}

/// Lifecycle of a Workspace's single Bot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum BotState {
    /// Admits input and runs turns.
    Active,
    /// Keeps configuration and history but admits no input.
    Paused {
        /// Cause of the pause.
        reason: PauseReason,
    },
    /// Permanently replaced or removed; history is kept for audit only.
    Retired {
        /// UTC retirement timestamp.
        at: String,
    },
}

/// Which Workspace notifications wake a Bot; the others only enter its notification log.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WakeScope {
    /// Only notifications about work started inside this Bot's scope.
    #[default]
    Own,
    /// Every notification of the Bot's Workspace.
    All,
}

impl WakeScope {
    /// Whether this is the default scope, which stored records omit.
    #[must_use]
    pub fn is_own(&self) -> bool {
        *self == Self::Own
    }
}

/// A Workspace's Bot configuration, independent of any transport or native session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Bot {
    /// Internal storage and generation key; clients address the Bot by Workspace.
    pub id: BotId,
    /// Owning workspace, which must be active for execution.
    pub workspace_id: String,
    /// Provider selection for new conversations.
    pub execution: ExecutionConfig,
    /// Built-in Ait channel allocated atomically with the Bot.
    pub builtin_channel_id: ChannelId,
    /// Lifecycle state; at most one non-retired Bot exists per Workspace.
    pub state: BotState,
    /// UTC creation timestamp.
    pub created_at: String,
    /// User-configured MCP tool groups and per-provider mode cap.
    #[serde(default = "BotPermissions::legacy")]
    pub permissions: BotPermissions,
    /// Unarchived worktree Workspaces this Bot created; Agents working there stay in its scope.
    #[serde(default)]
    pub workspaces: BTreeSet<String>,
    /// Notifications that wake this Bot; omitted when `own` so older daemons still load it.
    #[serde(default, skip_serializing_if = "WakeScope::is_own")]
    pub wake_scope: WakeScope,
}

/// Transport-specific configuration; secret values are never part of this record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ChannelConfig {
    /// Ait's authenticated Bot tab.
    Builtin,
    /// An HTTP endpoint the Ait center hosts for this channel; the center relays each call
    /// over its Hub session. The secret stays with the center.
    Webhook {
        /// The center's endpoint identity.
        endpoint_id: String,
        /// Public URL callers post to.
        url: String,
    },
    /// Telegram Bot API long polling.
    Telegram {
        /// Runtime environment reference, for example `env:AIT_SERVER_CREDENTIAL_TELEGRAM`.
        token_ref: String,
        /// Legacy compatibility field; ignored when admitting messages.
        #[serde(default)]
        allowed_senders: Vec<String>,
        /// Whether mentioned group messages are accepted.
        #[serde(default)]
        allow_groups: bool,
    },
    /// Feishu self-built application's persistent WebSocket connection.
    Feishu {
        /// Public application identity.
        app_id: String,
        /// Runtime environment reference to the application secret.
        secret_ref: String,
        /// Legacy compatibility field; ignored when admitting messages.
        #[serde(default)]
        allowed_senders: Vec<String>,
        /// Legacy compatibility field; reception is configured per external chat.
        #[serde(default)]
        allow_groups: bool,
    },
    /// Lark international self-built application's persistent WebSocket connection.
    Lark {
        /// Public application identity in Lark's international region.
        app_id: String,
        /// Runtime reference to the application secret.
        secret_ref: String,
        /// Legacy compatibility field; ignored when admitting messages.
        #[serde(default)]
        allowed_senders: Vec<String>,
        /// Legacy compatibility field; reception is configured per external chat.
        #[serde(default)]
        allow_groups: bool,
    },
    /// `iLink` bot long polling, for private chats only.
    Weixin {
        /// Bot identity issued by the QR login.
        account_id: String,
        /// API root issued by the QR login.
        base_url: String,
        /// Runtime reference to the bot token.
        token_ref: String,
        /// Legacy compatibility field; ignored when admitting messages.
        #[serde(default)]
        allowed_senders: Vec<String>,
    },
    /// QQ official bot gateway connection.
    Qq {
        /// Public bot application identity.
        app_id: String,
        /// Runtime reference to the application secret.
        secret_ref: String,
        /// Legacy compatibility field; ignored when admitting messages.
        #[serde(default)]
        allowed_senders: Vec<String>,
        /// Whether group messages are accepted.
        #[serde(default)]
        allow_groups: bool,
    },
    /// iMessage direct messages through a Photon Beta project's event stream.
    PhotonImessage {
        /// Photon project whose events this channel receives.
        project_id: String,
        /// Runtime reference to the project API key.
        key_ref: String,
        /// Legacy compatibility field; ignored when admitting messages.
        #[serde(default)]
        allowed_senders: Vec<String>,
    },
    /// GitHub App installation receiving review requests for explicitly bound repositories.
    Github {
        /// GitHub App Client ID or legacy numeric App ID used as the JWT issuer.
        app_id: String,
        /// A Host-stored or environment reference to the App's RSA private key.
        private_key_ref: String,
        /// Runtime environment reference to the webhook HMAC secret.
        webhook_secret_ref: String,
        /// Numeric GitHub App installation identity.
        installation_id: String,
        /// GitHub App slug used by `@mention review` commands.
        mention: String,
        /// Explicit repository-to-project bindings admitted by this Channel.
        repositories: Vec<GithubRepositoryBinding>,
        /// Language of the review status comment.
        #[serde(default, skip_serializing_if = "StatusLanguage::is_english")]
        status_language: StatusLanguage,
    },
}

/// Language of a GitHub review channel's status comment.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum StatusLanguage {
    /// English, the default.
    #[default]
    En,
    /// Simplified Chinese.
    ZhCn,
}

impl StatusLanguage {
    /// Whether this is the default language, which stored configurations leave out.
    #[must_use]
    pub const fn is_english(&self) -> bool {
        matches!(self, Self::En)
    }
}

/// One repository admitted by a GitHub review Channel.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GithubRepositoryBinding {
    /// Canonical case-insensitive `owner/name` identity.
    pub full_name: String,
    /// Ait project providing the source checkout for temporary PR worktrees.
    pub project_id: String,
    /// GitHub logins allowed to request reviews; stored names are compared case-insensitively.
    pub allowed_senders: Vec<String>,
}

/// An account instance owned exclusively by one Bot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Channel {
    /// Stable channel identity.
    pub id: ChannelId,
    /// Exclusive owner.
    pub bot_id: BotId,
    /// Transport configuration.
    pub config: ChannelConfig,
    /// Whether receiving is enabled.
    pub enabled: bool,
    /// Durable stream position: Telegram's next update offset, or Photon's last handled sequence.
    pub cursor: Option<i64>,
    /// Opaque position in a channel's update stream, advanced after input is queued.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sync_token: Option<String>,
    /// Deleted channels retain their routing identity for historical receipts.
    #[serde(default)]
    pub deleted: bool,
    /// How much of the Bot's permissions this Channel's turns may use; absent reads as `Same`.
    #[serde(default, skip_serializing_if = "ChannelAccess::is_same")]
    pub access: ChannelAccess,
}

/// Scope verified by Provider before every private execution operation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentOwner {
    /// Owning Bot.
    pub bot_id: BotId,
    /// Conversation isolated from other peers and channels.
    pub conversation_id: ConversationId,
    /// Workspace placement.
    pub workspace_id: String,
}

/// Durable routing and hidden Agent identity.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Conversation {
    /// Public Bot conversation identity.
    pub id: ConversationId,
    /// Owner.
    pub bot_id: BotId,
    /// Receiving and replying channel.
    pub channel_id: ChannelId,
    /// External chat or built-in owner route.
    pub peer: String,
    /// Sender scope; group participants do not share native history by default.
    pub sender: String,
    /// Optional platform thread identity.
    pub thread: Option<String>,
    /// Hidden Agent identity, published to clients for read-only inspection and rotated when
    /// resetting the conversation.
    pub session_id: String,
    /// Conversation generation, incremented by an explicit reset.
    pub generation: u64,
    /// Native configuration fixed for this generation.
    pub execution: ExecutionConfig,
    /// Per-conversation execution placement; absent conversations execute in the Bot Workspace.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution_workspace_id: Option<String>,
    /// Next ordered input sequence; gaps after failed persistence are permitted.
    pub next_sequence: u64,
    /// Unused: earlier builds recorded the digest of the instructions last prefixed to an input.
    /// Instructions delivered as a turn prefix now ride on every input, so nothing reads or
    /// writes this; it remains so conversations stored by those builds still load.
    #[serde(default)]
    pub instructions_digest: Option<String>,
}

/// Durable source metadata needed to prepare and deliver a platform-specific turn.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum TurnContext {
    /// A frozen GitHub pull-request review invocation.
    GithubReview(Box<GithubReviewContext>),
}

/// How a GitHub review was requested.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GithubReviewTrigger {
    /// A permitted user wrote `@app review` in the PR conversation.
    Mention,
    /// The App's bot account was requested as a PR reviewer.
    ReviewerAssignment,
    /// The App's bot account was assigned to the pull request issue.
    AssigneeAssignment,
}

/// Frozen GitHub pull-request facts and temporary Workspace identity for one review run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GithubReviewContext {
    /// Canonical `owner/name` repository identity.
    pub repository: String,
    /// Bound Ait project supplying the source checkout.
    pub project_id: String,
    /// Positive pull-request number.
    pub pull_number: u64,
    /// Pull-request title observed at admission.
    pub title: String,
    /// Canonical public pull-request URL.
    pub url: String,
    /// Frozen base branch name.
    pub base_ref: String,
    /// Frozen head branch name.
    pub head_ref: String,
    /// Frozen base commit object name.
    pub base_sha: String,
    /// Frozen head commit object name.
    pub head_sha: String,
    /// Invocation source.
    pub trigger: GithubReviewTrigger,
    /// Authorized GitHub login responsible for the request.
    pub trigger_user: String,
    /// Triggering issue-comment identity, when invoked by mention.
    pub trigger_comment_id: Option<String>,
    /// Preallocated temporary Workspace identity, making preparation restart-idempotent.
    pub workspace_id: String,
    /// Webhook delivery identities accepted for this attempt, including duplicate requests.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub delivery_ids: Vec<String>,
    /// Review language selected when execution began.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review_language: Option<StatusLanguage>,
    /// GitHub had already moved to another head before any review was published.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub publication_skipped: bool,
}

/// Durable execution state; uncertain work is never replayed automatically.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnStatus {
    /// Input committed and waiting for its conversation's previous turn.
    Queued,
    /// Native admission may have started.
    Sending,
    /// Native turn acknowledged and executing.
    Running,
    /// Waiting for an explicit local permission decision.
    NeedsApproval,
    /// Final answer committed.
    Completed,
    /// Execution failed definitively.
    Failed,
    /// Execution or delivery outcome needs explicit reconciliation.
    Uncertain,
    /// Cancellation acknowledged.
    Cancelled,
}

/// External reply receipt, independent of execution completion.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeliveryStatus {
    /// Reply remains available for transmission.
    Pending,
    /// Sending began; restart must not blindly repeat it.
    Sending,
    /// Platform acknowledged the reply, or the built-in client can read it.
    Delivered,
    /// Platform acknowledgement was lost or ambiguous.
    Uncertain,
}

/// Lifecycle of one user-visible assistant message produced during a Bot turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnMessageStatus {
    /// The Provider is still extending this message.
    Streaming,
    /// The Provider completed this message.
    Completed,
}

/// One user-visible assistant message produced during a Bot turn.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TurnMessage {
    /// Stable Provider message identity, or a deterministic timeline fallback.
    pub id: String,
    /// Current complete text for this message.
    pub text: String,
    /// Whether the message can still receive streamed text.
    pub status: TurnMessageStatus,
}

/// A picture attached to a Bot input, stored as a file in the Host's provider image directory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TurnImage {
    /// Absolute path of the stored file, named by the SHA-256 of its bytes.
    pub path: String,
    /// Media type decided from the file's leading bytes.
    pub mime_type: String,
}

/// Durable, idempotent user input and its final reply.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Turn {
    /// Receipt identity returned before native execution.
    pub id: BotTurnId,
    /// Isolated conversation.
    pub conversation_id: ConversationId,
    /// Stable input key, scoped to this channel.
    pub message_id: String,
    /// Monotonic order within the conversation.
    pub sequence: u64,
    /// Conversation generation owning this input.
    pub generation: u64,
    /// Original input text; may be empty when the input has pictures.
    pub text: String,
    /// Pictures sent with the input, in the sender's order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<TurnImage>,
    /// Durable Bot-wide admission order; absent on legacy receipts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bot_sequence: Option<u64>,
    /// Platform sender category, independent of the sender's opaque identity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sender_type: Option<String>,
    /// Unmentioned group input that may finish silently.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub passive: bool,
    /// Original platform message identity used as the reply target.
    pub reply_to: Option<String>,
    /// Platform-specific durable routing and execution context.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<TurnContext>,
    /// Committed final assistant answer.
    ///
    /// This legacy projection contains the latest assistant message. New clients should use
    /// [`Turn::messages`] so distinct assistant messages remain distinct.
    pub reply: Option<String>,
    /// User-visible assistant messages in Provider order.
    #[serde(default)]
    pub messages: Vec<TurnMessage>,
    /// Pending native permission requests, visible only through the owning Bot interface.
    #[serde(default)]
    pub pending_permissions: Vec<serde_json::Value>,
    /// Execution outcome.
    pub status: TurnStatus,
    /// Transport delivery outcome.
    pub delivery: DeliveryStatus,
    /// Safe diagnostic, without raw transport/provider errors.
    pub error: Option<String>,
    /// UTC admission timestamp.
    pub created_at: String,
    /// Notifications that caused this turn; absent for user input.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wake: Option<Wake>,
    /// Whether the Bot decided this wake-up needs no message, so nothing was delivered.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub silent: bool,
    /// Newest notification log sequence when the turn started executing; absent while the
    /// Bot's log is empty.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notification_cursor: Option<u64>,
}

/// Reception policy for one external chat owned by a Channel's Bot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BotChat {
    /// Account transport, whose Bot owns this policy.
    pub channel_id: ChannelId,
    /// Platform chat identity, independent of participants and threads.
    pub peer: String,
    /// Whether this is a group rather than a direct conversation.
    pub group: bool,
    /// Whether new messages enter the Bot.
    pub enabled: bool,
    /// Accept unmentioned group messages when platform permissions allow it.
    pub listen_all_messages: bool,
}

/// Atomically persisted configuration catalog; histories live in separate files.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Catalog {
    /// Shared execution route of each Bot; absent on older catalogs.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub contexts: std::collections::BTreeMap<BotId, ConversationId>,
    /// Per-platform-chat reception policies, independent of sender and thread routes.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub chats: Vec<BotChat>,
    /// Workspace-owned Bots.
    pub bots: Vec<Bot>,
    /// Exclusive channel instances.
    pub channels: Vec<Channel>,
}

#[cfg(test)]
mod tests;
