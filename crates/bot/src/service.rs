//! Bounded, connection-independent Bot runtime and daemon lifecycle.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock, Weak};
use std::time::Duration;

use domain::bot::notification::Notification;
use domain::bot::review_status::ReviewStatusKey;
use domain::bot::ticket::{TicketStatus, TicketUpdate};
use domain::bot::{Channel, Conversation, DeliveryStatus, Turn, TurnMessage, TurnStatus};
use domain::{BotTurnId, ChannelId, ConversationId, TicketId};
use model::ErrorCode;
use model::bot::Store;
use model::hub::Center;
use model::methods::{Method, split};
use model::workspace::registry::{ProjectRegistry, WorkspaceRegistry};
use model::workspace::worktrees::WorktreeProvisioning;
use secrecy::SecretString;
use serde_json::{Value, json};
use tokio::sync::{Mutex, OwnedMutexGuard, mpsc, oneshot, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::channels::feishu::onboarding::Onboarding as FeishuOnboarding;
use crate::channels::photon::onboarding::Onboarding as ImessageOnboarding;
use crate::channels::qq::onboarding::Onboarding as QqOnboarding;
use crate::channels::telegram::onboarding::Onboarding as TelegramOnboarding;
use crate::channels::weixin::onboarding::Onboarding as WeixinOnboarding;
use crate::channels::{Incoming, media};
use crate::follow::{FollowTarget, Ports, PullRead, Targets};
use crate::mcp::Scopes;
use crate::ports::{Credentials, Executor};
use crate::protocol::TicketAnswer;
use crate::protocol::{ChannelCreate, InlineImage, decode};
use crate::recall::{Origin, Read, Sight};
use crate::state::{
    GithubSave, Reception, ReviewPreparation, ReviewPublication, State, StoredChannel,
};
use crate::tickets::{AssignTicket, OpenTicket, OpenedTicket, WorkerReport};
use domain::bot::follow::Delivery;
use domain::forge::PullSnapshot;

/// One enabled automation channel whose public endpoint is hosted by the center.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebhookBot {
    /// Workspace the Bot manages.
    pub workspace_id: String,
    /// The center channel.
    pub channel_id: ChannelId,
    /// Workspace title shown to the account owner.
    pub title: String,
    /// `active` or `paused`.
    pub state: &'static str,
    /// `webhook` or `github`.
    pub kind: &'static str,
}

/// Outcome of offering one Workspace notification to the Bots.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Notified {
    /// Durably logged by at least one active Bot.
    Admitted,
    /// Every active Bot concerned had already logged this notification id.
    Duplicate,
    /// No active Bot is concerned; nothing was stored and no Agent or model was touched.
    Ignored,
}

/// Complete host dependencies; no concrete persistence adapter is required by this crate.
pub struct Dependencies {
    /// Local atomic records and workspace-local memory.
    pub store: Arc<dyn Store>,
    /// Authoritative workspace placement and archive state.
    pub workspaces: Arc<dyn WorkspaceRegistry>,
    /// Authoritative owning project state.
    pub projects: Arc<dyn ProjectRegistry>,
    /// Provider-owned execution.
    pub executor: Arc<dyn Executor>,
    /// Host credential resolver and private secret storage.
    pub credentials: Arc<dyn Credentials>,
    /// Daemon-wide scoped MCP credential registry, refreshed on every catalog change.
    pub scopes: Arc<Scopes>,
    /// Provider-owned directory containing rendered image artifacts that Bot may deliver.
    pub image_directory: Option<PathBuf>,
    /// Temporary pull-request worktree provisioning and cleanup.
    pub worktrees: Arc<dyn WorktreeProvisioning>,
}

/// Safe startup or worker-lifecycle failure.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// Stored records violate invariants or cannot be recovered.
    #[error("Bot initialization failed")]
    Initialization,
    /// The independent runtime could not be started or joined.
    #[error("Bot worker failed")]
    Worker,
}

#[derive(Debug)]
struct Worker {
    sender: mpsc::Sender<Command>,
    cancellation: CancellationToken,
    /// Cancelled by [`Bots::shutdown`] once offered notifications are in; until then a stopped
    /// worker still logs notifications, such as the results of runs settled while draining.
    closing: CancellationToken,
    /// Notifications [`Bots::offer`] has yet to hand to the worker.
    offers: TaskTracker,
    closed: watch::Receiver<bool>,
    executor: Arc<dyn Executor>,
    credentials: Arc<dyn Credentials>,
    worktrees: Arc<dyn WorktreeProvisioning>,
    workspaces: Arc<dyn WorkspaceRegistry>,
    scopes: Arc<Scopes>,
    feishu: FeishuOnboarding,
    telegram: TelegramOnboarding,
    weixin: WeixinOnboarding,
    qq: QqOnboarding,
    imessage: ImessageOnboarding,
    /// Enabled center channels of Bots the Ait center may reach.
    webhooks: watch::Sender<Vec<WebhookBot>>,
    /// This Host's serve link, through which webhook endpoints are requested.
    center: OnceLock<Arc<dyn Center>>,
    /// Serializes admission and external provisioning of GitHub Channels.
    github_setup: Mutex<()>,
    /// Serialize the head lookup and admission of deliveries for the same pull request.
    github_admissions: Mutex<BTreeMap<ReviewStatusKey, Weak<Mutex<()>>>>,
    /// Pull request reads and Agent delivery for tickets that follow pull requests.
    follow: OnceLock<Ports>,
    /// Tickets the follower serves; empty while none follows anything.
    follows: watch::Sender<Vec<FollowTarget>>,
    /// Provider-owned image directory used by rich-media channel adapters.
    image_directory: Option<PathBuf>,
}

/// Cloneable application service; conversations outlive UI connections.
#[derive(Debug, Clone)]
pub struct Bots(Arc<Worker>);

enum Operation {
    Rpc(Method, Value),
    /// Whether a client message may be sent to this built-in conversation of a Workspace.
    Sendable(String, ConversationId),
    /// What a Channel should do about the pictures of this message before admitting it.
    Reception(Box<Incoming>),
    Accept(Box<Incoming>),
    Cursor(ChannelId, i64),
    ChannelCursor(ChannelId),
    PhotonProjectClaimed(String),
    ChannelStatus(ChannelId, Value),
    WebhookObserved(ChannelId, String, String),
    Account(ChannelId, String),
    Progress(
        BotTurnId,
        TurnStatus,
        Option<String>,
        Option<Vec<TurnMessage>>,
        Option<String>,
    ),
    Finished(ConversationId),
    Rotate(ConversationId, BotTurnId),
    DeliveryNext(ChannelId),
    Delivery(BotTurnId, DeliveryStatus),
    Retire(Vec<String>),
    RecordWorkspace(String, String),
    ChannelAdmission(String),
    ChatAdmission(ChannelId, String, bool, bool),
    ChatGroup(ChannelId, String),
    AccountAvailable(String),
    CreateStored(StoredChannel, SecretString),
    SaveGithub(Box<GithubSave>),
    SyncToken(ChannelId, String),
    WebhookTurn(String, BotTurnId),
    CreateWebhook(ChannelCreate),
    WebhookChannel(String, ChannelId),
    Notify(Box<Notification>),
    Observe(
        ConversationId,
        String,
        chrono::DateTime<chrono::Utc>,
        std::time::Instant,
    ),
    Ticket(Box<TicketOperation>),
    Read(Box<Read>),
    Sight(String, Origin),
    Follow(Box<FollowOperation>),
    Github(Box<GithubOperation>),
    ReviewPrepared(BotTurnId, Result<String, ()>),
}

/// A step of following pull requests (ADR-287).
enum FollowOperation {
    Observe(PullRead),
    Confirm(String, TicketId, PullSnapshot),
    Failed(String, TicketId, u64, String, bool),
    Settle(String, TicketId, Vec<String>),
    Delivered(String, TicketId, Vec<String>, chrono::DateTime<chrono::Utc>),
    Undelivered(String, TicketId, Vec<String>, Vec<String>),
    Answer(TicketAnswer),
}

/// A ticket entry point of the scoped MCP (ADR-274).
enum TicketOperation {
    Open(OpenTicket),
    Assign(AssignTicket),
    Abandon(String, TicketId),
    Report(WorkerReport),
    Update(String, TicketId, TicketUpdate),
    CloseFinished(String, TicketId),
    RemoveOrphaned(String, TicketId),
    Reopen(String, TicketId, String),
}
/// Outcome of channel input that the Bot did not refuse.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Admission {
    /// The message is durably queued (or was already queued under the same id).
    Accepted,
    /// The global turn backlog is full; the message was not stored and must be retried.
    Backlogged,
}

struct Command {
    operation: Operation,
    reply: oneshot::Sender<Result<Value, ErrorCode>>,
}

impl Bots {
    /// Load records, recover interrupted receipts, and start an independent Bot runtime.
    ///
    /// Call from the host's blocking composition path before opening API admission.
    /// # Errors
    /// Returns invalid storage or runtime-start failures; no external account is contacted here.
    pub fn spawn(dependencies: Dependencies) -> Result<Self, Error> {
        let workspaces = dependencies.workspaces.clone();
        let credentials = dependencies.credentials.clone();
        let worktrees = dependencies.worktrees.clone();
        let state = State::load(
            dependencies.store,
            dependencies.workspaces,
            dependencies.projects,
            dependencies.scopes.clone(),
        )
        .map_err(|_| Error::Initialization)?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| Error::Worker)?;
        let (sender, receiver) = mpsc::channel(64);
        let cancellation = CancellationToken::new();
        let (closed, observed) = watch::channel(false);
        let hub = watch::Sender::new(state.webhook_bots());
        let image_directory = dependencies.image_directory.clone();
        let bots = Self(Arc::new(Worker {
            sender,
            cancellation,
            closing: CancellationToken::new(),
            offers: TaskTracker::new(),
            closed: observed,
            executor: dependencies.executor,
            credentials: credentials.clone(),
            worktrees,
            workspaces,
            scopes: dependencies.scopes,
            feishu: FeishuOnboarding::default(),
            telegram: TelegramOnboarding::default(),
            weixin: WeixinOnboarding::default(),
            qq: QqOnboarding::default(),
            imessage: ImessageOnboarding::default(),
            webhooks: hub,
            center: OnceLock::new(),
            github_setup: Mutex::new(()),
            github_admissions: Mutex::new(BTreeMap::new()),
            follow: OnceLock::new(),
            follows: watch::Sender::new(Vec::new()),
            image_directory,
        }));
        let worker = bots.clone();
        std::thread::Builder::new()
            .name("ait-bot".into())
            .spawn(move || {
                runtime.block_on(serve(worker, state, receiver, credentials));
                let _ = closed.send(true);
            })
            .map_err(|_| Error::Worker)?;
        Ok(bots)
    }

    /// Execute a canonical Bot RPC; accepted messages return durable receipts immediately.
    ///
    /// The method is matched segment by segment after `bot`: answers, GitHub deliveries and
    /// platform onboarding run here, and every other request goes to the state worker with its
    /// method unchanged.
    ///
    /// # Arguments
    /// * `method` - Full canonical method name, nothing consumed, such as `bot.get.request`.
    /// * `params` - Request parameters, decoded by the selected operation.
    ///
    /// # Errors
    /// Returns validation, ownership, resource, persistence or lifecycle failures.
    pub async fn execute(
        &self,
        method: impl Into<Method>,
        params: Value,
    ) -> Result<Value, ErrorCode> {
        let method = method.into();
        let ("bot", path) = method.split() else {
            return Err(ErrorCode::MethodNotFound);
        };
        let (resource, path) = split(path);
        match (resource, split(path)) {
            ("ticket", ("answer", "")) => self.answer(decode(params)?).await,
            ("message", ("send", "")) => self.send_message(method, params).await,
            ("github", ("webhook", "receive")) => self.github_webhook(decode(params)?).await,
            (
                "channel",
                (
                    platform @ ("feishu" | "lark" | "telegram" | "imessage" | "weixin" | "qq"
                    | "webhook" | "github"),
                    action,
                ),
            ) => self.channel(platform, action, params).await,
            _ => self.call(Operation::Rpc(method, params)).await,
        }
    }

    /// Admit a built-in message, first storing its inline pictures so that the worker and the
    /// turn record only ever hold file records.
    ///
    /// A client cannot name a stored file itself: whatever `images` it sends is decoded as
    /// inline pictures here before the worker sees the request.
    async fn send_message(&self, method: Method, mut params: Value) -> Result<Value, ErrorCode> {
        let images = params
            .as_object_mut()
            .and_then(|request| request.remove("images"));
        if let Some(images) = images {
            let inline: Vec<InlineImage> = decode(images)?;
            // Nothing is written for a message the worker would not take: a stored picture
            // stays until the store's budget pushes it out.
            let request: crate::protocol::Send = decode(params.clone())?;
            self.call(Operation::Sendable(
                request.workspace_id,
                request.conversation_id,
            ))
            .await?;
            let stored = media::store_inline(
                self.0.image_directory.as_deref(),
                inline.into_iter().map(|image| image.data),
            )
            .await?;
            params["images"] = serde_json::to_value(stored).map_err(|_| ErrorCode::BotIo)?;
        }
        self.call(Operation::Rpc(method, params)).await
    }

    /// Run a platform-specific Channel operation; `action` follows `bot.channel.<platform>`.
    async fn channel(
        &self,
        platform: &str,
        action: &str,
        params: Value,
    ) -> Result<Value, ErrorCode> {
        use crate::channels::feishu::Platform;
        let (feishu, telegram, imessage) = (&self.0.feishu, &self.0.telegram, &self.0.imessage);
        let (weixin, qq) = (&self.0.weixin, &self.0.qq);
        match (platform, split(action)) {
            ("feishu", ("scan", "start")) => feishu.start(self, decode(params)?).await,
            ("feishu", ("scan", "status")) => {
                let request = decode(params)?;
                self.detached(|bots| async move { bots.0.feishu.status(&bots, request).await })
                    .await
            }
            ("feishu", ("scan", "cancel")) => feishu.cancel(decode(params)?).await,
            ("feishu", ("connect", "")) => {
                feishu
                    .connect(self, decode(params)?, Platform::Feishu)
                    .await
            }
            ("lark", ("connect", "")) => {
                feishu.connect(self, decode(params)?, Platform::Lark).await
            }
            ("telegram", ("pair", "start")) => telegram.start(self, decode(params)?).await,
            ("telegram", ("pair", "status")) => {
                let request = decode(params)?;
                self.detached(|bots| async move { bots.0.telegram.status(&bots, request).await })
                    .await
            }
            ("telegram", ("pair", "cancel")) => telegram.cancel(decode(params)?).await,
            ("imessage", ("pair", "start")) => imessage.start(self, decode(params)?).await,
            ("imessage", ("pair", "status")) => {
                let request = decode(params)?;
                self.detached(|bots| async move { bots.0.imessage.status(&bots, request).await })
                    .await
            }
            ("imessage", ("pair", "cancel")) => imessage.cancel(decode(params)?).await,
            ("weixin", ("scan", "start")) => weixin.start(self, decode(params)?).await,
            ("weixin", ("scan", "status")) => {
                let request = decode(params)?;
                self.detached(|bots| async move { bots.0.weixin.status(&bots, request).await })
                    .await
            }
            ("weixin", ("scan", "cancel")) => weixin.cancel(decode(params)?).await,
            ("qq", ("scan", "start")) => qq.start(self, decode(params)?).await,
            ("qq", ("scan", "status")) => {
                let request = decode(params)?;
                self.detached(|bots| async move { bots.0.qq.status(&bots, request).await })
                    .await
            }
            ("qq", ("scan", "cancel")) => qq.cancel(decode(params)?).await,
            ("qq", ("connect", "")) => qq.connect(self, decode(params)?).await,
            ("webhook", ("create", "")) => {
                crate::channels::webhook::create(self, decode(params)?).await
            }
            ("webhook", ("rotate", "")) => {
                crate::channels::webhook::rotate(self, decode(params)?).await
            }
            ("github", ("create", "")) => {
                crate::channels::github::create(self, decode(params)?).await
            }
            ("github", ("configure", "")) => {
                crate::channels::github::configure(
                    self,
                    decode(params)?,
                    self.0.credentials.as_ref(),
                )
                .await
            }
            _ => Err(ErrorCode::MethodNotFound),
        }
    }

    /// Run `operation` on its own task, so a client disconnecting mid-poll cannot cancel it and
    /// lose an approval that the poll is about to record.
    async fn detached<F, Fut>(&self, operation: F) -> Result<Value, ErrorCode>
    where
        F: FnOnce(Self) -> Fut,
        Fut: Future<Output = Result<Value, ErrorCode>> + Send + 'static,
    {
        tokio::spawn(operation(self.clone()))
            .await
            .map_err(|_| ErrorCode::BotIo)?
    }

    /// Verify and admit one GitHub App webhook delivery.
    ///
    /// Valid deliveries outside the configured repository, sender, or trigger scope are ignored.
    /// # Errors
    /// Returns malformed headers or payloads, invalid signatures, GitHub API failures, and durable
    /// Bot admission failures.
    pub(crate) async fn github_webhook(
        &self,
        request: crate::protocol::GithubWebhook,
    ) -> Result<Value, ErrorCode> {
        use base64::Engine as _;

        use crate::channels::github::{self, WebhookEvent};

        let body = base64::engine::general_purpose::STANDARD
            .decode(&request.body_base64)
            .map_err(|_| ErrorCode::InvalidMessage)?;
        if body.len() > 700 * 1024 {
            return Err(ErrorCode::InvalidMessage);
        }
        let channel: Channel = decode(
            self.call(Operation::Github(Box::new(GithubOperation::Channel(
                request.workspace_id,
                request.channel_id,
            ))))
            .await?,
        )?;
        let verified = github::verify_webhook(
            &channel,
            self.0.credentials.as_ref(),
            &request.delivery,
            &request.signature,
            &body,
        )?;
        let _admission = if let Some(key) = verified.review_key(channel.id) {
            Some(self.lock_github_admission(key).await)
        } else {
            None
        };
        if self
            .call(Operation::Github(Box::new(GithubOperation::DeliverySeen(
                channel.id,
                request.delivery.clone(),
            ))))
            .await?
            == true
        {
            self.webhook_observed(channel.id, &request.event).await;
            return Ok(json!({"accepted":true,"backlogged":false}));
        }
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(45))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| ErrorCode::BotIo)?;
        let event = github::webhook(
            &channel,
            self.0.credentials.as_ref(),
            &client,
            &request.event,
            &verified,
        )
        .await?;
        self.webhook_observed(channel.id, &request.event).await;
        let admission = match event {
            Some(WebhookEvent::Review(incoming)) => {
                self.send(Operation::Github(Box::new(GithubOperation::Admit(
                    incoming,
                    request.delivery,
                ))))
                .await?["accepted"]
                    == true
            }
            Some(WebhookEvent::HeadChanged(key)) => {
                let tracked: Option<String> = decode(
                    self.call(Operation::Github(Box::new(GithubOperation::TrackedHead(
                        key.clone(),
                    ))))
                    .await?,
                )?;
                if let Some(before) = tracked {
                    let after =
                        github::current_head(&channel, self.0.credentials.as_ref(), &client, &key)
                            .await?;
                    self.review_head_changed(key, before, after).await?;
                }
                return Ok(json!({"accepted":true}));
            }
            None => return Ok(json!({"accepted":true,"ignored":true})),
        };
        Ok(json!({
            "accepted": admission,
            "backlogged": !admission
        }))
    }

    async fn lock_github_admission(&self, key: ReviewStatusKey) -> OwnedMutexGuard<()> {
        let mut admissions = self.0.github_admissions.lock().await;
        let lock = admissions
            .get(&key)
            .and_then(Weak::upgrade)
            .unwrap_or_else(|| {
                admissions.retain(|_, lock| lock.strong_count() > 0);
                let lock = Arc::new(Mutex::new(()));
                admissions.insert(key, Arc::downgrade(&lock));
                lock
            });
        drop(admissions);
        lock.lock_owned().await
    }

    /// Use this Host's serve link for webhook endpoints; later attachments are ignored.
    pub fn attach_center(&self, center: Arc<dyn Center>) {
        let _ = self.0.center.set(center);
    }

    pub(crate) fn center(&self) -> Option<Arc<dyn Center>> {
        self.0.center.get().cloned()
    }

    /// Install the follow ports; `false` when they were installed before.
    pub(crate) fn set_follow(&self, ports: Ports) -> bool {
        self.0.follow.set(ports).is_ok()
    }

    pub(crate) fn follow_ports(&self) -> Option<&Ports> {
        self.0.follow.get()
    }

    /// Observe the tickets the follower serves.
    pub(crate) fn follow_targets(&self) -> Targets {
        self.0.follows.subscribe()
    }

    pub(crate) fn is_stopping(&self) -> bool {
        self.0.cancellation.is_cancelled()
    }

    /// The authors of `snapshot`, read for `root`'s ticket `ticket`, whose write access the
    /// binding needs looked up.
    pub(crate) async fn authors_to_confirm(
        &self,
        root: &str,
        ticket: TicketId,
        snapshot: &PullSnapshot,
    ) -> Result<BTreeSet<String>, ErrorCode> {
        decode(
            self.follow(FollowOperation::Confirm(
                root.to_owned(),
                ticket,
                snapshot.clone(),
            ))
            .await?,
        )
    }

    /// Apply one read of a followed pull request; returns the inputs to deliver now.
    pub(crate) async fn observe_pull(&self, read: PullRead) -> Result<Vec<Delivery>, ErrorCode> {
        decode(self.follow(FollowOperation::Observe(read)).await?)
    }

    /// Record that reading pull request `number` of `root`'s ticket `ticket` failed with
    /// `error`, `missing` when the forge found no such pull request.
    pub(crate) async fn pull_failed(
        &self,
        root: &str,
        ticket: TicketId,
        number: u64,
        error: String,
        missing: bool,
    ) -> Result<(), ErrorCode> {
        self.follow(FollowOperation::Failed(
            root.to_owned(),
            ticket,
            number,
            error,
            missing,
        ))
        .await
        .map(|_| ())
    }

    /// The inputs waiting on `root`'s ticket `ticket` for the `live` Agents, after handing
    /// those for other Agents to the Bot.
    pub(crate) async fn settle(
        &self,
        root: &str,
        ticket: TicketId,
        live: Vec<String>,
    ) -> Result<Vec<Delivery>, ErrorCode> {
        decode(
            self.follow(FollowOperation::Settle(root.to_owned(), ticket, live))
                .await?,
        )
    }

    /// Forget the inputs `ids` of `root`'s ticket `ticket`, sent from `sent` on and delivered.
    pub(crate) async fn delivered(
        &self,
        root: &str,
        ticket: TicketId,
        ids: Vec<String>,
        sent: chrono::DateTime<chrono::Utc>,
    ) -> Result<(), ErrorCode> {
        self.follow(FollowOperation::Delivered(
            root.to_owned(),
            ticket,
            ids,
            sent,
        ))
        .await
        .map(|_| ())
    }

    /// Count a failed delivery against each input `failed` of `root`'s ticket `ticket`, and
    /// start a new run of failures for each input `busy`, whose Agent answered it is busy.
    pub(crate) async fn undelivered(
        &self,
        root: &str,
        ticket: TicketId,
        failed: Vec<String>,
        busy: Vec<String>,
    ) -> Result<(), ErrorCode> {
        self.follow(FollowOperation::Undelivered(
            root.to_owned(),
            ticket,
            failed,
            busy,
        ))
        .await
        .map(|_| ())
    }

    /// `bot.ticket.answer.request`: record the owner's answer to the blocked worker the ticket
    /// waits on and deliver it; `delivered` tells whether it reached the worker now.
    async fn answer(&self, request: TicketAnswer) -> Result<Value, ErrorCode> {
        let root = request.workspace_id.clone();
        let ticket = request.ticket_id;
        let mut result = self.follow(FollowOperation::Answer(request)).await?;
        result["delivered"] = Value::Bool(self.flush(&root, ticket).await);
        Ok(result)
    }

    async fn follow(&self, operation: FollowOperation) -> Result<Value, ErrorCode> {
        if self.0.cancellation.is_cancelled() {
            return Err(ErrorCode::ServerDraining);
        }
        self.send(Operation::Follow(Box::new(operation))).await
    }

    /// Observe the enabled center channels of Bots the Ait center may reach.
    #[must_use]
    pub fn webhooks(&self) -> watch::Receiver<Vec<WebhookBot>> {
        self.0.webhooks.subscribe()
    }

    /// Return the provider-owned directory from which native image artifacts may be delivered.
    #[must_use]
    pub(crate) fn image_directory(&self) -> Option<PathBuf> {
        self.0.image_directory.clone()
    }

    /// Refuse a turn that is not in one of the Workspace's enabled center channels.
    /// # Errors
    /// Returns `Forbidden` outside those channels, or worker lifecycle failures.
    pub async fn check_webhook_turn(
        &self,
        workspace: &str,
        turn: BotTurnId,
    ) -> Result<(), ErrorCode> {
        self.call(Operation::WebhookTurn(workspace.to_owned(), turn))
            .await
            .map(|_| ())
    }

    /// Offer one Workspace notification to the active Bots of its Workspace and scope root.
    ///
    /// Returns once the notification is durably logged; it never waits for model execution.
    /// Without an active Bot for either Workspace it returns [`Notified::Ignored`] without
    /// reaching the Bot worker. Wake turns start later, after the coalescing window. After
    /// [`Bots::stop`] notifications are still logged, without waking, until
    /// [`Bots::shutdown`].
    /// # Errors
    /// Returns `InvalidMessage` for malformed identities, `ServerDraining` once shutting down,
    /// and persistence or worker lifecycle failures.
    pub async fn notify(&self, notification: Notification) -> Result<Notified, ErrorCode> {
        let concerned = std::iter::once(notification.workspace_id.as_str())
            .chain(notification.scope.as_deref())
            .any(|root| self.0.scopes.has_active_bot(root));
        if !concerned {
            return Ok(Notified::Ignored);
        }
        if self.0.closing.is_cancelled() {
            return Err(ErrorCode::ServerDraining);
        }
        decode(self.send(Operation::Notify(Box::new(notification))).await?)
    }

    /// Offer `notification` on `runtime` without waiting, for callers that cannot await, such
    /// as the schedule worker settling a run. [`Bots::shutdown`] waits for every offer, so a
    /// result settled while the daemon drains is still logged.
    pub fn offer(&self, runtime: &tokio::runtime::Handle, notification: Notification) {
        let bots = self.clone();
        runtime.spawn(self.0.offers.track_future(async move {
            match bots.notify(notification).await {
                Ok(_) | Err(ErrorCode::ServerDraining) => {}
                Err(error) => tracing::warn!(?error, "Bot notification was not admitted"),
            }
        }));
    }

    /// Record that a turn of `conversation` read Agent `agent` no longer running, in the state
    /// the Agent last changed at `at`, so the conversation is not woken again for what it saw.
    /// `read_started` is when the reading call began; it binds the read to the turn running
    /// then, so a late result of an earlier, cancelled turn's call is ignored.
    ///
    /// Best effort: the observation only suppresses a repeated report and is kept in memory.
    /// # Errors
    /// Returns `ServerDraining` while stopping and worker lifecycle failures.
    pub async fn observe(
        &self,
        conversation: ConversationId,
        agent: String,
        at: chrono::DateTime<chrono::Utc>,
        read_started: std::time::Instant,
    ) -> Result<(), ErrorCode> {
        self.call(Operation::Observe(conversation, agent, at, read_started))
            .await
            .map(|_| ())
    }

    /// Open a ticket for the first Agent a Bot starts for a task, before the Agent is
    /// created; an earlier attempt with the same key returns its ticket with `created: false`.
    /// # Errors
    /// Returns `ResourceExhausted` at the open ticket limit (report
    /// [`crate::tickets::OPEN_LIMIT_MESSAGE`]), `IdempotencyConflict` when the key opened a
    /// different ticket, `InvalidMessage` for a blank title, a malformed key or a conversation
    /// of another Bot, `BotNotFound` without a Bot, `BotConflict` when it is not active, and
    /// persistence or lifecycle failures.
    pub async fn open_ticket(&self, request: OpenTicket) -> Result<OpenedTicket, ErrorCode> {
        decode(self.ticket(TicketOperation::Open(request)).await?)
    }

    /// Record that an Agent works on a ticket, after the Agent was created; assigning the same
    /// Agent again changes nothing. Any ticket status is accepted.
    /// # Errors
    /// Returns `ResourceExhausted` beyond the assignment limit, `InvalidMessage` for malformed
    /// identities, `BotNotFound` for a ticket of another Bot, `BotConflict` when the Bot is not
    /// active, and persistence or lifecycle failures.
    pub async fn assign_ticket(&self, request: AssignTicket) -> Result<(), ErrorCode> {
        self.ticket(TicketOperation::Assign(request))
            .await
            .map(|_| ())
    }

    /// Delete a ticket [`Bots::open_ticket`] opened whose first Agent could not be created; a
    /// ticket that already has an assignment is kept.
    /// # Errors
    /// Returns `BotNotFound` for a ticket of another Bot, `BotConflict` when the Bot is not
    /// active, and persistence or lifecycle failures.
    pub async fn abandon_ticket(&self, root: String, ticket: TicketId) -> Result<(), ErrorCode> {
        self.ticket(TicketOperation::Abandon(root, ticket))
            .await
            .map(|_| ())
    }

    /// Record what an Agent whose `ait.bot.ticket` label names the ticket reports about it,
    /// assigning the Agent first when it is not assigned and the ticket has room. `blocked`,
    /// `done` and `failed` also wake the Bot in the ticket's conversation through the
    /// notification inbox; `progress` never wakes it. Returns the ticket's status afterwards.
    /// # Errors
    /// Returns `BotConflict` for a closed ticket or a Bot that is not active, `InvalidMessage`
    /// for malformed identities, `BotNotFound` for a ticket of another Bot, and persistence or
    /// lifecycle failures.
    pub async fn report_progress(&self, report: WorkerReport) -> Result<TicketStatus, ErrorCode> {
        decode(self.ticket(TicketOperation::Report(report)).await?)
    }

    /// Apply the Bot's own `update` to its ticket: close, reopen, end a wait, retitle or add a
    /// note. Returns `{"ticket":…,"changed":bool}` like `bot.ticket.update.request`.
    /// # Errors
    /// Returns `InvalidMessage` for an empty or malformed update, `BotConflict` for closing a
    /// closed ticket with another status or a Bot that is not active, `ResourceExhausted` for
    /// reopening at the open ticket limit, `BotNotFound` for a ticket of another Bot, and
    /// persistence or lifecycle failures.
    pub async fn update_ticket(
        &self,
        root: String,
        ticket: TicketId,
        update: TicketUpdate,
    ) -> Result<Value, ErrorCode> {
        let answered = update.answer.is_some();
        let mut result = self
            .ticket(TicketOperation::Update(root.clone(), ticket, update))
            .await?;
        if answered {
            result["delivered"] = Value::Bool(self.flush(&root, ticket).await);
        }
        Ok(result)
    }

    /// Close a ticket of the Bot of `root` on Ait's behalf because every Agent working on it
    /// is archived, which the caller judged from a complete read of the Agent directory: as
    /// `done` when its newest worker report says the work finished, otherwise `cancelled`.
    /// Returns the new status, or `None` when the ticket is waiting, closed or has no Agent.
    /// # Errors
    /// Returns `BotNotFound` for a ticket of another Bot, `BotConflict` when the Bot is not
    /// active, and persistence or lifecycle failures.
    pub async fn close_finished_ticket(
        &self,
        root: String,
        ticket: TicketId,
    ) -> Result<Option<TicketStatus>, ErrorCode> {
        decode(
            self.ticket(TicketOperation::CloseFinished(root, ticket))
                .await?,
        )
    }

    /// Delete a ticket of the Bot of `root` on Ait's behalf because a crash left it without
    /// its first Agent: it is unclosed, has no assignment and no report about an Agent, was
    /// opened at least [`domain::bot::ticket::ORPHAN_GRACE`] ago, and the caller found no
    /// Agent, archived or not, carrying its label in a complete read of the Agent directory.
    /// Nothing is notified. Returns whether it was deleted; `false` when it no longer
    /// qualifies.
    /// # Errors
    /// Returns `BotNotFound` for a ticket of another Bot, `BotConflict` when the Bot is not
    /// active, and persistence or lifecycle failures.
    pub async fn remove_orphaned_ticket(
        &self,
        root: String,
        ticket: TicketId,
    ) -> Result<bool, ErrorCode> {
        decode(
            self.ticket(TicketOperation::RemoveOrphaned(root, ticket))
                .await?,
        )
    }

    /// Reopen a closed ticket of the Bot of `root` on Ait's behalf because the Bot gave
    /// `agent`, one of its Agents, more work; `false` when it was not closed.
    /// # Errors
    /// Returns `ResourceExhausted` at the open ticket limit, `BotNotFound` for a ticket of
    /// another Bot, `BotConflict` when the Bot is not active, and persistence or lifecycle
    /// failures.
    pub async fn reopen_ticket(
        &self,
        root: String,
        ticket: TicketId,
        agent: String,
    ) -> Result<bool, ErrorCode> {
        decode(
            self.ticket(TicketOperation::Reopen(root, ticket, agent))
                .await?,
        )
    }

    /// Read one Bot resource for a scoped MCP caller (ADR-280): tickets, conversations, turns,
    /// notifications and Agents by id, in bounded pages whose cut text points at the resource
    /// that returns it whole. Reads never write, wake or move a conversation's unseen cursor.
    /// # Errors
    /// Returns `InvalidMessage` for an unknown resource or page bounds, `BotNotFound` without a
    /// current Bot or for a missing record, `Forbidden` for a record of a conversation the
    /// reader may not read, `ServerDraining` once stopping, and storage or lifecycle failures.
    pub async fn read(&self, read: Read) -> Result<Value, ErrorCode> {
        if self.0.cancellation.is_cancelled() {
            return Err(ErrorCode::ServerDraining);
        }
        self.send(Operation::Read(Box::new(read))).await
    }

    /// What a caller of `root`'s current Bot whose work came from `origin` may read and reach
    /// (ADR-280 §4): the sight of that conversation, which for the owner conversation is
    /// everything and for another conversation only what it originated and the Agents of its
    /// own tasks. An Agent's work came from its ticket's conversation, or else from its
    /// conversation label. An external viewer comes with the origin of every ticket, so Agents
    /// are decided by their labels without asking again.
    /// # Returns
    /// `None` for an Agent whose work came from no conversation, which is not restricted.
    /// # Errors
    /// Returns `BotNotFound` without a current Bot, `ServerDraining` once stopping, and worker
    /// lifecycle failures.
    pub async fn sight(&self, root: String, origin: Origin) -> Result<Option<Sight>, ErrorCode> {
        if self.0.cancellation.is_cancelled() {
            return Err(ErrorCode::ServerDraining);
        }
        decode(self.send(Operation::Sight(root, origin)).await?)
    }

    /// Run a ticket entry point, waiting for command capacity so a busy worker never refuses
    /// it with the `ResourceExhausted` reserved for the limits.
    async fn ticket(&self, operation: TicketOperation) -> Result<Value, ErrorCode> {
        if self.0.cancellation.is_cancelled() {
            return Err(ErrorCode::ServerDraining);
        }
        self.send(Operation::Ticket(Box::new(operation))).await
    }

    /// The scoped MCP credential registry this service publishes authorization into.
    #[must_use]
    pub fn scopes(&self) -> &Arc<Scopes> {
        &self.0.scopes
    }

    /// Register a platform chat and check its owner-configured reception policy.
    pub(crate) async fn admit_chat(
        &self,
        channel: ChannelId,
        peer: String,
        group: bool,
        mentioned: bool,
    ) -> Result<bool, ErrorCode> {
        Ok(self
            .call(Operation::ChatAdmission(channel, peer, group, mentioned))
            .await?["accepted"]
            == true)
    }

    /// Whether `channel`'s chat `peer` is a group, as its events last reported it.
    /// # Errors
    /// Returns worker failures while the service is unreachable.
    pub(crate) async fn chat_group(
        &self,
        channel: ChannelId,
        peer: &str,
    ) -> Result<bool, ErrorCode> {
        Ok(self
            .call(Operation::ChatGroup(channel, peer.to_owned()))
            .await?
            == true)
    }

    /// Resolve once the service stops admitting work, so host feeders can end with it.
    pub async fn stopped(&self) {
        self.0.cancellation.cancelled().await;
    }

    /// Stop admission and signal channel receivers and active turns to shut down.
    pub fn stop(&self) {
        self.0.cancellation.cancel();
    }

    /// Retire the Workspaces' Bots and stop their work before archived directories are removed.
    /// # Errors
    /// Returns configuration persistence or worker lifecycle failures.
    pub async fn retire(&self, workspaces: &[String]) -> Result<(), ErrorCode> {
        self.call(Operation::Retire(workspaces.to_vec()))
            .await
            .map(|_| ())
    }

    /// Record a worktree Workspace created by `origin`'s current Bot.
    /// # Errors
    /// `BotNotFound` without a current Bot, `ResourceExhausted` beyond the recorded maximum,
    /// or persistence and worker lifecycle failures.
    pub async fn record_workspace(&self, origin: &str, created: &str) -> Result<(), ErrorCode> {
        self.call(Operation::RecordWorkspace(
            origin.to_owned(),
            created.to_owned(),
        ))
        .await
        .map(|_| ())
    }

    /// Wait for all channel tasks and native turn cancellations after stopping admission, and
    /// for the notifications offered until now.
    /// # Errors
    /// Returns worker failure when the completion signal disappears.
    pub async fn shutdown(&self) -> Result<(), Error> {
        self.stop();
        self.0.offers.close();
        self.0.offers.wait().await;
        self.0.closing.cancel();
        let mut closed = self.0.closed.clone();
        while !*closed.borrow_and_update() {
            closed.changed().await.map_err(|_| Error::Worker)?;
        }
        Ok(())
    }

    async fn call(&self, operation: Operation) -> Result<Value, ErrorCode> {
        if self.0.cancellation.is_cancelled() {
            return Err(ErrorCode::ServerDraining);
        }
        let (reply, result) = oneshot::channel();
        self.0
            .sender
            .try_send(Command { operation, reply })
            .map_err(|_| ErrorCode::ResourceExhausted)?;
        result.await.map_err(|_| ErrorCode::BotIo)?
    }
    async fn send(&self, operation: Operation) -> Result<Value, ErrorCode> {
        let (reply, result) = oneshot::channel();
        self.0
            .sender
            .send(Command { operation, reply })
            .await
            .map_err(|_| ErrorCode::BotIo)?;
        result.await.map_err(|_| ErrorCode::BotIo)?
    }
    /// Admit channel input, waiting for command capacity so a busy service never drops it.
    ///
    /// Returns [`Admission::Backlogged`] when the global turn backlog is full; the channel
    /// keeps the message and retries later.
    /// # Errors
    /// `ResourceExhausted` reports a backlog owned by this message's conversation (or the
    /// conversation catalog limit); `InvalidMessage` and `IdempotencyConflict` report a message
    /// that can never be admitted; other codes report lifecycle or persistence failures.
    pub(crate) async fn accept(&self, incoming: Incoming) -> Result<Admission, ErrorCode> {
        if self.0.cancellation.is_cancelled() {
            return Err(ErrorCode::ServerDraining);
        }
        let receipt = self.send(Operation::Accept(Box::new(incoming))).await?;
        Ok(if receipt["accepted"] == true {
            Admission::Accepted
        } else {
            Admission::Backlogged
        })
    }
    /// Decide what a Channel should do about the pictures of `incoming` before admitting it.
    ///
    /// A worker that cannot answer counts as [`Reception::Fetch`]; admission then reports why.
    pub(crate) async fn reception(&self, incoming: &Incoming) -> Reception {
        self.call(Operation::Reception(Box::new(incoming.clone())))
            .await
            .ok()
            .and_then(|reception| serde_json::from_value(reception).ok())
            .unwrap_or(Reception::Fetch)
    }
    /// Hold exclusive access to GitHub Channel provisioning.
    pub(crate) async fn github_setup(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.0.github_setup.lock().await
    }

    /// Check that a GitHub Channel may be provisioned with this identity.
    pub(crate) async fn check_github_channel_admission(
        &self,
        workspace: String,
        channel: ChannelId,
    ) -> Result<(), ErrorCode> {
        self.call(Operation::Github(Box::new(
            GithubOperation::CheckAdmission(workspace, channel),
        )))
        .await
        .map(|_| ())
    }

    /// Inspect the current configuration before validating changes with GitHub.
    pub(crate) async fn github_channel_for_edit(
        &self,
        workspace: String,
        channel: ChannelId,
    ) -> Result<Channel, ErrorCode> {
        decode(
            self.call(Operation::Github(Box::new(GithubOperation::Edit(
                workspace, channel,
            ))))
            .await?,
        )
    }

    /// Persist a GitHub channel and any request-only key.
    pub(crate) async fn save_github_channel(&self, setup: GithubSave) -> Result<Value, ErrorCode> {
        self.send(Operation::SaveGithub(Box::new(setup))).await
    }

    /// Whether the Workspace's Bot could keep one more channel right now.
    pub(crate) async fn check_channel_admission(&self, workspace: String) -> Result<(), ErrorCode> {
        self.call(Operation::ChannelAdmission(workspace))
            .await
            .map(|_| ())
    }
    /// Whether no enabled channel is already connected to the external account `identity`.
    pub(crate) async fn account_available(&self, identity: String) -> Result<bool, ErrorCode> {
        let available = self.call(Operation::AccountAvailable(identity)).await?;
        Ok(available == true)
    }
    /// Durably store a verified secret and enable its channel, waiting for command capacity
    /// because the secret cannot be requested from the external account a second time.
    /// Save an enabled channel for an endpoint the center has issued.
    pub(crate) async fn create_webhook_channel(
        &self,
        request: ChannelCreate,
    ) -> Result<Value, ErrorCode> {
        self.send(Operation::CreateWebhook(request)).await
    }
    /// Refuse unless `channel` is a live webhook channel of the Workspace's Bot.
    pub(crate) async fn check_webhook_channel(
        &self,
        workspace: String,
        channel: ChannelId,
    ) -> Result<(), ErrorCode> {
        self.call(Operation::WebhookChannel(workspace, channel))
            .await
            .map(|_| ())
    }
    pub(crate) async fn create_stored_channel(
        &self,
        channel: StoredChannel,
        secret: SecretString,
    ) -> Result<Value, ErrorCode> {
        self.send(Operation::CreateStored(channel, secret)).await
    }
    /// Record a channel's stream position after the batch it covers has been queued.
    pub(crate) async fn sync_token(
        &self,
        channel: ChannelId,
        token: String,
    ) -> Result<(), ErrorCode> {
        self.call(Operation::SyncToken(channel, token))
            .await
            .map(|_| ())
    }
    pub(crate) async fn cursor(&self, channel: ChannelId, cursor: i64) -> Result<(), ErrorCode> {
        self.call(Operation::Cursor(channel, cursor))
            .await
            .map(|_| ())
    }
    /// Whether a channel not deleted already uses this Photon project.
    pub(crate) async fn photon_project_claimed(&self, project: String) -> Result<bool, ErrorCode> {
        let claimed = self.call(Operation::PhotonProjectClaimed(project)).await?;
        Ok(claimed == true)
    }
    /// The channel's durably saved stream position, for resuming after a reconnect.
    pub(crate) async fn channel_cursor(
        &self,
        channel: ChannelId,
    ) -> Result<Option<i64>, ErrorCode> {
        let cursor = self.call(Operation::ChannelCursor(channel)).await?;
        Ok(cursor.as_i64())
    }
    pub(crate) async fn channel_status(&self, channel: ChannelId, status: Value) {
        let _ = self.call(Operation::ChannelStatus(channel, status)).await;
    }
    async fn webhook_observed(&self, channel: ChannelId, event: &str) {
        let _ = self
            .call(Operation::WebhookObserved(
                channel,
                event.to_owned(),
                chrono::Utc::now().to_rfc3339(),
            ))
            .await;
    }
    pub(crate) async fn account(
        &self,
        channel: ChannelId,
        identity: String,
    ) -> Result<(), ErrorCode> {
        self.call(Operation::Account(channel, identity))
            .await
            .map(|_| ())
    }
    pub(crate) async fn progress(
        &self,
        turn: BotTurnId,
        status: TurnStatus,
        reply: Option<String>,
        error: Option<String>,
    ) -> Result<(), ErrorCode> {
        self.send(Operation::Progress(turn, status, reply, None, error))
            .await
            .map(|_| ())
    }
    pub(crate) async fn progress_with_messages(
        &self,
        turn: BotTurnId,
        status: TurnStatus,
        reply: Option<String>,
        messages: Vec<TurnMessage>,
        error: Option<String>,
    ) -> Result<(), ErrorCode> {
        self.send(Operation::Progress(
            turn,
            status,
            reply,
            Some(messages),
            error,
        ))
        .await
        .map(|_| ())
    }
    /// Move `turn`'s conversation to a new hidden Agent and generation; see `State::rotate`.
    pub(crate) async fn rotate(
        &self,
        conversation: ConversationId,
        turn: BotTurnId,
    ) -> Result<Conversation, ErrorCode> {
        decode(self.send(Operation::Rotate(conversation, turn)).await?)
    }
    pub(crate) async fn finished(&self, conversation: ConversationId) -> Result<(), ErrorCode> {
        self.send(Operation::Finished(conversation))
            .await
            .map(|_| ())
    }
    /// Record a verified change to the current pull request head.
    pub(crate) async fn review_head_changed(
        &self,
        key: ReviewStatusKey,
        before: String,
        after: String,
    ) -> Result<(), ErrorCode> {
        self.call(Operation::Github(Box::new(GithubOperation::HeadChanged {
            key,
            before,
            after,
        })))
        .await
        .map(|_| ())
    }

    /// Append `event` to the review status board of turn `turn`.
    pub(crate) async fn review_status_event(
        &self,
        turn: BotTurnId,
        event: domain::bot::review_status::StatusEvent,
    ) -> Result<(), ErrorCode> {
        self.call(Operation::Github(Box::new(GithubOperation::Event(
            turn, event,
        ))))
        .await
        .map(|_| ())
    }
    /// Commit the acknowledged publication before the checkout is archived.
    pub(crate) async fn review_publication(
        &self,
        turn: BotTurnId,
        outcome: ReviewPublication,
    ) -> Result<(), ErrorCode> {
        self.send(Operation::Github(Box::new(GithubOperation::Publication(
            turn, outcome,
        ))))
        .await
        .map(|_| ())
    }
    /// The review status boards of `channel` that GitHub has yet to see.
    pub(crate) async fn review_status_pending(
        &self,
        channel: ChannelId,
    ) -> Result<Vec<domain::bot::review_status::ReviewStatus>, ErrorCode> {
        let operation = GithubOperation::Pending(channel);
        decode(self.call(Operation::Github(Box::new(operation))).await?)
    }
    /// Record what the channel wrote for one review status board.
    pub(crate) async fn review_status_written(
        &self,
        written: crate::state::StatusWritten,
    ) -> Result<(), ErrorCode> {
        self.call(Operation::Github(Box::new(GithubOperation::Written(
            written,
        ))))
        .await
        .map(|_| ())
    }
    pub(crate) async fn delivery_next(
        &self,
        channel: ChannelId,
    ) -> Result<Option<(Turn, Conversation)>, ErrorCode> {
        let value = self.call(Operation::DeliveryNext(channel)).await?;
        if value.is_null() {
            Ok(None)
        } else {
            decode(value).map(Some)
        }
    }
    pub(crate) async fn delivery(
        &self,
        turn: BotTurnId,
        status: DeliveryStatus,
    ) -> Result<(), ErrorCode> {
        self.send(Operation::Delivery(turn, status))
            .await
            .map(|_| ())
    }

    pub(crate) async fn archive_review(&self, workspace_id: String) -> Result<(), ErrorCode> {
        let worktrees = self.0.worktrees.clone();
        tokio::task::spawn_blocking(move || {
            worktrees.archive(&workspace_id, &chrono::Utc::now().to_rfc3339())
        })
        .await
        .map_err(|_| ErrorCode::BotIo)?
        .map_err(|_| ErrorCode::BotIo)
    }
}

async fn serve(
    bots: Bots,
    mut state: State,
    mut receiver: mpsc::Receiver<Command>,
    credentials: Arc<dyn Credentials>,
) {
    let tasks = TaskTracker::new();
    let mut channels: BTreeMap<ChannelId, (Channel, CancellationToken)> = BTreeMap::new();
    let mut accounts: BTreeMap<String, ChannelId> = BTreeMap::new();
    let mut interval = tokio::time::interval(Duration::from_secs(1));
    let mut stopping = false;
    let mut closing = false;
    loop {
        let command = tokio::select! {
            () = bots.0.cancellation.cancelled(), if !stopping => {
                stopping = true;
                for (_, cancel) in channels.values() { cancel.cancel(); }
                for cancel in state.running.values() { cancel.cancel(); }
                None
            },
            () = bots.0.closing.cancelled(), if stopping && !closing => {
                closing = true;
                tasks.close();
                None
            },
            () = tasks.wait(), if closing && state.running.is_empty() => None,
            command = receiver.recv() => command,
            _ = interval.tick() => None,
        };
        if closing && state.running.is_empty() && tasks.is_empty() {
            break;
        }
        let host_credentials = credentials.clone();
        let hub = bots.clone();
        let processed = tokio::task::spawn_blocking(move || {
            state.stopping = stopping;
            if let Some(command) = command {
                let result = apply(
                    &mut state,
                    &mut accounts,
                    host_credentials.as_ref(),
                    command.operation,
                );
                // Before replying, so a caller sees the Webhook channels its change produced.
                publish_webhooks(&hub, &state, stopping);
                publish_follows(&hub, &state, stopping);
                let _ = command.reply.send(result);
            }
            publish_webhooks(&hub, &state, stopping);
            publish_follows(&hub, &state, stopping);
            for channel in std::mem::take(&mut state.released_credentials) {
                if let Err(error) = host_credentials.delete(channel) {
                    tracing::warn!(%channel, ?error, "could not remove a deleted channel's secret");
                }
            }
            if !stopping {
                state.wake(chrono::Utc::now());
            }
            let preparations = if stopping {
                Vec::new()
            } else {
                state.review_preparations()
            };
            let ready = if stopping {
                Vec::new()
            } else if let Ok(ready) = state.ready() {
                ready
            } else {
                state.frozen = true;
                Vec::new()
            };
            let desired = if stopping || state.frozen {
                Vec::new()
            } else {
                state.channels()
            };
            (state, accounts, preparations, ready, desired)
        })
        .await;
        let Ok((next, next_accounts, preparations, ready, desired)) = processed else {
            break;
        };
        state = next;
        accounts = next_accounts;
        spawn_work(&bots, &tasks, &mut state, preparations, ready);
        if !stopping {
            refresh_channels(&bots, desired, &credentials, &tasks, &mut channels);
        }
    }
    receiver.close();
    drop(receiver);
    for (_, cancel) in channels.values() {
        cancel.cancel();
    }
    tasks.close();
    tasks.wait().await;
}

fn run_session_actions(state: &mut State, executor: &Arc<dyn Executor>, tasks: &TaskTracker) {
    for (owner, action) in std::mem::take(&mut state.session_actions) {
        let executor = executor.clone();
        tasks.spawn(async move {
            let _ = executor.execute(owner, action).await;
        });
    }
}

/// Start what one round of the worker produced: review checkouts, runs, endpoint releases
/// and session actions.
fn spawn_work(
    bots: &Bots,
    tasks: &TaskTracker,
    state: &mut State,
    preparations: Vec<ReviewPreparation>,
    ready: Vec<crate::execution::Run>,
) {
    spawn_review_preparations(bots, tasks, preparations);
    for run in ready {
        tasks.spawn(crate::execution::run(
            bots.clone(),
            bots.0.executor.clone(),
            run,
        ));
    }
    for channel in std::mem::take(&mut state.released_webhooks) {
        tasks.spawn(crate::channels::webhook::release(bots.clone(), channel));
    }
    for channel in std::mem::take(&mut state.released_github) {
        tasks.spawn(crate::channels::github::release(bots.clone(), channel));
    }
    run_session_actions(state, &bots.0.executor, tasks);
}

fn spawn_review_preparations(
    bots: &Bots,
    tasks: &TaskTracker,
    preparations: Vec<ReviewPreparation>,
) {
    for preparation in preparations {
        let worker = bots.clone();
        let worktrees = bots.0.worktrees.clone();
        let workspaces = bots.0.workspaces.clone();
        tasks.spawn(async move {
            let turn_id = preparation.turn_id;
            let prepared = tokio::task::spawn_blocking(move || {
                prepare_review(&*worktrees, &*workspaces, &preparation.context).map_err(|error| {
                    tracing::warn!(%turn_id, code = %error.code, "GitHub review checkout could not be prepared");
                })
            })
            .await
            .unwrap_or(Err(()));
            let _ = worker
                .send(Operation::ReviewPrepared(turn_id, prepared))
                .await;
        });
    }
}

fn apply(
    state: &mut State,
    accounts: &mut BTreeMap<String, ChannelId>,
    credentials: &dyn Credentials,
    operation: Operation,
) -> Result<Value, ErrorCode> {
    match operation {
        Operation::Rpc(method, params) => state.execute(method, params),
        Operation::Sendable(workspace, conversation) => state.sendable(&workspace, conversation),
        Operation::Accept(incoming) => state.accept_channel(*incoming),
        Operation::Reception(incoming) => Ok(json!(state.reception(&incoming))),
        Operation::SyncToken(channel, token) => {
            state.advance_sync(channel, token).map(|()| Value::Null)
        }
        Operation::Cursor(channel, cursor) => {
            state.advance_cursor(channel, cursor).map(|()| Value::Null)
        }
        Operation::ChannelCursor(channel) => state.channel_cursor(channel).map(Value::from),
        Operation::PhotonProjectClaimed(project) => {
            Ok(Value::Bool(state.photon_project_claimed(&project)))
        }
        Operation::ChannelStatus(channel, value) => {
            state.channel_status.insert(channel, value);
            Ok(Value::Null)
        }
        Operation::WebhookObserved(channel, event, observed_at) => {
            let status = state
                .channel_status
                .entry(channel)
                .or_insert_with(|| json!({"state":"connected"}));
            let status = status.as_object_mut().ok_or(ErrorCode::BotIo)?;
            status.insert("lastWebhookAt".to_owned(), Value::String(observed_at));
            status.insert("lastWebhookEvent".to_owned(), Value::String(event));
            Ok(Value::Null)
        }
        Operation::AccountAvailable(identity) => {
            retain_enabled_accounts(state, accounts);
            Ok(Value::Bool(!accounts.contains_key(&identity)))
        }
        Operation::Account(channel, identity) => {
            retain_enabled_accounts(state, accounts);
            if accounts
                .get(&identity)
                .is_some_and(|owner| *owner != channel)
            {
                return Err(ErrorCode::BotConflict);
            }
            accounts.insert(identity, channel);
            Ok(Value::Null)
        }
        Operation::Progress(turn, status, reply, messages, error) => state
            .progress_with_messages(turn, status, reply, messages, error)
            .map(|()| Value::Null),
        Operation::Finished(conversation) => {
            state.finished(conversation);
            Ok(Value::Null)
        }
        Operation::Rotate(conversation, turn) => state.rotate(conversation, turn),
        Operation::ChatAdmission(channel, peer, group, mentioned) => {
            state.admit_chat(channel, peer, group, mentioned)
        }
        Operation::ChatGroup(channel, peer) => Ok(Value::Bool(state.chat_group(channel, &peer))),
        Operation::Github(operation) => apply_github(state, *operation),
        Operation::SaveGithub(setup) => state.save_github_channel(*setup, credentials),
        Operation::DeliveryNext(channel) => {
            let pending = state.pending_delivery(channel)?;
            if let Some((turn, _)) = &pending {
                state.delivery(turn.id, DeliveryStatus::Sending)?;
            }
            serde_json::to_value(pending).map_err(|_| ErrorCode::BotIo)
        }
        Operation::Delivery(turn, status) => state.delivery(turn, status).map(|()| Value::Null),
        Operation::Retire(workspaces) => state.retire(&workspaces).map(|()| Value::Null),
        Operation::RecordWorkspace(root, id) => state.record_workspace(&root, &id),
        Operation::ChannelAdmission(workspace) => state
            .check_channel_admission(&workspace)
            .map(|()| Value::Null),
        Operation::CreateStored(channel, secret) => {
            state.create_stored_channel(channel, &secret, credentials)
        }
        Operation::WebhookTurn(workspace, turn) => {
            state.webhook_turn(&workspace, turn).map(|()| Value::Null)
        }
        Operation::CreateWebhook(request) => state.create_webhook_channel(request),
        Operation::WebhookChannel(workspace, channel) => state
            .check_webhook_channel(&workspace, channel)
            .map(|()| Value::Null),
        Operation::Observe(conversation, agent, at, read_started) => {
            state.observe(conversation, &agent, at, read_started);
            Ok(Value::Null)
        }
        Operation::Notify(notification) => {
            let notified = state.notify(*notification, chrono::Utc::now())?;
            serde_json::to_value(notified).map_err(|_| ErrorCode::BotIo)
        }
        Operation::Ticket(operation) => apply_ticket(state, *operation),
        Operation::Follow(operation) => apply_follow(state, *operation),
        Operation::Read(read) => state.read(&read),
        Operation::Sight(root, origin) => {
            serde_json::to_value(state.sight(&root, origin)?).map_err(|_| ErrorCode::BotIo)
        }
        Operation::ReviewPrepared(turn_id, workspace_id) => state
            .review_prepared(turn_id, workspace_id)
            .map(|()| Value::Null),
    }
}

fn prepare_review(
    worktrees: &dyn WorktreeProvisioning,
    workspaces: &dyn WorkspaceRegistry,
    context: &domain::bot::GithubReviewContext,
) -> Result<String, domain::workspace::worktrees::WorktreeCreationError> {
    if let Some(existing) = workspaces
        .get(&context.workspace_id)
        .map_err(|_| review_workspace_error())?
    {
        if existing.archived_at.is_none() && existing.project_id == context.project_id {
            return Ok(existing.workspace_id);
        }
        return Err(review_workspace_error());
    }
    let short = context.head_sha.get(..12).unwrap_or(&context.head_sha);
    let created = worktrees.create(
        &domain::workspace::worktrees::WorktreeCreation {
            linked_work: None,
            cwd: None,
            project_id: Some(context.project_id.clone()),
            workspace_id: Some(context.workspace_id.clone()),
            title: Some(format!(
                "Review {}#{} at {short}",
                context.repository, context.pull_number
            )),
            worktree_slug: Some(format!("github-review-{}-{short}", context.pull_number)),
            ref_name: Some(context.head_ref.clone()),
            base_branch: None,
            branch_name: None,
            action: domain::workspace::worktrees::WorktreeAction::Checkout,
            checkout_source: Some(domain::workspace::worktrees::WorktreeChangeRequest {
                forge: Some("github".to_owned()),
                number: context.pull_number,
                project_path: Some(context.repository.clone()),
                expected_head_sha: Some(context.head_sha.clone()),
                expected_base_sha: Some(context.base_sha.clone()),
            }),
            first_agent_prompt: None,
            expects_initial_agent: false,
            sandbox: None,
        },
        &chrono::Utc::now().to_rfc3339(),
    )?;
    Ok(created.workspace.workspace_id)
}

fn review_workspace_error() -> domain::workspace::worktrees::WorktreeCreationError {
    domain::workspace::worktrees::WorktreeCreationError {
        code: "review_workspace",
        message: "Review Workspace is unavailable".to_owned(),
    }
}

/// A GitHub review channel operation (ADR-321).
enum GithubOperation {
    CheckAdmission(String, ChannelId),
    Channel(String, ChannelId),
    Edit(String, ChannelId),
    DeliverySeen(ChannelId, String),
    Admit(Box<Incoming>, String),
    Publication(BotTurnId, ReviewPublication),
    Event(BotTurnId, domain::bot::review_status::StatusEvent),
    Pending(ChannelId),
    Written(crate::state::StatusWritten),
    TrackedHead(ReviewStatusKey),
    HeadChanged {
        key: ReviewStatusKey,
        before: String,
        after: String,
    },
}

fn apply_github(state: &mut State, operation: GithubOperation) -> Result<Value, ErrorCode> {
    match operation {
        GithubOperation::CheckAdmission(workspace, channel) => state
            .check_github_channel_admission(&workspace, channel)
            .map(|()| Value::Null),
        GithubOperation::Channel(workspace, channel) => {
            serde_json::to_value(state.github_channel(&workspace, channel)?)
                .map_err(|_| ErrorCode::BotIo)
        }
        GithubOperation::Edit(workspace, channel) => {
            serde_json::to_value(state.github_channel_for_edit(&workspace, channel)?)
                .map_err(|_| ErrorCode::BotIo)
        }
        GithubOperation::DeliverySeen(channel, delivery) => {
            Ok(json!(state.github_delivery_seen(channel, &delivery)))
        }
        GithubOperation::Admit(incoming, delivery) => {
            state.accept_github_review(*incoming, delivery)
        }
        GithubOperation::Publication(turn, outcome) => state
            .review_publication(turn, outcome)
            .map(|()| Value::Null),
        GithubOperation::Event(turn, event) => {
            state.review_status_event(turn, event).map(|()| Value::Null)
        }
        GithubOperation::Pending(channel) => {
            serde_json::to_value(state.review_status_pending(channel)).map_err(|_| ErrorCode::BotIo)
        }
        GithubOperation::Written(written) => {
            state.review_status_written(&written);
            Ok(Value::Null)
        }
        GithubOperation::TrackedHead(key) => Ok(json!(state.tracked_review_head(&key))),
        GithubOperation::HeadChanged { key, before, after } => state
            .review_head_changed(&key, &before, &after)
            .map(|()| Value::Null),
    }
}

fn apply_ticket(state: &mut State, operation: TicketOperation) -> Result<Value, ErrorCode> {
    let now = chrono::Utc::now();
    match operation {
        TicketOperation::Open(request) => {
            serde_json::to_value(state.open_ticket(request, now)?).map_err(|_| ErrorCode::BotIo)
        }
        TicketOperation::Assign(request) => {
            state.assign_ticket(&request, now).map(|()| Value::Null)
        }
        TicketOperation::Abandon(root, ticket) => {
            state.abandon_ticket(&root, ticket).map(|()| Value::Null)
        }
        TicketOperation::Report(report) => {
            serde_json::to_value(state.report_progress(&report, now)?).map_err(|_| ErrorCode::BotIo)
        }
        TicketOperation::Update(root, ticket, update) => {
            state.update_ticket(&root, ticket, &update, now)
        }
        TicketOperation::CloseFinished(root, ticket) => {
            serde_json::to_value(state.close_finished_ticket(&root, ticket, now)?)
                .map_err(|_| ErrorCode::BotIo)
        }
        TicketOperation::RemoveOrphaned(root, ticket) => state
            .remove_orphaned_ticket(&root, ticket, now)
            .map(Value::Bool),
        TicketOperation::Reopen(root, ticket, agent) => state
            .reopen_ticket(&root, ticket, &agent, now)
            .map(Value::Bool),
    }
}

fn apply_follow(state: &mut State, operation: FollowOperation) -> Result<Value, ErrorCode> {
    let now = chrono::Utc::now();
    let encoded = |value: Vec<Delivery>| serde_json::to_value(value).map_err(|_| ErrorCode::BotIo);
    match operation {
        FollowOperation::Observe(read) => encoded(state.observe_pull(&read, now)?),
        FollowOperation::Confirm(root, ticket, snapshot) => {
            serde_json::to_value(state.authors_to_confirm(&root, ticket, &snapshot)?)
                .map_err(|_| ErrorCode::BotIo)
        }
        FollowOperation::Failed(root, ticket, number, error, missing) => state
            .pull_failed(&root, ticket, number, &error, missing, now)
            .map(|()| Value::Null),
        FollowOperation::Settle(root, ticket, live) => {
            encoded(state.settle_pending(&root, ticket, &live, now)?)
        }
        FollowOperation::Delivered(root, ticket, ids, sent) => state
            .delivered(&root, ticket, &ids, sent, now)
            .map(|()| Value::Null),
        FollowOperation::Undelivered(root, ticket, failed, busy) => state
            .undelivered(&root, ticket, &failed, &busy, now)
            .map(|()| Value::Null),
        FollowOperation::Answer(request) => state.answer_ticket(&request, now),
    }
}

/// Publish the tickets the follower serves, if they changed; none while stopping or frozen.
fn publish_follows(bots: &Bots, state: &State, stopping: bool) {
    let targets = if stopping || state.frozen {
        Vec::new()
    } else {
        state.follow_targets(chrono::Utc::now())
    };
    bots.0.follows.send_if_modified(|current| {
        let changed = *current != targets;
        if changed {
            *current = targets;
        }
        changed
    });
}

/// Publish the Bots the center may reach, if they changed; none while stopping or frozen.
fn publish_webhooks(bots: &Bots, state: &State, stopping: bool) {
    let hub = if stopping || state.frozen {
        Vec::new()
    } else {
        state.webhook_bots()
    };
    bots.0.webhooks.send_if_modified(|current| {
        let changed = *current != hub;
        if changed {
            *current = hub;
        }
        changed
    });
}

fn retain_enabled_accounts(state: &State, accounts: &mut BTreeMap<String, ChannelId>) {
    let enabled: BTreeSet<_> = state
        .channels()
        .into_iter()
        .map(|channel| channel.id)
        .collect();
    accounts.retain(|_, id| enabled.contains(id));
}

fn refresh_channels(
    bots: &Bots,
    desired: Vec<Channel>,
    credentials: &Arc<dyn Credentials>,
    tasks: &TaskTracker,
    running: &mut BTreeMap<ChannelId, (Channel, CancellationToken)>,
) {
    running.retain(|id, (channel, cancel)| {
        let keep = desired
            .iter()
            .any(|desired| desired.id == *id && desired.config == channel.config);
        if !keep {
            cancel.cancel();
        }
        keep
    });
    for channel in desired {
        // The center pulls a Webhook channel's replies; no transport runs for it.
        if matches!(
            channel.config,
            domain::bot::ChannelConfig::Builtin | domain::bot::ChannelConfig::Webhook { .. }
        ) || running.contains_key(&channel.id)
        {
            continue;
        }
        let cancel = bots.0.cancellation.child_token();
        tasks.spawn(crate::channels::run(
            bots.clone(),
            channel.clone(),
            credentials.clone(),
            cancel.clone(),
        ));
        running.insert(channel.id, (channel, cancel));
    }
}

#[cfg(test)]
mod tests;
