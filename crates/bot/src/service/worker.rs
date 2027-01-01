//! The Bot worker loop: serving commands, applying operations to the state and publishing its views.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::time::Duration;

use domain::bot::review_status::ReviewStatusKey;
use domain::bot::{Channel, DeliveryStatus};
use domain::{BotTurnId, ChannelId};
use model::ErrorCode;
use model::workspace::registry::WorkspaceRegistry;
use model::workspace::worktrees::WorktreeProvisioning;
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::channels::Incoming;
use crate::ports::{Credentials, Executor};
use crate::state::{ReviewPreparation, ReviewPublication, State};
use domain::bot::follow::Delivery;

use super::{Bots, Command, FollowOperation, Operation, TicketOperation};

pub(super) async fn serve(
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

pub(super) fn run_session_actions(
    state: &mut State,
    executor: &Arc<dyn Executor>,
    tasks: &TaskTracker,
) {
    for (owner, action) in std::mem::take(&mut state.session_actions) {
        let executor = executor.clone();
        tasks.spawn(async move {
            let _ = executor.execute(owner, action).await;
        });
    }
}

/// Start what one round of the worker produced: review checkouts, runs, endpoint releases
/// and session actions.
pub(super) fn spawn_work(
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

pub(super) fn spawn_review_preparations(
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

pub(super) fn apply(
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

pub(super) fn prepare_review(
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

pub(super) fn review_workspace_error() -> domain::workspace::worktrees::WorktreeCreationError {
    domain::workspace::worktrees::WorktreeCreationError {
        code: "review_workspace",
        message: "Review Workspace is unavailable".to_owned(),
    }
}

/// A GitHub review channel operation (ADR-321).
pub(super) enum GithubOperation {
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

pub(super) fn apply_github(
    state: &mut State,
    operation: GithubOperation,
) -> Result<Value, ErrorCode> {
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

pub(super) fn apply_ticket(
    state: &mut State,
    operation: TicketOperation,
) -> Result<Value, ErrorCode> {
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

pub(super) fn apply_follow(
    state: &mut State,
    operation: FollowOperation,
) -> Result<Value, ErrorCode> {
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
pub(super) fn publish_follows(bots: &Bots, state: &State, stopping: bool) {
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
pub(super) fn publish_webhooks(bots: &Bots, state: &State, stopping: bool) {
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

pub(super) fn retain_enabled_accounts(state: &State, accounts: &mut BTreeMap<String, ChannelId>) {
    let enabled: BTreeSet<_> = state
        .channels()
        .into_iter()
        .map(|channel| channel.id)
        .collect();
    accounts.retain(|_, id| enabled.contains(id));
}

pub(super) fn refresh_channels(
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
