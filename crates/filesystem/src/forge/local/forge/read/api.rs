//! Octocrab provides authentication, REST redirects and GraphQL/error decoding.
//! Only this service bridges its HTTP body type to the host's reqwest 0.12 pool.
use std::collections::{BTreeMap, VecDeque};
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use crate::forge::github_http::{GithubHttp, TransportError};
use bytes::Bytes;
use http::{HeaderMap, HeaderValue, Request, Response, StatusCode, Uri, header};
use http_body_util::{BodyExt, Full};
use octocrab::service::middleware::{auth_header::AuthHeaderLayer, base_uri::BaseUriLayer};
use octocrab::{AuthState, OctoBody, Octocrab, OctocrabBuilder};
use secrecy::ExposeSecret;
use tokio::time::Instant;

use super::super::{
    ForgeFailureKind, ForgeRuntimeError, OUTPUT_LIMIT, forge_error, github::limits::Limits,
};
use super::auth::{Credentials, TokenError};
use super::queries::Operation;

const API: &str = "https://api.github.com";
const COOLDOWN: Duration = Duration::from_secs(180);
type Result<T> = std::result::Result<T, Failure>;

#[derive(Debug)]
pub(super) enum Failure {
    Unavailable(Reason),
    Limited,
    Refused(ForgeRuntimeError),
}

/// Closed set of fallback reasons safe to include in host diagnostics.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Reason {
    CredentialPending,
    NoToken,
    ConnectionFailed,
    ClientSetup,
    Unauthorized,
    Cooldown,
}

impl Reason {
    /// Return a stable label without any error text, request data or credentials.
    pub(super) const fn as_str(self) -> &'static str {
        match self {
            Self::CredentialPending => "credential_pending",
            Self::NoToken => "no_token",
            Self::ConnectionFailed => "connection_failed",
            Self::ClientSetup => "client_setup",
            Self::Unauthorized => "unauthorized",
            Self::Cooldown => "cooldown",
        }
    }
}

impl From<TokenError> for Failure {
    fn from(error: TokenError) -> Self {
        Self::Unavailable(match error {
            TokenError::Pending => Reason::CredentialPending,
            TokenError::Missing => Reason::NoToken,
        })
    }
}

pub(super) fn limited() -> ForgeRuntimeError {
    forge_error(
        ForgeFailureKind::Unknown,
        "GitHub request quota exceeded. Retry later.",
    )
}

pub(super) fn refused(kind: ForgeFailureKind) -> Failure {
    let message = match kind {
        ForgeFailureKind::NotFound => "GitHub resource not found",
        ForgeFailureKind::Forbidden => "GitHub access denied",
        ForgeFailureKind::Unauthenticated => "GitHub authentication failed",
        _ => "GitHub read failed",
    };
    Failure::Refused(forge_error(kind, message))
}

struct Entity {
    key: (String, String, &'static str),
    tag: HeaderValue,
    body: String,
}

pub(super) struct Transport {
    client: Arc<dyn GithubHttp>,
    credentials: Arc<Credentials>,
    cooldown: Mutex<BTreeMap<String, Instant>>,
    entities: Mutex<VecDeque<Entity>>,
}

impl std::fmt::Debug for Transport {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GitHub").finish_non_exhaustive()
    }
}

impl Transport {
    pub(super) fn new(client: Arc<dyn GithubHttp>) -> Self {
        Self {
            client,
            credentials: Arc::default(),
            cooldown: Mutex::default(),
            entities: Mutex::default(),
        }
    }

    fn cool_down(&self, login: &str) {
        if let Ok(mut state) = self.cooldown.lock() {
            let now = Instant::now();
            state.retain(|_, until| *until > now);
            state.entry(login.to_owned()).or_insert(now + COOLDOWN);
        }
    }
}

#[derive(Clone, Debug)]
pub(super) struct Session {
    pub(super) pool: Arc<Transport>,
    pub(super) login: String,
    pub(super) executable: PathBuf,
    pub(super) limits: Limits,
}

impl tower::Service<Request<OctoBody>> for Session {
    type Response = Response<Full<Bytes>>;
    type Error = tower::BoxError;
    type Future =
        Pin<Box<dyn Future<Output = std::result::Result<Self::Response, Self::Error>> + Send>>;

    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<std::result::Result<(), Self::Error>> {
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, request: Request<OctoBody>) -> Self::Future {
        let session = self.clone();
        Box::pin(async move {
            let (parts, body) = request.into_parts();
            let base = Uri::from_static(API);
            let api =
                parts.uri.authority() == base.authority() && parts.uri.scheme() == base.scheme();
            if api
                && parts.uri.path() != "/rate_limit"
                && session.limits.check_login(&session.login).is_err()
            {
                return Err("GitHub quota exceeded".into());
            }
            if !api
                && (parts.headers.contains_key(header::AUTHORIZATION)
                    || parts.uri.scheme_str() != Some("https"))
            {
                return Err("Unexpected GitHub redirect".into());
            }
            let request = Request::from_parts(parts, body.collect().await?.to_bytes());
            let response = session
                .pool
                .client
                .send(
                    request,
                    usize::try_from(OUTPUT_LIMIT).expect("4 MiB fits usize"),
                )
                .await?;
            if api {
                session
                    .limits
                    .observe(&session.login, response.status(), response.headers());
            }
            Ok(response.map(Full::new))
        })
    }
}

impl Session {
    pub(super) fn client(&self, token: &secrecy::SecretString) -> Result<Octocrab> {
        let base = Uri::from_static(API);
        let mut header = HeaderValue::from_str(&format!("Bearer {}", token.expose_secret()))
            .map_err(|_| Failure::Unavailable(Reason::NoToken))?;
        header.set_sensitive(true);
        // No second upload authority. In particular, blob storage gets no bearer.
        OctocrabBuilder::new_empty()
            .with_service(self.clone())
            .with_layer(&BaseUriLayer::new(base.clone()))
            .with_layer(&AuthHeaderLayer::new(Some(header), base.clone(), base))
            .with_auth(AuthState::None)
            .build()
            .map_err(|_| Failure::Unavailable(Reason::ClientSetup))
    }

    pub(super) async fn execute(&self, operation: Operation) -> Result<String> {
        let quota_probe = matches!(&operation, Operation::Rest(path, _) if path == "rate_limit");
        if !quota_probe && self.limits.check_login(&self.login).is_err() {
            return Err(Failure::Limited);
        }
        if self.pool.cooldown.lock().is_ok_and(|state| {
            state
                .get(&self.login)
                .is_some_and(|until| *until > Instant::now())
        }) {
            return Err(Failure::Unavailable(Reason::Cooldown));
        }
        let result = self.authorized(operation).await;
        if matches!(result, Err(Failure::Limited)) {
            self.limits.pause(&self.login, None);
        }
        if let Err(Failure::Unavailable(reason)) = &result {
            if self.limits.check_login(&self.login).is_err() {
                return Err(Failure::Limited);
            }
            // A slow rotation still owns its flight. The next request can join it immediately.
            if *reason != Reason::CredentialPending {
                self.pool.cool_down(&self.login);
            }
        }
        result
    }

    async fn authorized(&self, operation: Operation) -> Result<String> {
        for _ in 0..2 {
            let pool = Arc::downgrade(&self.pool);
            let token = self
                .pool
                .credentials
                .get(self.executable.clone(), self.login.clone(), move |login| {
                    if let Some(pool) = pool.upgrade() {
                        pool.cool_down(login);
                    }
                })
                .await?;
            let client = self.client(&token)?;
            let result = match &operation {
                Operation::Rest(path, accept) => {
                    self.rest(&client, path, accept, token.expose_secret())
                        .await
                }
                _ => operation.graph(&client).await,
            };
            match result {
                Err(Failure::Refused(err)) if err.kind == ForgeFailureKind::Unauthenticated => {
                    self.pool.credentials.reject(&token).await;
                }
                Ok(s) if s.contains(token.expose_secret()) => {
                    return Err(refused(ForgeFailureKind::Unknown));
                }
                other => return other,
            }
        }
        Err(Failure::Unavailable(Reason::Unauthorized))
    }

    async fn rest(
        &self,
        client: &Octocrab,
        path: &str,
        accept: &'static str,
        secret: &str,
    ) -> Result<String> {
        let key = (self.login.clone(), path.to_owned(), accept);
        let cached = self.pool.entities.lock().ok().and_then(|items| {
            items
                .iter()
                .find(|item| item.key == key)
                .map(|item| (item.tag.clone(), item.body.clone()))
        });
        let mut headers = HeaderMap::new();
        headers.insert(header::ACCEPT, HeaderValue::from_static(accept));
        if let Some((tag, _)) = &cached {
            headers.insert(header::IF_NONE_MATCH, tag.clone());
        }
        let response = client
            ._get_with_headers(format!("/{path}"), Some(headers))
            .await?;
        if response.status() == StatusCode::NOT_MODIFIED {
            return cached
                .map(|(_, s)| s)
                .ok_or_else(|| refused(ForgeFailureKind::Unknown));
        }
        let log = path.ends_with("/logs");
        let response = if log && response.status().is_redirection() {
            response
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| refused(ForgeFailureKind::Unknown))?;
            client.follow_location_to_data(response).await?
        } else {
            response
        };
        let response = octocrab::map_github_error(response).await?;
        let tag = response.headers().get(header::ETAG).cloned();
        let body = client.body_to_string(response).await?;
        if body.contains(secret)
            || tag
                .as_ref()
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.contains(secret))
        {
            return Err(refused(ForgeFailureKind::Unknown));
        }
        if !log
            && path != "rate_limit"
            && body.len() <= 256 * 1024
            && let Some(tag) = tag
            && let Ok(mut items) = self.pool.entities.lock()
        {
            items.retain(|e| e.key != key);
            if items.len() >= 16 {
                items.pop_front();
            }
            items.push_back(Entity {
                key,
                tag,
                body: body.clone(),
            });
        }
        Ok(body)
    }
}

// Never forward response messages, signed URLs, request headers or library errors to RPC/logs.
impl From<octocrab::Error> for Failure {
    fn from(error: octocrab::Error) -> Self {
        use octocrab::Error;
        let kind = match error {
            Error::Service { source, .. }
                if matches!(
                    source.downcast_ref::<TransportError>(),
                    Some(TransportError::TooLarge)
                ) =>
            {
                ForgeFailureKind::Invalid
            }
            Error::Service { .. } | Error::Hyper { .. } => {
                return Self::Unavailable(Reason::ConnectionFailed);
            }
            Error::GitHub { source, .. } => match source.status_code {
                StatusCode::UNAUTHORIZED => ForgeFailureKind::Unauthenticated,
                StatusCode::NOT_FOUND => ForgeFailureKind::NotFound,
                StatusCode::TOO_MANY_REQUESTS => return Self::Limited,
                StatusCode::FORBIDDEN
                    if source.message.to_ascii_lowercase().contains("rate limit") =>
                {
                    return Self::Limited;
                }
                StatusCode::FORBIDDEN => ForgeFailureKind::Forbidden,
                StatusCode::PROXY_AUTHENTICATION_REQUIRED => {
                    return Self::Unavailable(Reason::ConnectionFailed);
                }
                _ => ForgeFailureKind::Unknown,
            },
            Error::Graphql { source, .. } => {
                let text = source.to_string().to_ascii_lowercase();
                if text.contains("rate limit")
                    || text.contains("rate_limited")
                    || source.0.iter().any(|e| {
                        e.extensions
                            .as_ref()
                            .is_some_and(|ext| ext["code"] == "RATE_LIMITED")
                    })
                {
                    return Self::Limited;
                }
                if text.contains("could not resolve") || text.contains("not found") {
                    ForgeFailureKind::NotFound
                } else if text.contains("permission")
                    || text.contains("not accessible")
                    || text.contains("forbidden")
                {
                    ForgeFailureKind::Forbidden
                } else {
                    ForgeFailureKind::Unknown
                }
            }
            _ => ForgeFailureKind::Unknown,
        };
        refused(kind)
    }
}
