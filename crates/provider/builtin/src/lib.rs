//! The built-in provider adapters: the one place that registers every adapter the daemon ships.
//!
//! The runtime's [`Providers`] container stays adapter-agnostic; this crate decides which
//! adapters it holds, their default programs, and the environment variables that override them.
//! Each adapter declares its own catalog presentation and incident-evidence source on the
//! `AgentClient` port, so the runtime never branches on a provider id (ADR-299).

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use provider::Providers;
use provider_ait::AitClient;
use provider_antigravity::AntigravityClient;
use provider_claude::ClaudeClient;
use provider_codex::CodexClient;
use provider_codex_cloud::CodexCloudClient;
use provider_deepseek_harness::DeepSeekHarnessClient;
use provider_minimax::MiniMaxClient;
use provider_omp::OmpClient;
use provider_opencode::OpenCodeClient;
use provider_pi::PiClient;

/// Built-in adapters configured from the process environment and installed native programs.
///
/// `data_dir` is the daemon's persistent storage root, used for native image artifacts.
/// Returns configured adapters without starting provider processes or creating storage.
#[must_use]
pub fn providers(data_dir: &Path) -> Providers {
    configured(data_dir, |name| std::env::var_os(name))
}

/// Assemble the Host's providers with live launcher preferences and image storage in `data_dir`.
/// For a provider id, `read` returns the program and arguments, an empty list for automatic
/// discovery or `None` on failure. For a Workspace ID, `members` returns its registered super
/// workspace checkout roots, an empty list for ordinary Workspaces or `None` on lookup failure.
/// Explicit binary environment overrides remain authoritative.
#[must_use]
pub fn providers_with_launch_commands(
    data_dir: &Path,
    read: impl Fn(&str) -> Option<Vec<String>> + Send + Sync + 'static,
    members: impl Fn(&str) -> Option<Vec<PathBuf>> + Send + Sync + 'static,
) -> Providers {
    assemble(
        data_dir,
        |name| std::env::var_os(name),
        || DeepSeekHarnessClient::installed().with_launch_command(read),
        members,
    )
}

/// Like [`providers`], reading launcher overrides such as `AIT_SERVER_CODEX_BIN` from `environment`.
///
/// In-process hosts and tests select offline native programs this way without mutating the
/// process environment. Returns adapters without starting processes or creating storage.
#[doc(hidden)]
#[must_use]
pub fn configured(data_dir: &Path, environment: impl Fn(&str) -> Option<OsString>) -> Providers {
    assemble(
        data_dir,
        environment,
        DeepSeekHarnessClient::installed,
        |_| Some(Vec::new()),
    )
}

fn assemble(
    data_dir: &Path,
    environment: impl Fn(&str) -> Option<OsString>,
    default_dsh: impl FnOnce() -> DeepSeekHarnessClient,
    members: impl Fn(&str) -> Option<Vec<PathBuf>> + Send + Sync + 'static,
) -> Providers {
    let omp = provider_omp::installed_program(&environment);
    let antigravity = environment("AIT_SERVER_ANTIGRAVITY_BIN");
    let claude =
        environment("AIT_SERVER_CLAUDE_BIN").map_or_else(|| PathBuf::from("claude"), PathBuf::from);
    let codex =
        environment("AIT_SERVER_CODEX_BIN").map_or_else(|| PathBuf::from("codex"), PathBuf::from);
    let dsh = environment("AIT_SERVER_DEEPSEEK_HARNESS_BIN");
    let dsh_profile = environment("AIT_SERVER_DEEPSEEK_HARNESS_PROFILE");
    let dsh_acp =
        environment("AIT_SERVER_DEEPSEEK_HARNESS_TRANSPORT").as_deref() == Some("acp".as_ref());
    let minimax = environment("AIT_SERVER_MINIMAX_CODE_BIN")
        .map_or_else(|| PathBuf::from("mcode"), PathBuf::from);
    let opencode = environment("AIT_SERVER_OPENCODE_BIN")
        .map_or_else(|| PathBuf::from("opencode"), PathBuf::from);
    let pi = environment("AIT_SERVER_PI_BIN").map_or_else(|| PathBuf::from("pi"), PathBuf::from);
    // Registration order is the order of harness sections in incident evidence.
    Providers::empty(data_dir)
        .with(|_| AitClient::new(data_dir))
        .with(|_| OpenCodeClient::new(opencode))
        .with(|images| CodexClient::new(codex.clone()).with_image_directory(images.to_owned()))
        .with(|images| CodexCloudClient::new(codex, images, members))
        .with(|images| ClaudeClient::new(claude).with_image_directory(images.to_owned()))
        .with(|images| {
            let mut client = dsh
                .map_or_else(default_dsh, |program| {
                    DeepSeekHarnessClient::new(program.into())
                })
                .with_image_directory(images.to_owned());
            if let Some(profile) = dsh_profile {
                client = client.with_native_profile(profile);
            }
            if dsh_acp {
                client = client.with_acp_profile();
            }
            client
        })
        .with(|images| {
            antigravity
                .map_or_else(AntigravityClient::installed, |program| {
                    AntigravityClient::new(program.into())
                })
                .with_image_directory(images.to_owned())
        })
        .with(|images| MiniMaxClient::new(minimax).with_image_directory(images.to_owned()))
        .with(|images| OmpClient::new(omp).with_image_directory(images.to_owned()))
        .with(|images| PiClient::new(pi).with_image_directory(images.to_owned()))
}

#[cfg(test)]
mod tests;
