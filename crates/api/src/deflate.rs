//! Negotiated permessage-deflate (RFC 7692) for the WebSocket upgrade.
//!
//! axum's upgrade cannot negotiate extensions, so a request this module accepts is upgraded
//! here instead: the same tungstenite engine and limits, over a socket that compresses frames
//! (see [`frames`]). A request it does not accept goes through axum exactly as before.

mod frames;

use std::convert::Infallible;
use std::pin::Pin;
use std::task::{Context, Poll, ready};

use axum::body::Bytes;
use axum::extract::ws::{CloseFrame, Message, Utf8Bytes};
use axum::extract::{ConnectInfo, FromRequestParts};
use axum::http::header::{
    CONNECTION, SEC_WEBSOCKET_ACCEPT, SEC_WEBSOCKET_EXTENSIONS, SEC_WEBSOCKET_KEY,
    SEC_WEBSOCKET_PROTOCOL, UPGRADE,
};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, StatusCode, Version};
use axum::response::{IntoResponse, Response};
use futures_util::{Sink, Stream};
use hyper::upgrade::{OnUpgrade, Upgraded};
use hyper_util::rt::TokioIo;
use model::server::{MAX_MESSAGE_BYTES, MAX_QUEUE_BYTES};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::{Role, WebSocketConfig};
use tokio_tungstenite::tungstenite::{self, protocol};

use crate::listener::LocalAddress;
use frames::Deflated;

const EXTENSION: &str = "permessage-deflate";
/// The one answer this server gives. Without context takeover each message is its own deflate
/// stream, which bounds per-connection state and lets a message that does not shrink go out
/// uncompressed.
const AGREED: &str = "permessage-deflate; server_no_context_takeover; client_no_context_takeover";

/// The permessage-deflate upgrade of a request, when the client offered one this server
/// accepts.
///
/// Extract it before `WebSocketUpgrade`, which takes the connection's upgrade handle out of
/// the request and still validates the handshake.
pub(super) struct Offer(pub(super) Option<Accepted>);

impl<S> FromRequestParts<S> for Offer {
    type Rejection = Infallible;

    fn from_request_parts(
        parts: &mut Parts,
        _state: &S,
    ) -> impl Future<Output = Result<Self, Self::Rejection>> + Send {
        std::future::ready(Ok(Self(Accepted::of(parts))))
    }
}

/// A handshake that will be answered with [`AGREED`].
pub(super) struct Accepted {
    accept: HeaderValue,
    on_upgrade: OnUpgrade,
}

impl Accepted {
    fn of(parts: &Parts) -> Option<Self> {
        // Compression costs CPU and saves nothing on loopback; an unknown peer is treated
        // the same way.
        let ConnectInfo(address) = parts.extensions.get::<ConnectInfo<LocalAddress>>()?;
        if address.is_loopback_peer()
            || parts.version != Version::HTTP_11
            || !offered(&parts.headers)
        {
            return None;
        }
        let key = parts.headers.get(SEC_WEBSOCKET_KEY)?;
        Some(Self {
            accept: HeaderValue::from_str(&derive_accept_key(key.as_bytes())).ok()?,
            on_upgrade: parts.extensions.get::<OnUpgrade>()?.clone(),
        })
    }

    /// Answers the handshake and serves the upgraded connection.
    ///
    /// # Arguments
    ///
    /// * `protocol` - The subprotocol selected for the client, echoed in the response.
    /// * `serve` - Receives the socket once the client has the response; a connection that
    ///   fails to upgrade never calls it.
    ///
    /// # Returns
    ///
    /// The `101 Switching Protocols` response, which must be returned to the client.
    pub(super) fn respond<C, F>(self, protocol: Option<HeaderValue>, serve: C) -> Response
    where
        C: FnOnce(Socket) -> F + Send + 'static,
        F: Future<Output = ()> + Send + 'static,
    {
        let Self { accept, on_upgrade } = self;
        tokio::spawn(async move {
            let Ok(upgraded) = on_upgrade.await else {
                return;
            };
            let socket = Deflated::new(TokioIo::new(upgraded), MAX_MESSAGE_BYTES);
            // The limits of the uncompressed upgrade in `crate::upgrade`.
            let limits = WebSocketConfig::default()
                .max_message_size(Some(MAX_MESSAGE_BYTES))
                .max_frame_size(Some(MAX_MESSAGE_BYTES))
                .write_buffer_size(0)
                .max_write_buffer_size(MAX_QUEUE_BYTES);
            let socket = WebSocketStream::from_raw_socket(socket, Role::Server, Some(limits)).await;
            serve(Socket(socket)).await;
        });
        let mut response = StatusCode::SWITCHING_PROTOCOLS.into_response();
        let headers = response.headers_mut();
        headers.insert(CONNECTION, HeaderValue::from_static("upgrade"));
        headers.insert(UPGRADE, HeaderValue::from_static("websocket"));
        headers.insert(SEC_WEBSOCKET_ACCEPT, accept);
        headers.insert(SEC_WEBSOCKET_EXTENSIONS, HeaderValue::from_static(AGREED));
        if let Some(protocol) = protocol {
            headers.insert(SEC_WEBSOCKET_PROTOCOL, protocol);
        }
        response
    }
}

/// Whether any `Sec-WebSocket-Extensions` offer can be answered with [`AGREED`].
fn offered(headers: &HeaderMap) -> bool {
    headers
        .get_all(SEC_WEBSOCKET_EXTENSIONS)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .any(acceptable)
}

/// One offer: the extension with nothing but parameters [`AGREED`] satisfies, each at most
/// once. `server_max_window_bits` is declined, because the compressor's window is fixed.
fn acceptable(offer: &str) -> bool {
    let mut parameters = offer.split(';').map(str::trim);
    if parameters.next() != Some(EXTENSION) {
        return false;
    }
    let mut seen = [false; 3];
    parameters.all(|parameter| {
        let (name, value) = match parameter.split_once('=') {
            Some((name, value)) => (name.trim_end(), Some(value.trim_start().trim_matches('"'))),
            None => (parameter, None),
        };
        let index = match (name, value) {
            ("server_no_context_takeover", None) => 0,
            ("client_no_context_takeover", None) => 1,
            ("client_max_window_bits", None) => 2,
            ("client_max_window_bits", Some(bits))
                if bits.parse().is_ok_and(|bits: u8| (8..=15).contains(&bits)) =>
            {
                2
            }
            _ => return false,
        };
        !std::mem::replace(&mut seen[index], true)
    })
}

/// A compressed connection, exchanging the message type of axum's `WebSocket`.
pub(super) struct Socket(WebSocketStream<Deflated<TokioIo<Upgraded>>>);

impl Stream for Socket {
    type Item = Result<Message, axum::Error>;

    fn poll_next(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        loop {
            let message = match ready!(Pin::new(&mut self.0).poll_next(context)) {
                Some(Ok(message)) => message,
                Some(Err(error)) => return Poll::Ready(Some(Err(axum::Error::new(error)))),
                None => return Poll::Ready(None),
            };
            if let Some(message) = received(message) {
                return Poll::Ready(Some(message));
            }
        }
    }
}

impl Sink<Message> for Socket {
    type Error = axum::Error;

    fn poll_ready(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<Result<(), Self::Error>> {
        Pin::new(&mut self.0)
            .poll_ready(context)
            .map_err(axum::Error::new)
    }

    fn start_send(mut self: Pin<&mut Self>, message: Message) -> Result<(), Self::Error> {
        let message = sent(message).map_err(axum::Error::new)?;
        Pin::new(&mut self.0)
            .start_send(message)
            .map_err(axum::Error::new)
    }

    fn poll_flush(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<Result<(), Self::Error>> {
        Pin::new(&mut self.0)
            .poll_flush(context)
            .map_err(axum::Error::new)
    }

    fn poll_close(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<Result<(), Self::Error>> {
        Pin::new(&mut self.0)
            .poll_close(context)
            .map_err(axum::Error::new)
    }
}

/// A message read from tungstenite, which never yields a raw frame.
fn received(message: tungstenite::Message) -> Option<Result<Message, axum::Error>> {
    Some(match message {
        // Shares the buffer; the check tungstenite already made is repeated to change type.
        tungstenite::Message::Text(text) => Utf8Bytes::try_from(Bytes::from(text))
            .map(Message::Text)
            .map_err(axum::Error::new),
        tungstenite::Message::Binary(bytes) => Ok(Message::Binary(bytes)),
        tungstenite::Message::Ping(bytes) => Ok(Message::Ping(bytes)),
        tungstenite::Message::Pong(bytes) => Ok(Message::Pong(bytes)),
        tungstenite::Message::Close(frame) => Ok(Message::Close(frame.map(|frame| CloseFrame {
            code: frame.code.into(),
            reason: frame.reason.as_str().into(),
        }))),
        tungstenite::Message::Frame(_) => return None,
    })
}

fn sent(message: Message) -> Result<tungstenite::Message, tungstenite::Error> {
    Ok(match message {
        Message::Text(text) => tungstenite::Message::Text(Bytes::from(text).try_into()?),
        Message::Binary(bytes) => tungstenite::Message::Binary(bytes),
        Message::Ping(bytes) => tungstenite::Message::Ping(bytes),
        Message::Pong(bytes) => tungstenite::Message::Pong(bytes),
        Message::Close(frame) => {
            tungstenite::Message::Close(frame.map(|frame| protocol::CloseFrame {
                code: frame.code.into(),
                reason: frame.reason.as_str().into(),
            }))
        }
    })
}

#[cfg(test)]
pub(super) mod test_support;
#[cfg(test)]
mod tests;
