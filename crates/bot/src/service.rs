//! Bounded, connection-independent Bot runtime and daemon lifecycle.

mod channels;
mod tickets;
mod worker;

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock, Weak};
use std::time::Duration;

use domain::bot::notification::Notification;
use domain::bot::review_status::ReviewStatusKey;
use domain::bot::ticket::TicketUpdate;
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
use crate::state::{GithubSave, ReviewPublication, State, StoredChannel};
use crate::tickets::{AssignTicket, OpenTicket, WorkerReport};
use domain::bot::follow::Delivery;
use domain::forge::PullSnapshot;

use worker::{GithubOperation, serve};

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

#[cfg(test)]
mod tests;
