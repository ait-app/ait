//! One user-approved remote desktop session per graphical host, scoped to its viewer connection.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use model::methods::MethodSpec;
use model::outbound::QueueError;
use model::{Context, DispatchError, ErrorCode};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::Semaphore;
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

mod ipc;

/// Optional viewer RPCs supported by a daemon launched with a graphical host socket.
pub const METHODS: &[MethodSpec] = &[
    MethodSpec::request("desktop.config.request"),
    MethodSpec::request("desktop.offer.request"),
    MethodSpec::request("desktop.close.request"),
];

const APPROVAL_TIMEOUT: Duration = Duration::from_secs(75);
const MAX_SDP: usize = 128 * 1024;

/// Local graphical host endpoint selected by the daemon's composition root.
#[derive(Clone, Debug)]
pub struct Service {
    path: PathBuf,
    admission: Arc<Semaphore>,
}

impl Service {
    /// Install the service for an absolute Unix `socket` supplied by the local desktop launcher.
    /// Returns `None` on unsupported platforms or if no absolute path was configured.
    #[must_use]
    pub fn from_socket(socket: Option<PathBuf>) -> Option<Self> {
        let path = socket.filter(|path| path.is_absolute())?;
        cfg!(any(target_os = "linux", target_os = "macos")).then(|| Self {
            path,
            admission: Arc::new(Semaphore::new(1)),
        })
    }
}

/// Optional pending or active desktop belonging to this exact authenticated transport.
#[derive(Debug, Default)]
pub struct Connection {
    session: Option<Lease>,
}

#[derive(Debug)]
struct Lease {
    id: Uuid,
    stop: CancellationToken,
    ended: CancellationToken,
}

impl Drop for Lease {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Offer {
    #[serde(rename = "offer")]
    sdp: String,
    control: bool,
    session_id: Option<String>,
}

impl Offer {
    fn parse(params: Value) -> Result<(Uuid, Self), ErrorCode> {
        let offer: Self = serde_json::from_value(params).map_err(|_| ErrorCode::InvalidMessage)?;
        if !valid_sdp(&offer.sdp) {
            return Err(ErrorCode::InvalidMessage);
        }
        let id = offer
            .session_id
            .as_deref()
            .map(parse_id)
            .transpose()?
            .unwrap_or_else(Uuid::new_v4);
        Ok((id, offer))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Close {
    session_id: String,
}

impl Connection {
    /// Count this connection's live desktop against the shared subscription budget.
    #[must_use]
    pub fn active(&self) -> bool {
        self.session
            .as_ref()
            .is_some_and(|s| !s.ended.is_cancelled())
    }

    /// Release a matching lease on a shared subscription cleanup or transport teardown.
    /// Unknown `id` values leave this connection's session intact.
    pub fn release(&mut self, id: &str) {
        if let Some(session) = &self.session
            && Uuid::try_parse(id) == Ok(session.id)
        {
            self.session.take();
        }
    }

    /// Consume matching desktop requests using `service` and this transport's exclusive lease.
    /// `resolve_ice` obtains the current Host publication’s short-lived ICE servers on demand.
    /// Returns `NotImplemented` for unrelated methods and propagates response delivery errors.
    /// # Errors
    /// Application errors are returned to the viewer in its correlated RPC envelope.
    pub async fn dispatch<F>(
        &mut self,
        pending: &mut Option<Context<'_>>,
        service: Option<&Service>,
        resolve_ice: impl FnOnce() -> F,
    ) -> Result<(), DispatchError>
    where
        F: Future<Output = Value> + Send + 'static,
    {
        let Some(mut context) =
            pending.take_if(|ctx| METHODS.iter().any(|m| m.name == ctx.request.method))
        else {
            return Err(DispatchError::NotImplemented);
        };
        let Some(service) = service else {
            return context
                .respond(Err(ErrorCode::UnsupportedCapability))
                .map_err(Into::into);
        };
        let params = std::mem::take(&mut context.request.params);
        let result = match context.request.method.as_str() {
            "desktop.config.request"
                if params.as_object().is_some_and(serde_json::Map::is_empty) =>
            {
                Ok(ipc::config(&service.path, resolve_ice()).await)
            }
            "desktop.offer.request" => {
                return self
                    .offer(service, context, params, resolve_ice())
                    .map_err(Into::into);
            }
            "desktop.close.request" => self.close(params).await,
            _ => Err(ErrorCode::InvalidMessage),
        };
        context.respond(result).map_err(Into::into)
    }

    async fn close(&mut self, params: Value) -> Result<Value, ErrorCode> {
        let params: Close =
            serde_json::from_value(params).map_err(|_| ErrorCode::InvalidMessage)?;
        let id = parse_id(&params.session_id)?;
        let session = self
            .session
            .take_if(|s| s.id == id)
            .ok_or(ErrorCode::SubscriptionNotFound)?;
        session.stop.cancel();
        session.ended.cancelled().await;
        Ok(json!({"sessionId": id.to_string()}))
    }

    fn offer(
        &mut self,
        service: &Service,
        context: Context<'_>,
        params: Value,
        ice: impl Future<Output = Value> + Send + 'static,
    ) -> Result<(), QueueError> {
        let (id, offer) = match Offer::parse(params) {
            Ok(value) => value,
            Err(code) => return context.respond(Err(code)),
        };
        if self.active() || context.available_subscriptions == 0 {
            return context.respond(Err(ErrorCode::ResourceExhausted));
        }
        let Ok(permit) = service.admission.clone().try_acquire_owned() else {
            return context.respond(Err(ErrorCode::ResourceExhausted));
        };
        let stop = CancellationToken::new();
        let ended = CancellationToken::new();
        self.session = Some(Lease {
            id,
            stop: stop.clone(),
            ended: ended.clone(),
        });
        let host = service.path.clone();
        let outbound = context.outbound.clone();
        let shutdown = context.runtime.cancellation.clone();
        context.runtime.tasks.spawn(async move {
            let _finished = ended.drop_guard();
            let _permit = permit;
            let failed = outbound.failure();
            let cancelled = async {
                tokio::select! {
                    () = stop.cancelled() => (),
                    () = shutdown.cancelled() => (),
                    () = failed.cancelled() => (),
                }
            };
            tokio::pin!(cancelled);
            let answer = tokio::select! {
                biased;
                () = &mut cancelled => Err(ErrorCode::SubscriptionNotFound),
                result = timeout(APPROVAL_TIMEOUT, ipc::offer(&host, id, &offer.sdp, offer.control, ice)) => {
                    result.unwrap_or(Err(ErrorCode::DesktopUnavailable))
                }
            };
            let request_id = context.request.id;
            let (answer, mut socket) = match answer {
                Ok(pair) => pair,
                Err(code) => {
                    let _ = outbound.respond(request_id, Err(code));
                    return;
                }
            };
            let result = json!({"sessionId":id.to_string(), "answer":answer});
            if outbound.respond(request_id, Ok(result)).is_ok() {
                // Either owner ending the lease closes this stream and revokes local control.
                tokio::select! { () = &mut cancelled => (), () = socket.ended() => () }
            }
        });
        Ok(())
    }
}

fn parse_id(raw: &str) -> Result<Uuid, ErrorCode> {
    Uuid::try_parse(raw).map_err(|_| ErrorCode::InvalidMessage)
}

fn valid_sdp(sdp: &str) -> bool {
    sdp.len() <= MAX_SDP && sdp.lines().next() == Some("v=0") && !sdp.contains('\0')
}
