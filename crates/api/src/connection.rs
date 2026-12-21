use std::ops::ControlFlow;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{CloseFrame, Message, close_code};
use futures_util::stream::BoxStream;
use futures_util::{Sink, SinkExt, Stream, StreamExt};
use model::methods::InboundKind;
use model::methods::{Method, split};
use model::outbound::{Frame, Outbound, QueueError};
use model::server::{ClientMessage, ErrorCode, Hello, ServerMessage, valid_id};
use model::{Context, Request};
use tokio::time::timeout;
use tracing::Instrument;

use crate::Shared;
use crate::guest::Session as Guest;
use crate::guest::policy::{self, Decision, EventDecision};

pub(super) mod bridge;
mod chunks;
mod creation_receipts;
mod dispatch;
pub(super) mod rpc;
mod single;
mod timeline_export;
pub(crate) mod validation;
mod workspace_archive;
mod workspace_creation;

const HELLO_TIMEOUT: Duration = Duration::from_secs(10);
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(1);
pub(super) const MAX_SUBSCRIPTIONS: usize = 16;

/// Inbound business messages of one connection: a WebSocket, or an in-process Hub session.
type Frames = BoxStream<'static, Result<Message, axum::Error>>;

#[derive(Default)]
pub(super) struct ConnectionSubscriptions {
    metadata: metadata::connection::Connection,
    filesystem: filesystem::connection::Connection,
    terminals: terminal::connection::TerminalConnection,
    provider: provider::connection::Connection,
    voice: voice::connection::Connection,
    browser: browser::connection::Connection,
}

impl ConnectionSubscriptions {
    fn len(&self) -> usize {
        self.metadata
            .len()
            .saturating_add(self.filesystem.len())
            .saturating_add(self.terminals.len())
            .saturating_add(self.provider.len())
            .saturating_add(self.browser.len())
    }

    fn release(&mut self, id: &str) {
        self.metadata.release(id);
        self.filesystem.release(id);
        self.terminals.release(id);
        self.provider.release(id);
        self.browser.release(id);
    }
}

/// Negotiated capabilities and the confinement of one physical connection.
///
/// Built once after the hello and borrowed by every message of the connection.
pub(super) struct Peer<'a> {
    capabilities: Vec<String>,
    guest: Option<&'a Guest>,
    /// The center's automation session, confined to [`crate::automation::policy`].
    automation: bool,
}

/// Who a connection runs as.
#[derive(Debug)]
pub(crate) enum Admitted {
    /// The Host owner.
    Owner,
    /// A visiting account confined to one share.
    Guest(Box<Guest>),
    /// The center's automation session.
    Automation(crate::automation::Session),
}

impl Admitted {
    fn guest(&self) -> Option<&Guest> {
        match self {
            Self::Guest(guest) => Some(guest),
            Self::Owner | Self::Automation(_) => None,
        }
    }

    /// Cancelled when the connection must end: a revoked share or disabled automation.
    fn revoked(&self) -> tokio_util::sync::CancellationToken {
        match self {
            Self::Guest(guest) => guest.cancellation().clone(),
            Self::Automation(session) => session.cancellation().clone(),
            Self::Owner => tokio_util::sync::CancellationToken::new(),
        }
    }
}

fn websocket_frame(frame: Frame) -> Message {
    match frame {
        Frame::Text(text) => Message::Text(text.into()),
        Frame::Binary(bytes) => Message::Binary(bytes.into()),
    }
}

/// Serve one upgraded WebSocket: axum's, or the compressed one of [`crate::deflate`].
pub(super) async fn serve<S>(socket: S, state: Arc<Shared>)
where
    S: Stream<Item = Result<Message, axum::Error>> + Sink<Message> + Send + 'static,
{
    let (sink, stream) = socket.split();
    serve_frames(
        sink,
        stream.boxed(),
        state,
        Admitted::Owner,
        Some(WRITE_TIMEOUT),
    )
    .await;
}

/// Serve one connection over any message transport. The WebSocket upgrade and
/// the in-process Hub bridge share this, so both apply identical protocol and
/// guest confinement.
///
/// A socket write failing to complete within `write_timeout` ends the connection.
/// Without one (in-process Hub sessions, which wait for their peer's credit), a
/// write waits until the connection stops; the bounded outbound queue still
/// ends a connection that falls too far behind.
pub(super) async fn serve_frames<K>(
    mut sink: K,
    mut stream: Frames,
    state: Arc<Shared>,
    admitted: Admitted,
    write_timeout: Option<Duration>,
) where
    K: Sink<Message> + Unpin + Send,
{
    let hello = tokio::select! {
        () = state.cancellation.cancelled() => return,
        result = timeout(HELLO_TIMEOUT, receive(&mut stream)) => if let Ok(Some(Ok(Incoming::Text(ClientMessage::Hello(hello), _)))) = result {
            hello
        } else {
                let error = ServerMessage::Error {
                    request_id: None,
                    code: ErrorCode::InvalidMessage,
                    message: "Expected client hello".to_owned(),
                    retryable: false,
                };
                if let Ok(text) = serde_json::to_string(&error) {
                    let _ = timeout(WRITE_TIMEOUT,sink.send(Message::Text(text.into()))).await;
                }
                let _ = timeout(CLOSE_TIMEOUT,sink.close()).await;
                return;
        },
    };
    let (lanes, mut receiver) = if hello.requires_single_connection() {
        let (lanes, receiver) = Outbound::fair();
        (lanes, Receiver::Fair(receiver))
    } else {
        let (outbound, receiver) = Outbound::new();
        (
            std::array::from_fn(|_| outbound.clone()),
            Receiver::Legacy(receiver),
        )
    };
    let outbound = &lanes[0];
    let outbound_failure = outbound.failure();
    let stopped = tokio_util::sync::CancellationToken::new();
    let writer = async {
        loop {
            let queued = tokio::select! {
                biased;
                () = stopped.cancelled() => break,
                queued = receiver.recv() => match queued { Some(queued) => queued, None => break },
            };
            let response_queue_ms = queued.enqueued_at.elapsed().as_secs_f64() * 1000.0;
            let write_started = std::time::Instant::now();
            let message = websocket_frame(queued.message);
            let sent = if let Some(limit) = write_timeout {
                matches!(timeout(limit, sink.send(message)).await, Ok(Ok(())))
            } else {
                tokio::select! {
                    () = stopped.cancelled() => false,
                    sent = sink.send(message) => sent.is_ok(),
                }
            };
            if let Some(request_id) = &queued.request_id {
                tracing::info!(
                    request_id,
                    phase = "response",
                    response_queue_ms,
                    write_ms = write_started.elapsed().as_secs_f64() * 1000.0,
                    delivered = sent,
                    "RPC response delivery"
                );
            }
            if !sent {
                break;
            }
        }
        stopped.cancel();
        let _ = timeout(CLOSE_TIMEOUT, async {
            // Flush already bounded diagnostic/error/status messages before closing.
            while let Ok(queued) = receiver.try_recv() {
                sink.send(websocket_frame(queued.message)).await?;
            }
            sink.send(Message::Close(Some(CloseFrame {
                code: close_code::AWAY,
                reason: "connection closing".into(),
            })))
            .await
        })
        .await;
    };
    // A guest connection ends as soon as its share stops admitting it, and an
    // automation connection as soon as no Bot has an enabled Webhook channel.
    let revoked = admitted.revoked();
    let reader = async {
        tokio::select! {
            () = stopped.cancelled() => {},
            () = outbound_failure.cancelled() => {},
            () = revoked.cancelled() => {},
            () = policy::time_boundary(admitted.guest()) => {},
            _ = read(stream, &state, &lanes, hello, &admitted) => {},
        }
        stopped.cancel();
    };
    // Both halves are scoped to this tracked upgrade; neither can outlive its connection.
    tokio::join!(writer, reader);
    // Release connection-owned observers, including pending Agent waits, on clean disconnect.
    outbound_failure.cancel();
}

/// The capability clients that know the origins of Bot ticket inputs offer (ADR-287); timeline
/// pages for other clients omit those origins, which their closed origin schema would reject.
const TICKET_ORIGINS_CAPABILITY: &str = "bot.ticket.answer.request";

enum Receiver {
    Legacy(tokio::sync::mpsc::Receiver<model::outbound::Queued>),
    Fair(model::outbound::FairReceiver),
}

impl Receiver {
    async fn recv(&mut self) -> Option<model::outbound::Queued> {
        match self {
            Self::Legacy(receiver) => receiver.recv().await,
            Self::Fair(receiver) => receiver.recv().await,
        }
    }
    fn try_recv(
        &mut self,
    ) -> Result<model::outbound::Queued, tokio::sync::mpsc::error::TryRecvError> {
        match self {
            Self::Legacy(receiver) => receiver.try_recv(),
            Self::Fair(receiver) => receiver.try_recv(),
        }
    }
}

async fn read(
    mut stream: Frames,
    state: &Arc<Shared>,
    lanes: &[Outbound; 4],
    hello: Hello,
    admitted: &Admitted,
) -> Result<(), QueueError> {
    let guest = admitted.guest();
    let outbound = &lanes[0];
    let capabilities = match hello.negotiate_available(&state.info.capabilities) {
        Ok(capabilities) => capabilities,
        Err(code) => return error(outbound, None, code),
    };
    let session = state.metadata.session_events.connect();
    let info = guest.map_or_else(
        || state.info(),
        |session| policy::server_info(session, state),
    );
    outbound.send(&ServerMessage::ServerInfo {
        info: Box::new(info),
        share_permission: guest.map(crate::guest::Session::permission),
        connection_id: session.id().to_owned(),
        negotiated_capabilities: capabilities.clone(),
    })?;
    let peer = Peer {
        capabilities,
        guest,
        automation: matches!(admitted, Admitted::Automation(_)),
    };
    let mut subscriptions = ConnectionSubscriptions {
        metadata: metadata::connection::Connection::new(session),
        provider: provider::connection::Connection::new(&hello.client_id).with_ticket_origins(
            peer.capabilities
                .iter()
                .any(|capability| capability == TICKET_ORIGINS_CAPABILITY),
        ),
        ..Default::default()
    };
    if hello.requires_single_connection() {
        return Box::pin(single::read(stream, state, lanes, &peer, subscriptions)).await;
    }
    let mut assembly = chunks::Assembly::default();
    let mut terminal_poll = tokio::time::interval(Duration::from_millis(40));
    terminal_poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut upload_expiry = tokio::time::interval(Duration::from_secs(30));
    loop {
        let message = tokio::select! {
            biased;
            () = state.cancellation.cancelled() => {
                subscriptions.metadata.draining(outbound)?;
                return Ok(());
            },
            _ = terminal_poll.tick(), if !subscriptions.terminals.is_empty() || !subscriptions.voice.is_empty() => {
                subscriptions.terminals.poll(&state.terminal, outbound).await?;
                subscriptions.voice.poll(&state.voice.speech, &state.runtime, outbound)?;
                continue;
            },
            message = chunks::next(&mut stream, &mut assembly, outbound) => message,
            _ = upload_expiry.tick() => {
                subscriptions.filesystem.files.prune_uploads();
                continue;
            },
        };
        if process_message(message, state, outbound, &peer, &mut subscriptions)
            .await?
            .is_break()
        {
            return Ok(());
        }
    }
}

async fn process_file_frame(
    mut bytes: Vec<u8>,
    state: &Shared,
    outbound: &Outbound,
    subscriptions: &mut ConnectionSubscriptions,
) -> Result<ControlFlow<()>, QueueError> {
    let acknowledged = matches!(bytes.first(), Some(0x40..=0x42));
    if acknowledged {
        bytes[0] -= 0x30;
    }
    let Some((id, frame)) = filesystem::files::protocol::file_transfer::decode(&bytes) else {
        error(outbound, None, ErrorCode::InvalidMessage)?;
        return Ok(ControlFlow::Break(()));
    };
    subscriptions
        .filesystem
        .files
        .frame(id.clone(), frame, &state.filesystem, outbound)
        .await?;
    if acknowledged {
        outbound.send(&ServerMessage::Event {
            method: "connection.upload.ack".to_owned(),
            params: serde_json::json!({"requestId": id, "opcode": bytes[0]}),
        })?;
    }
    Ok(ControlFlow::Continue(()))
}

/// Apply a terminal input or resize frame. Watching a terminal does not let a guest
/// type into or resize it unless they own it or have a whole-node grant.
async fn terminal_frame(
    bytes: &[u8],
    state: &Shared,
    guest: Option<&Guest>,
    terminals: &mut terminal::connection::TerminalConnection,
) -> Result<(), ErrorCode> {
    if let Some(guest) = guest {
        policy::terminals::owned(guest, terminals.binary_target(bytes)?).inspect_err(|_| {
            policy::record_denial(guest, state, "terminal.input");
        })?;
    }
    terminals.binary(bytes, &state.terminal).await
}

#[tracing::instrument(
    name = "event",
    skip_all,
    fields(method = "terminal.input", opcode = bytes.first().copied())
)]
async fn process_terminal_frame(
    bytes: &[u8],
    state: &Shared,
    outbound: &Outbound,
    peer: &Peer<'_>,
    terminals: &mut terminal::connection::TerminalConnection,
) -> Result<(), QueueError> {
    let result = if peer
        .capabilities
        .iter()
        .any(|method| method == "terminal.input")
    {
        terminal_frame(bytes, state, peer.guest, terminals).await
    } else {
        Err(ErrorCode::UnsupportedCapability)
    };
    if let Err(code) = result {
        error(outbound, None, code)?;
    }
    Ok(())
}

/// Deliver a client response to the pending server request it answers, or refuse it.
fn process_response(
    (request_id, method, params): (Option<String>, String, serde_json::Value),
    state: &Shared,
    outbound: &Outbound,
    peer: &Peer<'_>,
    subscriptions: &mut ConnectionSubscriptions,
) -> Result<(), QueueError> {
    let capabilities = peer.capabilities.as_slice();
    if peer
        .guest
        .is_some_and(|guest| !policy::accepts(guest, &method, InboundKind::Response))
    {
        error(outbound, request_id, ErrorCode::Forbidden)?;
    } else if method == "browser.automation.execute.response"
        && capabilities.iter().any(|name| name == &method)
    {
        if let Some(id) = request_id {
            subscriptions
                .browser
                .receive(&state.browser.broker, &id, params);
        } else {
            error(outbound, None, ErrorCode::InvalidMessage)?;
        }
    } else {
        let code = validation::placeholder(&method, InboundKind::Response, capabilities);
        error(outbound, request_id, code)?;
    }
    Ok(())
}

async fn process_message(
    message: Option<Result<Incoming, ErrorCode>>,
    state: &Arc<Shared>,
    outbound: &Outbound,
    peer: &Peer<'_>,
    subscriptions: &mut ConnectionSubscriptions,
) -> Result<ControlFlow<()>, QueueError> {
    if peer.automation
        && let Some(Refusal { request_id }) = automation_refusal(message.as_ref())
    {
        error(outbound, request_id, ErrorCode::Forbidden)?;
        return Ok(ControlFlow::Continue(()));
    }
    let capabilities = peer.capabilities.as_slice();
    match message {
        Some(Ok(Incoming::Text(
            ClientMessage::Request {
                request_id,
                method,
                params,
            },
            _lease,
        ))) if valid_id(&request_id) && valid_id(&method) => {
            process_request(
                Request {
                    id: request_id,
                    method: Method::new(method),
                    params,
                },
                state,
                outbound,
                peer,
                subscriptions,
            )
            .await?;
        }
        Some(Ok(Incoming::Text(ClientMessage::Event { method, params }, _lease)))
            if valid_id(&method) =>
        {
            process_event((method, params), state, outbound, peer, subscriptions).await?;
        }
        Some(Ok(Incoming::Text(
            ClientMessage::Response {
                request_id,
                method,
                params,
            },
            _lease,
        ))) if valid_id(&method) && request_id.as_deref().is_none_or(valid_id) => {
            process_response(
                (request_id, method, params),
                state,
                outbound,
                peer,
                subscriptions,
            )?;
        }
        None => return Ok(ControlFlow::Break(())),
        Some(Ok(Incoming::Binary(bytes))) if bytes.first().is_some_and(|opcode| *opcode < 0x10) => {
            process_terminal_frame(&bytes, state, outbound, peer, &mut subscriptions.terminals)
                .await?;
        }
        Some(Ok(Incoming::Binary(_)))
            if peer.guest.is_some_and(|guest| {
                !policy::accepts(guest, "file.upload.request", InboundKind::Request)
            }) =>
        {
            error(outbound, None, ErrorCode::Forbidden)?;
        }
        Some(Ok(Incoming::Binary(bytes)))
            if capabilities
                .iter()
                .any(|method| method == "file.upload.request") =>
        {
            return process_file_frame(bytes, state, outbound, subscriptions).await;
        }
        Some(
            Ok(
                Incoming::Text(
                    ClientMessage::Hello(_)
                    | ClientMessage::Request { .. }
                    | ClientMessage::Event { .. }
                    | ClientMessage::Response { .. },
                    _,
                )
                | Incoming::Binary(_),
            )
            | Err(_),
        ) => {
            error(outbound, None, ErrorCode::InvalidMessage)?;
            return Ok(ControlFlow::Break(()));
        }
    }
    Ok(ControlFlow::Continue(()))
}

/// A frame an automation session may not send, answered with its request ID if any.
struct Refusal {
    request_id: Option<String>,
}

/// An automation session sends only requests: events, responses and binary frames
/// are refused.
fn automation_refusal(message: Option<&Result<Incoming, ErrorCode>>) -> Option<Refusal> {
    match message? {
        Ok(Incoming::Text(ClientMessage::Event { .. }, _) | Incoming::Binary(_)) => {
            Some(Refusal { request_id: None })
        }
        Ok(Incoming::Text(ClientMessage::Response { request_id, .. }, _)) => Some(Refusal {
            request_id: request_id.clone(),
        }),
        Ok(Incoming::Text(ClientMessage::Hello(_) | ClientMessage::Request { .. }, _)) | Err(_) => {
            None
        }
    }
}

#[tracing::instrument(
    name = "event",
    skip_all,
    fields(
        method = %input.0,
        subscription_slots = MAX_SUBSCRIPTIONS.saturating_sub(subscriptions.len()),
        short_jobs_available = state.jobs.available_permits(),
        terminal_jobs_available = state.terminal_jobs.available_permits(),
    )
)]
async fn process_event(
    input: (String, serde_json::Value),
    state: &Shared,
    outbound: &Outbound,
    peer: &Peer<'_>,
    subscriptions: &mut ConnectionSubscriptions,
) -> Result<(), QueueError> {
    let (method, params) = input;
    let capabilities = peer.capabilities.as_slice();
    if let Some(guest) = peer.guest {
        match policy::event(guest, &method, &params) {
            EventDecision::Forward => {}
            EventDecision::Drop => return Ok(()),
            EventDecision::Refuse(code) => {
                if code == ErrorCode::Forbidden {
                    policy::record_denial(guest, state, &method);
                }
                return error(outbound, None, code);
            }
        }
    }
    let method = Method::new(method);
    let admitted = validation::lookup(method.as_str())
        .is_some_and(|metadata| metadata.spec.kind == InboundKind::Event)
        && capabilities
            .iter()
            .any(|capability| capability == method.as_str());
    if admitted {
        let (root, path) = method.split();
        match (root, split(path)) {
            ("dictation" | "voice", _) => {
                return subscriptions
                    .voice
                    .event(&method, params, &state.voice, outbound);
            }
            ("push", ("register", "")) if state.metadata.push_tokens.is_some() => {
                if let Err(code) = metadata::push::connection::register(
                    params,
                    &state.metadata,
                    &mut subscriptions.metadata,
                )
                .await
                {
                    error(outbound, None, code)?;
                }
                return Ok(());
            }
            ("session", ("heartbeat", "")) => {
                return heartbeat(params, state, outbound, &subscriptions.metadata).await;
            }
            ("terminal", ("input", "")) => {
                if let Err(code) = subscriptions.terminals.event(params, &state.terminal).await {
                    error(outbound, None, code)?;
                }
                return Ok(());
            }
            _ => {}
        }
    }
    let code = validation::placeholder(method.as_str(), InboundKind::Event, capabilities);
    error(outbound, None, code)?;
    Ok(())
}

/// Record a client heartbeat: session liveness, push presence, and the focused terminal's
/// attention, which a visible app clears.
async fn heartbeat(
    params: serde_json::Value,
    state: &Shared,
    outbound: &Outbound,
    connection: &metadata::connection::Connection,
) -> Result<(), QueueError> {
    let focused_terminal = params["appVisible"]
        .as_bool()
        .filter(|visible| *visible)
        .and_then(|_| params["focusedTerminalId"].as_str())
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_owned);
    if let Err(code) = metadata::server::connection::session::heartbeat(params, connection) {
        return error(outbound, None, code);
    }
    if let Err(code) = metadata::push::connection::heartbeat(&state.metadata, connection).await {
        return error(outbound, None, code);
    }
    if let Some(terminal_id) = focused_terminal
        && let Err(code) = terminal::dispatch::clear_attention(&state.terminal, terminal_id).await
    {
        error(outbound, None, code)?;
    }
    Ok(())
}

async fn process_request(
    request: Request,
    state: &Arc<Shared>,
    outbound: &Outbound,
    peer: &Peer<'_>,
    subscriptions: &mut ConnectionSubscriptions,
) -> Result<(), QueueError> {
    let span = tracing::info_span!(
        "rpc",
        method = %request.method,
        request_id = %request.id,
        agent_id = request.params.get("agentId")
            .and_then(serde_json::Value::as_str)
            .filter(|id| valid_id(id)),
        terminal_id = request.params.get("terminalId")
            .and_then(serde_json::Value::as_str)
            .filter(|id| valid_id(id)),
        workspace_id = request.params.get("workspaceId")
            .and_then(serde_json::Value::as_str)
            .filter(|id| valid_id(id)),
        subscription_slots = MAX_SUBSCRIPTIONS.saturating_sub(subscriptions.len()),
        short_jobs_available = state.jobs.available_permits(),
        terminal_jobs_available = state.terminal_jobs.available_permits(),
    );
    if peer.automation
        && let Err(code) = crate::automation::policy::request(state, &request).await
    {
        return span.in_scope(|| error(outbound, Some(request.id), code));
    }
    let request = match peer.guest {
        Some(guest) => match policy::request(guest, state, request).await {
            Decision::Forward(request) => request,
            Decision::Refuse(request, code) => {
                return span.in_scope(|| error(outbound, Some(request.id), code));
            }
            Decision::Private(request, private) => {
                let request_id = request.id.clone();
                let result = match validation::request(
                    request.method.as_str(),
                    &state.info.implemented_capabilities,
                    &peer.capabilities,
                ) {
                    Ok(()) => {
                        if private == policy::private::Private::AgentCreate {
                            policy::private::create_observed(
                                guest,
                                state,
                                request,
                                (
                                    outbound.clone(),
                                    MAX_SUBSCRIPTIONS.saturating_sub(subscriptions.len()),
                                ),
                            )
                            .instrument(span.clone())
                            .await
                        } else {
                            policy::private::execute(
                                guest,
                                state,
                                request.method.as_str(),
                                request.params,
                                private,
                            )
                            .instrument(span.clone())
                            .await
                        }
                    }
                    Err(code) => Err(code),
                };
                return span.in_scope(|| outbound.respond(request_id, result));
            }
        },
        None => request,
    };
    if let Err(code) = validation::request(
        request.method.as_str(),
        &state.info.implemented_capabilities,
        &peer.capabilities,
    ) {
        return span.in_scope(|| error(outbound, Some(request.id), code));
    }
    let (method, request) = request.into_parts();
    dispatch::request(
        method,
        Context {
            actor: match peer.guest {
                Some(guest) => guest.actor(),
                None if peer.automation => model::share::Actor::Automation,
                None => model::share::Actor::Owner,
            },
            request,
            runtime: state.runtime.clone(),
            outbound: outbound.clone(),
            available_subscriptions: MAX_SUBSCRIPTIONS.saturating_sub(subscriptions.len()),
        },
        state,
        subscriptions,
    )
    .instrument(span)
    .await
}

enum Incoming {
    Text(ClientMessage, Option<tokio::sync::OwnedSemaphorePermit>),
    Binary(Vec<u8>),
}

async fn receive(stream: &mut Frames) -> Option<Result<Incoming, ErrorCode>> {
    loop {
        match stream.next().await? {
            Ok(Message::Text(text)) => {
                return Some(
                    serde_json::from_str(&text)
                        .map(|message| Incoming::Text(message, None))
                        .map_err(|_| ErrorCode::InvalidMessage),
                );
            }
            Ok(Message::Ping(_) | Message::Pong(_)) => {}
            Ok(Message::Close(_)) | Err(_) => return None,
            Ok(Message::Binary(bytes)) => return Some(Ok(Incoming::Binary(bytes.to_vec()))),
        }
    }
}

fn error(
    outbound: &Outbound,
    request_id: Option<String>,
    code: ErrorCode,
) -> Result<(), QueueError> {
    outbound.send(&ServerMessage::Error {
        request_id,
        code,
        message: code.message().to_owned(),
        retryable: code.retryable(),
    })
}
