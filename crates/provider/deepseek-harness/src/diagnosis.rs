//! Explain why no DSH can be launched, or why the one that was launched is not usable.

use std::ops::RangeInclusive;
use std::time::Duration;

use super::DeepSeekHarnessClient;
use provider_core::ports::agent_session::AgentSessionError;
use provider_native::metadata_process;

/// DSH `(major, minor)` releases this adapter was checked with. DSH publishes no Host protocol
/// version to negotiate, so a release outside the range is still tried; the range only explains
/// a failure.
const SUPPORTED: RangeInclusive<(u64, u64)> = (0, 2)..=(0, 4);

impl DeepSeekHarnessClient {
    /// Name what was looked for when [`Self::runnable`] is false. A custom command's arguments
    /// stay private to the host.
    /// # Errors
    /// Returns a failure to read the host's launch command.
    pub(super) async fn unavailable(&self) -> Result<String, AgentSessionError> {
        if let Some(program) = self.launch.words()?.first() {
            return Ok(format!(
                "The launch command set for DeepSeek Harness is unavailable: {program} is not an \
                 executable on this host"
            ));
        }
        Ok(match &self.search {
            Some(search) => search.report().await,
            None => format!(
                "DeepSeek Harness executable is unavailable: {} (AIT_SERVER_DEEPSEEK_HARNESS_BIN)",
                self.program.display()
            ),
        })
    }

    /// Name the DSH release that was launched but gave no usable model catalog, and whether
    /// this adapter supports it.
    /// # Errors
    /// Returns a failure to read the host's launch command.
    pub(super) async fn undiscovered(&self) -> Result<String, AgentSessionError> {
        let client = self.pinned().await?;
        let mut command = client.command().await?;
        command.arg("--version");
        let output = tokio::time::timeout(
            client.deadline.min(Duration::from_secs(5)),
            metadata_process::output(&mut command),
        )
        .await;
        let version = output
            .ok()
            .and_then(Result::ok)
            .and_then(|output| Version::parse(&output));
        let profile = if client.interactive {
            client.native_profile.to_string_lossy()
        } else {
            "acp".into()
        };
        Ok(explain(version.as_ref(), &client.program()?, &profile))
    }
}

/// A release reported by `dsh --version`.
#[derive(Debug, PartialEq, Eq)]
struct Version {
    text: String,
    release: (u64, u64),
}

impl Version {
    /// Read the last line of `output`; `npx` can print notices before it.
    fn parse(output: &str) -> Option<Self> {
        let text = output.trim_end().lines().last()?.trim();
        if text.len() > 64
            || !text
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b".-+".contains(&byte))
        {
            return None;
        }
        let mut numbers = text.split('.');
        let release = (numbers.next()?.parse().ok()?, numbers.next()?.parse().ok()?);
        Some(Self {
            text: text.to_owned(),
            release,
        })
    }
}

fn explain(version: Option<&Version>, program: &str, profile: &str) -> String {
    let Some(Version { text, release }) = version else {
        return format!(
            "DeepSeek Harness did not report its version. Run it with --version in a terminal to \
             see its own error: {program}"
        );
    };
    let ((_, oldest), (_, newest)) = (SUPPORTED.start(), SUPPORTED.end());
    let advice = if release > SUPPORTED.end() {
        format!(
            "It is newer than this Ait supports (0.{oldest} to 0.{newest}): update Ait, or install \
             a supported release."
        )
    } else if release < SUPPORTED.start() {
        format!(
            "It is older than this Ait supports (0.{oldest} to 0.{newest}): update DeepSeek Harness."
        )
    } else {
        format!("Run it with --profile {profile} in a terminal to see its own error.")
    };
    format!("Ait could not read the models of DeepSeek Harness {text} ({program}). {advice}")
}

#[cfg(test)]
mod tests;
