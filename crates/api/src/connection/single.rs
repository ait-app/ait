//! Four bounded capability workers behind one physical, connection-owned socket.
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{StreamExt, future::BoxFuture, stream::FuturesUnordered};
use metadata::server::protocol::HEARTBEAT_METHOD;
use model::outbound::{Outbound, QueueError};
use model::server::SubscriptionReleaseRequest;
use model::server::{ClientMessage, ErrorCode, valid_id};
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use super::{ConnectionSubscriptions, Frames, Incoming, Peer, chunks, error, process_message};
use crate::Shared;

// Workspace bootstrap sends several reads per group before the first response arrives.
const WORKER_QUEUE_CAPACITY: usize = 16;
const RELEASE_QUEUE_CAPACITY: usize = 32;

enum Work {
    Message(Incoming, Instant),
    Release(String, oneshot::Sender<()>),
}

pub(super) async fn read(
    stream: Frames,
    state: &Arc<Shared>,
    lanes: &[Outbound; 4],
    peer: &Peer<'_>,
    mut subscriptions: ConnectionSubscriptions,
) -> Result<(), QueueError> {
    let provider = ConnectionSubscriptions {
        provider: std::mem::take(&mut subscriptions.provider),
        ..Default::default()
    };
    let (metadata_tx, metadata_rx) = mpsc::channel(WORKER_QUEUE_CAPACITY);
    let (terminal_tx, terminal_rx) = mpsc::channel(WORKER_QUEUE_CAPACITY);
    let (files_tx, files_rx) = mpsc::channel(WORKER_QUEUE_CAPACITY);
    let (provider_tx, provider_rx) = mpsc::channel(WORKER_QUEUE_CAPACITY);
    let [
        (metadata_release, metadata_cleanup),
        (terminal_release, terminal_cleanup),
        (files_release, files_cleanup),
        (provider_release, provider_cleanup),
    ] = std::array::from_fn(|_| mpsc::channel(RELEASE_QUEUE_CAPACITY));
    let cancel = CancellationToken::new();
    let contexts = lanes.each_ref().map(|outbound| WorkerContext {
        state,
        outbound,
        peer,
        cancel: &cancel,
    });
    let reader = async {
        let result = route(
            stream,
            &contexts[0],
            [metadata_tx, terminal_tx, files_tx, provider_tx],
            [
                metadata_release,
                terminal_release,
                files_release,
                provider_release,
            ],
        )
        .await;
        cancel.cancel();
        result
    };
    tokio::try_join!(
        reader,
        worker(metadata_rx, metadata_cleanup, subscriptions, &contexts[0]),
        worker(
            terminal_rx,
            terminal_cleanup,
            ConnectionSubscriptions::default(),
            &contexts[1]
        ),
        worker(
            files_rx,
            files_cleanup,
            ConnectionSubscriptions::default(),
            &contexts[2]
        ),
        worker(provider_rx, provider_cleanup, provider, &contexts[3])
    )?;
    Ok(())
}

struct WorkerContext<'a> {
    state: &'a Arc<Shared>,
    outbound: &'a Outbound,
    peer: &'a Peer<'a>,
    cancel: &'a CancellationToken,
}

async fn worker(
    mut receiver: mpsc::Receiver<Work>,
    mut cleanup: mpsc::Receiver<Work>,
    mut subscriptions: ConnectionSubscriptions,
    context: &WorkerContext<'_>,
) -> Result<(), QueueError> {
    let mut poll = tokio::time::interval(Duration::from_millis(40));
    poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut expiry = tokio::time::interval(Duration::from_secs(30));
    loop {
        let work = tokio::select! {
            biased;
            () = context.cancel.cancelled() => return Ok(()),
            work = cleanup.recv() => match work { Some(work) => work, None => return Ok(()) },
            _ = poll.tick(), if !subscriptions.terminals.is_empty() || !subscriptions.voice.is_empty() => {
                subscriptions.terminals.poll(&context.state.terminal, context.outbound).await?;
                if let Some(speech) = &context.state.voice.speech {
                    subscriptions.voice.poll(speech, &context.state.runtime, context.outbound)?;
                }
                continue;
            },
            work = receiver.recv() => match work { Some(work) => work, None => return Ok(()) },
            _ = expiry.tick() => { subscriptions.filesystem.files.prune_uploads(); continue; },
        };
        match work {
            Work::Release(id, done) => {
                subscriptions.release(&id);
                let _ = done.send(());
            }
            Work::Message(message, admitted_at) => {
                let started = Instant::now();
                let span = match &message {
                    Incoming::Text(
                        ClientMessage::Request {
                            request_id, method, ..
                        },
                        _,
                    ) => {
                        tracing::info_span!(
                            "dispatch",
                            request_id,
                            method,
                            queue_ms = admitted_at.elapsed().as_secs_f64() * 1000.0
                        )
                    }
                    _ => tracing::Span::none(),
                };
                let result = tokio::select! {
                    () = context.cancel.cancelled() => return Ok(()),
                    result = process_message(Some(Ok(message)), context.state, context.outbound,
                        context.peer, &mut subscriptions) => result?,
                };
                if !span.is_disabled() {
                    span.in_scope(|| {
                        tracing::info!(
                            phase = "execution",
                            execution_ms = started.elapsed().as_secs_f64() * 1000.0,
                            "RPC execution completed"
                        );
                    });
                }
                if result.is_break() {
                    context.cancel.cancel();
                    return Ok(());
                }
            }
        }
    }
}

async fn route(
    mut stream: Frames,
    context: &WorkerContext<'_>,
    senders: [mpsc::Sender<Work>; 4],
    cleanup: [mpsc::Sender<Work>; 4],
) -> Result<(), QueueError> {
    let mut assembly = chunks::Assembly::default();
    let mut releases: FuturesUnordered<BoxFuture<'static, Result<(), QueueError>>> =
        FuturesUnordered::new();
    loop {
        let message = tokio::select! {
            () = context.cancel.cancelled() => return Ok(()),
            () = context.state.cancellation.cancelled() => return Ok(()),
            Some(result) = releases.next() => { result?; continue; },
            message = chunks::next(&mut stream, &mut assembly, context.outbound) => match message {
                Some(Ok(message)) => message,
                Some(Err(code)) => { error(context.outbound, None, code)?; return Ok(()); },
                None => return Ok(()),
            },
        };
        if let Incoming::Text(
            ClientMessage::Request {
                request_id,
                method,
                params,
            },
            _,
        ) = &message
        {
            if !valid_id(request_id) {
                return error(context.outbound, None, ErrorCode::InvalidMessage);
            }
            if let Err(code) = validate_request(method, context) {
                reject_negotiation(context, request_id, method, code)?;
                continue;
            }
            if method == "connection.ping" {
                context.outbound.respond(
                    request_id.clone(),
                    metadata::server::rpc::server::ping(params.clone())
                        .map_err(|_| ErrorCode::InvalidMessage),
                )?;
                continue;
            }
            if method == "subscription.release.request" {
                let Ok(release) =
                    serde_json::from_value::<SubscriptionReleaseRequest>(params.clone())
                else {
                    error(
                        context.outbound,
                        Some(request_id.clone()),
                        ErrorCode::InvalidMessage,
                    )?;
                    continue;
                };
                if !valid_id(&release.subscription_id) {
                    error(
                        context.outbound,
                        Some(request_id.clone()),
                        ErrorCode::InvalidMessage,
                    )?;
                    continue;
                }
                enqueue_release(
                    request_id,
                    release,
                    &cleanup,
                    &mut releases,
                    context.outbound,
                )?;
                continue;
            }
        }
        admit(&senders, message, context.outbound)?;
    }
}

fn enqueue_release(
    request_id: &str,
    release: SubscriptionReleaseRequest,
    cleanup: &[mpsc::Sender<Work>; 4],
    releases: &mut FuturesUnordered<BoxFuture<'static, Result<(), QueueError>>>,
    outbound: &Outbound,
) -> Result<(), QueueError> {
    if releases.len() >= RELEASE_QUEUE_CAPACITY {
        reject_release(
            outbound,
            request_id,
            "subscription_releases",
            RELEASE_QUEUE_CAPACITY,
        )?;
        return Ok(());
    }
    let slots: Result<Vec<_>, _> = cleanup.iter().map(mpsc::Sender::try_reserve).collect();
    let Ok(slots) = slots else {
        reject_release(
            outbound,
            request_id,
            "subscription_release_queue",
            RELEASE_QUEUE_CAPACITY,
        )?;
        return Ok(());
    };
    let mut done = Vec::with_capacity(4);
    for slot in slots {
        let (tx, rx) = oneshot::channel();
        slot.send(Work::Release(release.subscription_id.clone(), tx));
        done.push(rx);
    }
    let outbound = outbound.clone();
    let request_id = request_id.to_owned();
    let started = Instant::now();
    releases.push(Box::pin(async move {
        for receiver in done {
            receiver.await.map_err(|_| QueueError::Full)?;
        }
        tracing::info!(
            method = "subscription.release.request",
            elapsed_ms = started.elapsed().as_secs_f64() * 1000.0,
            "Subscription cleanup completed"
        );
        outbound.respond(
            request_id,
            Ok(serde_json::json!({"subscriptionId":release.subscription_id})),
        )
    }));
    Ok(())
}

fn reject_release(
    outbound: &Outbound,
    request_id: &str,
    resource: &'static str,
    limit: usize,
) -> Result<(), QueueError> {
    tracing::warn!(
        resource,
        method = "subscription.release.request",
        request_id,
        limit,
        "Resource budget exhausted"
    );
    error(
        outbound,
        Some(request_id.to_owned()),
        ErrorCode::ResourceExhausted,
    )
}

fn validate_request(method: &str, context: &WorkerContext<'_>) -> Result<(), ErrorCode> {
    // These fast paths finish here without entering a worker's request dispatcher.
    if matches!(method, "connection.ping" | "subscription.release.request")
        && let Some(guest) = context.peer.guest
        && !super::policy::accepts(guest, method, model::methods::InboundKind::Request)
    {
        super::policy::record_denial(guest, context.state, method);
        return Err(ErrorCode::Forbidden);
    }
    super::validation::request(
        method,
        &context.state.info.implemented_capabilities,
        &context.peer.capabilities,
    )
}

fn reject_negotiation(
    context: &WorkerContext<'_>,
    request_id: &str,
    method: &str,
    code: ErrorCode,
) -> Result<(), QueueError> {
    tracing::info_span!(
        "rpc",
        method,
        request_id,
        resource = "capability_negotiation",
        installed = context
            .state
            .info
            .capabilities
            .iter()
            .any(|name| name == method),
        negotiated = context.peer.capabilities.iter().any(|name| name == method),
    )
    .in_scope(|| error(context.outbound, Some(request_id.to_owned()), code))
}

fn admit(
    senders: &[mpsc::Sender<Work>; 4],
    message: Incoming,
    outbound: &Outbound,
) -> Result<(), QueueError> {
    let lane = lane(&message);
    let refused = match senders[lane].try_send(Work::Message(message, Instant::now())) {
        Ok(()) => return Ok(()),
        Err(mpsc::error::TrySendError::Full(Work::Message(
            Incoming::Text(ClientMessage::Event { method, .. }, _),
            _,
        ))) if method == HEARTBEAT_METHOD => {
            // The next heartbeat carries a complete activity snapshot again.
            return Ok(());
        }
        Err(failure) => failure.into_inner(),
    };
    match refused {
        Work::Message(
            Incoming::Text(
                ClientMessage::Request {
                    request_id, method, ..
                },
                _,
            ),
            _,
        ) => tracing::info_span!(
            "rpc",
            method = %method,
            request_id = %request_id,
            capability_lane = lane,
            resource = "capability_queue",
            queue_capacity = WORKER_QUEUE_CAPACITY,
        )
        .in_scope(|| error(outbound, Some(request_id), ErrorCode::ResourceExhausted)),
        work => {
            // Log only method names from the daemon's declared catalog.
            let method = match work {
                Work::Message(
                    Incoming::Text(
                        ClientMessage::Event { method, .. }
                        | ClientMessage::Response { method, .. },
                        _,
                    ),
                    _,
                ) => super::validation::lookup(&method).map(|spec| spec.capability),
                _ => None,
            };
            tracing::warn!(
                resource = "capability_queue",
                capability_lane = lane,
                queue_capacity = WORKER_QUEUE_CAPACITY,
                method,
                "Resource budget exhausted"
            );
            Err(QueueError::Full)
        }
    }
}

fn lane(message: &Incoming) -> usize {
    let method = match message {
        Incoming::Text(
            ClientMessage::Request { method, .. }
            | ClientMessage::Event { method, .. }
            | ClientMessage::Response { method, .. },
            _,
        ) => method,
        Incoming::Binary(bytes) => {
            return if bytes.first().is_some_and(|byte| *byte < 0x10) {
                1
            } else {
                2
            };
        }
        Incoming::Text(ClientMessage::Hello(_), _) => return 0,
    };
    if terminal::capabilities::implemented_methods().any(|spec| spec.name == method)
        || voice::capabilities::implemented_methods().any(|spec| spec.name == method)
    {
        return 1;
    }
    if filesystem::capabilities::implemented_methods().any(|spec| spec.name == method) {
        return 2;
    }
    if provider::capabilities::implemented_methods().any(|spec| spec.name == method) {
        return if file_operation(method) { 2 } else { 3 };
    }
    if metadata::capabilities::implemented_methods().any(|spec| spec.name == method)
        && file_operation(method)
    {
        return 2;
    }
    // Keep Bot configuration on the SDK's file lane and its split hello within 64 methods.
    if matches!(
        method.as_str(),
        "bot.chat.list.request" | "bot.chat.update.request" | "bot.context.reset.request"
    ) {
        return 2;
    }
    // Waits on external platforms or the center, which must not stall ordinary workspace requests.
    if [
        "feishu", "lark", "telegram", "weixin", "qq", "imessage", "webhook", "github",
    ]
    .iter()
    .any(|platform| method.starts_with(&format!("bot.channel.{platform}.")))
    {
        return 2;
    }
    0
}

/// Owner-declared methods that run long checkout, clone or skill installation work keep the
/// file-operation lane, so they cannot block ordinary directory reads or native Agent requests.
fn file_operation(method: &str) -> bool {
    const PREFIXES: [&str; 5] = [
        "agent.skills.",
        "workspace.worktree.",
        "workspace.recovery.",
        "workspace.github.",
        "project.github.",
    ];
    PREFIXES.iter().any(|prefix| method.starts_with(prefix))
}

#[cfg(test)]
mod tests;
