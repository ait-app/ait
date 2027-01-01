//! A single outbound exchange for the GitHub read adapter. The host owns network I/O.

use bytes::Bytes;
use http::{Request, Response};

/// Transport failures contain no URLs, headers, response bodies or credentials.
#[derive(Debug, thiserror::Error)]
pub enum TransportError {
    /// The host could not open the connection or read the response.
    #[error("GitHub transport unavailable")]
    Unavailable,
    /// The response exceeded the caller's memory budget.
    #[error("GitHub response too large")]
    TooLarge,
}

/// A host-supplied, pooled transport. Octocrab handles authentication and redirects.
#[async_trait::async_trait]
pub trait GithubHttp: Send + Sync {
    /// Send one request without following redirects or retrying. Return HTTP statuses unchanged.
    /// Fail with a sanitized error on connection failure or when the body exceeds the byte limit.
    async fn send(
        &self,
        request: Request<Bytes>,
        limit: usize,
    ) -> Result<Response<Bytes>, TransportError>;
}
