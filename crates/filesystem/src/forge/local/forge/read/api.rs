//! Octocrab provides authentication, REST redirects and GraphQL/error decoding.
//! Only this service bridges its HTTP body type to the host's reqwest 0.12 pool.
use std::collections::{BTreeMap, VecDeque};
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use http::{HeaderMap, HeaderValue, Request, Response, StatusCode, Uri, header};
use http_body_util::{BodyExt, Limited};
use octocrab::service::middleware::{auth_header::AuthHeaderLayer, base_uri::BaseUriLayer};
use octocrab::{AuthState, OctoBody, Octocrab, OctocrabBuilder};
use secrecy::ExposeSecret;
use tokio::time::Instant;

use super::super::{
    ForgeFailureKind, ForgeRuntimeError, OUTPUT_LIMIT, READ_TIMEOUT, forge_error,
    github::limits::Limits,
};
use super::{auth::Credentials, queries::Operation};

const API: &str = "https://api.github.com";
const COOLDOWN: Duration = Duration::from_secs(180);
type Result<T> = std::result::Result<T, Failure>;

#[derive(Debug)]
pub(super) enum Failure {
    Unavailable,
    Limited,
    Refused(ForgeRuntimeError),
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
    client: reqwest::Client,
    pub(super) base: Uri,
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
    pub(super) fn new() -> Option<Self> {
        let client = reqwest::Client::builder()
            .user_agent("ait-github-read")
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(READ_TIMEOUT)
            .connect_timeout(Duration::from_secs(5))
            .build()
            .ok()?;
        Some(Self {
            client,
            base: Uri::from_static(API),
            credentials: Arc::default(),
            cooldown: Mutex::default(),
            entities: Mutex::default(),
        })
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
    type Response = Response<Limited<reqwest::Body>>;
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
            let base = &session.pool.base;
            let api =
                parts.uri.authority() == base.authority() && parts.uri.scheme() == base.scheme();
            if api && session.limits.check_login(&session.login).is_err() {
                return Err("GitHub quota exceeded".into());
            }
            if !api
                && (parts.headers.contains_key(header::AUTHORIZATION)
                    || (parts.uri.scheme_str() != Some("https") && !cfg!(test)))
            {
                return Err("Unexpected GitHub redirect".into());
            }
            let request = Request::from_parts(parts, body.collect().await?.to_bytes());
            let response = session
                .pool
                .client
                .execute(reqwest::Request::try_from(request)?)
                .await?;
            if api {
                session
                    .limits
                    .observe(&session.login, response.status(), response.headers());
            }
            let response: Response<reqwest::Body> = response.into();
            Ok(response.map(|body| {
                Limited::new(
                    body,
                    usize::try_from(OUTPUT_LIMIT).expect("4 MiB fits usize"),
                )
            }))
        })
    }
}

impl Session {
    pub(super) fn client(&self, token: &secrecy::SecretString) -> Result<Octocrab> {
        let base = self.pool.base.clone();
        let mut header = HeaderValue::from_str(&format!("Bearer {}", token.expose_secret()))
            .map_err(|_| Failure::Unavailable)?;
        header.set_sensitive(true);
        // No second upload authority. In particular, blob storage gets no bearer.
        OctocrabBuilder::new_empty()
            .with_service(self.clone())
            .with_layer(&BaseUriLayer::new(base.clone()))
            .with_layer(&AuthHeaderLayer::new(Some(header), base.clone(), base))
            .with_auth(AuthState::None)
            .build()
            .map_err(|_| Failure::Unavailable)
    }

    pub(super) async fn execute(&self, operation: Operation) -> Result<String> {
        if self.limits.check_login(&self.login).is_err() {
            return Err(Failure::Limited);
        }
        if self.pool.cooldown.lock().is_ok_and(|state| {
            state
                .get(&self.login)
                .is_some_and(|until| *until > Instant::now())
        }) {
            return Err(Failure::Unavailable);
        }
        let result = self.authorized(operation).await;
        if matches!(result, Err(Failure::Limited)) {
            self.limits.pause(&self.login, None);
        }
        if matches!(result, Err(Failure::Unavailable))
            && self.limits.check_login(&self.login).is_err()
        {
            return Err(Failure::Limited);
        }
        if matches!(result, Err(Failure::Unavailable))
            && let Ok(mut state) = self.pool.cooldown.lock()
        {
            let now = Instant::now();
            state.retain(|_, until| *until > now);
            state.insert(self.login.clone(), now + COOLDOWN);
        }
        result
    }

    async fn authorized(&self, operation: Operation) -> Result<String> {
        for _ in 0..2 {
            let token = self
                .pool
                .credentials
                .get(self.executable.clone(), self.login.clone())
                .await
                .ok_or(Failure::Unavailable)?;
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
        Err(Failure::Unavailable)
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
            Error::Service { .. } | Error::Hyper { .. } => return Self::Unavailable,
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
                StatusCode::PROXY_AUTHENTICATION_REQUIRED => return Self::Unavailable,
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
