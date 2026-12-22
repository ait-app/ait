//! Host-owned HTTP connection pool for the GitHub read adapter.
use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::http::{Request, Response};
use filesystem::forge::github_http::{GithubHttp, TransportError};
use filesystem::forge::local::forge::LocalForge;

/// Share connection, account and rate-limit state across host services. Keep CLI
/// reads available if this host cannot initialize the native HTTP client.
pub(super) fn forge() -> LocalForge {
    match client().build() {
        Ok(pool) => LocalForge::with_github_http(Arc::new(GithubPool(pool))),
        Err(_) => LocalForge::new(),
    }
}

fn client() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .user_agent("ait-github-read")
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(5))
}

struct GithubPool(reqwest::Client);

#[async_trait::async_trait]
impl GithubHttp for GithubPool {
    async fn send(
        &self,
        request: Request<Bytes>,
        limit: usize,
    ) -> Result<Response<Bytes>, TransportError> {
        let request =
            reqwest::Request::try_from(request).map_err(|_| TransportError::Unavailable)?;
        let mut response = self
            .0
            .execute(request)
            .await
            .map_err(|_| TransportError::Unavailable)?;
        // Enforce the cap even for streamed responses without a Content-Length.
        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| TransportError::Unavailable)?
        {
            if chunk.len() > limit - body.len() {
                return Err(TransportError::TooLarge);
            }
            body.extend_from_slice(&chunk);
        }
        let response: Response<reqwest::Body> = response.into();
        Ok(response.map(|_| Bytes::from(body)))
    }
}

#[cfg(test)]
mod tests;
