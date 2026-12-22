//! GitHub and GitLab forge operations and repository discovery adapters.

mod cache;
pub mod github_http;
pub mod local;
pub(crate) mod ports;
pub(crate) mod protocol;
pub mod rpc;
pub mod service;
